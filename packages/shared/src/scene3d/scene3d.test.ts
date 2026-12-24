import { describe, it, expect } from 'vitest'
import { limit3d, limitHeightM, flightLevelToAltitudeFt, GROUND_FLOOR_M, UNLIMITED_M, FT_TO_M } from './limits3d'
import { planAirspaceMesh, buildAirspaceMesh, featureNear, VOLUME_STRIDE, type VolumeFeature, type VolumeMeta } from './airspaceMesh'
import { cameraAtHeldZoom, cameraPose, lerpPose, headingDelta, cameraTrack, metresPerPxAtAircraft, poseCentre, CAMERA_MIN_AGL_M, type CameraPose } from './camera3d'
import { routePath3d, pointAlongPath, pathRibbon, dropLines, aircraftSymbol, pathCurtain, densifyPath } from './pathMesh'
import { aerodromeTags, sceneTags } from './sceneTags'
import { nearestSpots } from './spots'
import { mercX, mercY, latFromMercY, lngFromMercX, localDistanceM, metresPerMercUnit, offsetLngLat } from './mercator'
import { airspaceVolumes, crossingsAt, distanceToPathM, limitsText, pathCrossings, volumeStack, volumeTitle } from './pathAirspace'
import { clearDepthsM, fadeDistancesM, Scene3dLayer } from './glLayer'
import { PmtilesDem } from '../terrainDem'
import { AIRSPACE_COLORS, airspaceVolumeColor, rgbaUnit } from '../airspaceColors'

describe('a ceiling without a number', () => {
  it('is drawn to the top, not at the ground', () => {
    const f = { type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[13, 55], [13.1, 55], [13.1, 55.1], [13, 55]]] }, properties: { name: 'X', class: 'R', lower: 'GND', lower_ft: 0, upper: 'by NOTAM', upper_ft: null } } as unknown as VolumeFeature
    const plan = planAirspaceMesh([f])
    const mesh = buildAirspaceMesh(plan, null, [0.5, 0.5])
    let top = -Infinity
    for (let k = 2; k < mesh.triangles.length; k += VOLUME_STRIDE) top = Math.max(top, mesh.triangles[k]!)
    expect(top).toBeCloseTo(UNLIMITED_M, -1)
  })
})

describe('limits3d', () => {
  it('GND / SFC floors sit below the terrain', () => {
    for (const s of ['GND', 'SFC', '0ft AGL']) {
      const l = limit3d(s, 0, null)
      expect(l.kind).toBe('ground')
      expect(limitHeightM(l, 1500)).toBe(GROUND_FLOOR_M)
    }
  })
  it('AGL limits follow the terrain', () => {
    const l = limit3d('1000ft AGL', 1000, null)
    expect(l.kind).toBe('agl')
    expect(limitHeightM(l, 500)).toBeCloseTo(500 + 1000 * FT_TO_M)
    // unknown ground: drawn over sea level
    expect(limitHeightM(l, null)).toBeCloseTo(1000 * FT_TO_M)
  })
  it('MSL limits are as published', () => {
    const l = limit3d('4500ft MSL', 4500, 1030)
    expect(l).toMatchObject({ kind: 'amsl', approx: false })
    expect(l.m).toBeCloseTo(4500 * FT_TO_M)
  })
  it('FL limits move with QNH (about 25 ft per hPa at FL95) and are approximate without one', () => {
    const std = limit3d('FL095', 9500, null)
    expect(std.approx).toBe(true)
    expect(std.m).toBeCloseTo(9500 * FT_TO_M)
    const high = limit3d('FL095', 9500, 1033.25)
    expect(high.approx).toBe(false)
    const dFt = high.m / FT_TO_M - 9500
    expect(dFt).toBeGreaterThan(20 * 23)
    expect(dFt).toBeLessThan(20 * 30)
    const low = limit3d('FL095', 9500, 993.25)
    expect(low.m / FT_TO_M).toBeLessThan(9500 - 20 * 23)
  })
  it('QNH 1013.25 leaves a flight level where it is', () => {
    expect(flightLevelToAltitudeFt(6500, 1013.25)).toBeCloseTo(6500, 3)
  })
  it('implausible QNH is ignored (approximate, standard pressure)', () => {
    const l = limit3d('FL065', 6500, 800)
    expect(l.approx).toBe(true)
    expect(l.m).toBeCloseTo(6500 * FT_TO_M)
  })
  it('UNL is capped', () => {
    expect(limit3d('UNL', null, null)).toMatchObject({ kind: 'amsl', m: UNLIMITED_M, unlimited: true })
  })
})

