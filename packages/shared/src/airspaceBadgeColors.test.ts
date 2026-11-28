import { describe, expect, it } from 'vitest'
import { AIRSPACE_COLORS, airspaceBadgeColors } from './airspaceColors'

describe('airspaceBadgeColors', () => {
  it('drops the alpha so the chip is opaque', () => {
    expect(airspaceBadgeColors('rgba(30, 90, 200, 0.70)').bg).toBe('rgb(30, 90, 200)')
  })
  it('white text on the dark TMA/CTA blue', () => {
    expect(airspaceBadgeColors(AIRSPACE_COLORS.cTmaBorder).fg).toBe('#ffffff')
  })
  it('dark text on the light model-flying yellow', () => {
    expect(airspaceBadgeColors(AIRSPACE_COLORS.modelBorder).fg).toBe('#111111')
  })
  it('passes non-rgb strings through', () => {
    expect(airspaceBadgeColors('#e64980')).toEqual({ bg: '#e64980', fg: '#ffffff' })
  })
})

import { airspaceOutlineColor } from './airspaceColors'

describe('airspaceOutlineColor', () => {
  it('lightens toward white on a dark sheet', () => {
    expect(airspaceOutlineColor('rgba(30, 90, 200, 0.70)', true)).toBe('rgb(120, 156, 222)')
  })
  it('only drops the alpha on a light sheet', () => {
    expect(airspaceOutlineColor('rgba(30, 90, 200, 0.70)', false)).toBe('rgb(30, 90, 200)')
  })
})
