// When the NOTAM endpoints may answer from the cache (index.ts notamNotReady): a configured server answers only
// after a successful poll, and stops again when the poller has failed for several rounds (a stale list is not
// served as current). Credentials are set before the module loads: notamConfig reads them once.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env['NMS_CLIENT_ID'] = 'test-id'
process.env['NMS_CLIENT_SECRET'] = 'test-secret'
process.env['NMS_CACHE_FILE'] = join(mkdtempSync(join(tmpdir(), 'notam-ready-')), 'cache.json')
const { _cacheTesting: c, getNotamsForIcao, parseNotamWindow, notamReadiness, NOTAM_STALE_MS } = await import('./notam.js')

test('configured: not loaded before the first poll, ok after it, stale when the poller stops succeeding', () => {
  c.reset()
  assert.equal(notamReadiness(), 'not-loaded')
  const t = Date.parse('2026-12-21T10:00:00Z')
  c.setLastPoll(new Date(t).toISOString())
  assert.equal(notamReadiness(t + 60_000), 'ok')
  assert.equal(notamReadiness(t + NOTAM_STALE_MS - 1), 'ok')
  assert.equal(notamReadiness(t + NOTAM_STALE_MS + 1), 'stale')
})

test('an aerodrome list for a window holds a NOTAM that starts inside it, not one after it', () => {
  c.reset()
  const now = Date.now(), H = 3_600_000
  const iso = (ms: number) => new Date(ms).toISOString()
  const at = (id: string, startH: number) => c.seed('ESMS', id, { id, number: id, type: 'N', icaoLocation: 'ESMS', text: 'AD CLSD', effectiveStart: iso(now + startH * H), effectiveEnd: iso(now + 48 * H) })
  at('now', -1); at('in2h', 2); at('in5h', 5)
  const ids = (r: { notams: { nmsId: string }[] }) => r.notams.map(n => n.nmsId)
  assert.deepEqual(ids(getNotamsForIcao('ESMS')), ['now'])
  assert.deepEqual(ids(getNotamsForIcao('ESMS', (parseNotamWindow(iso(now), iso(now + 3 * H)) as { at: { ms: number; windowMs?: number } }).at)), ['now', 'in2h'])
})

test('the window parameters: both or none, in order, at most 72 h', () => {
  assert.equal(parseNotamWindow(undefined, undefined), null)
  const bad = [['2026-12-24T10:00:00Z', undefined], ['x', 'y'], ['2026-12-24T10:00:00Z', '2026-12-24T09:00:00Z'], ['2026-12-24T10:00:00Z', '2026-12-28T10:00:00Z']] as const
  for (const [a, b] of bad) assert.ok('error' in parseNotamWindow(a, b)!)
})