describe('mercator helpers', () => {
  it('round-trips', () => {
    expect(lngFromMercX(mercX(11.4))).toBeCloseTo(11.4, 9)
    expect(latFromMercY(mercY(47.3))).toBeCloseTo(47.3, 9)
  })
  it('offset by distance and bearing', () => {
    const [lng, lat] = offsetLngLat(11, 47, 90, 1000)
    expect(lat).toBeCloseTo(47, 6)
    expect(localDistanceM(11, 47, lng, lat)).toBeCloseTo(1000, 0)
  })
})

const square = (lng: number, lat: number, d: number) => [[[lng, lat], [lng + d, lat], [lng + d, lat + d], [lng, lat + d], [lng, lat]]]

function feature(props: Record<string, unknown>, coords = square(11, 47, 0.1)): VolumeFeature {
  return { geometry: { type: 'Polygon', coordinates: coords }, properties: props }
}

describe('airspaceMesh', () => {
  const origin: [number, number] = [mercX(11), mercY(47)]
  const tma = feature({ class: 'C', type: 'TMA', name: 'X TMA', lower: '4500ft MSL', lower_ft: 4500, upper: 'FL095', upper_ft: 9500 })
  const ctr = feature({ class: 'D', type: 'CTR', name: 'X CTR', lower: 'GND', lower_ft: 0, upper: '2500ft MSL', upper_ft: 2500 })
  const nra = feature({ class: 'NRA', type: 'NRA', name: 'Reserve', lower: 'GND', lower_ft: 0, upper: '2000ft AGL', upper_ft: 2000 }, square(11.2, 47, 0.02))

  it('MSL/FL volume: walls, caps top and bottom, outlines, no ground points', () => {
    const plan = planAirspaceMesh([tma], { qnhHpa: null })
    expect(plan.groundPoints.length).toBe(0)
    const m = buildAirspaceMesh(plan, null, origin)
    // 4 edges × 6 vertices
    expect(m.wallVertexCount).toBe(24)
    // caps: 2 triangles top + 2 bottom
    expect(m.triangles.length / VOLUME_STRIDE - m.wallVertexCount).toBe(12)
    const v = m.volumes[0]!
    expect(v.bottomM).toBeCloseTo(4500 * FT_TO_M)
    expect(v.topM).toBeCloseTo(9500 * FT_TO_M)
    expect(v.approx).toBe(true) // FL without QNH
    // every vertex is near the origin (relative coordinates)
    for (let i = 0; i < m.triangles.length; i += VOLUME_STRIDE) {
      expect(Math.abs(m.triangles[i]!)).toBeLessThan(1e-3)
      expect(Math.abs(m.triangles[i + 1]!)).toBeLessThan(1e-3)
    }
  })

  it('GND volume: floor below the terrain, only a ceiling cap, no floor outline', () => {
    const m = buildAirspaceMesh(planAirspaceMesh([ctr]), null, origin)
    expect(m.triangles.length / VOLUME_STRIDE - m.wallVertexCount).toBe(6)
    const zs: number[] = []
    for (let i = 0; i < m.wallVertexCount; i++) zs.push(m.triangles[i * VOLUME_STRIDE + 2]!)
    expect(Math.min(...zs)).toBe(GROUND_FLOOR_M)
    // lines: 4 ceiling segments + 4 corner posts = 16 vertices
    expect(m.lines.length / VOLUME_STRIDE).toBe(16)
    expect(m.volumes[0]!.bottomM).toBe(-Infinity)
  })

  it('AGL volume: densified edges, ceiling follows the ground', () => {
    const plan = planAirspaceMesh([nra], { aglEdgeM: 200 })
    const n = plan.groundPoints.length / 2
    expect(n).toBeGreaterThan(4)
    const ground = new Float32Array(n).map((_, i) => 400 + i)
    const m = buildAirspaceMesh(plan, ground, origin)
    expect(m.volumes[0]!.approx).toBe(true) // stands on the smoothed, drawn terrain
    expect(m.volumes[0]!.topM).toBeCloseTo(400 + n - 1 + 2000 * FT_TO_M, 3)
    // unknown ground: over sea level
    expect(buildAirspaceMesh(plan, null, origin).volumes[0]!.topM).toBeCloseTo(2000 * FT_TO_M, 3)
  })

  it('include() filters features; colours come from the shared palette', () => {
    const plan = planAirspaceMesh([tma, ctr], { include: (p) => p.type === 'CTR' })
    expect(plan.volumes.map((v) => v.meta.name)).toEqual(['X CTR'])
    const m = buildAirspaceMesh(plan, null, origin)
    const c = rgbaUnit(airspaceVolumeColor('D', 'CTR'))
    expect(Array.from(m.triangles.slice(3, 7)).map((x) => +x.toFixed(4))).toEqual(c.map((x) => +x.toFixed(4)))
  })

  it('holes get walls and are cut out of the caps', () => {
    const outer = [[11, 47], [11.2, 47], [11.2, 47.2], [11, 47.2], [11, 47]]
    const hole = [[11.05, 47.05], [11.15, 47.05], [11.15, 47.15], [11.05, 47.15], [11.05, 47.05]]
    const m = buildAirspaceMesh(planAirspaceMesh([feature({ class: 'C', type: 'TMA', lower: '3000ft MSL', lower_ft: 3000, upper: '5000ft MSL', upper_ft: 5000 }, [outer, hole])]), null, origin)
    expect(m.wallVertexCount).toBe(48)
    // a square ring with a square hole triangulates into 8 triangles per cap
    expect(m.triangles.length / VOLUME_STRIDE - m.wallVertexCount).toBe(48)
  })

  it('MultiPolygon and bad geometry', () => {
    const multi: VolumeFeature = { geometry: { type: 'MultiPolygon', coordinates: [square(11, 47, 0.1), square(12, 47, 0.1)] }, properties: { class: 'R', type: 'R', lower: 'GND', lower_ft: 0, upper: '3000ft MSL', upper_ft: 3000 } }
    const point: VolumeFeature = { geometry: { type: 'Point', coordinates: [11, 47] }, properties: {} }
    const m = buildAirspaceMesh(planAirspaceMesh([multi, point]), null, origin)
    expect(m.volumes.length).toBe(1)
    expect(m.wallVertexCount).toBe(48)
  })

  it('palette strings to GPU colours: rgba() and hex', () => {
    expect(rgbaUnit('rgba(255, 0, 51, 0.5)')).toEqual([1, 0, 0.2, 0.5])
    expect(rgbaUnit('#e040fb')).toEqual([224 / 255, 64 / 255, 251 / 255, 1])
    expect(rgbaUnit('#ffffff80')[3]).toBeCloseTo(128 / 255)
  })
  it('danger areas use the restricted colour', () => {
    expect(airspaceVolumeColor('D', 'D')).toBe(AIRSPACE_COLORS.rBorder)
    expect(airspaceVolumeColor('E', 'RMZ')).toBe(AIRSPACE_COLORS.gBorder)
  })
})

