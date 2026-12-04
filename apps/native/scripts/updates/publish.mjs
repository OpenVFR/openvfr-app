#!/usr/bin/env node
// Build and publish a signed app update (Expo Updates protocol v1) for a
// self-hosted update host (docs/self-hosting.md section 5).
//
// Bucket layout (also written to <out>/bucket/ locally):
//   assets/<sha256>                          every bundle/asset, content-addressed, never changed
//   m/<channel>/<platform>/<runtime>         the current update (multipart, signed) -- what clients get
//   history/<channel>/<platform>/<runtime>/<createdAt>_<id>.json   plain manifests, for rollback
//   runtimes/<platform>/<runtime>.json       store builds with this runtime (--register-build)
// Upload order: assets, history, the m/ file last, so a client never sees a
// manifest whose assets are missing.
//
// Run from apps/native with the same environment the store build used
// (EXPO_UPDATES_BASE, EXPO_UPDATES_CODE_SIGNING_CERT, the EXPO_PUBLIC_*
// values) or the runtime version and the app's config differ.
//
//   node scripts/updates/publish.mjs --platform android --channel beta [--upload]
//     --key <pem file>              signing key (default: PEM text in EXPO_UPDATES_PRIVATE_KEY)
//     --upload                      write to the bucket (bucket.mjs env vars), not only to --out
//     --require-build               refuse when no store build has this runtime (needs --upload)
//     --skip-without-build          same check, but exit 0 with a notice (automatic publishing)
//     --only-if-empty               do nothing when the channel already has an update for this runtime
//     --skip-unchanged              do nothing when the new update has the same files as the channel's newest
//     --from <file|history/... key> publish an earlier update again (rollback)
//     --previous                    publish the update before the newest one again (rollback, needs --upload)
//     --rollback-to-embedded        tell clients to go back to the bundle built into the binary
//     --register-build <json>       record a store build of this runtime (no update is published)
//     --runtime <v> --out <dir> --export-dir <dir> --summary <file> --base <origin>

import { execFileSync } from 'node:child_process'
import { X509Certificate, createHash, createPrivateKey, createPublicKey, createSign, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { createRequire } from 'node:module'
import { bucketFromEnv } from './bucket.mjs'

const require = createRequire(import.meta.url)
const { UPDATE_CHANNELS } = require('../../updateChannels.js')

// Fixed boundary: the manifest object is a static file whose stored content
// type must name it. It cannot occur in the JSON parts. Same value in nginx.conf.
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
    previous: { type: 'boolean', default: false },
    'rollback-to-embedded': { type: 'boolean', default: false },
    upload: { type: 'boolean', default: false },
    'require-build': { type: 'boolean', default: false },
    'skip-without-build': { type: 'boolean', default: false },
    'only-if-empty': { type: 'boolean', default: false },
    'skip-unchanged': { type: 'boolean', default: false },
    'register-build': { type: 'string' },
    summary: { type: 'string' },
  },
})

function fail(msg) {
  console.error(`[publish] ${msg}`)
  process.exit(1)
}
const log = (msg) => console.log(`[publish] ${msg}`)
const summary = (md) => { if (args.summary) appendFileSync(args.summary, `${md}\n`) }

const platform = args.platform
if (platform !== 'android' && platform !== 'ios') fail('--platform android|ios is required')
if (!UPDATE_CHANNELS.includes(args.channel)) fail(`--channel must be one of ${UPDATE_CHANNELS.join(', ')}`)
const modes = [args.from, args.previous || undefined, args['rollback-to-embedded'] || undefined, args['register-build']].filter(Boolean)
if (modes.length > 1) fail('use only one of --from, --previous, --rollback-to-embedded, --register-build')
if ((args.previous || args['skip-unchanged'] || args['require-build'] || args['skip-without-build'] || args['only-if-empty'] || args['register-build']) && !args.upload) {
  fail('--previous, --skip-unchanged, --require-build, --skip-without-build, --only-if-empty and --register-build need --upload')
}

const appDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..')
const outDir = path.resolve(args.out)
const localBucket = path.join(outDir, 'bucket')
const written = {}  // key -> { contentType, cacheControl }
const bucket = args.upload ? bucketFromEnv() : null

