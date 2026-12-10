import { describe, it, expect } from 'vitest'
import { computePrompts, routeCountries, routeUnservedCountries, regionFromIcao, formatPreflightPrompt } from './preflightPrompts'
import { countryAt } from './countryShapes'
const unambiguousRegion = (p: { lat: number; lng: number }) => countryAt(p.lat, p.lng)

const stockholm = { lat: 59.65, lng: 17.94, name: 'ESSA' }
const gothenburg = { lat: 57.66, lng: 12.28, name: 'ESGG' }
const london = { lat: 51.47, lng: -0.45, name: 'EGLL' }
const paris = { lat: 49.0, lng: 2.55, name: 'LFPG' }
const wind = { dirDeg: 270, speedKts: 10 }
const codes = (p: { code: string }[]) => p.map((x) => x.code)

describe('countryAt (the country of a waypoint without an ICAO code)', () => {
  it('finds a single region', () => {
    expect(unambiguousRegion(london)).toBe('gb')
    expect(unambiguousRegion(paris)).toBe('fr')
  })
  it('is null in the middle of the sea', () => {
    expect(unambiguousRegion({ lat: 30, lng: -40 })).toBeNull()
  })
})

describe('regionFromIcao', () => {
  it('maps aerodrome indicators', () => {
    expect(regionFromIcao('ESSA')).toBe('se')
    expect(regionFromIcao('EDDM')).toBe('de')
  })
  it('ignores other names and shared prefixes', () => {
    expect(regionFromIcao('ALPHA')).toBeNull()
    expect(regionFromIcao(undefined)).toBeNull()
    expect(regionFromIcao('LYBE')).toBeNull()
  })
})

describe('computePrompts', () => {
  it('has nothing for a domestic route with winds', () => {
    expect(computePrompts({ waypoints: [stockholm, gothenburg], legWinds: [wind] })).toEqual([])
  })
  it('prompts when winds are missing, not while loading', () => {
    const base = { waypoints: [stockholm, gothenburg], legWinds: [null] }
    expect(codes(computePrompts(base))).toEqual(['winds-unavailable'])
    expect(computePrompts({ ...base, windsLoading: true })).toEqual([])
  })
  it('counts partial wind coverage', () => {
    const p = computePrompts({ waypoints: [stockholm, gothenburg, stockholm], legWinds: [wind, null] })
    expect(p[0].detail).toContain('1 of 2')
  })
  it('skips the winds prompt when no winds are passed', () => {
    expect(computePrompts({ waypoints: [stockholm, gothenburg] })).toEqual([])
  })
  it('flags an international border', () => {
    const p = computePrompts({ waypoints: [paris, { lat: 50.9, lng: 4.5, name: 'EBBR' }], legWinds: [wind] })
    expect(codes(p)).toEqual(['flightplan-likely'])
  })
  it('adds the UK GAR notice for UK <-> abroad only', () => {
    expect(codes(computePrompts({ waypoints: [london, paris], legWinds: [wind] }))).toEqual(['flightplan-likely', 'gar-uk'])
    expect(codes(computePrompts({ waypoints: [stockholm, gothenburg] }))).toEqual([])
  })
  it('routeCountries keeps route order, no duplicates', () => {
    expect(routeCountries([stockholm, gothenburg, paris])).toEqual(['se', 'fr'])
  })
  it('needs two waypoints', () => {
    expect(computePrompts({ waypoints: [stockholm], legWinds: [] })).toEqual([])
  })
})

describe('formatPreflightPrompt: the English of every prompt code', () => {
  it('words each code', () => {
    expect(formatPreflightPrompt({ code: 'winds-unavailable', params: { missing: 2, legs: 2 } })).toMatchObject({ code: 'winds-unavailable', title: 'Wind data unavailable',
      detail: 'No wind is known for this route, so time and fuel assume still air. Enter a wind or refresh the forecast.' })
    expect(formatPreflightPrompt({ code: 'winds-unavailable', params: { missing: 1, legs: 3 } }).detail).toBe('No wind is known for 1 of 3 legs; time and fuel assume still air on those.')
    expect(formatPreflightPrompt({ code: 'flightplan-likely', params: {} })).toMatchObject({ title: 'Route crosses a national border',
      detail: 'A flight plan may be required for a flight between these countries. Check the national rules for each.' })
    expect(formatPreflightPrompt({ code: 'gar-uk', params: {} })).toMatchObject({ title: 'UK General Aviation Report',
      detail: 'Flights between the UK and another country normally need a General Aviation Report filed in advance. Check the deadline and where to submit it.' })
  })
})

