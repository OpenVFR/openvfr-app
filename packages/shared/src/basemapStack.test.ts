import { describe, it, expect } from 'vitest'
import { aboveLevelStack, basemapStack, basemapAboveSourceId, basemapSourceId, interleaveStacks, layersWithBaseId } from './basemapStack'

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
