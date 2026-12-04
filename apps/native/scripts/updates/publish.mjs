#!/usr/bin/env node
// Build a signed app update (Expo Updates protocol v1) as static files for a
// self-hosted update host (docs/self-hosting.md "App updates").
//
// Writes into <out>/bucket/, laid out exactly as the host serves it:
//   assets/<sha256>                        every bundle/asset, content-addressed, never changed
//   m/<channel>/<platform>/<runtime>       the current update for that combination (multipart, signed)
//   history/<channel>/<platform>/<runtime>/<createdAt>_<id>.json   plain manifest, for rollback/promotion
// and <out>/objects.json: content type + cache control per written object,
// for the upload step (S3/R2 needs them set per object). Upload the assets
// first and the m/ file last, so a client never sees a manifest whose
// assets are not there yet.
//
// Usage (from apps/native, with the same EXPO_PUBLIC_* / app config
// environment the store build used, or the runtime version differs):
//   node scripts/updates/publish.mjs --platform android --channel beta --key <private-key.pem>
//   ... --from <history .json>        re-publish an earlier update (rollback, or promote beta -> production)
//   ... --rollback-to-embedded        tell clients to go back to the bundle built into the binary
// Options: --out <dir> (default dist-updates), --base <origin> (default: the app config's update host),
//          --runtime <version> (default: resolved like the build does), --export-dir <dir> (reuse an export).

import { execFileSync } from 'node:child_process'
import { createHash, createSign, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { UPDATE_CHANNELS } = require('../../updateChannels.js')

// Fixed boundary: the manifest object is a static file whose stored content
// type must name it. It cannot occur in the JSON parts.
const BOUNDARY = 'openvfr-update-part-7c1e5a9d'
const MANIFEST_CONTENT_TYPE = `multipart/mixed; boundary=${BOUNDARY}`
const ASSET_CACHE = 'public, max-age=31536000, immutable'
const MANIFEST_CACHE = 'private, max-age=0'
const KEY_ID = 'main'

const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2', json: 'application/json',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', mp4: 'video/mp4',
}

const { values: args } = parseArgs({
  options: {
    platform: { type: 'string' },
    channel: { type: 'string', default: 'production' },
    key: { type: 'string' },
    out: { type: 'string', default: 'dist-updates' },
    base: { type: 'string' },
    runtime: { type: 'string' },
    'export-dir': { type: 'string' },
    from: { type: 'string' },
    'rollback-to-embedded': { type: 'boolean', default: false },
  },
})

function fail(msg) {
  console.error(`[publish] ${msg}`)
  process.exit(1)
}

const platform = args.platform
if (platform !== 'android' && platform !== 'ios') fail('--platform android|ios is required')
if (!UPDATE_CHANNELS.includes(args.channel)) fail(`--channel must be one of ${UPDATE_CHANNELS.join(', ')}`)
if (!args.key || !existsSync(args.key)) fail('--key <private key PEM> is required (npx expo-updates codesigning:generate)')
const privateKey = readFileSync(args.key, 'utf8')

const appDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..')
const outDir = path.resolve(args.out)
const bucket = path.join(outDir, 'bucket')
const objects = {}

const run = (cmd, cmdArgs) => execFileSync(cmd, cmdArgs, { cwd: appDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })

// The resolved app config (app.config.js with .env loaded, as the build sees
// it). The update host comes from it, so assets point where the build checks.
const expoClient = JSON.parse(run('npx', ['expo', 'config', '--type', 'public', '--json']))
const base = (args.base ?? (expoClient.updates?.url ?? '').replace(/\/manifest$/, '')).trim().replace(/\/+$/, '')
if (!expoClient.updates?.enabled || !/^https:\/\//.test(base)) fail('updates are off in the app config: set EXPO_UPDATES_BASE (and EXPO_UPDATES_CODE_SIGNING_CERT) like the build')
const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

function resolveRuntime() {
  if (args.runtime) return args.runtime
  // Same resolution as the build (fingerprint policy from app.config.js).
  const out = run('npx', ['expo-updates', 'runtimeversion:resolve', '--platform', platform])
  const v = JSON.parse(out.slice(out.indexOf('{'))).runtimeVersion
  if (!v) fail('no runtime version: is EXPO_UPDATES_BASE set (updates enabled in app.config.js)?')
  return v
}

function writeObject(key, data, contentType, cacheControl) {
  const file = path.join(bucket, key)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, data)
  objects[key] = { contentType, cacheControl }
}

