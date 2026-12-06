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
// Order: assets and history first, then m/, then state. If state/ fails after
// m/ went live, the run says so (run it again); cleanup.mjs compares the two
// and deletes nothing while they disagree.
//
// Two ways to run:
//  - In one go, from apps/native, with the build's environment (EXPO_UPDATES_BASE,
//    EXPO_UPDATES_CODE_SIGNING_CERT, EXPO_PUBLIC_*): resolves the runtime, exports
//    and publishes. Child processes never see the secrets.
//  - CI: `--prepare` in a step without secrets (resolve, config, export: all the
//    third-party code), then `--prepared <out>` in the step with the secrets:
//    only this script and bucket.mjs run there, no child process.
//
//   --platform android|ios  --channel production|staging  (beta: the old name of staging, until every phone has moved)
//   --prepare                    write <out>/prepared-<platform>/ (prepared.json + export) and exit
//   --skip-export                with --prepare: no export (rollbacks, registering a build)
//   --prepared <out>             use what --prepare wrote
//   --key <pem file>             signing key (default: PEM text in EXPO_UPDATES_PRIVATE_KEY)
//   --upload                     write to the bucket (bucket.mjs env vars), not only to <out>/bucket
//   --stage-only / --go-live     upload everything except m/ + state / then only those two (both
//                                platforms are staged before either goes live)
//   --verify-live                with --go-live: read the update back through the public host
//                                (status, protocol header, content type, id) and fail otherwise
//   --require-build              refuse when no store build has this runtime (needs --upload)
//   --skip-without-build         same check, exit 0 with a notice (automatic publishing)
//   --only-if-empty              do nothing when the channel already serves this runtime
//   --skip-unchanged             do nothing when the live update has the same files
//   --respect-pin                do nothing while the channel is rolled back away from these files
//   --from <history key|file>    publish an earlier update again (rollback; runtime from the key)
//   --previous                   roll back to the update before the live one
//   --rollback-to-embedded       send clients back to the bundle built into the binary (always
//                                urgent in the app: applied at the next safe moment)
//   --urgent                     the app restarts into this update at the next safe moment (back
//                                in the foreground or just opened, never in flight) instead of
//                                using it from the next cold start; with a new update or a rollback
//   --register-build <json>      record a store build of this runtime (nothing is published)
//   --runtime <v>                new update: must equal the prepared runtime; rollbacks: the
//                                runtime to roll back (an older store build's)
//   --out <dir> (dist-updates)  --summary <file>  --base <origin>

import { X509Certificate, createHash, createPrivateKey, createPublicKey, createSign, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { createRequire } from 'node:module'
import { bucketFromEnv } from './bucket.mjs'
import { APP_DIR, SECRET_ENV, resolveRuntime, run } from './runtime.mjs'
import { IMMUTABLE, MANIFEST_CONTENT_TYPE, NO_CACHE, multipart, part, servedBy } from './format.mjs'

// Secrets: read once, then removed from this process's environment.
const secretEnv = Object.fromEntries(SECRET_ENV.map(k => [k, process.env[k]]))
for (const k of SECRET_ENV) delete process.env[k]

const require = createRequire(import.meta.url)
const { UPDATE_CHANNEL_HEADER, CODE_SIGNING_KEY_ID } = require('../../updateChannels.js')
const { UPDATE_CHANNELS } = require('../../updateChannelNames.js')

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
    'skip-export': { type: 'boolean', default: false },
    prepared: { type: 'string' },
    from: { type: 'string' },
    previous: { type: 'boolean', default: false },
    'rollback-to-embedded': { type: 'boolean', default: false },
    upload: { type: 'boolean', default: false },
    'stage-only': { type: 'boolean', default: false },
    'go-live': { type: 'boolean', default: false },
    'verify-live': { type: 'boolean', default: false },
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

/** Stops the run with a message; caught in main(), the only place that exits. */
class Fail extends Error {}
const fail = (msg) => { throw new Fail(msg) }
/** Result of a run: log line and summary line. */
const result = (log, md) => ({ log, md })

const platform = args.platform
const isRollback = Boolean(args.from || args.previous || args['rollback-to-embedded'])
const outDir = path.resolve(args.out)
const localBucket = path.join(outDir, 'bucket')
const pendingFile = path.join(outDir, `pending-${platform}-${args.channel}.json`)
const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

function checkArgs() {
  if (platform !== 'android' && platform !== 'ios') fail('--platform android|ios is required')
  if (!UPDATE_CHANNELS.includes(args.channel)) fail(`--channel must be one of ${UPDATE_CHANNELS.join(', ')}`)
  const modes = [args.from, args.previous, args['rollback-to-embedded'], args['register-build'], args.prepare, args['go-live']].filter(Boolean)
  if (modes.length > 1) fail('use only one of --from, --previous, --rollback-to-embedded, --register-build, --prepare, --go-live')
  const needsBucket = args.previous || args['skip-unchanged'] || args['respect-pin'] || args['require-build'] || args['skip-without-build'] ||
    args['only-if-empty'] || args['register-build'] || args['stage-only'] || args['go-live']
  if (needsBucket && !args.upload) fail('this option needs --upload')
  if (args.urgent && (args['rollback-to-embedded'] || args['register-build'] || args.prepare || args['go-live'])) {
    fail('--urgent goes with a new update, --from or --previous (a roll back to the built-in bundle is always urgent)')
  }
  if (args['verify-live'] && !args['go-live']) fail('--verify-live goes with --go-live')
}

function writeLocal(key, data) {
  const file = path.join(localBucket, key)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, data)
}

