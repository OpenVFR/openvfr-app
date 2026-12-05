#!/usr/bin/env node
// Build and publish a signed app update (Expo Updates protocol v1) for a
// self-hosted update host (docs/self-hosting.md section 5).
//
// Bucket layout (also written to <out>/bucket/ locally):
//   assets/<sha256>                          bundles/assets, content-addressed, never changed
//   m/<channel>/<platform>/<runtime>         the live update (multipart, signed): what clients get
//   state/<channel>/<platform>/<runtime>.json   what is live (written after m/) and a rollback pin
//   history/<channel>/<platform>/<runtime>/<createdAt>_<id>.json   every published manifest
//   runtimes/<platform>/<runtime>.json       store builds with this runtime (--register-build)
// Order: assets and history first, then m/, then state. state/ is the record of
// what is live: a publish that failed before or at m/ leaves it unchanged.
//
// Two ways to run:
//  - In one go, from apps/native, with the build's environment (EXPO_UPDATES_BASE,
//    EXPO_UPDATES_CODE_SIGNING_CERT, EXPO_PUBLIC_*): resolves the runtime, exports
//    and publishes. Child processes never see the secrets.
//  - CI: `--prepare` in a step without secrets (resolve, config, export: all the
//    third-party code), then `--prepared <out>` in the step with the secrets:
//    only this script and bucket.mjs run there, no child process.
//
//   --platform android|ios  --channel production|beta
//   --prepare                    write <out>/prepared-<platform>/ (prepared.json + export) and exit
//   --prepared <out>             use what --prepare wrote
//   --key <pem file>             signing key (default: PEM text in EXPO_UPDATES_PRIVATE_KEY)
//   --upload                     write to the bucket (bucket.mjs env vars), not only to <out>/bucket
//   --stage-only / --go-live     upload everything except m/ + state / then only those two (both
//                                platforms are staged before either goes live)
//   --require-build              refuse when no store build has this runtime (needs --upload)
//   --skip-without-build         same check, exit 0 with a notice (automatic publishing)
//   --only-if-empty              do nothing when the channel already serves this runtime
//   --skip-unchanged             do nothing when the live update has the same files
//   --respect-pin                do nothing while the channel is rolled back away from these files
//   --from <history key|file>    publish an earlier update again (rollback)
//   --previous                   roll back to the update before the live one
//   --rollback-to-embedded       send clients back to the bundle built into the binary (always
//                                urgent in the app: applied at the next safe moment)
//   --urgent                     the app restarts into this update at the next safe moment (back
//                                in the foreground or just opened, never in flight) instead of
//                                using it from the next cold start; with a new update or a rollback
//   --register-build <json>      record a store build of this runtime (nothing is published)
//   --out <dir> (dist-updates)  --summary <file>  --base <origin>  --runtime <v>