function sign(body) {
  const s = createSign('RSA-SHA256')
  s.update(body, 'utf8')
  return `sig="${s.sign(privateKey, 'base64')}", keyid="${KEY_ID}"`
}

function part(name, body, signed) {
  const headers = [
    `Content-Disposition: form-data; name="${name}"`,
    'Content-Type: application/json; charset=utf-8',
    ...(signed ? [`expo-signature: ${sign(body)}`] : []),
  ]
  return `--${BOUNDARY}\r\n${headers.join('\r\n')}\r\n\r\n${body}\r\n`
}

const multipart = (parts) => parts.join('') + `--${BOUNDARY}--\r\n`

/** Add one exported file as a content-addressed asset; returns its manifest entry. */
function addAsset(file, ext, isLaunch) {
  const data = readFileSync(file)
  const hash = b64url(createHash('sha256').update(data).digest())
  const contentType = isLaunch ? 'application/javascript' : (MIME[ext] ?? 'application/octet-stream')
  writeObject(`assets/${hash}`, data, contentType, ASSET_CACHE)
  return {
    hash,
    // The key the bundle uses to find the asset: Metro's md5 (the file name in the export).
    key: createHash('md5').update(data).digest('hex'),
    contentType,
    ...(isLaunch ? {} : { fileExtension: `.${ext}` }),
    url: `${base}/assets/${hash}`,
  }
}

function buildManifest(runtimeVersion) {
  const exportDir = args['export-dir'] ? path.resolve(args['export-dir']) : mkdtempSync(path.join(tmpdir(), 'openvfr-export-'))
  if (!args['export-dir']) {
    console.log(`[publish] expo export --platform ${platform} -> ${exportDir}`)
    execFileSync('npx', ['expo', 'export', '--platform', platform, '--output-dir', exportDir], { cwd: appDir, stdio: 'inherit' })
  }
  const meta = JSON.parse(readFileSync(path.join(exportDir, 'metadata.json'), 'utf8')).fileMetadata[platform]
  if (!meta) fail(`export has no ${platform} files`)
  return {
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    runtimeVersion,
    launchAsset: addAsset(path.join(exportDir, meta.bundle), 'bundle', true),
    assets: meta.assets.map(a => addAsset(path.join(exportDir, a.path), a.ext, false)),
    metadata: {},
    // Constants.expoConfig in the running update comes from here.
    extra: { expoClient },
  }
}

const runtimeVersion = resolveRuntime()
const target = `m/${args.channel}/${platform}/${runtimeVersion}`
let body
let summary

if (args['rollback-to-embedded']) {
  const directive = JSON.stringify({ type: 'rollBackToEmbedded', parameters: { commitTime: new Date().toISOString() } })
  body = multipart([part('directive', directive, true)])
  summary = 'rollBackToEmbedded directive'
} else {
  let manifest
  if (args.from) {
    // Same update again (its assets are already on the host), with a new id
    // and time: clients only take an update newer than the one they run.
    manifest = { ...JSON.parse(readFileSync(args.from, 'utf8')), id: randomUUID(), createdAt: new Date().toISOString() }
    if (manifest.runtimeVersion !== runtimeVersion) fail(`${args.from} is for runtime ${manifest.runtimeVersion}, this app config resolves to ${runtimeVersion}`)
    for (const a of [manifest.launchAsset, ...manifest.assets]) {
      if (!a.url.startsWith(`${base}/assets/`)) fail(`${args.from} points at another host: ${a.url}`)
    }
  } else {
    manifest = buildManifest(runtimeVersion)
  }
  const json = JSON.stringify(manifest)
  body = multipart([part('manifest', json, true), part('extensions', JSON.stringify({ assetRequestHeaders: {} }), false)])
  const historyKey = `history/${args.channel}/${platform}/${runtimeVersion}/${manifest.createdAt.replace(/[:.]/g, '-')}_${manifest.id}.json`
  writeObject(historyKey, json, 'application/json', MANIFEST_CACHE)
  summary = `update ${manifest.id} (${manifest.assets.length + 1} files), history ${historyKey}`
}

// Last, so the assets it names are already written.
writeObject(target, body, MANIFEST_CONTENT_TYPE, MANIFEST_CACHE)
writeFileSync(path.join(outDir, 'objects.json'), JSON.stringify({ last: target, objects }, null, 2))
console.log(`[publish] ${platform} ${args.channel} runtime ${runtimeVersion}: ${summary}`)
console.log(`[publish] wrote ${Object.keys(objects).length} objects under ${bucket}; upload assets/ and history/ first, ${target} last`)
