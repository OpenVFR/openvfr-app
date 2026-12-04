import { describe, it, expect } from 'vitest'
import { addCountryToMap, basemapStack, interleaveStacks, layersWithBaseId } from './basemapStack'

type L = { id: string; source?: string; layout?: Record<string, unknown> }

function fakeMap(layers: L[], sources: Record<string, unknown>) {
  return {
    layers, sources,
    getStyle: () => ({ layers, sources }),
    getSource: (id: string) => sources[id],
    addSource: (id: string, src: unknown) => { sources[id] = src },
    addLayer: (layer: L, beforeId?: string) => {
      const at = beforeId ? layers.findIndex((l) => l.id === beforeId) : layers.length
      layers.splice(at < 0 ? layers.length : at, 0, layer)
    },
    getLayoutProperty: (id: string, prop: string) => layers.find((l) => l.id === id)?.layout?.[prop],
  }
}

describe('basemap stacks', () => {
  it('every country stack has the same layers in the same order (interleavable)', () => {
    const se = basemapStack('se').map((l) => l.id.replace('@se', ''))
    const dk = basemapStack('dk').map((l) => l.id.replace('@dk', ''))
    expect(dk).toEqual(se)
    expect(se).toContain('builtup-fill')
    expect(se.indexOf('builtup-fill')).toBeLessThan(se.indexOf('landuse_park'))
    expect(se.indexOf('landuse_hospital')).toBeLessThan(se.indexOf('builtup-fill'))
    expect(se).not.toContain('roads_rail')
  })

  it('interleaves layer by layer', () => {
    const ids = interleaveStacks([basemapStack('se'), basemapStack('dk')]).map((l) => l.id)
    expect(ids.slice(0, 2)).toEqual([`${ids[0]!.split('@')[0]}@se`, `${ids[0]!.split('@')[0]}@dk`])
  })

  it('finds per-country copies by base id', () => {
    expect(layersWithBaseId([{ id: 'landuse-fill@se' }, { id: 'landuse-fill-x' }, { id: 'landuse-fill' }], 'landuse-fill'))
      .toEqual(['landuse-fill@se', 'landuse-fill'])
  })
})

describe('addCountryToMap', () => {
  it('adds sources and every layer right after the reference country\'s, with its visibility', () => {
    const layers: L[] = [
      { id: 'ov-background' },
      { id: 'water@se', source: 'protomaps@se' },
      { id: 'runways-line', source: 'ofm-runways' },
      { id: 'hillshade@se', source: 'osm-hillshade@se', layout: { visibility: 'visible' } },
      { id: 'airspace', source: 'ofm' },
    ]
    const map = fakeMap(layers, { 'protomaps@se': {}, 'osm-hillshade@se': {} })
    expect(addCountryToMap(map as never, 'dk', (id) => ({ url: id }))).toBe(true)
    expect(layers.map((l) => l.id)).toEqual(['ov-background', 'water@se', 'water@dk', 'runways-line', 'hillshade@se', 'hillshade@dk', 'airspace'])
    expect(layers.find((l) => l.id === 'hillshade@dk')).toMatchObject({ source: 'osm-hillshade@dk', layout: { visibility: 'visible' } })
    expect(Object.keys(map.sources)).toEqual(expect.arrayContaining(['protomaps@dk', 'osm-landuse@dk', 'osm-hillshade@dk', 'osm-contours@dk']))
    // a second call is a no-op
    expect(addCountryToMap(map as never, 'dk', (id) => ({ url: id }))).toBe(false)
  })
})
