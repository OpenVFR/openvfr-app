import { describe, expect, it } from 'vitest'
import { legWindQueries, routeEtasMs } from './routeEtas'

describe('routeEtasMs', () => {
  const r = [{ lat: 58, lng: 15 }, { lat: 59, lng: 15, fuelStop: true }, { lat: 60, lng: 15 }] as never
  it('adds ground time after a fuel stop, and the wind', () => {
    const still = routeEtasMs({ waypoints: r, legOverrides: [], depMs: 0 }).map(ms => Math.round(ms / 60_000))
    expect(still).toEqual([0, 36, 102])
    expect(routeEtasMs({ waypoints: r, legOverrides: [], legWinds: [{ dirDeg: 0, speedKts: 20 }, null], depMs: 0 })[1]! / 60_000).toBeCloseTo(45, 0)
  })
  it('asks for the wind when the aircraft is there, after the stop', () => {
    const q = legWindQueries(r, [{ altFt: 5000 }], null, 0)
    expect(q.map(x => [Math.round(x.at.getTime() / 60_000), x.altFt])).toEqual([[18, 5000], [84, 3500]])
  })
})
