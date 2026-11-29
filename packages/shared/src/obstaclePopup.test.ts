import { describe, it, expect } from 'vitest'
import { obstacleFigures, landmarkFigures, obstacleFigureRows } from './obstaclePopup'

describe('obstacleFigures', () => {
  it('tip = ground elevation + height', () => {
    const f = obstacleFigures('wind_turbine', 126, 0, 23)
    expect(f.topFt).toBe(436)
    expect(Math.round(f.heightFt!)).toBe(413)
    expect(f.elevationFt).toBe(23)
    expect(f.heightEstimated).toBe(false)
  })
  it('an unknown height is the marked estimate, never 0', () => {
    const f = obstacleFigures('wind_turbine', 0, 0, 23)
    expect(f.heightEstimated).toBe(true)
    expect(Math.round(f.heightFt!)).toBe(656)
    expect(f.topFt).toBe(679)
  })
  it('a ground elevation of 0 or none is unknown: no top, no elevation', () => {
    for (const e of [0, null, undefined]) {
      const f = obstacleFigures('tower', 100, 0, e)
      expect(f.topFt).toBeNull()
      expect(f.elevationFt).toBeNull()
    }
  })
})

describe('landmarkFigures', () => {
  it('only a tagged height', () => {
    expect(Math.round(landmarkFigures(48).heightFt!)).toBe(157)
    expect(landmarkFigures(0).heightFt).toBeNull()
    expect(landmarkFigures(undefined).heightFt).toBeNull()
  })
})

describe('obstacleFigureRows', () => {
  const fg = { topFt: 436, heightFt: 413.4, elevationFt: 23 }
  it('top first, then height, then elevation', () => {
    expect(obstacleFigureRows(fg, { distance: 'nm' })).toEqual([
      { label: 'Top AMSL', value: '436 ft' },
      { label: 'Height AGL', value: '413 ft' },
      { label: 'Elevation AMSL', value: '23 ft' },
    ])
  })
  it('metric units, an estimated height marked', () => {
    const rows = obstacleFigureRows({ ...fg, heightEstimated: true }, { distance: 'km' })
    expect(rows.map(r => r.value)).toEqual(['133 m', '~126 m', '7 m'])
    expect(rows[1]!.label).toBe('Height AGL (est.)')
  })
  it('leaves out what is unknown', () => {
    expect(obstacleFigureRows({ heightFt: 157.5 }, { distance: 'nm' })).toEqual([{ label: 'Height AGL', value: '158 ft' }])
  })
})
