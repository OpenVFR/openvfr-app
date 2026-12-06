#!/usr/bin/env node
// Keep the update bucket small (docs/self-hosting.md section 5). Run it only
// when no publish runs at the same time (publish-update.yml runs it after a
// successful publish, in the same job): publishing skips assets that already
// exist, so a concurrent cleanup could delete one a new manifest needs.
//
// What stays, per channel / platform / runtime:
//   - always: the live update (state/...) and the original it was copied from
//   - per channel: the newest --keep-staging (3) / --keep-production (5) original
//     updates (not rollback copies), what --previous can go back to
//   - runtime limit: those rollback targets only for the newest --keep-runtimes
//     (3) runtimes per platform, ordered by their newest registered store build
//     (runtimes/...). A platform without registered builds counts all its
//     runtimes as recent. Older runtimes keep only what is live.
// Kept untouched: a channel/platform/runtime without state/ (no record of what
// is live) and any channel not in updateChannels.js.
// Stops before deleting anything when what m/ serves and what state/ records
// disagree (a publish that failed between the two writes), or a kept entry
// cannot be read; the message names the group. After a successful run it
// writes gc/last-success.json ({ at, deleted, bucketBytes }), so a cleanup that
// keeps failing or stops running can be noticed (age of that object).
// Other history entries are deleted. An asset no kept update refers to is
// recorded in gc/unreferenced.json and deleted by the first run at least
// --grace-hours (24) after the run that recorded it: a device may still be
// downloading an update that was just replaced. Assets are never deleted by age.
// Any inconsistency about what is live stops the run before deleting anything.
//
//   node scripts/updates/cleanup.mjs [--dry-run] [--summary <file>] [--keep-<channel> N] (staging 3,
//        production 5) [--keep-runtimes 3] [--grace-hours 24]
// Bucket access: the R2_UPDATES_* variables (bucket.mjs).

import { appendFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { createRequire } from 'node:module'
import { bucketFromEnv } from './bucket.mjs'
import { NO_CACHE, servedBy } from './format.mjs'

const require = createRequire(import.meta.url)
const { UPDATE_CHANNELS } = require('../../updateChannelNames.js')

// Rollback targets kept per channel (default); a channel without one keeps 3.
const KEEP_DEFAULTS = { staging: 3, beta: 3, production: 5 }   // beta: the staging channel's old name, kept while phones still ask for it
const { values: args } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    summary: { type: 'string' },
    ...Object.fromEntries(UPDATE_CHANNELS.map(c => [`keep-${c}`, { type: 'string', default: String(KEEP_DEFAULTS[c] ?? 3) }])),
    'keep-runtimes': { type: 'string', default: '3' },
    'grace-hours': { type: 'string', default: '24' },
  },
})

function fail(msg) {
  console.error(`[cleanup] ${msg}`)
  process.exit(1)
}
/** A whole number >= min, or exit before touching the bucket. */
function intOption(name, min) {
  const raw = args[name]
  if (!/^\d+$/.test(raw ?? '') || Number(raw) < min) fail(`--${name} must be a whole number >= ${min} (got "${raw}")`)
  return Number(raw)
}
const keep = Object.fromEntries(UPDATE_CHANNELS.map(c => [c, intOption(`keep-${c}`, 0)]))
const keepRuntimes = intOption('keep-runtimes', 1)
const graceMs = intOption('grace-hours', 0) * 3600_000
const dry = args['dry-run']
const log = (m) => console.log(`[cleanup] ${m}`)
const mb = (n) => `${(n / 1e6).toFixed(1)} MB`

const bucket = bucketFromEnv()
const cache = new Map()
/** JSON object at key (cached), null when missing; a parse error names the key. */
async function readJson(key) {
  if (cache.has(key)) return cache.get(key)
  const d = await bucket.get(key)
  let v = null
  if (d) {
    try { v = JSON.parse(d.toString('utf8')) } catch (e) { throw new Error(`${key}: not valid JSON (${e.message})`) }
  }
  cache.set(key, v)
  return v
}

// One listing for everything.
const all = await bucket.listDetailed('')
const totalBytes = all.reduce((n, o) => n + o.size, 0)
const under = (prefix) => all.filter(o => o.key.startsWith(prefix))

