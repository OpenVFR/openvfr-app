import { test } from 'node:test'
import assert from 'node:assert/strict'

// pipeline.ts imports the shared pool, which needs DATABASE_URL at import time; nothing here connects.
process.env['DATABASE_URL'] ??= 'postgres://test@127.0.0.1:1/test'
const { jobAppliesTo } = await import('./pipeline.js')

test('AIP SUP refresh applies to every country the pipeline has a SUP source for', () => {
  for (const cc of ['se', 'de', 'dk', 'at']) assert.equal(jobAppliesTo('sup_airspace', cc), true, cc)
  assert.equal(jobAppliesTo('sup_airspace', 'no'), false)
})

test('jobs without a country list apply everywhere', () => {
  assert.equal(jobAppliesTo('obstacles', 'no'), true)
})
