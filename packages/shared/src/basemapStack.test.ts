import { describe, it, expect } from 'vitest'
import { aboveLevelStack, basemapStack, basemapAboveSourceId, basemapSourceId, basemapSlotLayers, interleaveStacks, layersWithBaseId, stackBaseId, stackSlotId } from './basemapStack'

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
    expect(slots).toHaveLength(basemapStack('xx', { landuse: true, pylons: true }).length)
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
