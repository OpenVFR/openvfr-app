import { test, expect } from 'vitest'
import { offlineGaps, offlineStatusText, type CountryOnDevice } from './offlineReadiness'

const device: Record<string, CountryOnDevice> = {
  se: { country: 'se', aviation: true, map: 'medium', terrain: true },
  dk: { country: 'dk', aviation: true, map: 'low', terrain: false },
  de: { country: 'de', aviation: true, map: null, terrain: false },
  at: { country: 'at', aviation: false, map: null, terrain: false },
}
const on = (cc: string) => device[cc]!
const name = (cc: string) => cc.toUpperCase()

test('a country downloaded at a low level is not a gap; a missing map is', () => {
  expect(offlineGaps(['dk'], on)).toEqual([])
  expect(offlineGaps(['de'], on)).toEqual([{ country: 'de', aviation: false, map: true, terrain: false }])
})

test('missing terrain counts only when another country of the flight has terrain', () => {
  expect(offlineGaps(['se', 'dk'], on)).toEqual([{ country: 'dk', aviation: false, map: false, terrain: true }])
  expect(offlineGaps(['dk', 'de'], on).map(g => g.terrain)).toEqual([false])
})

test('aviation data missing is reported', () => {
  expect(offlineGaps(['at'], on)).toEqual([{ country: 'at', aviation: true, map: true, terrain: false }])
})

test('status texts: online with gaps, offline with and without gaps, nothing when all is fine online', () => {
  expect(offlineStatusText([], true, name)).toBe('')
  expect(offlineStatusText(offlineGaps(['se', 'de'], on), true, name)).toBe(
    'Not on this device for flying without a connection: DE (map, terrain). Tap to download.')
  expect(offlineStatusText([], false, name)).toBe('No connection: using the data on this device.')
  expect(offlineStatusText(offlineGaps(['de'], on), false, name)).toBe('No connection. Missing on this device: DE (map). Airspace and alerts are complete.')
  expect(offlineStatusText(offlineGaps(['at'], on), false, name)).not.toContain('Airspace and alerts are complete')
  expect(offlineStatusText(offlineGaps(['de'], on), true, name, { inFlight: true, flying: true })).toBe('In flight the map shows only what is on this device. Not stored: DE (map).')
  expect(offlineStatusText(offlineGaps(['de'], on), true, name, { inFlight: true, flying: false })).toBe('Not on this device, so not shown in flight: DE (map). Tap to download.')
  expect(offlineStatusText([], true, name, { inFlight: true, flying: true })).toBe('')
})

test('refineTerrainGaps: a country whose route points the stored terrain covers is not a terrain gap', async () => {
  const { refineTerrainGaps } = await import('./offlineReadiness')
  const { samplesAlongRoute } = await import('./routeSamples')
  const pts = samplesAlongRoute([{ lat: 55.5, lng: 13 }, { lat: 55.5, lng: 14 }], 5)
  expect(pts.length).toBeGreaterThan(10)
  const gaps = [{ country: 'se', aviation: false, map: true, terrain: true }, { country: 'no', aviation: false, map: false, terrain: true }]
  const lookup = { elevationFt: async (_lat: number, lng: number) => (lng < 20 ? 100 : null) }
  const r = await refineTerrainGaps(gaps, cc => (cc === 'se' ? pts : [{ lat: 60, lng: 25 }]), lookup)
  expect(r).toEqual([{ country: 'se', aviation: false, map: true, terrain: false }, { country: 'no', aviation: false, map: false, terrain: true }])
  // nothing left to say for a country with only a terrain gap that is covered: dropped
  expect(await refineTerrainGaps([{ country: 'dk', aviation: false, map: false, terrain: true }], () => pts, lookup)).toEqual([])
  // no lookup: unchanged
  expect(await refineTerrainGaps(gaps, () => pts, null)).toEqual(gaps)
})
