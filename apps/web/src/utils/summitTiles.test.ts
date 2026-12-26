import { afterEach, describe, expect, it, vi } from 'vitest'
vi.mock('@open-vfr/shared/tileManifest', async (orig) => ({ ...await orig<object>(), getCachedTileManifest: () => ({ files: { 'at-summits.pmtiles': {}, 'de-summits.pmtiles': {} } }) }))
vi.mock('@open-vfr/shared/countryData', async (orig) => ({ ...await orig<object>(), countryFileUrl: (f: string) => `https://t/${f}` }))
import { syncSummits } from './summitTiles'

function fakeMap(failOnce: string) {
  const sources = new Set<string>(), layers = ['airspace-fill']
  let fail = true
  return {
    sources, layers,
    getSource: (id: string) => (sources.has(id) ? {} : undefined), addSource: (id: string) => { sources.add(id) }, removeSource: (id: string) => { sources.delete(id) },
    getLayer: (id: string) => (layers.includes(id) ? {} : undefined), getLayersOrder: () => [...layers],
    addLayer: (l: { id: string }) => { if (fail && l.id.startsWith(failOnce)) { fail = false; throw new Error('style') } layers.splice(-1, 0, l.id) },
    removeLayer: (id: string) => { layers.splice(layers.indexOf(id), 1) },
  }
}
afterEach(() => vi.restoreAllMocks())

describe('syncSummits', () => {
  it('a country whose layers fail is taken back whole, does not stop the others, and is added by the next sync', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const m = fakeMap('summits-label@at'), sync = () => syncSummits(m as never, ['at', 'de'], { distance: 'nm' } as never, true)
    sync()
    expect([...m.sources]).toEqual(['summits-tiles@de'])
    expect(m.layers.some((l) => l.endsWith('@at'))).toBe(false)
    sync()
    expect([...m.sources].sort()).toEqual(['summits-tiles@at', 'summits-tiles@de'])
    expect(m.layers.filter((l) => l.endsWith('@at'))).toHaveLength(m.layers.filter((l) => l.endsWith('@de')).length)
  })
})