// ---------------------------------------------------------------------------
// What the build sees: runtime, public config, certificate, commit, version, export.

function exportBundle(dir) {
  rmSync(dir, { recursive: true, force: true })
  console.log(`[publish] expo export --platform ${platform} -> ${dir}`)
  run('npx', ['expo', 'export', '--platform', platform, '--output-dir', dir], { stdio: 'inherit' })
}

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
  try { version = run('node', [path.join(APP_DIR, '../../scripts/version.mjs')]).trim() || null } catch {
    console.log('[publish] no version: the update carries none (fetch the tags and full history)')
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

function runPrepare() {
  const dir = path.join(outDir, `prepared-${platform}`)
  mkdirSync(dir, { recursive: true })
  const prep = prepare()
  if (!args['skip-export']) exportBundle(path.join(dir, 'export'))
  writeFileSync(path.join(dir, 'prepared.json'), JSON.stringify(prep, null, 2))
  return result(`prepared ${platform}, runtime ${prep.runtimeVersion}${args['skip-export'] ? ' (no export)' : ''}`,
    `- **${platform}**: prepared, runtime \`${prep.runtimeVersion}\``)
}

function loadPrepared() {
  if (!args.prepared) return { prep: prepare(), exportDir: null }
  const dir = path.join(path.resolve(args.prepared), `prepared-${platform}`)
  const exportDir = path.join(dir, 'export')
  return { prep: JSON.parse(readFileSync(path.join(dir, 'prepared.json'), 'utf8')), exportDir: existsSync(exportDir) ? exportDir : null }
}

/** Runtime to work on: rollbacks may name an older store build's; new updates use the export's. */
function chooseRuntime(prep) {
  if (isRollback) {
    const fromKey = args.from?.startsWith('history/') ? args.from.split('/')[3] : null
    if (args.runtime && fromKey && args.runtime !== fromKey) fail(`--runtime ${args.runtime} differs from the history key's ${fromKey}`)
    return args.runtime ?? fromKey ?? prep.runtimeVersion
  }
  // --prepare already applied --runtime; a different one here would publish a
  // bundle exported for one runtime under another's keys.
  if (args.prepared && args.runtime && args.runtime !== prep.runtimeVersion) {
    fail(`--runtime ${args.runtime} differs from the prepared runtime ${prep.runtimeVersion}`)
  }
  return prep.runtimeVersion
}

// ---------------------------------------------------------------------------
// Signing and manifests.

/** A signer for the signing key, checked against the certificate the app is built with. */
function signer(prep) {
  const pem = args.key ? readFileSync(args.key, 'utf8') : (secretEnv.EXPO_UPDATES_PRIVATE_KEY ?? '').replace(/\\n/g, '\n')
  if (!pem.includes('PRIVATE KEY')) fail('no signing key: --key <pem file> or EXPO_UPDATES_PRIVATE_KEY')
  const cert = new X509Certificate(prep.certPem)
  const spki = (k) => k.export({ type: 'spki', format: 'der' })
  const key = createPrivateKey(pem)
  if (!spki(createPublicKey(key)).equals(spki(cert.publicKey))) {
    fail(`the signing key does not belong to the app's certificate (${cert.fingerprint256}): clients would reject the update`)
  }
  console.log(`[publish] certificate ${cert.fingerprint256}, valid until ${cert.validTo}; signing key matches`)
  return (body) => `sig="${createSign('RSA-SHA256').update(body, 'utf8').sign(key, 'base64')}", keyid="${CODE_SIGNING_KEY_ID}"`
}

/** Manifest for a new update from the export; assets written locally. */
function buildManifest(ctx, exportDir) {
  if (!exportDir) {
    exportDir = path.join(outDir, `export-${platform}`)
    exportBundle(exportDir)
  }
  const meta = JSON.parse(readFileSync(path.join(exportDir, 'metadata.json'), 'utf8')).fileMetadata[platform]
  if (!meta) fail(`export has no ${platform} files`)
  const addAsset = (file, ext, isLaunch) => {
    const data = readFileSync(file)
    const hash = b64url(createHash('sha256').update(data).digest())
    const contentType = isLaunch ? 'application/javascript' : (MIME[ext] ?? 'application/octet-stream')
    writeLocal(`assets/${hash}`, data)
    ctx.assets.set(`assets/${hash}`, contentType)
    return {
      hash,
      // The key the bundle uses to find the asset: Metro's md5 (the file name in the export).
      key: createHash('md5').update(data).digest('hex'),
      contentType,
      ...(isLaunch ? {} : { fileExtension: `.${ext}` }),
      url: `${ctx.base}/assets/${hash}`,
    }
  }
  return {
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    runtimeVersion: ctx.runtimeVersion,
    launchAsset: addAsset(path.join(exportDir, meta.bundle), 'bundle', true),
    assets: meta.assets.map(a => addAsset(path.join(exportDir, a.path), a.ext, false)),
    metadata: {},
    // Constants.expoConfig in the running update comes from expoClient.
    // bundle: the export's file name, a hash of the JavaScript source (the
    // compiled bytecode differs per export: Hermes embeds a temporary path).
    extra: {
      expoClient: ctx.prep.expoClient,
      openvfr: { commit: ctx.prep.commit, version: ctx.prep.version, bundle: path.basename(meta.bundle), ...ctx.urgentMark },
    },
  }
}

/** What identifies an update's content: source bundle hash + asset hashes. */
const filesOf = (m) => [m.extra?.openvfr?.bundle ?? m.launchAsset.hash, ...m.assets.map(a => a.hash).sort()].join(',')

async function readHistory(ctx, ref) {
  if (!ref.startsWith('history/')) return JSON.parse(readFileSync(ref, 'utf8'))
  if (!ctx.bucket) fail('reading a history key needs --upload')
  const data = await ctx.bucket.get(ref)
  if (!data) fail(`${ref} not found in the bucket`)
  return JSON.parse(data.toString('utf8'))
}

/**
 * --previous: the newest original update (not itself a rollback copy) that
 * was published before the live one's original and has other files. Using the
 * live update's original (not the newest history entry) keeps this right
 * after a failed publish and after earlier rollbacks.
 */
async function previousEntry(ctx) {
  const live = ctx.state?.live
  if (!live?.sourceKey) fail(`no record of what is live on ${args.channel} for runtime ${ctx.runtimeVersion} (${ctx.keys.state})`)
  const keys = (await ctx.bucket.list(ctx.keys.historyPrefix)).filter(k => k < live.sourceKey).reverse()
  for (const k of keys) {
    const m = await readHistory(ctx, k)
    if (!m.extra?.openvfr?.rollbackOf && filesOf(m) !== live.files) return k
  }
  fail(`no earlier ${args.channel} update for runtime ${ctx.runtimeVersion} than ${live.sourceKey}`)
}

/** A rollBackToEmbedded directive and the state it leaves. */
function rollbackToEmbedded(ctx, sign) {
  const live = ctx.state?.live
  const now = new Date().toISOString()
  const directive = JSON.stringify({ type: 'rollBackToEmbedded', parameters: { commitTime: now } })
  return {
    body: multipart([part('directive', directive, sign(directive))]),
    what: 'rollBackToEmbedded directive',
    served: { kind: 'embedded' },
    nextState: {
      live: { kind: 'embedded', files: '', sourceKey: live?.sourceKey ?? null, commit: null, at: now },
      pinned: live?.files ? { files: live.files, commit: live.commit, at: now } : ctx.state?.pinned ?? null,
    },
  }
}

/** A new update or a rollback copy, or a reason to publish nothing ({ skip }). */
async function buildUpdate(ctx, exportDir) {
  const live = ctx.state?.live ?? null
  let manifest
  let sourceKey = null
  let what
  if (args.from || args.previous) {
    const ref = args.previous ? await previousEntry(ctx) : args.from
    const src = await readHistory(ctx, ref)
    // Rolling back to a rollback copy means rolling back to its original.
    sourceKey = src.extra?.openvfr?.rollbackOf ?? (ref.startsWith('history/') ? ref : null)
    // Same update again (its assets are already on the host), with a new id
    // and time (clients only take an update newer than the one they run),
    // signed again (the manifest bytes changed). Urgency is set per publish.
    const { urgent: _inherited, ...srcOpenvfr } = src.extra?.openvfr ?? {}
    manifest = {
      ...src, id: randomUUID(), createdAt: new Date().toISOString(),
      extra: { ...src.extra, openvfr: { ...srcOpenvfr, rollbackOf: sourceKey ?? ref, ...ctx.urgentMark } },
    }
    if (manifest.runtimeVersion !== ctx.runtimeVersion) fail(`${ref} is for runtime ${manifest.runtimeVersion}, not ${ctx.runtimeVersion}`)
    for (const a of [manifest.launchAsset, ...manifest.assets]) {
      if (!a.url.startsWith(`${ctx.base}/assets/`)) fail(`${ref} points at another host: ${a.url}`)
      if (ctx.bucket && !await ctx.bucket.exists(`assets/${a.hash}`)) fail(`${ref} needs assets/${a.hash}, which is not in the bucket`)
    }
    what = `rollback to ${ref}`
  } else {
    manifest = buildManifest(ctx, exportDir)
    const files = filesOf(manifest)
    // Same files but now urgent (the live one is not): publish, the flag matters.
    if (args['skip-unchanged'] && live?.files === files && (!args.urgent || live?.urgent)) {
      return { skip: result('unchanged: same files as the live update', `- **${platform}** ${args.channel}, runtime \`${ctx.runtimeVersion}\`: unchanged, nothing published`) }
    }
    if (args['respect-pin'] && ctx.state?.pinned?.files === files) {
      return { skip: result('skipped: the channel was rolled back away from exactly these files; publish by hand to override',
        `- **${platform}** ${args.channel}: skipped, rolled back away from this code (commit \`${String(ctx.state.pinned.commit).slice(0, 10)}\`); publish by hand to override`) }
    }
    what = `update ${manifest.id}${ctx.prep.version ? ` (${ctx.prep.version})` : ''}, commit ${ctx.prep.commit.slice(0, 10)}`
  }
  if (args.urgent) what += ' (urgent)'
  return { manifest, sourceKey, what, files: filesOf(manifest), rollback: Boolean(args.from || args.previous) }
}

// ---------------------------------------------------------------------------
// Upload.

/** Assets (existing ones skipped) and the history entry: everything but m/ and state/. */
async function stage(ctx, historyKey) {
  let skipped = 0
  for (const [key, contentType] of ctx.assets) {
    if (await ctx.bucket.exists(key)) { skipped++; continue }
    await ctx.bucket.put(key, readFileSync(path.join(localBucket, key)), { contentType, cacheControl: IMMUTABLE })
  }
  if (historyKey) await ctx.bucket.put(historyKey, readFileSync(path.join(localBucket, historyKey)), { contentType: 'application/json', cacheControl: NO_CACHE })
  console.log(`[publish] staged: ${ctx.assets.size - skipped} assets uploaded (${skipped} already there)${historyKey ? ', history entry' : ''}`)
}

/** m/ then state/; a failure in between is reported as such. */
async function goLive(bucket, p) {
  await bucket.put(p.target, readFileSync(path.join(localBucket, p.target)), { contentType: MANIFEST_CONTENT_TYPE, cacheControl: NO_CACHE })
  try {
    await bucket.put(p.stateKey, readFileSync(path.join(localBucket, p.stateKey)), { contentType: 'application/json', cacheControl: NO_CACHE })
  } catch (e) {
    fail(`${p.target} is live but ${p.stateKey} could not be written (${e.message}): run this again. Until then cleanup deletes nothing and --previous may pick the wrong update.`)
  }
}

/** Fetch the update through the public host with the client's headers and check it. */
async function verifyLive(p) {
  const res = await fetch(`${p.base}/manifest`, {
    headers: {
      'expo-platform': platform, [UPDATE_CHANNEL_HEADER]: args.channel, 'expo-runtime-version': p.runtimeVersion,
      'expo-protocol-version': '1', accept: 'multipart/mixed',
    },
    signal: AbortSignal.timeout(30_000),
  })
  const body = Buffer.from(await res.arrayBuffer())
  const problems = []
  if (res.status !== 200) problems.push(`HTTP ${res.status}`)
  if (res.headers.get('expo-protocol-version') !== '1') problems.push(`expo-protocol-version ${res.headers.get('expo-protocol-version') ?? 'missing'}`)
  if (res.headers.get('content-type') !== MANIFEST_CONTENT_TYPE) problems.push(`content-type ${res.headers.get('content-type')}`)
  const served = servedBy(body)
  if (JSON.stringify(served) !== JSON.stringify(p.served)) problems.push(`serves ${JSON.stringify(served)}, expected ${JSON.stringify(p.served)}`)
  if (problems.length) fail(`${p.target} went live, but ${p.base}/manifest does not serve it: ${problems.join('; ')} (check the host's rules)`)
  return 'read back through the update host'
}

// ---------------------------------------------------------------------------

async function runGoLive() {
  if (!existsSync(pendingFile)) return result('nothing staged', `- **${platform}** ${args.channel}: nothing to put live`)
  const p = JSON.parse(readFileSync(pendingFile, 'utf8'))
  await goLive(bucketFromEnv({ ...process.env, ...secretEnv }), p)
  rmSync(pendingFile)
  // For summary.mjs: one small record per platform and channel that went live.
  writeFileSync(path.join(outDir, `live-${platform}-${args.channel}.json`), JSON.stringify({
    platform, channel: args.channel, runtime: p.runtimeVersion, served: p.served, ...p.info, at: new Date().toISOString(),
  }))
  const checked = args['verify-live'] ? `; ${await verifyLive(p)}` : ''
  return result(`live: ${p.what}${checked}`, `- **${platform}** ${args.channel}, runtime \`${p.runtimeVersion}\`: ${p.what}${checked}`)
}

async function runPublish() {
  const { prep, exportDir } = loadPrepared()
  const runtimeVersion = chooseRuntime(prep)
  const base = (args.base ?? prep.base).trim().replace(/\/+$/, '')
  if (!/^https:\/\//.test(base)) fail(`the update host must be https (got ${base})`)
  const keys = {
    target: `m/${args.channel}/${platform}/${runtimeVersion}`,
    state: `state/${args.channel}/${platform}/${runtimeVersion}.json`,
    historyPrefix: `history/${args.channel}/${platform}/${runtimeVersion}/`,
    runtime: `runtimes/${platform}/${runtimeVersion}.json`,
  }
  const bucket = args.upload ? bucketFromEnv({ ...process.env, ...secretEnv }) : null
  console.log(`[publish] ${platform} ${args.channel} runtime ${runtimeVersion}`)

  if (args['register-build']) {
    const build = { ...JSON.parse(args['register-build']), registeredAt: new Date().toISOString() }
    const existing = await bucket.get(keys.runtime)
    const doc = existing ? JSON.parse(existing.toString('utf8')) : { platform, runtimeVersion, builds: [] }
    doc.builds.push(build)
    await bucket.put(keys.runtime, JSON.stringify(doc, null, 2), { contentType: 'application/json', cacheControl: NO_CACHE })
    const label = `${build.version || '?'}${build.build ? ` (${build.build})` : ''}`
    return result(`registered a store build for this runtime (${doc.builds.length} so far)`,
      `- **${platform}**: store build **${label}**${build.commit ? `, commit \`${String(build.commit).slice(0, 10)}\`` : ''} registered for runtime \`${runtimeVersion}\` (${doc.builds.length} build${doc.builds.length === 1 ? '' : 's'} with it)`)
  }
  if ((args['require-build'] || args['skip-without-build']) && !await bucket.exists(keys.runtime)) {
    const msg = `no store build has runtime ${runtimeVersion}: an update would reach nobody. Native code changed since the last store build? Build and submit first.`
    if (args['require-build']) fail(msg)
    return result(`skipped: ${msg}`, `- **${platform}**: skipped, no store build has runtime \`${runtimeVersion}\` (native change: needs a store build)`)
  }
  if (args['only-if-empty'] && await bucket.exists(keys.target)) {
    return result(`${keys.target} already serves an update; left as is`, `- **${platform}** ${args.channel}: already serves runtime \`${runtimeVersion}\`, left as is`)
  }

  const stateData = bucket ? await bucket.get(keys.state) : null
  const ctx = {
    prep, runtimeVersion, base, keys, bucket, assets: new Map(),
    state: stateData ? JSON.parse(stateData.toString('utf8')) : null,
    urgentMark: args.urgent ? { urgent: true } : {},
  }

  let body
  let what
  let served
  let nextState
  let historyKey = null
  if (args['rollback-to-embedded']) {
    ({ body, what, served, nextState } = rollbackToEmbedded(ctx, signer(prep)))
  } else {
    const u = await buildUpdate(ctx, exportDir)
    if (u.skip) return u.skip
    const sign = signer(prep)
    const json = JSON.stringify(u.manifest)
    body = multipart([part('manifest', json, sign(json)), part('extensions', JSON.stringify({ assetRequestHeaders: {} }))])
    historyKey = `${keys.historyPrefix}${u.manifest.createdAt.replace(/[:.]/g, '-')}_${u.manifest.id}.json`
    writeLocal(historyKey, json)
    what = `${u.what}, history ${historyKey}`
    served = { kind: 'update', id: u.manifest.id }
    const live = ctx.state?.live ?? null
    nextState = {
      live: {
        kind: 'update', id: u.manifest.id, historyKey, sourceKey: u.rollback ? (u.sourceKey ?? historyKey) : historyKey,
        files: u.files, commit: u.manifest.extra?.openvfr?.commit ?? null, at: u.manifest.createdAt, ...ctx.urgentMark,
      },
      // A rollback pins the code it rolled back from (auto mode won't publish it
      // again); publishing new code clears the pin.
      pinned: u.rollback ? (live?.files && live.files !== u.files ? { files: live.files, commit: live.commit, at: u.manifest.createdAt } : ctx.state?.pinned ?? null) : null,
    }
  }

  writeLocal(keys.target, body)
  writeLocal(keys.state, JSON.stringify(nextState, null, 2))
  const mo = nextState?.live ? (historyKey ? JSON.parse(readFileSync(path.join(localBucket, historyKey), 'utf8')) : null)?.extra?.openvfr : null
  const info = {
    action: args['rollback-to-embedded'] ? 'rollback to built-in' : isRollback ? 'rollback' : 'publish',
    version: mo?.version ?? ctx.prep.version ?? null, commit: mo?.commit ?? ctx.prep.commit ?? null,
    urgent: Boolean(args.urgent || args['rollback-to-embedded']),
  }
  const pending = { target: keys.target, stateKey: keys.state, runtimeVersion, what, base, served, info }

  if (!bucket) {
    mkdirSync(outDir, { recursive: true })
    writeFileSync(path.join(outDir, `objects-${platform}-${args.channel}.json`), JSON.stringify({
      order: [...ctx.assets.keys(), ...(historyKey ? [historyKey] : []), keys.target, keys.state],
      contentTypes: { ...Object.fromEntries(ctx.assets), [keys.target]: MANIFEST_CONTENT_TYPE },
      cacheControl: { assets: IMMUTABLE, other: NO_CACHE },
    }, null, 2))
    return result(`${platform} ${args.channel}: ${what}; written under ${localBucket} (upload in the order of ${path.basename(outDir)}/objects-${platform}-${args.channel}.json)`,
      `- **${platform}** ${args.channel}: written locally, ${what}`)
  }
  await stage(ctx, historyKey)
  if (args['stage-only']) {
    writeFileSync(pendingFile, JSON.stringify(pending))
    return result(`staged, not live yet: ${what}`, `- **${platform}** ${args.channel}: staged ${what.replace(/, history .*/, '')}`)
  }
  await goLive(bucket, pending)
  return result(`live: ${what}`, `- **${platform}** ${args.channel}, runtime \`${runtimeVersion}\`: ${what}`)
}

async function main() {
  try {
    checkArgs()
    const r = args.prepare ? runPrepare() : args['go-live'] ? await runGoLive() : await runPublish()
    console.log(`[publish] ${r.log}`)
    if (args.summary) appendFileSync(args.summary, `${r.md}\n`)
  } catch (e) {
    console.error(`[publish] ${e instanceof Fail ? e.message : e.stack ?? e}`)
    process.exit(1)
  }
}

await main()
