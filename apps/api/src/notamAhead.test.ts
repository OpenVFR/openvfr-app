// A NOTAM that starts later must reach a pilot who checks before the flight; clients that do not ask for it keep the old answer.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env['NMS_CACHE_FILE'] = join(mkdtempSync(join(tmpdir(), 'notam-ahead-')), 'cache.json')
const { _cacheTesting: c, getNotamsForIcao, getRegionalNotams, notamAheadAt, NOTAM_MAX_AHEAD_H } = await import('./notam.js')

const iso = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString()
const rec = (id: string, icao: string, from: number, to: number, extra = {}) => ({ id, number: id, icaoLocation: icao, text: `${id} AD CLSD`, effectiveStart: iso(from), effectiveEnd: iso(to), ...extra })

test('?ahead= adds NOTAMs that start within that time, and never ended ones', () => {
  c.reset()
  c.seed('ESSB', 'now', rec('now', 'ESSB', -1, 5))
  c.seed('ESSB', 'soon', rec('soon', 'ESSB', 0.5, 5))
  c.seed('ESSB', 'late', rec('late', 'ESSB', 60, 70))
  c.seed('ESSB', 'ended', rec('ended', 'ESSB', -5, -1))
  const ids = (ahead?: string) => getNotamsForIcao('ESSB', notamAheadAt(ahead)).notams.map((n) => n.nmsId).sort()
  assert.deepEqual(ids(), ['now'])
  assert.deepEqual(ids('48'), ['now', 'soon'])
  for (const bad of ['', 'x', '-3', '0', 'NaN']) assert.deepEqual(ids(bad), ['now'])
})

test('the same for the regional list', () => {
  c.reset()
  c.seed('ESAA', 'area', rec('area', 'ESAA', 2, 5, { affectedFir: 'ESAA' }))
  assert.equal(getRegionalNotams(['se']).notams.length, 0)
  assert.equal(getRegionalNotams(['se'], notamAheadAt('48')).notams.length, 1)
})

test('the look-ahead is capped', () => {
  assert.equal(notamAheadAt('9999', 0)!.aheadMs, NOTAM_MAX_AHEAD_H * 3_600_000)
})

test('a NOTAM with an estimated end stays until cancelled, for clients that ask ahead', () => {
  c.reset()
  c.seed('ESSB', 'est', rec('est', 'ESSB', -50, -1, { estimated: 'true' }))
  c.seed('ESSB', 'old', rec('old', 'ESSB', -500, -200, { estimated: 'true' }))
  c.seed('ESSB', 'gone', rec('gone', 'ESSB', -50, -1, { estimated: 'true', cancelationDate: iso(-0.5) }))
  assert.deepEqual(getNotamsForIcao('ESSB').notams.map((n) => n.nmsId), [])
  assert.deepEqual(getNotamsForIcao('ESSB', notamAheadAt('48')).notams.map((n) => n.nmsId), ['est'])
})
