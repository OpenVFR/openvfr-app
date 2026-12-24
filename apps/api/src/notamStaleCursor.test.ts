// NMS refuses a delta that reaches more than 24 h back (HTTP 400). Staging sat on a seven-week-old cursor and asked for
// the same refused delta every 3 min 20 s, for ever.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env['NMS_CLIENT_ID'] = 'test-id'
process.env['NMS_CLIENT_SECRET'] = 'test-secret'
process.env['NMS_CACHE_FILE'] = join(mkdtempSync(join(tmpdir(), 'notam-cursor-')), 'cache.json')
const { _cacheTesting: c, getNotamsForIcao, notamReadiness } = await import('./notam.js')

const H = 3600_000
const iso = (ms: number) => new Date(Date.now() + ms).toISOString()
const feature = (id: string, icaoLocation = 'ESSB') => ({
  properties: { coreNOTAMData: { notam: { id, icaoLocation, number: id, text: `TEXT ${id}`, effectiveStart: iso(-H), effectiveEnd: iso(5 * H) } } },
  geometry: null,
})
let asked: URL[] = []
let reply: unknown[] = []
let fail: (() => Response) | null = null

beforeEach(() => {
  c.reset(); c.setFullLoad(0, 0); asked = []; reply = []; fail = null
  globalThis.fetch = (async (input: string | URL) => {
    const url = new URL(String(input))
    if (!url.pathname.endsWith('/v1/notams')) return Response.json({ access_token: 't', expires_in: 1799 })
    asked.push(url)
    if (fail) return fail()
    const since = url.searchParams.get('lastUpdatedDate')
    if (since && Date.now() - Date.parse(since) > 24 * H) return new Response('', { status: 400 })
    return Response.json({ data: { geojson: reply } })
  }) as typeof fetch
})
const ids = () => JSON.stringify(getNotamsForIcao('ESSB'))

test('a recent cursor asks for the changes only and keeps the rest', async () => {
  reply = [feature('A1')]; await c.poll()
  c.setLastPoll(iso(-22 * H)); reply = [feature('A2')]; await c.poll()
  assert.ok(asked[1]!.searchParams.get('lastUpdatedDate'))
  assert.match(ids(), /TEXT A1/); assert.match(ids(), /TEXT A2/)
})

test('a cursor older than NMS accepts loads everything, and what was cancelled meanwhile is gone', async () => {
  reply = [feature('A1')]; await c.poll()
  c.setLastPoll(iso(-49 * 24 * H)); reply = [feature('A2')]; await c.poll()
  assert.equal(asked[1]!.searchParams.get('lastUpdatedDate'), null)
  assert.doesNotMatch(ids(), /TEXT A1/); assert.match(ids(), /TEXT A2/)
  assert.equal(notamReadiness(), 'ok')
})

test('an empty full load is a fault: the old list stays, marked stale', async () => {
  reply = [feature('A1')]; await c.poll()
  c.setLastPoll(iso(-30 * H)); reply = []; await c.poll()
  assert.match(ids(), /TEXT A1/)
  assert.equal(notamReadiness(), 'stale')
})

test('a full load that failed is not asked for again at once, also after a restart; the wait grows', async () => {
  c.setLastPoll(iso(-30 * H)); reply = []
  await c.poll(); await c.poll()
  assert.equal(asked.length, 1)
  c.rereadFullLoad(); await c.poll()                         // restart: state comes from disk
  assert.equal(asked.length, 1)
  c.setFullLoad(1, Date.now() - 11 * 60_000); await c.poll()
  assert.equal(asked.length, 2)
  c.setFullLoad(2, Date.now() - 11 * 60_000); await c.poll()  // second failure: an hour
  assert.equal(asked.length, 2)
  c.setFullLoad(9, Date.now() - 25 * H); reply = [feature('A3')]; await c.poll()
  assert.equal(notamReadiness(), 'ok')
})

test('a full load that never got an answer is tried again after 10 minutes, without a growing wait; a refusal (429) does count', async () => {
  c.setLastPoll(iso(-30 * H))
  for (const f of [() => new Response('', { status: 503 }), () => { throw new TypeError('fetch failed') }, () => new Response('', { status: 502 })]) {
    fail = f
    const before = asked.length
    await c.poll(); await c.poll()
    assert.equal(asked.length, before + 1)                    // not at once
    assert.equal(c.fullLoad().attempts, 0)
    c.rereadFullLoad(); await c.poll()                       // nor after a restart
    assert.equal(asked.length, before + 1)
    c.ageFullLoad(11 * 60_000)
  }
  fail = () => new Response('', { status: 429 })
  await c.poll()
  assert.equal(c.fullLoad().attempts, 1)
  fail = null; reply = [feature('A4')]
  c.ageFullLoad(11 * 60_000); await c.poll()
  assert.equal(notamReadiness(), 'ok')
  assert.equal(c.fullLoad().attempts, 0)
})

test('an error page with status 200 is no answer: the cursor stays and nothing is lost', async () => {
  reply = [feature('A1')]; await c.poll()
  const cursor = iso(-H); c.setLastPoll(cursor)
  for (const body of ['', '<html>maintenance</html>']) {
    fail = () => new Response(body); await c.poll()
    assert.equal(c.lastPoll(), cursor)
  }
  assert.match(ids(), /TEXT A1/)
})
