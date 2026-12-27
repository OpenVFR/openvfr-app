import { describe, expect, it, vi } from 'vitest'

vi.hoisted(() => { (globalThis as Record<string, unknown>).__DEV__ = false })
vi.mock('react-native', () => ({ Platform: { OS: 'android', select: (o: Record<string, unknown>) => o.android } }))

vi.mock('../environment', () => ({ ACTIVE_ENVIRONMENT: { id: 'production', apiBase: 'https://api.example', tileBase: 'https://tiles.example' }, STAGING: null }))

import { basemapStack, stackSlotId } from '@open-vfr/shared/basemapStack'
import { createProtomapsStyle } from '../config'

describe('map style, zoomed out', () => {
  it('the names of the Europe overview lie above every fill and line of the countries, and below their names', () => {
    const ids = createProtomapsStyle((f) => `https://tiles.example/${f}`).layers
    const names = ids.flatMap((l, i) => (l.id.startsWith('ov-') && l.type === 'symbol' ? [i] : []))
    expect(names.length).toBeGreaterThan(3)
    // a country's layer goes just below its slot
    const slotOf = (id: string) => ids.findIndex((l) => l.id === stackSlotId(id))
    const stack = basemapStack('se')
    const firstName = stack.findIndex((l) => l.type === 'symbol')
    for (const l of stack.slice(0, firstName)) expect(slotOf(l.id)).toBeLessThan(names[0]!)
    for (const l of stack.slice(firstName)) expect(slotOf(l.id)).toBeGreaterThan(names.at(-1)!)
    // and its ground stays below the countries
    for (const [i, l] of ids.entries()) if (l.id.startsWith('ov-') && l.type !== 'symbol') expect(i).toBeLessThan(slotOf(stack[0]!.id))
  })
})
