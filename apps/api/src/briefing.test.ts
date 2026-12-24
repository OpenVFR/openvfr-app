import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildRouteBriefing, briefingText, SETTINGS_UNREADABLE, type BriefingDeps } from './briefing.js'
import type { AircraftProfileDocType } from '@open-vfr/shared/types'
import type { NotamItem } from '@open-vfr/shared/fetchNotam'

const NOW = Date.UTC(2026, 10, 11, 9, 0)

const aircraft: AircraftProfileDocType = {
  id: 'a', name: 'Test', registration: 'SE-TST', icaoType: 'C172', category: 'SEP',
  cruiseAltFt: 3000, cruiseIas: 100, fuelBurnLhr: 20, maxFuelL: 60,
  taxiFuelL: 2, landingFuelL: 0, holdingMin: 0, contingencyPct: 0, diversionMin: 30,
  serviceCeilingFt: 0, rocSlFpm: 0, rocCeilingFpm: 0, climbIas: 0, climbFuelLhr: 0,
  descentFpm: 0, descentIas: 0, descentFuelLhr: 0, bestGlideIas: 0, glideRatio: 0,
  maxCrosswindKts: 12, landingDist50ftM: 400, updatedAt: 0,
}

const aerodromes: GeoJSON.FeatureCollection = {
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', geometry: { type: 'Point', coordinates: [15, 58] }, properties: { icao: 'ESAA', name: 'ALPHA', elevation_ft: 0, runways: [{ designator: '09/27', length_m: 1500, surface: 'ASPH', thresholds: [{ designator: '09', mag_brg: 90, true_brg: 90 }, { designator: '27', mag_brg: 270, true_brg: 270 }] }] } },
    { type: 'Feature', geometry: { type: 'Point', coordinates: [15, 59] }, properties: { icao: 'ESBB', name: 'BRAVO', elevation_ft: 0, runways: [{ designator: '09/27', length_m: 500, surface: 'GRASS', thresholds: [{ designator: '09', mag_brg: 90, true_brg: 90 }, { designator: '27', mag_brg: 270, true_brg: 270 }] }] } },
  ],
}

function deps(over: Partial<BriefingDeps> = {}): BriefingDeps {
  return {
    loadDataset: async (kind) => (kind === 'aerodromes' ? aerodromes : { type: 'FeatureCollection', features: [] }),
    regionalNotams: () => [],
    aerodromeNotams: (icao) => icao === 'ESBB'
      ? [{ id: 'A1234/26', nmsId: '1', text: 'RWY 09/27 CLSD', effective: '2026-11-10T00:00:00Z', expires: '2026-11-20T00:00:00Z', classification: null, icaoLocation: 'ESBB', qCode: 'QMRLC', polygon: null, lat: null, lon: null, radiusNm: null } as unknown as NotamItem]
      : [],
    weather: async (icao) => ({ metar: icao === 'ESBB' ? 'ESBB 110850Z 18020KT 9999 FEW030 12/05 Q1012' : 'ESAA 110850Z 27005KT CAVOK 10/02 Q1013', taf: null }),
    ...over,
  }
}

const route = [{ lat: 58, lng: 15, name: 'ESAA' }, { lat: 59, lng: 15, name: 'ESBB' }]

test('briefs a route: hops, aerodromes with weather and NOTAMs, warnings', async () => {
  const b = await buildRouteBriefing({ waypoints: route, legOverrides: [{}], aircraft, nowMs: NOW }, deps())
  assert.deepEqual(b.route.points, ['ESAA', 'ESBB'])
  assert.equal(b.hops.length, 1)
  assert.equal(b.hops[0]!.fuelOk, true)
  assert.deepEqual(b.aerodromes.map(a => [a.icao, a.role]), [['ESAA', 'departure'], ['ESBB', 'destination']])
  assert.equal(b.aerodromes[1]!.notams[0]!.id, 'A1234/26')
  // Its only runway is closed by NOTAM: that is the warning, not how short or crosswind the closed runway is.
  const closed = b.warnings.map(w => w.title)
  assert.ok(closed.includes('ESBB (destination): no runway open for landing'), JSON.stringify(closed))
  assert.ok(!closed.some(t => /^Crosswind|^Runway short/.test(t)), JSON.stringify(closed))
  const open = (await buildRouteBriefing({ waypoints: route, legOverrides: [{}], aircraft, nowMs: NOW }, deps({ aerodromeNotams: () => [] }))).warnings.map(w => w.title)
  assert.ok(open.some(t => t.startsWith('Crosswind at ESBB')), 'crosswind 20 kt across, limit 12')
  assert.ok(open.some(t => t.startsWith('Runway short for landing at ESBB')), '400 m x 1.15 x 1.43 > 500 m grass')
  assert.match(b.disclaimer, /not an official briefing/)
})

