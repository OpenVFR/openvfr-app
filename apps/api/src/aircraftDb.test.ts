import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AircraftIndex, csvFields, modelName, newestDatabaseKey, nextAttemptMs, reduceCsv } from './aircraftDb'
import { mergeIdentity } from './aircraftIdentity'

const CSV = [
  "'icao24','built','manufacturerName','model','owner','registration','typecode'",
  "'4b1234',,'Airbus','A320 214','Someone','HB-ABC','A320'",
  "'000001',,'','','Private','-UNKNOWN-',''",
  "'000002',,'','','','TC-',''",
  "'3C6444',,'Boeing Company','BOEING 737-8','It''s, Ltd','d-aibd','B738'",
  "'broken line",
  "'000000',,'x','unknow','','',''",
].join('\n')

async function* chunks(text: string, size: number) {
  const b = Buffer.from(text)
  for (let i = 0; i < b.length; i += size) yield b.subarray(i, i + size)
}

test('csvFields: quotes, commas and doubled quotes inside a field, empty fields', () => {
  assert.deepEqual(csvFields("'a','b,c',,'it''s',0,", "'"), ['a', 'b,c', '', "it's", '0', ''])
})

test('reduceCsv + index: any chunk size, unsorted input; owner never kept', async () => {
  for (const size of [1, 7, 10_000]) {
    const text = await reduceCsv(chunks(CSV, size), 'https://example.org/x.csv')
    const index = new AircraftIndex(text)
    assert.ok(text.toString().startsWith('#https://example.org/x.csv\n'))
    assert.equal(index.size, 2)
    assert.deepEqual(index.get('4B1234'), { registration: 'HB-ABC', typeCode: 'A320', model: 'Airbus A320 214' })
    assert.deepEqual(index.get('3c6444'), { registration: 'D-AIBD', typeCode: 'B738', model: 'BOEING 737-8' })
    for (const unknown of ['000001', '4b1235', 'ffffff', 'ogn-4b1234', '']) assert.equal(index.get(unknown), null)
    assert.doesNotMatch(text.toString(), /Someone|Ltd|Private/)
  }
})

test('an error page is not taken for the database', async () => {
  await assert.rejects(reduceCsv(chunks('<html>\n<body>Not found</body>\n', 100)), /not the aircraft database/)
})

test('nextAttemptMs: weekly when fine, 1 h doubling up to a week after failures, a refused file not before the weekly check', () => {
  const h = 60 * 60 * 1000, week = 7 * 24 * h
  assert.deepEqual([0, 1, 2, 3, 8, 9, 50].map(n => nextAttemptMs(n)), [week, h, 2 * h, 4 * h, 128 * h, week, week])
  assert.equal(nextAttemptMs(1, true), week)
})

test('modelName and newestDatabaseKey', () => {
  assert.equal(modelName('Cessna', '172S'), 'Cessna 172S')
  assert.equal(modelName('Cessna', ''), '')
  const k = (d: string) => `<Key>metadata/aircraft-database-complete-${d}.csv</Key>`
  assert.equal(newestDatabaseKey(k('2025-08') + k('2024-10') + '<Key>metadata/aircraftDatabase.csv</Key>'), 'metadata/aircraft-database-complete-2025-08.csv')
  assert.equal(newestDatabaseKey('<Error/>'), null)
})

test('mergeIdentity: withheld beats both sources, database first, unknown fields left out', () => {
  const db = { registration: 'SE-ABC', typeCode: 'P28A', model: null }
  assert.deepEqual(mergeIdentity(db, 'withheld'), {})
  assert.deepEqual(mergeIdentity(db, { registration: 'SE-XXX', model: 'Piper' }), { registration: 'SE-ABC', typeCode: 'P28A', model: 'Piper' })
  assert.deepEqual(mergeIdentity(null, { registration: null, model: 'ASK 21' }), { model: 'ASK 21' })
  assert.deepEqual(mergeIdentity(null, null), {})
})
