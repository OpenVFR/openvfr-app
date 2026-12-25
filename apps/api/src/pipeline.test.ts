import { test } from 'node:test'
import assert from 'node:assert/strict'

// pipeline.ts imports the shared pool, which needs DATABASE_URL at import time; nothing here connects.
process.env['DATABASE_URL'] ??= 'postgres://test@127.0.0.1:1/test'
const { expectedTileFiles, isPipelineJob, jobAppliesTo, PIPELINE_JOBS } = await import('./pipeline.js')

test('AIP SUP refresh applies to every country the pipeline has a SUP source for', () => {
  for (const cc of ['se', 'de', 'dk', 'at']) assert.equal(jobAppliesTo('sup_airspace', cc), true, cc)
  assert.equal(jobAppliesTo('sup_airspace', 'no'), false)
})

test('jobs without a country list apply everywhere', () => {
  assert.equal(jobAppliesTo('obstacles', 'no'), true)
})

test('expected tile files: plain archive names without a next- twin', async () => {
  const files = expectedTileFiles('se', new Set())
  assert.ok(files.includes('se-hillshade.pmtiles'))
  assert.ok(files.includes('se-airspace.geojson'))
  assert.ok(!files.some(f => f.startsWith('next-')))
})

test('expected tile files: the next- twin the manifest lists, and the plain archive still listed beside it', async () => {
  const { setTileManifestFetch, loadTileManifest } = await import('@open-vfr/shared/tileManifest')
  const names = ['next-se-hillshade.pmtiles', 'se-hillshade.pmtiles', 'next-se-basemap.pmtiles', 'se-airspace.geojson']
  setTileManifestFetch((async () => Response.json({ generated_at: 'x', countries: {},
    files: Object.fromEntries(names.map(n => [n, { sha256: 'a'.repeat(64), bytes: 1 }])) })) as unknown as typeof fetch)
  await loadTileManifest('https://t')
  const files = expectedTileFiles('se', new Set(names))
  assert.ok(files.includes('next-se-hillshade.pmtiles'))
  assert.ok(files.includes('se-hillshade.pmtiles'))        // still published for the release before the switch
  assert.ok(files.includes('next-se-basemap.pmtiles'))
  assert.ok(!files.includes('se-basemap.pmtiles'))         // not listed: not expected
  assert.ok(files.includes('se-landuse.pmtiles'))          // no twin: plain
})

test('terrain is expected only where it is published, and may stand without hillshade', () => {
  assert.ok(!expectedTileFiles('se', new Set(['se-hillshade.pmtiles'])).includes('se-terrain.pmtiles'))
  const both = expectedTileFiles('se', new Set(['se-hillshade.pmtiles', 'se-terrain.pmtiles']))
  assert.ok(both.includes('se-hillshade.pmtiles') && both.includes('se-terrain.pmtiles'))
  const alone = expectedTileFiles('se', new Set(['se-terrain.pmtiles']))
  assert.ok(alone.includes('se-terrain.pmtiles') && !alone.includes('se-hillshade.pmtiles'))
  assert.equal(both.filter(f => f === 'se-mef.mef').length, 1)
})

test('summits are expected only where they are published, and come with the landmarks', () => {
  assert.ok(!expectedTileFiles('at', new Set()).includes('at-summits.pmtiles'))
  assert.ok(expectedTileFiles('at', new Set(['at-summits.pmtiles'])).includes('at-summits.pmtiles'))
})

test('the terrain jobs exist, for every country, and ask before they publish', () => {
  for (const id of ['terrain', 'mef', 'contours'] as const) {
    assert.ok(isPipelineJob(id) && jobAppliesTo(id, 'no'))
    assert.match(id, /^[a-z][a-z0-9_]{0,31}$/) // pipeline_jobs.job CHECK
    assert.ok(PIPELINE_JOBS[id].confirm.length > 40)
  }
})