describe('camera3d', () => {
  it('holds the zoom exactly while the aircraft moves, with the centre on the view axis', () => {
    // like MapLibre: zoom from the distance camera - centre in mercator units
    const solver = (from: CameraPose) => (to: { lng: number; lat: number; altM: number }) => {
      const s = 1 / metresPerMercUnit(to.lat)
      return { to, zoom: Math.log2(1 / Math.hypot(mercX(to.lng) - mercX(from.lng), mercY(to.lat) - mercY(from.lat), (from.altM - to.altM) * s)) }
    }
    const pose = (lat: number, altM: number) => cameraPose('chase', { lng: 11.5, lat, altM, trackDeg: 30 })
    const first = cameraAtHeldZoom('chase', pose(47, 1000), null, solver(pose(47, 1000)))
    for (const [lat, alt] of [[47.01, 1010], [47.3, 1500], [48, 900]] as const) {
      const p = pose(lat, alt), cam = cameraAtHeldZoom('chase', p, first.zoom, solver(p))
      expect(cam.zoom).toBe(first.zoom)
      expect(solver(p)(cam.to).zoom).toBeCloseTo(first.zoom, 6)
      expect(localDistanceM(p.lng, p.lat, cam.to.lng, cam.to.lat) / (p.altM - cam.to.altM)).toBeCloseTo(Math.tan((p.pitch * Math.PI) / 180), 1)
    }
    const far = pose(62, 1000)
    expect(cameraAtHeldZoom('chase', far, first.zoom, solver(far)).zoom).not.toBe(first.zoom)
  })
  const ac = { lng: 11, lat: 47, altM: 2000, trackDeg: 90 }
  it('chase sits behind (opposite the track) and above', () => {
    const p = cameraPose('chase', ac)
    expect(p.lng).toBeLessThan(ac.lng)
    expect(p.lat).toBeCloseTo(ac.lat, 5)
    expect(p.altM).toBeGreaterThan(ac.altM)
    expect(p.bearing).toBe(90)
  })
  it('pilot view is at the aircraft, just above it (not inside the route ribbon)', () => {
    const p = cameraPose('pilot', ac)
    expect(p.lng).toBe(ac.lng); expect(p.altM - ac.altM).toBeGreaterThan(5); expect(p.altM - ac.altM).toBeLessThan(30)
  })
  it('stays above the ground under the camera', () => {
    expect(cameraPose('chase', ac, { groundAtCameraM: 2500 }).altM).toBe(2500 + CAMERA_MIN_AGL_M)
  })
  it('lerp takes the short way round', () => {
    const a = cameraPose('chase', { ...ac, trackDeg: 350 }), b = cameraPose('chase', { ...ac, trackDeg: 10 })
    expect(lerpPose(a, b, 0.5).bearing).toBeCloseTo(0, 6)
    expect(headingDelta(350, 10)).toBe(20)
  })
  it('track: GPS when moving, else the last one', () => {
    expect(cameraTrack(80, 123, 10)).toBe(123)
    expect(cameraTrack(1, 300, 10)).toBe(10)
    expect(cameraTrack(1, 300, null)).toBe(0)
  })
})