const run = (cmd, cmdArgs) => execFileSync(cmd, cmdArgs, { cwd: appDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

// The resolved app config (app.config.js with .env loaded, as the build sees
// it). The update host comes from it, so assets point where the build checks.
const expoClient = JSON.parse(run('npx', ['expo', 'config', '--type', 'public', '--json']))
const base = (args.base ?? (expoClient.updates?.url ?? '').replace(/\/manifest$/, '')).trim().replace(/\/+$/, '')
if (!expoClient.updates?.enabled || !/^https:\/\//.test(base)) fail('updates are off in the app config: set EXPO_UPDATES_BASE and EXPO_UPDATES_CODE_SIGNING_CERT like the build')

function resolveRuntime() {
  if (args.runtime) return args.runtime
  // Same resolution as the build (fingerprint policy from app.config.js).
  const out = run('npx', ['expo-updates', 'runtimeversion:resolve', '--platform', platform])
  const v = JSON.parse(out.slice(out.indexOf('{'))).runtimeVersion
  if (!v) fail('no runtime version resolved')
  return v
}

/** The signing key, checked against the certificate the app is built with. */
function loadSigningKey() {
  const pem = args.key ? readFileSync(args.key, 'utf8') : (process.env.EXPO_UPDATES_PRIVATE_KEY ?? '').replace(/\\n/g, '\n')
  if (!pem.includes('PRIVATE KEY')) fail('no signing key: --key <pem file> or EXPO_UPDATES_PRIVATE_KEY')
  // The public config (shipped in the manifest) leaves the certificate path out.
  const certPath = JSON.parse(run('npx', ['expo', 'config', '--type', 'prebuild', '--json'])).updates?.codeSigningCertificate
  if (!certPath) fail('no updates.codeSigningCertificate in the app config')
  const certFile = path.join(appDir, certPath)
  const cert = new X509Certificate(readFileSync(certFile))
  const spki = (k) => k.export({ type: 'spki', format: 'der' })
  const key = createPrivateKey(pem)
  if (!spki(createPublicKey(key)).equals(spki(cert.publicKey))) {
    fail(`the signing key does not belong to the app's certificate (${cert.fingerprint256}): clients would reject the update`)
  }
  log(`certificate ${cert.fingerprint256}, valid until ${cert.validTo}; signing key matches`)
  return key
}

function writeObject(key, data, contentType, cacheControl) {
  const file = path.join(localBucket, key)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, data)
  written[key] = { contentType, cacheControl }
}

let signingKey
function sign(body) {
  const s = createSign('RSA-SHA256')
  s.update(body, 'utf8')
  return `sig="${s.sign(signingKey, 'base64')}", keyid="${KEY_ID}"`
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

function commitSha() {
  try { return run('git', ['rev-parse', 'HEAD']).trim() } catch { return 'unknown' }
}

function buildManifest(runtimeVersion) {
  const exportDir = args['export-dir'] ? path.resolve(args['export-dir']) : mkdtempSync(path.join(tmpdir(), 'openvfr-export-'))
  if (!args['export-dir']) {
    log(`expo export --platform ${platform} -> ${exportDir}`)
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
    // Constants.expoConfig in the running update comes from expoClient.
    // bundle: the export's file name, a hash of the JavaScript source (the
    // compiled bytecode differs per export: Hermes embeds a temporary path).
    extra: { expoClient, openvfr: { commit: commitSha(), bundle: path.basename(meta.bundle) } },
  }
}

async function readHistory(ref) {
  if (ref.startsWith('history/')) {
    if (!bucket) fail('reading a history key needs --upload')
    const data = await bucket.get(ref)
    if (!data) fail(`${ref} not found in the bucket`)
    return JSON.parse(data.toString('utf8'))
  }
  return JSON.parse(readFileSync(ref, 'utf8'))
}

/** Upload what this run wrote: assets (skipping existing ones), history, the m/ file last. */
async function upload(last) {
  const keys = Object.keys(written)
  const order = [...keys.filter(k => k.startsWith('assets/')), ...keys.filter(k => !k.startsWith('assets/') && k !== last), ...(last ? [last] : [])]
  let skipped = 0
  for (const key of order) {
    const meta = written[key]
    if (key.startsWith('assets/') && await bucket.exists(key)) { skipped++; continue }
    await bucket.put(key, readFileSync(path.join(localBucket, key)), meta)
  }
  log(`uploaded ${order.length - skipped} objects to ${bucket.name} (${skipped} assets already there)`)
}

// ---------------------------------------------------------------------------

const runtimeVersion = resolveRuntime()
const target = `m/${args.channel}/${platform}/${runtimeVersion}`
const runtimeKey = `runtimes/${platform}/${runtimeVersion}.json`
log(`${platform} runtime ${runtimeVersion}`)

if (args['register-build']) {
  const build = { ...JSON.parse(args['register-build']), registeredAt: new Date().toISOString() }
  const existing = await bucket.get(runtimeKey)
  const doc = existing ? JSON.parse(existing.toString('utf8')) : { platform, runtimeVersion, builds: [] }
  doc.builds.push(build)
  await bucket.put(runtimeKey, JSON.stringify(doc, null, 2), { contentType: 'application/json', cacheControl: MANIFEST_CACHE })
  log(`registered a store build for this runtime (${doc.builds.length} so far)`)
  summary(`- **${platform}**: store build registered for runtime \`${runtimeVersion}\``)
  process.exit(0)
}

if (args['require-build'] || args['skip-without-build']) {
  if (!await bucket.exists(runtimeKey)) {
    const msg = `no store build has runtime ${runtimeVersion}: an update would reach nobody. Native code changed since the last store build? Build and submit first.`
    if (args['require-build']) fail(msg)
    log(`skipped: ${msg}`)
    summary(`- **${platform}**: skipped, no store build has runtime \`${runtimeVersion}\` (native change: needs a store build)`)
    process.exit(0)
  }
}

if (args['only-if-empty'] && await bucket.exists(target)) {
  log(`${target} already has an update; left as is`)
  summary(`- **${platform}** ${args.channel}: already has an update for runtime \`${runtimeVersion}\`, left as is`)
  process.exit(0)
}

signingKey = loadSigningKey()
let body
let what

if (args['rollback-to-embedded']) {
  const directive = JSON.stringify({ type: 'rollBackToEmbedded', parameters: { commitTime: new Date().toISOString() } })
  body = multipart([part('directive', directive, true)])
  what = 'rollBackToEmbedded directive'
} else {
  let manifest
  let source = ''
  if (args.from || args.previous) {
    let ref = args.from
    if (args.previous) {
      const entries = await bucket.list(`history/${args.channel}/${platform}/${runtimeVersion}/`)
      if (entries.length < 2) fail(`no earlier ${args.channel} update for this runtime to go back to`)
      ref = entries[entries.length - 2]
    }
    // Same update again (its assets are already on the host), with a new id
    // and time: clients only take an update newer than the one they run.
    manifest = { ...await readHistory(ref), id: randomUUID(), createdAt: new Date().toISOString() }
    if (manifest.runtimeVersion !== runtimeVersion) fail(`${ref} is for runtime ${manifest.runtimeVersion}, this app config resolves to ${runtimeVersion}`)
    for (const a of [manifest.launchAsset, ...manifest.assets]) {
      if (!a.url.startsWith(`${base}/assets/`)) fail(`${ref} points at another host: ${a.url}`)
      if (bucket && !await bucket.exists(`assets/${a.hash}`)) fail(`${ref} needs assets/${a.hash}, which is not in the bucket`)
    }
    source = ` (again: ${ref})`
  } else {
    manifest = buildManifest(runtimeVersion)
    if (args['skip-unchanged']) {
      // Same files as the newest update of this channel: a new id would only
      // make every client download the bundle again.
      const entries = await bucket.list(`history/${args.channel}/${platform}/${runtimeVersion}/`)
      const newest = entries.length ? await readHistory(entries[entries.length - 1]) : null
      const files = (m) => [m.extra?.openvfr?.bundle ?? m.launchAsset.hash, ...m.assets.map(a => a.hash).sort()].join(',')
      if (newest && files(newest) === files(manifest) && await bucket.exists(target)) {
        log(`unchanged: same files as ${entries[entries.length - 1]}`)
        summary(`- **${platform}** ${args.channel}, runtime \`${runtimeVersion}\`: unchanged, nothing published`)
        process.exit(0)
      }
    }
  }
  const json = JSON.stringify(manifest)
  body = multipart([part('manifest', json, true), part('extensions', JSON.stringify({ assetRequestHeaders: {} }), false)])
  const historyKey = `history/${args.channel}/${platform}/${runtimeVersion}/${manifest.createdAt.replace(/[:.]/g, '-')}_${manifest.id}.json`
  writeObject(historyKey, json, 'application/json', MANIFEST_CACHE)
  what = `update ${manifest.id}${source}, commit ${manifest.extra?.openvfr?.commit ?? '?'}, history ${historyKey}`
}

// Last, so the assets it names are already written.
writeObject(target, body, MANIFEST_CONTENT_TYPE, MANIFEST_CACHE)
mkdirSync(outDir, { recursive: true })
writeFileSync(path.join(outDir, 'objects.json'), JSON.stringify({ last: target, objects: written }, null, 2))
if (bucket) await upload(target)
log(`${platform} ${args.channel}: ${what}`)
summary(`- **${platform}** ${args.channel}, runtime \`${runtimeVersion}\`: ${what.replace(/history (\S+)/, 'history `$1`')}`)
