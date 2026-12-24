import { describe, it, expect } from 'vitest'
import { notamCheckTime, routeNotamAreas } from './preflightNotams'
import { computeWarnings } from './preflightWarnings'
import { flightWindow } from './notamPeriod'
import type { NotamItem } from './fetchNotam'
import type { VirtualRadarProfile } from './virtualRadarCalc'

const wps = [{ lat: 59, lng: 18, name: 'A' }, { lat: 60, lng: 18, name: 'B' }]
const base = { effective: null, expires: null, classification: null, icaoLocation: 'ESAA', polygon: null }

function notam(over: Partial<NotamItem>): NotamItem {
  return {
    id: 'A1/26', nmsId: 'n1', text: 'TEMPORARY RESTRICTED AREA ACT', qCode: 'QRTCA',
    lat: 59.5, lon: 18, radiusNm: 5, icao: { lowerFl: '000', upperFl: '100' } as never,
    ...base, ...over,
  } as NotamItem
}

const profile = (alt: number) => ({
  totalNm: 60, altitudeProfile: [{ distNm: 0, altFt: alt }, { distNm: 60, altFt: alt }],
  maxPlannedAltFt: alt, airspaceBands: [], obstacles: [], landmarks: [], waypointTicks: [],
}) as unknown as VirtualRadarProfile

describe('routeNotamAreas', () => {
  it('finds a circle the route crosses', () => {
    expect(routeNotamAreas({ notams: [notam({})], waypoints: wps })).toHaveLength(1)
  })
  it('ignores a circle off the route', () => {
    expect(routeNotamAreas({ notams: [notam({ lon: 19 })], waypoints: wps })).toEqual([])
  })
  it.each(['QRTCD', 'QRTCN', 'QRTCC', 'QRRAW'])('ignores a NOTAM that is not in force (%s)', (qCode) => {
    const polygon = { type: 'Polygon', coordinates: [[[17.9, 59.4], [18.1, 59.4], [18.1, 59.6], [17.9, 59.6], [17.9, 59.4]]] } as never
    expect(routeNotamAreas({ notams: [notam({ qCode, polygon, lat: null, lon: null, radiusNm: null })], waypoints: wps })).toEqual([])
  })
  it('ignores NOTAMs that are not restricted-area subjects', () => {
    expect(routeNotamAreas({ notams: [notam({ qCode: 'QMRLC' })], waypoints: wps })).toEqual([])
  })
  it('finds a real polygon', () => {
    const polygon = { type: 'Polygon', coordinates: [[[17.9, 59.4], [18.1, 59.4], [18.1, 59.6], [17.9, 59.6], [17.9, 59.4]]] } as never
    expect(routeNotamAreas({ notams: [notam({ polygon, lat: null, lon: null, radiusNm: null })], waypoints: wps })).toHaveLength(1)
  })
  it('leaves out an area a charted airspace already covers', () => {
    const airspace = { type: 'FeatureCollection', features: [{
      type: 'Feature', properties: { class: 'R', name: 'ESR22 TEST' },
      geometry: { type: 'Polygon', coordinates: [[[17.9, 59.4], [18.1, 59.4], [18.1, 59.6], [17.9, 59.6], [17.9, 59.4]]] },
    }] } as never
    expect(routeNotamAreas({ notams: [notam({ text: 'ESR22 ACTIVE' })], waypoints: wps, airspace })).toEqual([])
  })
})

describe('NOTAM area warning', () => {
  const run = (alt: number, n: NotamItem) =>
    computeWarnings(profile(alt), [], undefined, wps, [], undefined, false, undefined, undefined, { notams: [n] })

  it('warns red when planned level is inside the Q-line range', () => {
    const w = run(3000, notam({}))
    expect(w.map((x) => x.code)).toEqual(['notam-airspace'])
    expect(w[0].level).toBe('danger')
  })
  it('does not warn above the Q-line ceiling', () => {
    expect(run(12000, notam({}))).toEqual([])
  })
  it('treats missing FL limits as unlimited', () => {
    expect(run(15000, notam({ icao: null }))).toHaveLength(1)
  })
})

describe('restricted areas in the planned window', () => {
  const dep = Date.parse('2026-12-25T10:00:00Z')
  const area = (effective: string, expires: string) => ({ id: 'R1', nmsId: 'r1', text: 'TEMPO RESTRICTED AREA', qCode: 'QRTCA', effective, expires, polygon: null, lat: 58.5, lon: 15, radiusNm: 5, icao: null }) as unknown as NotamItem
  const run = (n: NotamItem) => routeNotamAreas({ notams: [n], waypoints: [{ lat: 58, lng: 15 }, { lat: 59, lng: 15 }] as never, window: flightWindow([dep, dep + 3_600_000]) }).length
  it('counts one in force during the flight, not before or after it', () => {
    expect(run(area('2026-12-25T10:30:00Z', '2026-12-25T18:00:00Z'))).toBe(1)
    expect(run(area('2026-12-24T10:00:00Z', '2026-12-24T18:00:00Z'))).toBe(0)
    expect(run(area('2026-12-25T15:00:00Z', '2026-12-25T18:00:00Z'))).toBe(0)
  })
})
