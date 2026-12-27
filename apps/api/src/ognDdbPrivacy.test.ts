import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseDdbCsv, parseDdbIdentities, plausibleOptOutList } from './ognDdbPrivacy'

const CSV = [
  '#DEVICE_TYPE,DEVICE_ID,AIRCRAFT_MODEL,REGISTRATION,CN,TRACKED,IDENTIFIED,AIRCRAFT_TYPE',
  "'F','DDA5BA','Duo Discus','SE-UXX','XX','N','Y','1'",
  "'O','abc123','LS-4','SE-UYY','YY','N','N','1'",
  "'F','DD1234','ASK 21','SE-UZZ','ZZ','Y','Y','1'",
].join('\n')

test('parses the opted-out device ids (tracked=N), upper-cased', () => {
  assert.deepEqual([...parseDdbCsv(CSV)].sort(), ['ABC123', 'DDA5BA'])
})

test('an error page served with 200 does not wipe the opt-out list', () => {
  const current = parseDdbCsv(CSV)
  const page = parseDdbCsv('<!DOCTYPE html><html><body>Maintenance, back soon</body></html>')
  assert.equal(page.size, 0)
  assert.equal(plausibleOptOutList(page, current), false)
  assert.equal(plausibleOptOutList(page, new Set()), false)      // not even as the first list
})

test('a list cut to under half the current one is refused; normal changes are taken', () => {
  const current = new Set(Array.from({ length: 1000 }, (_, i) => i.toString(16).padStart(6, '0')))
  assert.equal(plausibleOptOutList(new Set([...current].slice(0, 400)), current), false)
  assert.equal(plausibleOptOutList(new Set([...current].slice(0, 990)), current), true)
  assert.equal(plausibleOptOutList(new Set([...current, 'FFFFFF']), current), true)
  assert.equal(plausibleOptOutList(parseDdbCsv(CSV), new Set()), true)
})

test('identities: only tracked and identified devices are named; ICAO and FLARM ids are kept apart', () => {
  const { devices, withheld } = parseDdbIdentities([
    "'F','DD1234','ASK 21','SE-UZZ','ZZ','Y','Y','1'",
    "'I','4AB123','PA-25 Pawnee','SE-KTX','','Y','Y','2'",
    "'I','4AB999','Secret','SE-HID','','Y','N','1'",
    "'F','DDA5BA','Duo Discus','SE-UXX','XX','N','Y','1'",
    "'F','000009','Unknown','','','Y','Y','1'",
    "'F','AAAAAA','One','D-1111','','Y','Y','1'",
    "'O','AAAAAA','Two','D-2222','','Y','Y','1'",
  ].join('\n'))
  assert.deepEqual([...devices], [
    ['ogn-dd1234', { registration: 'SE-UZZ', model: 'ASK 21' }],
    ['4ab123', { registration: 'SE-KTX', model: 'PA-25 Pawnee' }],
  ])
  assert.deepEqual([...withheld], ['4ab999', 'ogn-dda5ba'])
})

test('both lists read a line the same way: spaces around fields and quotes, lower case', () => {
  const line = " 'F' , 'dda5ba' ,'Duo Discus','SE-UXX','XX', 'N' ,'Y','1'\r"
  assert.deepEqual([...parseDdbCsv(line)], ['DDA5BA'])
  assert.deepEqual([...parseDdbIdentities(line).withheld], ['ogn-dda5ba'])
})

test('a cache without identities: opt-outs at once, and retried until the identities are there', async (t) => {
  const file = join(mkdtempSync(join(tmpdir(), 'ddb-')), 'cache.json')
  writeFileSync(file, JSON.stringify({ savedAt: 'x', optedOut: ['DDA5BA'] }))
  process.env['DDB_CACHE_FILE'] = file
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  t.mock.method(console, 'error', () => {}); t.mock.method(console, 'warn', () => {}); t.mock.method(console, 'log', () => {})
  let ok = false
  const calls = t.mock.method(globalThis, 'fetch', async () => (ok ? new Response(CSV) : new Response('', { status: 429 })))
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)) }
  const copy: string = './ognDdbPrivacy.ts?cache-test'  // a second instance: the module reads its env once
  const fresh = await import(copy) as typeof import('./ognDdbPrivacy')
  fresh.startDdbPrivacyRefresh()
  await settle()
  assert.equal(calls.mock.callCount(), 1)
  assert.equal(fresh.isTrackingOptedOut('dda5ba'), true)
  assert.equal(fresh.ddbIdentity('ogn-dd1234'), 'withheld')
  ok = true
  t.mock.timers.tick(5 * 60 * 1000)          // not the daily timer: the first retry
  await settle()
  assert.equal(calls.mock.callCount(), 2)
  assert.deepEqual(fresh.ddbIdentity('ogn-dd1234'), { registration: 'SE-UZZ', model: 'ASK 21' })
})