describe('pathMesh', () => {
  const wps = [
    { lng: 11, lat: 47, elevationFt: 1900 },
    { lng: 11.5, lat: 47.1 },
    { lng: 12, lat: 47 , elevationFt: 1500 },
  ]
  it('route climbs from the departure, holds leg levels, descends to the arrival', () => {
    const pts = routePath3d(wps, [{ altFt: 6500 }, { altFt: 4500 }], 3500)
    expect(pts[0]!.altM).toBeCloseTo(1900 * FT_TO_M, 0)
    expect(pts[pts.length - 1]!.altM).toBeCloseTo(1500 * FT_TO_M, 0)
    const maxFt = Math.max(...pts.map((p) => p.altM / FT_TO_M))
    expect(maxFt).toBeCloseTo(6500, 0)
    // distances never go backwards
    for (let i = 1; i < pts.length; i++) expect(pts[i]!.at!).toBeGreaterThanOrEqual(pts[i - 1]!.at!)
    // the second turning point is on the route
    expect(pts.some((p) => Math.abs(p.lng - 11.5) < 1e-6 && Math.abs(p.lat - 47.1) < 1e-6)).toBe(true)
  })
  it('a single waypoint is no path', () => {
    expect(routePath3d([wps[0]!], [], 3500)).toEqual([])
  })
  it('ribbon, drop lines and aircraft give whole triangles', () => {
    const o: [number, number] = [mercX(11), mercY(47)]
    const pts = routePath3d(wps, [], 3500)
    const r = pathRibbon(pts, o, '#e040fb')
    expect(r.length % (VOLUME_STRIDE * 3)).toBe(0)
    expect(r.length).toBeGreaterThan(0)
    const d = dropLines(pts, new Float32Array(pts.length).fill(300), o, '#fff')
    expect(d.length % (VOLUME_STRIDE * 3)).toBe(0)
    const a = aircraftSymbol(11, 47, 1000, 45, o, '#fff', 100)
    expect(a.length).toBe(4 * 36 * VOLUME_STRIDE)
    const withShadow = aircraftSymbol(11, 47, 1000, 45, o, '#fff', 100, 800)
    expect(withShadow.length).toBe((4 * 36 + 18) * VOLUME_STRIDE)
    const dense = densifyPath(pts, 1000)
    expect(dense.length).toBeGreaterThan(pts.length)
    const curtain = pathCurtain(dense, new Float32Array(dense.length).fill(500), o, '#e040fb')
    expect(curtain.length).toBe((dense.length - 1) * 6 * VOLUME_STRIDE)
  })
})

describe('PmtilesDem.elevationsM', () => {
  it('groups points per tile, reads each tile once, NaN outside coverage', async () => {
    const dem = new PmtilesDem({ getKey: () => 'x', getBytes: async () => { throw new Error('unused') } })
    const reads: string[] = []
    const d = dem as unknown as { getHeader: () => Promise<unknown>; tile: (z: number, x: number, y: number) => Promise<Int16Array | null> }
    d.getHeader = async () => ({ minLon: 10, minLat: 46, maxLon: 13, maxLat: 48, maxZoom: 10, tileType: 2 })
    d.tile = async (z, x, y) => { reads.push(`${z}/${x}/${y}`); return new Int16Array(256 * 256).fill(x % 7 * 100) }
    const pts = [11, 47, 11.0001, 47.0001, 12.5, 47.5, 20, 47]
    const out = await dem.elevationsM(pts, { maxZoom: 9 })
    expect(out.length).toBe(4)
    expect(out[0]).toBe(out[1])
    expect(Number.isNaN(out[3]!)).toBe(true)
    expect(new Set(reads).size).toBe(reads.length)
    expect(reads.every((k) => k.startsWith('9/'))).toBe(true)
  })
})

