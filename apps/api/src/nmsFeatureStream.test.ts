import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { readNmsFeatures } from './nmsFeatureStream.js'

const features = [
  { a: 1, text: 'BRACES } ] { [ AND "QUOTES" \\ å 🛩', nested: { list: [{ x: [1, 2] }] } },
  { a: 2, geojson: [{ no: true }] }, { a: 3, geometry: null },
]
const read = async (buf: Buffer) => { const out: unknown[] = []; const n = await readNmsFeatures(buf, (f) => out.push(f)); assert.equal(n, out.length); return out }

const bare = JSON.stringify(features)
const wrapped = JSON.stringify({ status: 'Success', errors: [{ not: 'a feature' }], data: { geojson: features } }, null, 1)

test('both shapes, plain and gzip', async () => {
  for (const text of [bare, wrapped]) for (const buf of [Buffer.from(text), gzipSync(text)]) {
    assert.deepEqual(await read(buf), features)
  }
})
test('features cut anywhere by the piece size', async () => {
  const many = Array.from({ length: 3000 }, (_, i) => ({ i, text: 'å"\\}]'.repeat(i % 40), n: { a: [i] } }))
  for (const pad of [0, 1, 2, 3, 5]) for (const buf of [Buffer.from(' '.repeat(pad) + JSON.stringify(many)), gzipSync(' '.repeat(pad) + JSON.stringify(many))]) assert.deepEqual(await read(buf), many)
})
test('no features', async () => {
  assert.deepEqual(await read(Buffer.from('[]')), [])
  assert.deepEqual(await read(Buffer.from('{"status":"Success","data":{"geojson":[]}}')), [])
})
test('an answer without a feature list is an error, not an empty list', async () => {
  for (const t of ['', '<html><body>Service unavailable</body></html>', '{"status":"Failure","errors":[{"code":"500"}]}', '{"status":"Success","data":{}}']) {
    await assert.rejects(read(Buffer.from(t)), /no list of NOTAMs/, t)
    await assert.rejects(read(gzipSync(t)), /no list of NOTAMs/, t)
  }
})
test('an answer that breaks off is an error', async () => {
  await assert.rejects(read(Buffer.from(bare.slice(0, -20))))
  await assert.rejects(read(Buffer.from(bare.slice(0, -1))))
  await assert.rejects(read(gzipSync(bare).subarray(0, 60)))
})
