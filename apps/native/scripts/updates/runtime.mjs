#!/usr/bin/env node
// The runtime version (native fingerprint) of apps/native for a platform: the
// one place that resolves and parses it, used by publish.mjs and the build and
// publish workflows (their equality checks depend on all agreeing).
//
//   node scripts/updates/runtime.mjs --platform android
//       prints the runtime version
//   ... --expect <runtime>              fail unless it equals <runtime>
//   ... --artifact <.apk|.aab|.ipa>     fail unless the fingerprint inside the
//                                       binary equals it (warn when none is found)
//   ... --github-output --version <v> --build <n>
//       store build step: write `runtime` and `build` (JSON describing the
//       store build) to $GITHUB_OUTPUT and a summary row
//
// Child processes (expo-updates, config plugins: third-party code) never see
// the publishing secrets (childEnv).

import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'

export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

/** Secrets of the publish job: never handed to a child process. */
export const SECRET_ENV = ['EXPO_UPDATES_PRIVATE_KEY', 'R2_UPDATES_ACCESS_KEY_ID', 'R2_UPDATES_SECRET_ACCESS_KEY', 'EXPO_TOKEN']

export function childEnv(env = process.env) {
  const out = { ...env }
  for (const k of SECRET_ENV) delete out[k]
  return out
}

/** Run a command in apps/native without the secrets; returns stdout. */
export function run(cmd, args, { stdio = ['ignore', 'pipe', 'inherit'] } = {}) {
  return execFileSync(cmd, args, { cwd: APP_DIR, encoding: 'utf8', stdio, env: childEnv() })
}

export function resolveRuntime(platform) {
  const out = run('npx', ['expo-updates', 'runtimeversion:resolve', '--platform', platform])
  const v = JSON.parse(out.slice(out.indexOf('{'))).runtimeVersion
  if (!v) throw new Error(`no runtime version resolved for ${platform}`)
  return v
}

// Where expo-updates puts the fingerprint file in each kind of binary.
const FINGERPRINT_PATHS = {
  android: ['base/assets/fingerprint', 'assets/fingerprint'],
  ios: ['Payload/*.app/EXUpdates.bundle/fingerprint'],
}

/**
 * The runtime recorded inside a built binary, or null when the binary has no
 * fingerprint file. A missing file or unzip, or an unreadable archive, throws.
 */
export function runtimeInArtifact(platform, file) {
  if (!existsSync(file)) throw new Error(`artifact ${file} not found`)
  for (const p of FINGERPRINT_PATHS[platform]) {
    try {
      const v = execFileSync('unzip', ['-p', file, p], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
      if (v) return v
    } catch (e) {
      // unzip exits 11 when no member matches: not in this archive layout.
      if (e.status !== 11) throw new Error(`unzip ${file}: ${e.code === 'ENOENT' ? 'unzip is not installed' : `exit ${e.status ?? e.code}`}`)
    }
  }
  return null
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const { values: a } = parseArgs({
    options: {
      platform: { type: 'string' }, expect: { type: 'string' }, artifact: { type: 'string' },
      'github-output': { type: 'boolean', default: false }, version: { type: 'string' }, build: { type: 'string' },
    },
  })
  const die = (m) => { console.error(`::error::${m}`); process.exit(1) }
  if (a.platform !== 'android' && a.platform !== 'ios') die('--platform android|ios is required')
  const rt = resolveRuntime(a.platform)
  if (a.expect !== undefined && a.expect !== rt) {
    die(`expected runtime ${a.expect}, this checkout resolves ${rt} (native fingerprint differs between the build and publish environments)`)
  }
  if (a.artifact) {
    let inBin
    try { inBin = runtimeInArtifact(a.platform, a.artifact) } catch (e) { die(e.message) }
    if (inBin === null) console.log(`::warning::no runtime fingerprint found in ${a.artifact}`)
    else if (inBin !== rt) die(`the binary has runtime ${inBin}, this checkout resolves ${rt}`)
  }
  if (a['github-output']) {
    const build = JSON.stringify({
      version: a.version ?? '', build: a.build ?? '', commit: process.env.GITHUB_SHA ?? '',
      run: process.env.GITHUB_RUN_ID ?? '', ref: process.env.GITHUB_REF_NAME ?? '',
    })
    // base64: GitHub drops a step output that contains the text of any secret ("Skip output ... since it may contain secret"),
    // and short values here (the branch name, the build number) can be part of one. The register job decodes it.
    appendFileSync(process.env.GITHUB_OUTPUT, `runtime=${rt}\nbuild=${Buffer.from(build).toString('base64')}\n`)
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `| App update runtime | \`${rt}\` |\n`)
  }
  console.log(rt)
}
