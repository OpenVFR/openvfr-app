#!/usr/bin/env node
// The run summary of a publish: one table row per platform and channel that went live (publish.mjs --go-live writes
// <out>/live-<platform>-<channel>.json). Used by publish-update.yml after the Publish step.
//   node scripts/updates/summary.mjs --out <dir> [--summary <file>] [--base <update host origin>]
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'

const { values: a } = parseArgs({ options: { out: { type: 'string' }, summary: { type: 'string' }, base: { type: 'string' } } })
if (!a.out || !existsSync(a.out)) process.exit(0)
const rows = readdirSync(a.out).filter((f) => /^live-.+\.json$/.test(f)).sort()
  .map((f) => JSON.parse(readFileSync(path.join(a.out, f), 'utf8')))
if (rows.length === 0) process.exit(0)

const short = (s, n = 10) => (s ? String(s).slice(0, n) : '?')
const lines = [
  '| Platform | Channel | What | Version | Update id | Runtime | Commit | Restart |',
  '|---|---|---|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.platform} | ${r.channel} | ${r.action ?? 'publish'} | ${r.version ?? '-'} | ${r.served?.id ? `\`${short(r.served.id, 8)}\`` : r.served?.kind ?? '-'} | \`${short(r.runtime)}\` | ${r.commit ? `\`${short(r.commit)}\`` : '-'} | ${r.urgent ? 'urgent (next safe moment)' : 'next cold start'} |`),
  '',
  'Installed apps check at every cold start and after an hour or more in the background; a downloaded update is used from the next cold start (urgent: restarted into at the next safe moment, never in flight).',
]
const md = `\n#### Live now\n\n${lines.join('\n')}\n`
if (a.summary) appendFileSync(a.summary, md)
else console.log(md)