import { parseView3dSettings, VIEW3D_DEFAULTS, levelBandM } from './view3dSettings'
import { masts } from './pathMesh'

describe('view3dSettings', () => {
  it('defaults on garbage', () => {
    expect(parseView3dSettings('not json')).toEqual(VIEW3D_DEFAULTS)
    expect(parseView3dSettings({ exaggeration: 7, view: 'drone', levelBandFt: 3 })).toEqual(VIEW3D_DEFAULTS)
  })
  it('keeps valid values', () => {
    const s = parseView3dSettings(JSON.stringify({ exaggeration: 2, view: 'pilot', caps: false, levelBand: true, levelBandFt: 2500, buildings: false }))
    expect(s).toMatchObject({ exaggeration: 2, view: 'pilot', caps: false, levelBand: true, levelBandFt: 2500, buildings: false, peaks: true })
  })
  it('level band: own altitude first, else planned levels, else none', () => {
    const on = { levelBand: true, levelBandFt: 1000 }
    expect(levelBandM(on, 5000, [3000])).toEqual([4000 * 0.3048, 6000 * 0.3048])
    expect(levelBandM(on, null, [3000, 4500])).toEqual([2000 * 0.3048, 5500 * 0.3048])
    expect(levelBandM(on, null, [])).toBeNull()
    expect(levelBandM({ levelBand: false, levelBandFt: 1000 }, 5000, [])).toBeNull()
  })
})

describe('masts', () => {
  it('two crossed quads plus a tip marker per structure; none when the tip is not above the base', () => {
    const o: [number, number] = [mercX(11), mercY(47)]
    const m = masts([{ lng: 11, lat: 47, baseM: 500, topM: 700, color: '#a80000' }, { lng: 11, lat: 47, baseM: 500, topM: 400, color: '#a80000' }], o)
    expect(m.length / VOLUME_STRIDE).toBe(12 + 12)
  })
})

import { landmarkModels, MODELLED_LANDMARKS } from './pathMesh'

describe('landmarkModels', () => {
  it('every modelled kind gives whole triangles, tallest at its height', () => {
    const o: [number, number] = [mercX(11), mercY(47)]
    for (const kind of MODELLED_LANDMARKS) {
      const m = landmarkModels([{ kind, lng: 11, lat: 47, baseM: 500, heightM: 30 }], o)
      expect(m.length % (VOLUME_STRIDE * 3)).toBe(0)
      let top = -Infinity, bottom = Infinity
      for (let i = 2; i < m.length; i += VOLUME_STRIDE) { top = Math.max(top, m[i]!); bottom = Math.min(bottom, m[i]!) }
      expect(bottom).toBe(500)
      expect(top).toBeGreaterThanOrEqual(530 - 1e-6)
      expect(top).toBeLessThanOrEqual(500 + 30 * 1.1 + 1e-6)
    }
  })
})

import { flownPath3d, flownAtTime } from './pathMesh'

describe('flown track in 3D', () => {
  const pts = [
    { lat: 47, lng: 11, altFt: 2000, trkDeg: 350, spdKts: 80, elapsedMs: 0 },
    { lat: 47.01, lng: 11, altFt: 3000, trkDeg: 10, spdKts: 90, elapsedMs: 60_000 },
    { lat: 47.02, lng: 11, altFt: NaN, trkDeg: 10, spdKts: 90, elapsedMs: 120_000 },
    { lat: 47.03, lng: 11, altFt: 3500, trkDeg: 10, spdKts: 90, elapsedMs: 180_000 },
    { lat: 47.04, lng: 11, altFt: 3600, trkDeg: 10, spdKts: 90, elapsedMs: 240_000 },
    { lat: 47.2, lng: 11.2, altFt: 4000, trkDeg: 40, spdKts: 95, elapsedMs: 900_000, gapBefore: true },
    { lat: 47.21, lng: 11.2, altFt: 4000, trkDeg: 40, spdKts: 95, elapsedMs: 960_000 },
  ]
  it('splits at missing altitude and at recording gaps, at recorded heights', () => {
    const pieces = flownPath3d(pts)
    expect(pieces.length).toBe(3)
    expect(pieces[0]![1]!.altM).toBeCloseTo(3000 * FT_TO_M)
  })
  it('thins long tracks but keeps the ends', () => {
    const long = Array.from({ length: 10_000 }, (_, i) => ({ lat: 47 + i * 1e-4, lng: 11, altFt: 2000 + i, trkDeg: 0, spdKts: 90, elapsedMs: i * 1000 }))
    const [p] = flownPath3d(long, 500)
    expect(p!.length).toBeLessThanOrEqual(501)
    expect(p![p!.length - 1]!.altM).toBeCloseTo((2000 + 9999) * FT_TO_M)
  })
  it('interpolates position, altitude and track (the short way round) in time', () => {
    const a = flownAtTime(pts, 30_000)!
    expect(a.lat).toBeCloseTo(47.005, 6)
    expect(a.altFt).toBeCloseTo(2500)
    expect(a.trackDeg).toBeCloseTo(0, 6)
    expect(flownAtTime(pts, -5)!.lat).toBe(47)
    expect(flownAtTime(pts, 1e9)!.lat).toBe(47.21)
    // across a gap: holds the last point before it
    expect(flownAtTime(pts, 500_000)!.lat).toBe(47.04)
  })
})

