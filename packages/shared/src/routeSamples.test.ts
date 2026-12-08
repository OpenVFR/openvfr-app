import { test, expect } from 'vitest'
import { samplesAlongRoute, legKm } from './routeSamples'

test('samplesAlongRoute: first waypoint, then each leg in pieces no longer than the step, ends included', () => {
  const r = [{ lat: 55, lng: 13 }, { lat: 55, lng: 14 }, { lat: 56, lng: 14 }]
  const s = samplesAlongRoute(r, 20)
  expect(s[0]).toEqual(r[0])
  expect(s).toContainEqual(r[1])
  expect(s[s.length - 1]).toEqual(r[2])
  for (let i = 1; i < s.length; i++) expect(legKm(s[i - 1]!, s[i]!)).toBeLessThanOrEqual(20.0001)
  expect(samplesAlongRoute([], 5)).toEqual([])
  expect(samplesAlongRoute([r[0]!], 5)).toEqual([r[0]])
})
