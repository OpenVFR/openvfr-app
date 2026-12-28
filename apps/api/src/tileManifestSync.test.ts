import { test } from 'node:test'
import assert from 'node:assert/strict'
import { countryTerrainFile } from '@open-vfr/shared/countryData'
import { getCachedTileManifest } from '@open-vfr/shared/tileManifest'
import { createTileManifestSync } from './tileManifestSync.js'

// One process per test file (node --test): the shared manifest state starts empty here, and the tests run in order.

const SHA = 'a'.repeat(64)
const manifest = (names: string[]) => ({ generated_at: 'x', countries: {}, files: Object.fromEntries(names.map(n => [n, { sha256: SHA, bytes: 1 }])) })

function host() {
  const st = { up: true, files: ['se-hillshade.pmtiles', 'se-terrain.pmtiles', 'se-basemap.pmtiles'], requests: [] as { url: string; ua: string | null }[] }
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    st.requests.push({ url: String(input), ua: new Headers(init?.headers).get('user-agent') })
    if (!st.up) throw new Error('down')
    return Response.json(manifest(st.files))
  }) as typeof fetch
  return { st, fetchImpl }
}

test('unreachable tile host at start: hillshade names, no long wait', async () => {
  const h = host()
  h.st.up = false
  const ready = createTileManifestSync({ baseUrl: 'https://tiles.test', waitMs: 50, fetchImpl: h.fetchImpl })
  await ready()
  assert.equal(getCachedTileManifest(), null)
  assert.equal(countryTerrainFile('se'), 'se-hillshade.pmtiles')
})

test('archive names follow the manifest once loaded; refreshed at most once per check interval', async () => {
  const h = host()
  let t = 0
  const ready = createTileManifestSync({ baseUrl: 'https://tiles.test', checkMs: 60_000, fetchImpl: h.fetchImpl, now: () => t })
  await ready()
  assert.equal(countryTerrainFile('se'), 'se-terrain.pmtiles')
  assert.equal(h.st.requests.length, 1)
  assert.equal(h.st.requests[0]!.url, 'https://tiles.test/manifest.json')
  assert.match(h.st.requests[0]!.ua ?? '', /open-vfr/)

  await ready()
  assert.equal(h.st.requests.length, 1)                                          // within the interval: no request

  // The host goes down: the last manifest stays in use.
  h.st.up = false
  t += 60_000
  await ready()
  await new Promise(r => setTimeout(r, 0))
  assert.equal(h.st.requests.length, 2)
  assert.equal(countryTerrainFile('se'), 'se-terrain.pmtiles')

  // Back up without the terrain archive: hillshade again after the next check.
  h.st.up = true
  h.st.files = ['se-hillshade.pmtiles']
  t += 60_000
  await ready()
  await new Promise(r => setTimeout(r, 0))
  assert.equal(countryTerrainFile('se'), 'se-hillshade.pmtiles')
})

test('no TILES_BASE_URL: nothing fetched, plain names', async () => {
  const h = host()
  const ready = createTileManifestSync({ baseUrl: '', fetchImpl: h.fetchImpl })
  await ready()
  assert.equal(h.st.requests.length, 0)
})
