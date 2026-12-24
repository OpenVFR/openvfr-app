import { describe, it, expect } from 'vitest'
import { applyTerrainToBands, UNKNOWN_CEILING_FT, type TerrainPoint } from './virtualRadarCalc'

const terrain: TerrainPoint[] = [
  { distNm: 0, elevFt: 200 }, { distNm: 5, elevFt: 1000 }, { distNm: 10, elevFt: 1800 }, { distNm: 15, elevFt: 600 },
]
const base = { entryNm: 4, exitNm: 11, class: 'MODEL', tag: 'M' }

describe('applyTerrainToBands', () => {
  it('leaves MSL/FL bands alone', () => {
    const b = [{ ...base, lower_ft: 0, upper_ft: 1500 }]
    expect(applyTerrainToBands(b, terrain)).toEqual(b)
  })
  it('no terrain → the AGL ceiling is open, never its raw height', () => {
    const [r] = applyTerrainToBands([{ ...base, lower_ft: 0, upper_ft: 984, upperAgl: true }], [])
    expect(r).toMatchObject({ lower_ft: 0, upper_ft: UNKNOWN_CEILING_FT, upperUnknown: true })
    const msl = [{ ...base, lower_ft: 0, upper_ft: 984 }]
    expect(applyTerrainToBands(msl, [])).toBe(msl)
  })
  it('a gap opens the ceiling, unless the grid bounds the ground there; the floor sits on sea level', () => {
    const b = { ...base, lower_ft: 500, upper_ft: 984, lowerAgl: true, upperAgl: true }
    const gap = (over: Partial<TerrainPoint>) => terrain.map((p) => (p.distNm === 5 ? { ...p, noData: true as const, ...over } : p))
    expect(applyTerrainToBands([b], gap({}))[0]).toMatchObject({ lower_ft: 500, upper_ft: UNKNOWN_CEILING_FT, upperUnknown: true })
    const known = applyTerrainToBands([b], gap({ elevFt: 3000, elevIsMax: true }))[0]!
    expect(known).toMatchObject({ lower_ft: 500, upper_ft: 3984 })
    expect(known).not.toHaveProperty('upperUnknown')
  })
  it('a gap next to a crossing between two samples counts too', () => {
    const b = { ...base, entryNm: 6, exitNm: 7, lower_ft: 500, upper_ft: 984, lowerAgl: true, upperAgl: true }
    const pts = terrain.map((p) => (p.distNm === 10 ? { ...p, noData: true as const } : p))
    const r = applyTerrainToBands([b], pts)[0]!
    expect(r.upperUnknown).toBe(true)
    expect(r.lower_ft).toBeLessThan(500 + 1000)
  })
  it('AGL ceiling sits on the highest terrain in the span', () => {
    const [r] = applyTerrainToBands([{ ...base, lower_ft: 0, upper_ft: 984, upperAgl: true }], terrain)
    expect(r.upper_ft).toBe(984 + 1800)
    expect(r.lower_ft).toBe(0)
  })
  it('AGL floor sits on the lowest terrain in the span', () => {
    const [r] = applyTerrainToBands([{ ...base, lower_ft: 1000, upper_ft: 9500, lowerAgl: true }], terrain)
    expect(r.lower_ft).toBe(1000 + 1000)
    expect(r.upper_ft).toBe(9500)
  })
  it('span between samples interpolates', () => {
    const [r] = applyTerrainToBands([{ ...base, entryNm: 6, exitNm: 7, lower_ft: 0, upper_ft: 500, upperAgl: true }], terrain)
    expect(r.upper_ft).toBeGreaterThan(500 + 1160); expect(r.upper_ft).toBeLessThan(500 + 1330)
  })
})