describe('route coverage prompts', () => {
  const served = ['se', 'dk', 'de', 'at']
  const hamburg = { lat: 53.63, lng: 9.99, name: 'EDDH' }
  const prague = { lat: 50.1, lng: 14.26, name: 'LKPR' }
  const vienna = { lat: 48.11, lng: 16.57, name: 'LOWW' }

  it('routeUnservedCountries: an aerodrome in an unserved country', () => {
    expect(routeUnservedCountries([hamburg, prague], served)).toEqual(['cz'])
  })
  it('routeUnservedCountries: nothing for a route inside served countries', () => {
    expect(routeUnservedCountries([stockholm, gothenburg, hamburg], served)).toEqual([])
  })
  it('routeUnservedCountries: a leg point in an unambiguous unserved box (Slovakia between Vienna and Kosice)', () => {
    expect(routeUnservedCountries([vienna, { lat: 48.66, lng: 21.24 }], served)).toContain('sk')
  })
  it('computePrompts: no-aviation-data only when the served list is known', () => {
    expect(codes(computePrompts({ waypoints: [hamburg, prague] }))).toEqual(['flightplan-likely'])
    const p = computePrompts({ waypoints: [hamburg, prague], served })
    expect(codes(p)).toEqual(['flightplan-likely', 'no-aviation-data'])
    expect(p[1]!.title).toBe('No aviation data for Czechia')
  })
  it('computePrompts: device prompts from what the caller found', () => {
    const p = computePrompts({
      waypoints: [stockholm, gothenburg], served,
      notOnDevice: ['dk'], expiredOnDevice: [{ country: 'se', cycle: '2612' }],
    })
    expect(codes(p)).toEqual(['route-data-not-on-device', 'route-data-expired'])
    expect(p[0]!.title).toBe('Aviation data not on this device: Denmark')
    expect(p[1]!.detail).toContain('Sweden: AIRAC 2612')
  })
  it('computePrompts: map / terrain not on the device', () => {
    const p = computePrompts({
      waypoints: [stockholm, gothenburg],
      mapNotOnDevice: [{ country: 'de', map: true, terrain: true }, { country: 'dk', map: false, terrain: true }, { country: 'at', map: false, terrain: false }],
    })
    expect(codes(p)).toEqual(['route-map-not-on-device'])
    expect(p[0]!.title).toBe('Map not on this device: Germany, Denmark')
    expect(p[0]!.detail).toContain('Germany: the map shown now is loaded online')
    expect(p[0]!.detail).toContain('Germany, Denmark: no terrain stored')
    expect(codes(computePrompts({ waypoints: [stockholm, gothenburg], mapNotOnDevice: [] }))).toEqual([])
    const q = computePrompts({ waypoints: [stockholm, gothenburg], mapNotOnDevice: [{ country: 'de', map: true, terrain: false }], storedMapOnlyInFlight: true })
    expect(q[0]!.detail).toContain('In flight the map shows only what is on this device')
  })
})

describe('unverified-strip', () => {
  const strip = { lat: 57.2, lng: 14.9, name: 'ESALVE' }
  const aerodromes = { features: [
    { properties: { icao: 'ESSA', name: 'Arlanda' } },
    { properties: { icao: 'ESALVE', name: 'Alvesta Airfield', source: 'osm' } },
    { properties: { icao: 'ESKOLA', name: 'Kolåsens flygfält', source: 'osm' } },
  ] }

  it('names an OSM-only strip the route lands at, with its role', () => {
    const p = computePrompts({ waypoints: [stockholm, strip], aerodromes })
    expect(codes(p)).toContain('unverified-strip')
    const u = p.find(x => x.code === 'unverified-strip')!
    expect(u.title).toBe('Unverified strip: Alvesta Airfield (destination)')
    expect(u.detail).toContain('no take-off or landing distance check')
  })
  it('not for a strip only flown over, nor without the aerodromes', () => {
    expect(codes(computePrompts({ waypoints: [stockholm, strip, gothenburg], aerodromes }))).not.toContain('unverified-strip')
    expect(codes(computePrompts({ waypoints: [strip, gothenburg] }))).not.toContain('unverified-strip')
    const fuel = computePrompts({ waypoints: [stockholm, { ...strip, fuelStop: true }, gothenburg], aerodromes })
    expect(fuel.find(x => x.code === 'unverified-strip')!.title).toContain('(fuel stop)')
  })
})