describe('pathAirspace', () => {
  const box = (name: string, w: number, e: number, lower: string, lowerFt: number, upper: string, upperFt: number, freq?: number): VolumeFeature => ({
    geometry: { type: 'Polygon', coordinates: [[[w, 47], [e, 47], [e, 48], [w, 48], [w, 47]]] },
    properties: { name, class: 'D', type: 'CTR', lower, lower_ft: lowerFt, upper, upper_ft: upperFt, ...(freq ? { frequencies: [{ freq_mhz: freq }] } : {}) },
  })
  const feats = [
    box('CTR', 11.2, 11.4, 'SFC', 0, '4500ft MSL', 4500, 120.1),
    box('TMA', 11.1, 11.8, '4000ft MSL', 4000, 'FL100', 10000),
    box('LOW', 11.6, 11.7, 'SFC', 0, '1000ft AGL', 1000),
    box('CTR', 11.2, 11.4, 'SFC', 0, '4500ft MSL', 4500, 120.1), // the same area, published twice
  ]
  const vols = airspaceVolumes(buildAirspaceMesh(planAirspaceMesh(feats), null, [0, 0]).volumes, feats)
  const path = (altFt: number) => densifyPath([{ lng: 11, lat: 47.5, altM: altFt * FT_TO_M, at: 0 }, { lng: 12, lat: 47.5, altM: altFt * FT_TO_M, at: 40 }], 300)

  it('keeps the outline and the frequency', () => {
    expect(vols.map((v) => v.freq)).toEqual(['120.100', undefined, undefined, '120.100'])
  })
  it('finds what a path enters at its altitude, in order', () => {
    const p = path(3000)
    const c = pathCrossings(p, [], vols)
    expect(c.map((x) => x.volume.name)).toEqual(['CTR', 'CTR'])
    expect(c[0]!.enterAt).toBeGreaterThanOrEqual(8); expect(c[0]!.enterAt).toBeLessThan(8.3)
    expect(crossingsAt(c, 0)).toMatchObject({ inside: [], next: { volume: { name: 'CTR' } } })
    expect(crossingsAt(c, 12).inside).toHaveLength(1) // not listed twice
    expect(crossingsAt(c, 12).next).toBeNull()
    // highest floor first, whatever was entered last
    expect(crossingsAt(pathCrossings(path(4200), [], vols), 12).inside.map((v) => v.name)).toEqual(['TMA', 'CTR'])
  })
  it('counts the exact floor as inside, and names the next one beyond the current', () => {
    const c = pathCrossings(path(4000), [], vols)
    expect(crossingsAt(c, 5)).toMatchObject({ inside: [{ name: 'TMA' }], next: { volume: { name: 'CTR' } } })
  })
  it('lifts AGL limits by the terrain under the path', () => {
    const p = path(3000)
    const names = (g: number) => pathCrossings(p, new Float32Array(p.length).fill(g), vols).map((x) => x.volume.name)
    expect(names(0)).not.toContain('LOW')
    expect(names(700)).toContain('LOW') // 700 m + 1,000 ft is above 3,000 ft
  })
  it('stacks what lies over a point from the top down', () => {
    expect(volumeStack(vols, 11.3, 47.5, null).map((v) => v.name)).toEqual(['TMA', 'CTR'])
    expect(volumeStack(vols, 10, 47.5, null)).toEqual([])
  })
  it('names a volume by type and class when its name is only a letter', () => {
    expect(volumeTitle({ name: 'LOWI 1', type: 'TMA', cls: 'D' })).toEqual({ title: 'LOWI 1', kind: 'TMA D' })
    expect(volumeTitle({ name: 'C', type: 'CTA', cls: 'E' })).toEqual({ title: 'CTA E', kind: '' })
    expect(volumeTitle({ name: 'NORDPARK', type: 'TRA', cls: 'TRA' }).kind).toBe('TRA')
  })
  it('measures the distance to a route', () => {
    const route = [{ lng: 11, lat: 47 }, { lng: 12, lat: 47 }]
    expect(distanceToPathM(11.5, 47.1, route) / 1000).toBeCloseTo(11.05, 1)
    expect(distanceToPathM(11.5, 47.1, [])).toBe(Infinity)
  })
})