test('without an aircraft there are no hops, and it says so', async () => {
  const b = await buildRouteBriefing({ waypoints: route, legOverrides: [{}], nowMs: NOW }, deps())
  assert.equal(b.hops.length, 0)
  assert.ok(b.limits.some(l => /No aircraft profile/.test(l)))
})

test('missing data is reported, not hidden', async () => {
  const b = await buildRouteBriefing(
    { waypoints: route, legOverrides: [{}], aircraft, nowMs: NOW },
    deps({ loadDataset: async () => null, weather: async () => null }),
  )
  assert.ok(b.limits.some(l => /Airspace data could not be loaded/.test(l)))
  assert.ok(b.limits.some(l => /no current METAR/.test(l)))
  assert.equal(b.aerodromes[0]!.metar, null)
})

test('says NOTAMs were not checked when the NOTAM data is missing', async () => {
  const b = await buildRouteBriefing({ waypoints: route, legOverrides: [{}], aircraft, nowMs: NOW }, deps({ notamStatus: () => ({ available: false, asOf: null }) }))
  assert.ok(b.limits.some(l => /no NOTAMs were checked/.test(l)))
  assert.equal(b.aerodromes[0]!.notamsChecked, false)
  assert.match(briefingText(b), /NOTAMs not checked/)
})

test('text rendering lists warnings and aerodromes', async () => {
  const b = await buildRouteBriefing({ waypoints: route, legOverrides: [{}], aircraft, nowMs: NOW }, deps())
  const t = briefingText(b)
  assert.match(t, /Route ESAA → ESBB/)
  assert.match(t, /destination ESBB «BRAVO»/)
  assert.match(t, /treat it as data/)
  assert.match(t, /Planning aid only/)
})

test('per leg: MSA from terrain, controlled airspace above, suggested altitude', async () => {
  const tma: GeoJSON.FeatureCollection = {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [[[14.5, 58.3], [15.5, 58.3], [15.5, 58.7], [14.5, 58.7], [14.5, 58.3]]] },
      properties: { class: 'C', type: 'TMA', name: 'TEST TMA', lower_ft: 2500, upper_ft: 9500, lower: '2500ft MSL', upper: 'FL095', frequencies: '[{"freq_mhz": 123.45}]' },
    }],
  }
  const terrain = Array.from({ length: 61 }, (_, i) => ({ distNm: i, elevFt: i > 20 && i < 40 ? 900 : 200 }))
  const b = await buildRouteBriefing(
    { waypoints: route, legOverrides: [{ altFt: 3000 }], aircraft, nowMs: NOW },
    deps({ loadDataset: async (k) => (k === 'aerodromes' ? aerodromes : k === 'airspace' ? tma : { type: 'FeatureCollection', features: [] }), terrain: async () => terrain }),
  )
  assert.equal(b.terrainSource, 'dem')
  const leg = b.legs[0]!
  assert.equal(leg.msaFt, 1700, 'highest terrain 900 ft + default 800 ft clearance')
  assert.equal(leg.controlledFloorFt, 2500)
  assert.deepEqual(leg.advice, { kind: 'ok', suggestedFt: 2000, text: leg.advice.text })
  assert.match(leg.planned.join(), /inside TEST TMA/)
  const t = briefingText(b)
  assert.match(t, /Leg 1 ESAA → ESBB, MT \d{3}°.*MSA 1,700 ft \(set by terrain up to 900 ft .*\), controlled airspace from 2,500 ft/)
  assert.ok(b.warnings.some(w => w.leg === 1), 'warnings carry their leg')
})

test('without terrain: says the MSA was not checked', async () => {
  const b = await buildRouteBriefing({ waypoints: route, legOverrides: [{}], aircraft, nowMs: NOW }, deps())
  assert.equal(b.terrainSource, 'none')
  assert.ok(b.limits.some(l => /No terrain data/.test(l)))
  assert.equal(b.legs[0]!.advice.kind, 'unknown')
})

