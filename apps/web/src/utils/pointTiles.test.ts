import { describe, it, expect, vi, beforeAll } from 'vitest'
import { configureCountryData } from '@open-vfr/shared/countryData'
import { loadTileManifest } from '@open-vfr/shared/tileManifest'
import { baseLayerId, idsWithClones, syncPointTiles, withTileClones } from './pointTiles'

const sha = (c: string) => c.repeat(64)

/** Minimal map: a style with sources and ordered layers, and the calls syncPointTiles makes. */
function fakeMap() {
  const sources: Record<string, unknown> = { 'openaip-obstacles': { type: 'geojson' }, 'osm-landmarks': { type: 'geojson' } }
  const layers: { id: string; source?: string; layout?: Record<string, unknown> }[] = [
    { id: 'landmarks-icon', source: 'osm-landmarks', layout: { visibility: 'visible' } },
    { id: 'obstacles-circle', source: 'openaip-obstacles' },
    { id: 'obstacles-label', source: 'openaip-obstacles' },
  ]
  return {
    layers,
    getStyle: () => ({ sources: { ...sources }, layers: layers.map(l => ({ ...l })) }),
    getSource: (id: string) => sources[id],
    addSource: (id: string, s: unknown) => { sources[id] = s },
    removeSource: (id: string) => { delete sources[id] },
    getLayer: (id: string) => layers.find(l => l.id === id),
    addLayer: (l: { id: string }, before?: string) => {
      const at = before ? layers.findIndex(x => x.id === before) : layers.length
      layers.splice(at < 0 ? layers.length : at, 0, l as never)
    },
    removeLayer: (id: string) => { layers.splice(layers.findIndex(l => l.id === id), 1) },
  }
}

beforeAll(async () => {
  configureCountryData({ resolveUrl: (f) => `https://tiles.test/${f}` })
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
    generated_at: 'x', countries: {},
    files: { 'de-obstacles.pmtiles': { sha256: sha('a'), bytes: 1 }, 'de-landmarks.pmtiles': { sha256: sha('b'), bytes: 1 } },
  }))))
  await loadTileManifest('https://tiles.test')
})

describe('pointTiles', () => {
  it('clones the dataset layers per country just below the originals, only for published files', () => {
    const m = fakeMap()
    syncPointTiles(m as never, ['de', 'se'], ['se'])
    expect(m.layers.map(l => l.id)).toEqual([
      'landmarks-icon@de', 'landmarks-icon', 'obstacles-circle@de', 'obstacles-circle', 'obstacles-label@de', 'obstacles-label',
    ])
    const clone = m.layers[0] as { source?: string; ['source-layer']?: string; layout?: Record<string, unknown> }
    expect(clone.source).toBe('landmarks-tiles@de')
    expect(clone['source-layer']).toBe('landmarks')
    expect(clone.layout?.visibility).toBe('visible')
    expect(m.getSource('obstacles-tiles@de')).toMatchObject({ type: 'vector', url: 'pmtiles://https://tiles.test/de-obstacles.pmtiles' })
    // no aeroways tiles published, se in the safety set: nothing for those
    expect(m.getSource('aeroways-tiles@de')).toBeUndefined()
    expect(m.getSource('obstacles-tiles@se')).toBeUndefined()
  })

  it('query lists and setters include the clones; a country joining the safety set loses them', () => {
    const m = fakeMap()
    syncPointTiles(m as never, ['de'], [])
    expect(withTileClones(m as never, ['obstacles-circle', 'aerodromes-icon'])).toEqual(['obstacles-circle', 'aerodromes-icon', 'obstacles-circle@de'])
    expect(idsWithClones(m as never, 'obstacles-label')).toEqual(['obstacles-label', 'obstacles-label@de'])
    expect(baseLayerId('obstacles-circle@de')).toBe('obstacles-circle')
    syncPointTiles(m as never, ['de'], ['de'])
    expect(m.layers.map(l => l.id)).toEqual(['landmarks-icon', 'obstacles-circle', 'obstacles-label'])
    expect(m.getSource('obstacles-tiles@de')).toBeUndefined()
    expect(withTileClones(m as never, ['obstacles-circle'])).toEqual(['obstacles-circle'])
    // another map instance (a remount) has none of the first one's clones
    syncPointTiles(m as never, ['de'], [])
    expect(withTileClones(fakeMap() as never, ['obstacles-circle'])).toEqual(['obstacles-circle'])
  })
})