import { X509Certificate, createHash, createPrivateKey, createPublicKey, createSign, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { createRequire } from 'node:module'
import { bucketFromEnv } from './bucket.mjs'
import { APP_DIR, SECRET_ENV, resolveRuntime, run } from './runtime.mjs'

// Secrets: read once, then removed from this process's environment.
const secretEnv = Object.fromEntries(SECRET_ENV.map(k => [k, process.env[k]]))
for (const k of SECRET_ENV) delete process.env[k]

const require = createRequire(import.meta.url)
const { UPDATE_CHANNELS, CODE_SIGNING_KEY_ID } = require('../../updateChannels.js')

// Fixed boundary: the manifest object is a static file whose stored content
// type must name it. It cannot occur in the JSON parts. Same value in nginx.conf.
const BOUNDARY = 'openvfr-update-part-7c1e5a9d'
const MANIFEST_CONTENT_TYPE = `multipart/mixed; boundary=${BOUNDARY}`
const IMMUTABLE = 'public, max-age=31536000, immutable'
const NO_CACHE = 'private, max-age=0'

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
    prepare: { type: 'boolean', default: false },
    prepared: { type: 'string' },
    from: { type: 'string' },
    previous: { type: 'boolean', default: false },
    'rollback-to-embedded': { type: 'boolean', default: false },
    upload: { type: 'boolean', default: false },
    'stage-only': { type: 'boolean', default: false },
    'go-live': { type: 'boolean', default: false },
    'require-build': { type: 'boolean', default: false },
    'skip-without-build': { type: 'boolean', default: false },
    'only-if-empty': { type: 'boolean', default: false },
    'skip-unchanged': { type: 'boolean', default: false },
    'respect-pin': { type: 'boolean', default: false },
    urgent: { type: 'boolean', default: false },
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
const done = (msg, md) => { log(msg); summary(md); process.exit(0) }

const platform = args.platform
if (platform !== 'android' && platform !== 'ios') fail('--platform android|ios is required')
if (!UPDATE_CHANNELS.includes(args.channel)) fail(`--channel must be one of ${UPDATE_CHANNELS.join(', ')}`)
const modes = [args.from, args.previous || undefined, args['rollback-to-embedded'] || undefined, args['register-build'], args.prepare || undefined, args['go-live'] || undefined].filter(Boolean)
if (modes.length > 1) fail('use only one of --from, --previous, --rollback-to-embedded, --register-build, --prepare, --go-live')
const needsBucket = args.previous || args['skip-unchanged'] || args['respect-pin'] || args['require-build'] || args['skip-without-build'] ||
  args['only-if-empty'] || args['register-build'] || args['stage-only'] || args['go-live']
if (needsBucket && !args.upload) fail('this option needs --upload')
if (args.urgent && (args['rollback-to-embedded'] || args['register-build'] || args.prepare || args['go-live'])) {
  fail('--urgent goes with a new update, --from or --previous (a roll back to the built-in bundle is always urgent)')
}
// Set per publish, never inherited from the update a rollback copies.
const urgentMark = args.urgent ? { urgent: true } : {}

const outDir = path.resolve(args.out)
const localBucket = path.join(outDir, 'bucket')
const pendingFile = path.join(outDir, `pending-${platform}-${args.channel}.json`)
const bucket = args.upload ? bucketFromEnv({ ...process.env, ...secretEnv }) : null

const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const writeLocal = (key, data) => {
  const file = path.join(localBucket, key)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, data)
}

// ---------------------------------------------------------------------------
// Go live: the second half of --stage-only. Only m/ and state, no signing.

if (args['go-live']) {
  if (!existsSync(pendingFile)) done('nothing staged', `- **${platform}** ${args.channel}: nothing to put live`)
  const p = JSON.parse(readFileSync(pendingFile, 'utf8'))
  await bucket.put(p.target, readFileSync(path.join(localBucket, p.target)), { contentType: MANIFEST_CONTENT_TYPE, cacheControl: NO_CACHE })
  await bucket.put(p.stateKey, readFileSync(path.join(localBucket, p.stateKey)), { contentType: 'application/json', cacheControl: NO_CACHE })
  rmSync(pendingFile)
  done(`live: ${p.what}`, `- **${platform}** ${args.channel}, runtime \`${p.runtimeVersion}\`: ${p.what}`)
}

// ---------------------------------------------------------------------------
// What the build sees: runtime, public config, certificate, commit, export.

function prepare() {
  // The resolved app config (app.config.js with .env loaded, as the build sees it).
  const expoClient = JSON.parse(run('npx', ['expo', 'config', '--type', 'public', '--json']))
  if (!expoClient.updates?.enabled) fail('updates are off in the app config: set EXPO_UPDATES_BASE and EXPO_UPDATES_CODE_SIGNING_CERT like the build')
  // The public config (shipped in the manifest) leaves the certificate path out.
  const certPath = JSON.parse(run('npx', ['expo', 'config', '--type', 'prebuild', '--json'])).updates?.codeSigningCertificate
  if (!certPath) fail('no updates.codeSigningCertificate in the app config')
  let commit = 'unknown'
  try { commit = run('git', ['rev-parse', 'HEAD']).trim() } catch { /* not a checkout */ }
  // The commit's version (scripts/version.mjs): what the web app and the api
  // built from this commit show too. Settings > About shows it for the update.
  let version = null
  try { version = run('node', [path.join(APP_DIR, '../../scripts/version.mjs')]).trim() } catch {
    log('no version tag reachable: the update carries no version (fetch the tags and full history)')
  }
  return {
    platform,
    runtimeVersion: args.runtime ?? resolveRuntime(platform),
    expoClient,
    base: expoClient.updates.url.replace(/\/manifest$/, ''),
    certPem: readFileSync(path.join(APP_DIR, certPath), 'utf8'),
    commit,
    version,
  }
}

function exportBundle(dir) {
  rmSync(dir, { recursive: true, force: true })
  log(`expo export --platform ${platform} -> ${dir}`)
  run('npx', ['expo', 'export', '--platform', platform, '--output-dir', dir], { stdio: 'inherit' })
}