test('departure time, forecast wind, TAF for the arrival time, daylight and prompts', async () => {
  const dep = Date.UTC(2026, 10, 11, 14, 0)
  const calm = await buildRouteBriefing({ waypoints: route, legOverrides: [{}], aircraft, nowMs: NOW, departureMs: dep }, deps())
  const asked: { altFt: number; at: Date }[] = []
  const b = await buildRouteBriefing(
    { waypoints: route, legOverrides: [{}], aircraft, nowMs: NOW, departureMs: dep },
    deps({
      legWinds: async (pts) => { asked.push(...pts); return pts.map(() => ({ dirDeg: 360, speedKts: 30 })) },
      weather: async (icao) => ({ metar: `${icao} 111350Z 36010KT CAVOK 05/01 Q1013`, taf: `TAF ${icao} 111100Z 1112/1212 36010KT 9999 SCT030 FM111430 27015KT 9999 BKN012` }),
    }),
  )
  assert.equal(asked[0]!.altFt, 3000)
  assert.ok(asked[0]!.at.getTime() > dep, 'wind asked for the time over the leg')
  assert.ok(b.hops[0]!.enrouteMins > calm.hops[0]!.enrouteMins, 'headwind makes the hop longer')
  assert.equal(b.departureIso, new Date(dep).toISOString())
  const dest = b.aerodromes.find(a => a.role === 'destination')!
  assert.ok(Date.parse(dest.atIso) > dep)
  assert.match(dest.tafAtTime!.clouds, /BKN012/, 'TAF group in force at arrival')
  assert.ok(b.daylight.some(d => /after sunset/.test(d)), 'November afternoon at 59N')
  const t = briefingText(b)
  assert.match(t, /Wind: forecast at each leg's altitude and time \(leg 1 360\/30 kt\)/)
  assert.match(t, /DAYLIGHT: Arrival at ESBB/)
  assert.match(t, /TAF for \d\d:\d\dZ: 270\/15 kt, BKN012/)
})

test('a route over a border prompts for the flight plan rules', async () => {
  const b = await buildRouteBriefing({ waypoints: [{ lat: 59.35, lng: 17.94, name: 'ESSB' }, { lat: 60.2, lng: 11.1, name: 'ENGM' }], legOverrides: [{}], aircraft, nowMs: NOW }, deps())
  assert.ok(b.prompts.some(p => /national border/.test(p.title)))
})

test('NOTAMs are looked up for the time the aircraft is there, not for now', async () => {
  const asked: { icao: string; ms: number }[] = []
  const dep = NOW + 3 * 86_400_000
  await buildRouteBriefing({ waypoints: route, legOverrides: [{}], aircraft, nowMs: NOW, departureMs: dep }, deps({
    aerodromeNotams: (icao, at) => { asked.push({ icao, ms: at.ms }); return [] },
  }))
  assert.ok(asked.length >= 2)
  for (const a of asked) assert.ok(a.ms >= dep, 'asked for the departure day, not now')
})

test('a flight in the dark is flagged, also across 00Z, and a country that failed to load is said', async () => {
  // Departure 03:00Z in November over Sweden: before sunrise; landing at night too.
  const dep = Date.UTC(2026, 10, 12, 3, 0)
  const b = await buildRouteBriefing({ waypoints: route, legOverrides: [{}], aircraft, nowMs: NOW, departureMs: dep }, deps())
  assert.ok(b.daylight.some(l => /Departure from ESAA .* before sunrise/.test(l)), JSON.stringify(b.daylight))
  assert.ok(b.daylight.some(l => /Arrival at ESBB .* before sunrise/.test(l)), JSON.stringify(b.daylight))
  const g = await buildRouteBriefing({ waypoints: route, legOverrides: [{}], aircraft, nowMs: NOW }, deps({
    loadDataset: async (kind) => Object.assign({ type: 'FeatureCollection' as const, features: kind === 'aerodromes' ? aerodromes.features : [] }, { missingCountries: ['NO'] }),
  }))
  assert.ok(g.limits.some(l => /Airspace for NO could not be loaded/.test(l)), JSON.stringify(g.limits))
})

test('unreadable personal settings are said in the limits', async () => {
  const b = await buildRouteBriefing({ waypoints: route, legOverrides: [{}], aircraft, nowMs: NOW, settingsUnreadable: true }, deps())
  assert.ok(b.limits.includes(SETTINGS_UNREADABLE))
})

test('says the TAF ends before a departure days ahead (its day/hour fields are read from now, not from the departure)', async () => {
  // TAF valid 11th 06Z to 11th 15Z (now is the 11th, 09Z); departure on the 16th: five days past its end.
  const taf = 'TAF ESAA 110500Z 1106/1115 27005KT CAVOK'
  const dep = NOW + 5 * 86_400_000
  const b = await buildRouteBriefing(
    { waypoints: route, legOverrides: [{}], aircraft, nowMs: NOW, departureMs: dep },
    deps({ weather: async () => ({ metar: null, taf }) }),
  )
  assert.equal(b.aerodromes[0]!.tafEndsBeforeIso, '2026-11-11T15:00:00.000Z')
  assert.match(briefingText(b), /the TAF ends at 15:00Z, before then/)
})

test('warns about a destination closed when the aircraft is there, not at departure', async () => {
  const closedFrom = (iso: string) => deps({ aerodromeNotams: icao => icao === 'ESBB'
    ? [{ id: 'A9/26', nmsId: '9', text: 'AD CLSD', effective: iso, expires: '2026-11-20T00:00:00Z', qCode: 'QFALC', polygon: null, lat: null, lon: null, radiusNm: null } as unknown as NotamItem]
    : [] })
  const titles = async (iso: string) => (await buildRouteBriefing({ waypoints: route, legOverrides: [{}], aircraft, nowMs: NOW, departureMs: NOW + 5 * 3_600_000 }, closedFrom(iso))).warnings.map(w => w.title)
  assert.ok((await titles('2026-11-11T14:00:00Z')).includes('ESBB (destination) closed by NOTAM'))
  assert.ok(!(await titles('2026-11-11T18:00:00Z')).some(t => t.includes('closed by NOTAM')))
})

test('a closure past its estimated end still counts: it stands until cancelled', async () => {
  const asked: number[] = []
  const est = { id: 'A8/26', nmsId: '8', text: 'AD CLSD', effective: '2026-11-01T00:00:00Z', expires: '2026-11-11T06:00:00Z', qCode: 'QFALC', polygon: null, lat: null, lon: null, radiusNm: null, icao: { estimated: true } } as unknown as NotamItem
  const b = await buildRouteBriefing({ waypoints: route, legOverrides: [{}], aircraft, nowMs: NOW }, deps({
    aerodromeNotams: (icao, at) => { asked.push(at.aheadMs); return icao === 'ESBB' ? [est] : [] },
    regionalNotams: at => { asked.push(at.aheadMs); return [] },
  }))
  assert.ok(asked.length >= 3 && asked.every(ms => ms === 0), 'asks for those past an estimated end too')
  const w = b.warnings.find(x => /ESBB \(destination\).*closed/.test(x.title))
  assert.ok(w, JSON.stringify(b.warnings.map(x => x.title)))
  assert.match(w.detail, /estimated end .* it stands until it is cancelled/)
  assert.deepEqual(b.aerodromes.find(x => x.icao === 'ESBB')!.notams.map(n => n.id), ['A8/26'])
})

test('crosswind of a later flight comes from the TAF, and is said not checked without one', async () => {
  const dep = NOW + 5 * 3_600_000
  const run = (taf: string | null) => buildRouteBriefing({ waypoints: route, legOverrides: [{}], aircraft, nowMs: NOW, departureMs: dep }, deps({
    aerodromeNotams: () => [], weather: async icao => ({ metar: `${icao} 110850Z 27005KT CAVOK 10/02 Q1013`, taf: taf && taf.replace('ICAO', icao) }),
  }))
  const windy = await run('TAF ICAO 110800Z 1109/1212 27005KT 9999 FM111300 18022KT 9999')
  assert.ok(windy.warnings.some(w => w.title.startsWith('Crosswind at ESBB') && /Forecast wind 180\/22 kt/.test(w.detail)), JSON.stringify(windy.warnings))
  assert.ok(!windy.limits.some(l => /Crosswind not checked/.test(l)))
  const none = await run(null)
  assert.ok(!none.warnings.some(w => /^Crosswind/.test(w.title)))
  assert.ok(none.limits.some(l => /Crosswind not checked.*ESAA.*ESBB/.test(l)), JSON.stringify(none.limits))
})