// Runtimes per platform, newest store build first.
const runtimeOrder = {}
for (const { key } of under('runtimes/')) {
  const [, platform, file] = key.split('/')
  const doc = await readJson(key)
  const newest = Math.max(0, ...(doc?.builds ?? []).map(b => Date.parse(b.registeredAt) || 0))
  ;(runtimeOrder[platform] ??= []).push({ runtime: file.replace(/\.json$/, ''), newest })
}
const recentRuntimes = new Set()
for (const [platform, list] of Object.entries(runtimeOrder)) {
  list.sort((a, b) => b.newest - a.newest).slice(0, keepRuntimes).forEach(r => recentRuntimes.add(`${platform}/${r.runtime}`))
}
const isRecent = (platform, runtime) => !runtimeOrder[platform] || recentRuntimes.has(`${platform}/${runtime}`)

// History entries per channel/platform/runtime.
const groups = new Map()
for (const { key } of under('history/')) {
  const [, channel, platform, runtime] = key.split('/')
  const g = `${channel}/${platform}/${runtime}`
  if (!groups.has(g)) groups.set(g, [])
  groups.get(g).push(key)
}

const referenced = new Set()
const toDelete = []
for (const [g, keys] of groups) {
  const [channel, platform, runtime] = g.split('/')
  const listed = new Set(keys)
  const state = await readJson(`state/${g}.json`)
  const keepSet = new Set()
  if (!state || !UPDATE_CHANNELS.includes(channel)) {
    keys.forEach(k => keepSet.add(k))
  } else {
    const live = state.live ?? {}
    for (const k of [live.historyKey, live.sourceKey].filter(Boolean)) {
      if (!listed.has(k)) fail(`state/${g}.json names ${k}, which is not in history/: nothing deleted`)
      keepSet.add(k)
    }
    if (live.kind === 'update' && !live.historyKey) fail(`state/${g}.json: live update without historyKey: nothing deleted`)
    // What clients actually get must be what state/ says is live.
    const m = await bucket.get(`m/${g}`)
    const served = m ? servedBy(m) : null
    const agrees = live.kind === 'embedded' ? served?.kind === 'embedded' : served?.kind === 'update' && served.id === live.id
    if (!agrees) {
      fail(`m/${g} serves ${JSON.stringify(served)}, state/${g}.json records ${live.kind} ${live.id ?? ''}: ` +
        'a publish stopped between the two writes; publish again (or repair state/), nothing deleted')
    }
    if (isRecent(platform, runtime)) {
      let originals = 0
      for (const key of [...keys].reverse()) {
        if (originals >= keep[channel]) break
        const m = await readJson(key)
        if (m && !m.extra?.openvfr?.rollbackOf) { keepSet.add(key); originals++ }
      }
    }
  }
  for (const key of keys) {
    if (!keepSet.has(key)) { toDelete.push(key); continue }
    const m = await readJson(key)
    if (!m) fail(`${key} is kept but could not be read: nothing deleted`)
    for (const a of [m.launchAsset, ...m.assets]) referenced.add(`assets/${a.hash}`)
  }
}

// Assets: mark and sweep with a grace period.
const now = Date.now()
let marks = {}
try {
  const m = await readJson('gc/unreferenced.json')
  if (m && typeof m === 'object' && !Array.isArray(m)) marks = m
  else if (m !== null) log('gc/unreferenced.json is not an object: grace periods start again')
} catch (e) {
  log(`${e.message}: grace periods start again`)
}
const nextMarks = {}
let sweptBytes = 0
for (const { key, size } of under('assets/')) {
  if (referenced.has(key)) continue
  const since = Date.parse(marks[key] ?? '') || now
  if (now - since >= graceMs) { toDelete.push(key); sweptBytes += size } else nextMarks[key] = new Date(since).toISOString()
}

const historyDeleted = toDelete.filter(k => k.startsWith('history/')).length
const assetsDeleted = toDelete.length - historyDeleted
const line = `${dry ? 'would delete' : 'deleted'} ${historyDeleted} history entries and ${assetsDeleted} assets (${mb(sweptBytes)}); ` +
  `${Object.keys(nextMarks).length} unreferenced assets in their grace period; bucket ${mb(totalBytes)} before`
if (!dry) {
  for (const key of toDelete) await bucket.delete(key)
  await bucket.put('gc/unreferenced.json', JSON.stringify(nextMarks, null, 2), { contentType: 'application/json', cacheControl: NO_CACHE })
  await bucket.put('gc/last-success.json', JSON.stringify({ at: new Date().toISOString(), deleted: toDelete.length, bucketBytes: totalBytes }),
    { contentType: 'application/json', cacheControl: NO_CACHE })
}
log(line)
if (args.summary) appendFileSync(args.summary, `- cleanup: ${line}\n`)