describe('path in front of the followed aircraft', () => {
  it('is see-through up to the aircraft and solid beyond it', () => {
    for (const d of [1450, 10_000]) { const [a, b] = clearDepthsM(d); expect(a).toBeGreaterThan(d); expect(b).toBeLessThan(2 * d) }
    expect(clearDepthsM(0)[1]).toBeGreaterThan(100) // cockpit
  })
})

describe('far airspace fade', () => {
  it('is gone before the edge of what was built, and never fades the view centre', () => {
    for (const [centre, built] of [[4_000, 120_000], [60_000, 120_000], [235_000, 400_000], [500_000, 400_000]] as const) {
      const [from, to] = fadeDistancesM(centre, built)
      expect(to).toBeLessThan(centre + built)
      expect(from).toBeLessThan(to)
      expect(to).toBeGreaterThan(centre)
    }
  })
  it('never starts before the view centre, however far out the camera is', () => {
    for (const m of [0, 3_000, 50_000, 400_000]) {
      const [a, b, c, d] = fadeDistancesM(m)
      expect(a).toBeGreaterThan(m); expect(b).toBeGreaterThan(a); expect(c).toBeGreaterThanOrEqual(m); expect(d).toBeGreaterThan(c)
    }
  })
})

describe('camera lifted over terrain', () => {
  it('looks down so that the aircraft keeps its place in the picture', () => {
    const ac = { lng: 11.5, lat: 47.3, altM: 1000, trackDeg: 60 }
    const free = cameraPose('chase', ac, { groundAtCameraM: 500 })
    const lifted = cameraPose('chase', ac, { groundAtCameraM: 1900 })
    const depression = (c: { altM: number }) => (Math.atan2(c.altM - ac.altM, 1400) * 180) / Math.PI
    expect(free.pitch).toBe(80)
    expect(lifted.altM).toBe(1900 + CAMERA_MIN_AGL_M)
    expect(depression(lifted) - (90 - lifted.pitch)).toBeCloseTo(depression(free) - (90 - free.pitch), 5)
  })
  it('the map centre lies on the view axis', () => {
    const pose = cameraPose('chase', { lng: 11.5, lat: 47.3, altM: 1000, trackDeg: 90 })
    const c = poseCentre('chase', pose)
    const along = localDistanceM(pose.lng, pose.lat, c.lng, c.lat)
    expect((Math.atan2(along, pose.altM - c.altM) * 180) / Math.PI).toBeCloseTo(pose.pitch, 1)
    expect(metresPerPxAtAircraft('overview', 500)).toBeGreaterThan(metresPerPxAtAircraft('chase', 500))
  })
})

describe('pointAlongPath (route preview position)', () => {
  const pts = [
    { lng: 11, lat: 47, altM: 600, at: 0 },
    { lng: 11.1, lat: 47, altM: 2000, at: 4 },
    { lng: 11.1, lat: 47, altM: 2500, at: 4 },   // level step at a turning point
    { lng: 11.1, lat: 47.1, altM: 2500, at: 10 },
  ]
  it('interpolates position and altitude', () => {
    const p = pointAlongPath(pts, 2)!
    expect(p.lng).toBeCloseTo(11.05, 6)
    expect(p.altFt).toBeCloseTo(1300 / 0.3048, 3)
    expect(p.trackDeg).toBeCloseTo(90, 0)
  })
  it('after a level step the track is the next leg, not the zero-length step', () => {
    const p = pointAlongPath(pts, 6)!
    expect(p.trackDeg).toBeLessThan(5)
    expect(p.altFt).toBeCloseTo(2500 / 0.3048, 3)
  })
  it('clamps to the ends; too short a path gives nothing', () => {
    expect(pointAlongPath(pts, 99)!.lat).toBeCloseTo(47.1, 6)
    expect(pointAlongPath([pts[0]!], 0)).toBeNull()
  })
})

describe('featureNear', () => {
  const f: VolumeFeature = { geometry: { type: 'MultiPolygon', coordinates: [[[[11, 47], [11.1, 47], [11.1, 47.1], [11, 47]]], [[[12, 47], [12.1, 47], [12.1, 47.1], [12, 47]]]] } }
  it('counts every polygon, and the inside of the box', () => {
    expect(featureNear(f, 12.2, 47.05, 10_000)).toBe(true)
    expect(featureNear(f, 12.5, 47.05, 10_000)).toBe(false)
    expect(featureNear(f, 11.5, 47.05, 0)).toBe(true)
  })
  it('uses the feature bbox when there is one; no polygon is never near', () => {
    expect(featureNear({ ...f, bbox: [20, 47, 21, 48] }, 11, 47, 1000)).toBe(false)
    expect(featureNear({ geometry: { type: 'Point', coordinates: [11, 47] } }, 11, 47, 1e6)).toBe(false)
  })
})

