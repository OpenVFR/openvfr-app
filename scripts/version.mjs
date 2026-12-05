#!/usr/bin/env node
// The version of a commit, the same for every part built from it (native
// binary, app update, web app; the api images use the same rule):
//
//   <major>.<minor>.<patch>
//   major.minor = the nearest v<major>.<minor>.<patch> tag at or before the commit
//   patch       = that tag's patch + the number of commits since it
//
// Promote to release puts an ANNOTATED tag with the next minor on each released
// commit, so main moves to the next minor line. Annotated tags on the commit
// itself are skipped, so the released commit keeps the number it was tested
// with (the same rule promote.yml uses). A new major is a lightweight tag
// v<major+1>.0.0 (build workflows, "new major").
//
// Guard: the result must not be lower than the version in apps/native/app.json
// (the last version set by hand, before this scheme). A lower number means the
// tags are missing or not fetched; the stores reject a version that goes back.
//
//   node scripts/version.mjs [--sha <commit>] [--new-major] [--fetch]
//     --new-major   print the next major (<major+1>.0.0) instead
//     --fetch       first fetch tags and full history from origin (shallow or
//                   tag-less clones, e.g. Cloudflare Workers Builds)
// Prints the version; exits 1 (nothing on stdout) when it cannot give a valid one.

import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const cmp = (a, b) => a.major - b.major || a.minor - b.minor || a.patch - b.patch

function commitVersion(sha) {
  const commit = git('rev-parse', '--verify', `${sha}^{commit}`)
  const exclude = git('for-each-ref', '--points-at', commit, '--format=%(objecttype) %(refname:short)', 'refs/tags/v*')
    .split('\n').filter(l => l.startsWith('tag ')).map(l => `--exclude=${l.slice(4)}`)
  const tag = git('describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*.[0-9]*.[0-9]*', ...exclude, commit)
  const m = /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag)
  if (!m) throw new Error(`nearest tag ${tag} is not v<major>.<minor>.<patch>`)
  const since = Number(git('rev-list', '--count', `${tag}..${commit}`))
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) + since }
}

function floorVersion() {
  try {
    const v = JSON.parse(readFileSync(new URL('../apps/native/app.json', import.meta.url), 'utf8')).expo?.version
    const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v ?? '')
    return m ? { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) } : null
  } catch {
    return null
  }
}

const isMain = (() => {
  try { return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url)) } catch { return false }
})()

if (isMain) {
  const { values: args } = parseArgs({
    options: {
      sha: { type: 'string', default: 'HEAD' },
      'new-major': { type: 'boolean', default: false },
      fetch: { type: 'boolean', default: false },
    },
  })
  try {
    if (args.fetch) {
      // Explicit refspec: the clone's own branch refspec may not exist upstream.
      const shallow = git('rev-parse', '--is-shallow-repository') === 'true'
      git('fetch', '--quiet', '--force', ...(shallow ? ['--unshallow'] : []), 'origin', '+refs/tags/*:refs/tags/*')
    }
    const v = commitVersion(args.sha)
    const floor = floorVersion()
    if (floor && cmp(v, floor) < 0) {
      throw new Error(`${v.major}.${v.minor}.${v.patch} is lower than app.json's ${floor.major}.${floor.minor}.${floor.patch}: version tags missing or not fetched`)
    }
    console.log(args['new-major'] ? `${v.major + 1}.0.0` : `${v.major}.${v.minor}.${v.patch}`)
  } catch (e) {
    console.error(`[version] ${e.stderr?.toString().trim() || e.message}`)
    process.exit(1)
  }
}
