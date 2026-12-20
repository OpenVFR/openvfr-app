import { describe, it, expect } from 'vitest'
import { airspaceInclude3d } from './airspaceFilter3d'
import { LAYER_GROUPS } from '../styles/map-style'

const defaults = Object.fromEntries(LAYER_GROUPS.map((g) => [g.id, g.defaultOn]))

describe('airspaceInclude3d (the same polygons as the 2D map)', () => {
  const ctr = { class: 'D', type: 'CTR', lower_ft: 0 }
  const tma = { class: 'C', type: 'TMA', lower_ft: 4500 }
  const high = { class: 'C', type: 'CTA', lower_ft: 19500 }
  const danger = { class: 'D', type: 'D', lower_ft: 0 }
  const model = { class: 'MODEL', type: 'MODEL', lower_ft: 0 }

  it('follows the layer switches', () => {
    const inc = airspaceInclude3d(defaults, 9500)
    expect(inc(ctr)).toBe(true)
    expect(inc(tma)).toBe(true)
    expect(inc(danger)).toBe(true)
    const noCtr = airspaceInclude3d({ ...defaults, classCtr: false }, 9500)
    expect(noCtr(ctr)).toBe(false)
    expect(noCtr(tma)).toBe(true)
    const withModel = airspaceInclude3d({ ...defaults, model: true }, 9500)
    expect(withModel(model)).toBe(true)
    expect(airspaceInclude3d({ ...defaults, model: false }, 9500)(model)).toBe(false)
  })

  it('applies the altitude ceiling like the 2D filter (floor above the ceiling is hidden)', () => {
    expect(airspaceInclude3d(defaults, 9500)(high)).toBe(false)
    expect(airspaceInclude3d(defaults, 25000)(high)).toBe(true)
  })

  it('hides an AIP-supplement area that has ended', () => {
    const ended = { ...tma, source: 'sup', active_until: '2020-01-01T00:00Z' }
    expect(airspaceInclude3d(defaults, 9500, Date.parse('2026-12-20'))(ended)).toBe(false)
  })
})