describe('nearestSpots', () => {
  const at = (lng: number, kind = 'tower') => ({ geometry: { type: 'Point', coordinates: [lng, 47] }, properties: { kind } })
  it('nearest first, each position once, and asks no further than needed', () => {
    let asked = 0
    const out = nearestSpots([at(11.3), at(11.1), at(11.1), at(11.2), at(11.4)], { lng: 11, lat: 47 }, 2, (s) => { asked++; return s.lng !== 11.1 })
    expect(out.map((s) => s.lng)).toEqual([11.2, 11.3])
    expect(asked).toBe(4) // both at 11.1, 11.2, 11.3: never 11.4
  })
})

describe('sceneTags', () => {
  const vol = (index: number, name: string, type: string, cls: string, lng: number): VolumeMeta => ({
    index, name, type, cls, lowerText: 'SFC', upperText: '4500ft MSL', lower: limit3d('SFC', 0, null), upper: limit3d('4500ft MSL', 4500, null),
    bottomM: -Infinity, topM: 1400, approx: false, labelLng: lng, labelLat: 47, bbox: [lng, 47, lng, 47], featureIndex: index,
  })
  const ads = aerodromeTags([
    { geometry: { type: 'Point', coordinates: [11.05, 47] }, properties: { icao: 'LOWI', name: 'INNSBRUCK', type: 'AD', elevation_ft: 1907, towered: true } },
    { geometry: { type: 'Point', coordinates: [11.01, 47] }, properties: { icao: '', name: 'Meadow', type: 'AD' } },
    { geometry: { type: 'Point', coordinates: [11.01, 47] }, properties: { icao: 'LOXX', name: 'Hospital', type: 'HP' } },
  ])
  const tags = (hot: number[]) => sceneTags({
    centre: { lng: 11, lat: 47 }, hot: new Set(hot), aerodromes: ads, traffic: [],
    volumes: [vol(0, 'TMA', 'TMA', 'C', 11), vol(1, 'CTR', 'CTR', 'D', 11.1), vol(2, 'FAR', 'CTR', 'D', 13), vol(3, 'CTR', 'CTR', 'D', 11.1)],
  }).map((t) => t.title)
  it('towered aerodromes, then airspace by what restricts, then other fields; no heliports, doubles or far ones', () => {
    expect(tags([])).toEqual(['LOWI', 'CTR', 'TMA', 'Meadow'])
  })
  it('what is being entered comes first, however far', () => {
    expect(tags([2])[0]).toBe('FAR')
  })
  it('limits read the same everywhere', () => {
    expect(limitsText({ lowerText: '7000ft MSL', upperText: 'FL125', approx: true })).toBe('7000 ft MSL – FL125 ≈')
    expect(limitsText({ lowerText: '1000 ft AGL', upperText: '2500FT AMSL', approx: false })).toBe('1000 ft AGL – 2500 ft AMSL')
  })
})

describe('Scene3dLayer after a lost WebGL context', () => {
  /** A WebGL stand-in: every call works; uploads are recorded. */
  const fakeGl = () => {
    const uploads: number[] = []
    const gl = new Proxy({}, { get: (_t, k) => (k === 'bufferData' ? (_a: unknown, d: Float32Array) => { uploads.push(d.length) } : typeof k === 'string' && k === k.toUpperCase() ? 1 : () => ({})) })
    return { gl: gl as WebGL2RenderingContext, uploads }
  }
  const map = { triggerRepaint: () => {} } as never
  it('uploads all geometry again when the same layer is added to the new context', () => {
    const layer = new Scene3dLayer()
    layer.setGeometry({ route: new Float32Array(VOLUME_STRIDE * 3) }, [0, 0]) // before it is on the map
    const first = fakeGl(), second = fakeGl()
    layer.onAdd(map, first.gl)
    layer.setGeometry({ airspaceTriangles: new Float32Array(VOLUME_STRIDE * 9), wallVertexCount: 6, aircraft: new Float32Array(0) }, [0, 0])
    expect(first.uploads).toEqual([3, 6, 3].map((n) => n * VOLUME_STRIDE))
    layer.onAdd(map, second.gl)
    expect(second.uploads).toEqual([3, 6, 3].map((n) => n * VOLUME_STRIDE))
  })
})