if (args.prepare) {
  const dir = path.join(outDir, `prepared-${platform}`)
  mkdirSync(dir, { recursive: true })
  const prep = prepare()
  exportBundle(path.join(dir, 'export'))
  writeFileSync(path.join(dir, 'prepared.json'), JSON.stringify(prep, null, 2))
  done(`prepared ${platform}, runtime ${prep.runtimeVersion}`, `- **${platform}**: prepared, runtime \`${prep.runtimeVersion}\``)
}

let prep
let exportDir
if (args.prepared) {
  const dir = path.join(path.resolve(args.prepared), `prepared-${platform}`)
  prep = JSON.parse(readFileSync(path.join(dir, 'prepared.json'), 'utf8'))
  exportDir = path.join(dir, 'export')
} else {
  prep = prepare()
}
// --prepare already applied --runtime; a different one here would publish a
// bundle exported for one runtime under another's keys.
if (args.prepared && args.runtime && args.runtime !== prep.runtimeVersion) {
  fail(`--runtime ${args.runtime} differs from the prepared runtime ${prep.runtimeVersion}`)
}
const runtimeVersion = prep.runtimeVersion
const base = (args.base ?? prep.base).trim().replace(/\/+$/, '')
if (!/^https:\/\//.test(base)) fail(`the update host must be https (got ${base})`)
const target = `m/${args.channel}/${platform}/${runtimeVersion}`
const stateKey = `state/${args.channel}/${platform}/${runtimeVersion}.json`
const historyPrefix = `history/${args.channel}/${platform}/${runtimeVersion}/`
const runtimeKey = `runtimes/${platform}/${runtimeVersion}.json`
log(`${platform} ${args.channel} runtime ${runtimeVersion}`)

// ---------------------------------------------------------------------------
// Store builds per runtime.

if (args['register-build']) {
  const build = { ...JSON.parse(args['register-build']), registeredAt: new Date().toISOString() }
  const existing = await bucket.get(runtimeKey)
  const doc = existing ? JSON.parse(existing.toString('utf8')) : { platform, runtimeVersion, builds: [] }
  doc.builds.push(build)
  await bucket.put(runtimeKey, JSON.stringify(doc, null, 2), { contentType: 'application/json', cacheControl: NO_CACHE })
  done(`registered a store build for this runtime (${doc.builds.length} so far)`, `- **${platform}**: store build registered for runtime \`${runtimeVersion}\``)
}

if ((args['require-build'] || args['skip-without-build']) && !await bucket.exists(runtimeKey)) {
  const msg = `no store build has runtime ${runtimeVersion}: an update would reach nobody. Native code changed since the last store build? Build and submit first.`
  if (args['require-build']) fail(msg)
  done(`skipped: ${msg}`, `- **${platform}**: skipped, no store build has runtime \`${runtimeVersion}\` (native change: needs a store build)`)
}

if (args['only-if-empty'] && await bucket.exists(target)) {
  done(`${target} already serves an update; left as is`, `- **${platform}** ${args.channel}: already serves runtime \`${runtimeVersion}\`, left as is`)
}

// ---------------------------------------------------------------------------
// Signing.

/** The signing key, checked against the certificate the app is built with. */
function loadSigningKey() {
  const pem = args.key ? readFileSync(args.key, 'utf8') : (secretEnv.EXPO_UPDATES_PRIVATE_KEY ?? '').replace(/\\n/g, '\n')
  if (!pem.includes('PRIVATE KEY')) fail('no signing key: --key <pem file> or EXPO_UPDATES_PRIVATE_KEY')
  const cert = new X509Certificate(prep.certPem)
  const spki = (k) => k.export({ type: 'spki', format: 'der' })
  const key = createPrivateKey(pem)
  if (!spki(createPublicKey(key)).equals(spki(cert.publicKey))) {
    fail(`the signing key does not belong to the app's certificate (${cert.fingerprint256}): clients would reject the update`)
  }
  log(`certificate ${cert.fingerprint256}, valid until ${cert.validTo}; signing key matches`)
  return key
}

let signingKey
function sign(body) {
  const s = createSign('RSA-SHA256')
  s.update(body, 'utf8')
  return `sig="${s.sign(signingKey, 'base64')}", keyid="${CODE_SIGNING_KEY_ID}"`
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

// ---------------------------------------------------------------------------
// Manifests.

const assetsToUpload = new Map()  // key -> contentType

/** Add one exported file as a content-addressed asset; returns its manifest entry. */
function addAsset(file, ext, isLaunch) {
  const data = readFileSync(file)
  const hash = b64url(createHash('sha256').update(data).digest())
  const contentType = isLaunch ? 'application/javascript' : (MIME[ext] ?? 'application/octet-stream')
  writeLocal(`assets/${hash}`, data)
  assetsToUpload.set(`assets/${hash}`, contentType)
  return {
    hash,
    // The key the bundle uses to find the asset: Metro's md5 (the file name in the export).
    key: createHash('md5').update(data).digest('hex'),
    contentType,
    ...(isLaunch ? {} : { fileExtension: `.${ext}` }),
    url: `${base}/assets/${hash}`,
  }
}

function buildManifest() {
  if (!exportDir) {
    exportDir = path.join(outDir, `export-${platform}`)
    exportBundle(exportDir)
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
    extra: { expoClient: prep.expoClient, openvfr: { commit: prep.commit, version: prep.version, bundle: path.basename(meta.bundle), ...urgentMark } },
  }
}

/** What identifies an update's content: source bundle hash + asset hashes. */
const filesOf = (m) => [m.extra?.openvfr?.bundle ?? m.launchAsset.hash, ...m.assets.map(a => a.hash).sort()].join(',')

async function readHistory(ref) {
  if (ref.startsWith('history/')) {
    if (!bucket) fail('reading a history key needs --upload')
    const data = await bucket.get(ref)
    if (!data) fail(`${ref} not found in the bucket`)
    return JSON.parse(data.toString('utf8'))
  }
  return JSON.parse(readFileSync(ref, 'utf8'))
}

async function readState() {
  if (!bucket) return null
  const data = await bucket.get(stateKey)
  return data ? JSON.parse(data.toString('utf8')) : null
}

/**
 * --previous: the newest original update (not itself a rollback copy) that
 * was published before the live one's original and has other files. Using the
 * live update's original (not the newest history entry) keeps this right
 * after a failed publish and after earlier rollbacks.
 */
async function previousEntry(state) {
  if (!state?.live?.sourceKey) fail(`no record of what is live on ${args.channel} for this runtime (${stateKey})`)
  const keys = (await bucket.list(historyPrefix)).filter(k => k < state.live.sourceKey).reverse()
  for (const k of keys) {
    const m = await readHistory(k)
    if (!m.extra?.openvfr?.rollbackOf && filesOf(m) !== state.live.files) return k
  }
  fail(`no earlier ${args.channel} update for this runtime than ${state.live.sourceKey}`)
}

// ---------------------------------------------------------------------------

const state = await readState()
const live = state?.live ?? null
let body
let what
let nextState
let historyKey

if (args['rollback-to-embedded']) {
  signingKey = loadSigningKey()
  const directive = JSON.stringify({ type: 'rollBackToEmbedded', parameters: { commitTime: new Date().toISOString() } })
  body = multipart([part('directive', directive, true)])
  what = 'rollBackToEmbedded directive'
  nextState = {
    live: { kind: 'embedded', files: '', sourceKey: live?.sourceKey ?? null, commit: null, at: new Date().toISOString() },
    pinned: live?.files ? { files: live.files, commit: live.commit, at: new Date().toISOString() } : state?.pinned ?? null,
  }
} else {
  let manifest
  let sourceKey
  let rollback = false
  if (args.from || args.previous) {
    const ref = args.previous ? await previousEntry(state) : args.from
    const src = await readHistory(ref)
    // Rolling back to a rollback copy means rolling back to its original.
    sourceKey = src.extra?.openvfr?.rollbackOf ?? (ref.startsWith('history/') ? ref : null)
    // Same update again (its assets are already on the host), with a new id
    // and time (clients only take an update newer than the one they run),
    // signed again (the manifest bytes changed).
    const { urgent: _inherited, ...srcOpenvfr } = src.extra?.openvfr ?? {}
    manifest = {
      ...src, id: randomUUID(), createdAt: new Date().toISOString(),
      extra: { ...src.extra, openvfr: { ...srcOpenvfr, rollbackOf: sourceKey ?? ref, ...urgentMark } },
    }
    if (manifest.runtimeVersion !== runtimeVersion) fail(`${ref} is for runtime ${manifest.runtimeVersion}, this app config resolves to ${runtimeVersion}`)
    for (const a of [manifest.launchAsset, ...manifest.assets]) {
      if (!a.url.startsWith(`${base}/assets/`)) fail(`${ref} points at another host: ${a.url}`)
      if (bucket && !await bucket.exists(`assets/${a.hash}`)) fail(`${ref} needs assets/${a.hash}, which is not in the bucket`)
    }
    rollback = true
    what = `rollback to ${ref}`
  } else {
    manifest = buildManifest()
    const files = filesOf(manifest)
    // Same files but now urgent (the live one is not): publish, the flag matters.
    if (args['skip-unchanged'] && live?.files === files && (!args.urgent || live?.urgent)) {
      done('unchanged: same files as the live update', `- **${platform}** ${args.channel}, runtime \`${runtimeVersion}\`: unchanged, nothing published`)
    }
    if (args['respect-pin'] && state?.pinned?.files === files) {
      done('skipped: the channel was rolled back away from exactly these files; publish by hand to override',
        `- **${platform}** ${args.channel}: skipped, rolled back away from this code (commit \`${String(state.pinned.commit).slice(0, 10)}\`); publish by hand to override`)
    }
    what = `update ${manifest.id}${prep.version ? ` (${prep.version})` : ''}, commit ${prep.commit.slice(0, 10)}`
  }
  if (args.urgent) what += ' (urgent)'
  signingKey = loadSigningKey()
  const json = JSON.stringify(manifest)
  body = multipart([part('manifest', json, true), part('extensions', JSON.stringify({ assetRequestHeaders: {} }), false)])
  historyKey = `${historyPrefix}${manifest.createdAt.replace(/[:.]/g, '-')}_${manifest.id}.json`
  writeLocal(historyKey, json)
  const files = filesOf(manifest)
  nextState = {
    live: {
      kind: 'update', id: manifest.id, historyKey, sourceKey: rollback ? (sourceKey ?? historyKey) : historyKey,
      files, commit: manifest.extra?.openvfr?.commit ?? null, at: manifest.createdAt,
      ...(args.urgent ? { urgent: true } : {}),
    },
    // A rollback pins the code it rolled back from (auto mode won't publish it
    // again); publishing new code clears the pin.
    pinned: rollback ? (live?.files && live.files !== files ? { files: live.files, commit: live.commit, at: manifest.createdAt } : state?.pinned ?? null) : null,
  }
  what += `, history ${historyKey}`
}

writeLocal(target, body)
writeLocal(stateKey, JSON.stringify(nextState, null, 2))

if (bucket) {
  let skipped = 0
  for (const [key, contentType] of assetsToUpload) {
    if (await bucket.exists(key)) { skipped++; continue }
    await bucket.put(key, readFileSync(path.join(localBucket, key)), { contentType, cacheControl: IMMUTABLE })
  }
  if (historyKey) await bucket.put(historyKey, readFileSync(path.join(localBucket, historyKey)), { contentType: 'application/json', cacheControl: NO_CACHE })
  log(`staged: ${assetsToUpload.size - skipped} assets uploaded (${skipped} already there)${historyKey ? ', history entry' : ''}`)
  if (args['stage-only']) {
    writeFileSync(pendingFile, JSON.stringify({ target, stateKey, runtimeVersion, what }))
    done(`staged, not live yet: ${what}`, `- **${platform}** ${args.channel}: staged ${what.replace(/, history .*/, '')}`)
  }
  await bucket.put(target, body, { contentType: MANIFEST_CONTENT_TYPE, cacheControl: NO_CACHE })
  await bucket.put(stateKey, JSON.stringify(nextState, null, 2), { contentType: 'application/json', cacheControl: NO_CACHE })
  done(`live: ${what}`, `- **${platform}** ${args.channel}, runtime \`${runtimeVersion}\`: ${what}`)
}

writeFileSync(path.join(outDir, `objects-${platform}-${args.channel}.json`), JSON.stringify({
  order: [...assetsToUpload.keys(), ...(historyKey ? [historyKey] : []), target, stateKey],
  contentTypes: { ...Object.fromEntries(assetsToUpload), [target]: MANIFEST_CONTENT_TYPE },
  cacheControl: { assets: IMMUTABLE, other: NO_CACHE },
}, null, 2))
log(`${platform} ${args.channel}: ${what}; written under ${localBucket} (upload in the order of ${path.basename(outDir)}/objects-${platform}-${args.channel}.json)`)
