import { describe, it, expect } from 'vitest'
import { BASEMAP_TOGGLE_LAYERS, aboveLevelStack, basemapStack, basemapAboveSourceId, basemapSourceId, basemapSlotLayers, terrainSlotLayers, RELIEF_LAYERS, interleaveStacks, layersWithBaseId, stackBaseId, stackSlotId } from './basemapStack'

describe('aboveLevelStack', () => {
  const stack = basemapStack('dk', { landuse: false, pylons: true })
  const hi = aboveLevelStack(stack, 'dk', 11)

  it('has the same length as the stack (layer k stays layer k for interleaving)', () => {
    expect(hi).toHaveLength(stack.length)
  })
  it('reads the remote source from the level on, ids suffixed +hi', () => {
    const water = hi.find((l) => l?.id === 'water@dk+hi')!
    expect(water.source).toBe(basemapAboveSourceId('dk'))
    expect(water.minzoom).toBe(11)
    // a layer that starts later keeps its own minzoom
    const pylons = hi.find((l) => l?.id === 'power-pylons@dk+hi')!
    expect(pylons.minzoom).toBe(11.5)
  })
  it('leaves out layers that end below the level', () => {
    for (let k = 0; k < stack.length; k++) {
      const l = stack[k]!
      if (l.maxzoom != null && l.maxzoom <= 11) expect(hi[k]).toBeNull()
    }
  })
  it('interleaves right after the stored layer and is found by its base id', () => {
    const all = interleaveStacks([stack, hi])
    const i = all.findIndex((l) => l.id === 'water@dk')
    expect(all[i + 1]!.id).toBe('water@dk+hi')
    expect(layersWithBaseId(all, 'water')).toEqual(['water@dk', 'water@dk+hi'])
    expect(all.filter((l) => l.source === basemapSourceId('dk'))).toHaveLength(stack.length)
  })
})

describe('slots (stacks mounted at runtime)', () => {
  it('one hidden placeholder per stack position, landuse included, ids unique', () => {
    const slots = basemapSlotLayers()
    expect(slots).toHaveLength(basemapStack('xx', { landuse: true, pylons: true }).length + RELIEF_LAYERS.length)
    expect(new Set(slots.map((s) => s.id)).size).toBe(slots.length)
    expect(slots.every((s) => s.type === 'background' && s.layout?.visibility === 'none')).toBe(true)
    expect(slots.some((s) => s.id === 'slot:landuse-fill')).toBe(true)
  })
  it('every country layer (and its +hi copy) has its slot, in the same order as interleaving', () => {
    const slotIndex = new Map(basemapSlotLayers().map((s, i) => [s.id, i]))
    const stack = basemapStack('dk', { landuse: false, pylons: true })
    const idx = stack.map((l) => slotIndex.get(stackSlotId(l.id)))
    expect(idx.every((i) => i != null)).toBe(true)
    expect([...idx].sort((a, b) => a! - b!)).toEqual(idx)
    expect(stackSlotId('water@dk+hi')).toBe('slot:water')
    expect(stackBaseId('village-circle-village@at')).toBe('village-circle-village')
  })
})

describe('terrainSlotLayers', () => {
  it('relief lies above the fills and below buildings, roads and bridges; contours above the basemap', () => {
    const ids = basemapSlotLayers().map((l) => l.id), at = (id: string) => ids.indexOf(`slot:${id}`)
    expect(ids.slice(at('hillshade'), at('buildings') + 1)).toEqual(['slot:hillshade', 'slot:terrain-color', 'slot:hillshade-water-cover', 'slot:buildings'])
    expect(at('hillshade')).toBeGreaterThan(Math.max(at('landuse-fill'), at('water'), at('landcover')))
    expect(at('hillshade-water-cover')).toBeLessThan(Math.min(at('roads_highway'), at('roads_bridges_highway'), at('rail-dash')))
    expect(terrainSlotLayers({ relief: false }).map((l) => l.id)).toEqual(['slot:contour'])
    expect(terrainSlotLayers({ relief: true }).map((l) => l.id)).toEqual(['slot:hillshade', 'slot:terrain-color', 'slot:hillshade-water-cover', 'slot:contour'])
  })
})

describe('aerial cableways', () => {
  it('line, dots and a regular-font label, after the power lines and race circuits (below every theme label)', () => {
    const stack = basemapStack('at', { landuse: false, pylons: true })
    const ids = stack.map((l) => l.id)
    const i = ids.indexOf('aerialway-line@at')
    expect(i).toBe(ids.indexOf('raceway-centre@at') + 1)
    expect(ids.indexOf('raceway-casing@at')).toBe(ids.indexOf('power-pylons@at') + 1)
    expect(ids.slice(i, i + 3)).toEqual(['aerialway-line@at', 'aerialway-dots@at', 'aerialway-label@at'])
    const label = stack.find((l) => l.id === 'aerialway-label@at')!
    expect(label['source-layer']).toBe('aerialway')
    expect(String(label.layout?.['text-font'])).toMatch(/Regular/)
  })
  it('the layer switches name real stack layers (web and native hide the same ones)', () => {
    const bases = new Set(basemapStack('at', { landuse: false, pylons: true }).map((l) => stackBaseId(l.id)))
    for (const ids of Object.values(BASEMAP_TOGGLE_LAYERS)) for (const id of ids) expect(bases.has(id)).toBe(true)
  })
})

describe('golf courses', () => {
  const stack = basemapStack('dk', { landuse: false, pylons: true })
  it('own fill colour in landuse_park, an outline right after it and a label from the pois', () => {
    const ids = stack.map((l) => l.id)
    const park = stack.find((l) => l.id === 'landuse_park@dk')!
    expect(JSON.stringify(park.paint?.['fill-color'])).toContain('golf_course')
    expect(ids.indexOf('golf-outline@dk')).toBe(ids.indexOf('landuse_park@dk') + 1)
    const label = stack.find((l) => l.id === 'golf-label@dk')!
    expect(label['source-layer']).toBe('pois')
    expect(label.minzoom).toBe(11)
  })
})

describe('race circuits', () => {
  it('two line layers from the raceway source-layer, no label (an airfield on a circuit keeps its symbol free)', () => {
    const stack = basemapStack('se', { landuse: false, pylons: true })
    const rw = stack.filter((l) => l['source-layer'] === 'raceway')
    expect(rw.map((l) => l.id)).toEqual(['raceway-casing@se', 'raceway-centre@se'])
    expect(rw.every((l) => l.type === 'line')).toBe(true)
  })
})

describe('quarries', () => {
  it('fill and outline right after the golf outline', () => {
    const ids = basemapStack('dk', { landuse: false, pylons: true }).map((l) => l.id)
    const g = ids.indexOf('golf-outline@dk')
    expect(ids.slice(g + 1, g + 3)).toEqual(['quarry-fill@dk', 'quarry-outline@dk'])
  })
})
