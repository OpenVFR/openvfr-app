import { test, expect } from 'vitest'
import { terrainColorLiveAltFt } from './terrainColorAlt'

test('on the ground (not flying) the reference altitude applies, not the GPS altitude', () => {
  expect(terrainColorLiveAltFt(null, 120, false)).toBeNull()
  expect(terrainColorLiveAltFt(2000, 2300, false)).toBeNull()
})

test('no altitude: the reference altitude applies', () => {
  expect(terrainColorLiveAltFt(null, null, true)).toBeNull()
  expect(terrainColorLiveAltFt(null, undefined, true)).toBeNull()
  expect(terrainColorLiveAltFt(null, Number.NaN, true)).toBeNull()
  expect(terrainColorLiveAltFt(null, 0, true)).toBeNull()
})

test('in flight: the altitude in 100 ft steps', () => {
  expect(terrainColorLiveAltFt(null, 2049, true)).toBe(2000)
  expect(terrainColorLiveAltFt(null, 2051, true)).toBe(2100)
})

test('noise around a step boundary does not flip the step', () => {
  let shown = terrainColorLiveAltFt(null, 2049, true)
  const seen = new Set<number | null>()
  for (const alt of [2051, 2048, 2053, 2047, 2052, 2049, 2050]) {
    shown = terrainColorLiveAltFt(shown, alt, true)
    seen.add(shown)
  }
  expect([...seen]).toEqual([2000])
})

test('a real climb moves the step', () => {
  let shown = terrainColorLiveAltFt(null, 2000, true)
  shown = terrainColorLiveAltFt(shown, 2099, true)
  expect(shown).toBe(2000)
  shown = terrainColorLiveAltFt(shown, 2100, true)
  expect(shown).toBe(2100)
  shown = terrainColorLiveAltFt(shown, 2540, true)
  expect(shown).toBe(2500)
})
