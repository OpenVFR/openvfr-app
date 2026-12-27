import { test } from 'node:test'
import assert from 'node:assert/strict'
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
