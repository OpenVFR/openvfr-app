/**
 * Terrain gaps are unknown ground, not 0 ft: a sample without an elevation becomes a gap (noData) that the MSA and
 * terrain clearance treat conservatively (the higher known neighbour, or the terrain grid's cell maximum), while sea
 * the grid confirms stays 0 ft and is not a gap.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { zlibSync } from 'fflate'
import { MEF_NODATA, parseMef } from './mefGrid'
import {
  fetchTerrainProfile, terrainProfileFromLookup, fillTerrainGaps, resolveTerrainGaps, terrainGapNm, terrainForMsa,
  computeMsaProfile, applyTerrainToBands, terrainForLimits, type TerrainPoint,
} from './virtualRadarCalc'
import { carryLookaheadTerrain } from './lookaheadTerrain'
import { advancePosition } from './routeCalc'

// A grid over lng 15.0-15.5 at 60N: land (1 200 ft cells) west of 15.2, open sea (no data) from 15.2 to 15.4, then a
// strip of 0 ft cells (coast) east of 15.4.
function grid(seaMasked = true) {
  const cell = 1 / 240
  const cols = 120, rows = 40
  const west = 15, north = 60.08
  const codes = new Uint8Array(cols * rows)
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const lng = west + (c + 0.5) * cell
    codes[r * cols + c] = lng < 15.2 ? 12 : lng < 15.4 ? MEF_NODATA : 0
  }
  const head = new ArrayBuffer(48)
  const dv = new DataView(head)
  new Uint8Array(head).set([0x4f, 0x4d, 0x45, 0x46]); dv.setUint8(4, 1); dv.setUint8(5, seaMasked ? 1 : 0); dv.setUint16(6, 100, true)
  dv.setUint32(8, cols, true); dv.setUint32(12, rows, true)
  dv.setFloat64(16, west, true); dv.setFloat64(24, north, true); dv.setFloat64(32, cell, true); dv.setFloat64(40, cell, true)
  const body = zlibSync(codes)
  const out = new Uint8Array(48 + body.length); out.set(new Uint8Array(head)); out.set(body, 48)
  return parseMef(out)!
}

const route = [{ lat: 60, lng: 15.0, name: 'A' }, { lat: 60, lng: 15.5, name: 'B' }]   // ~15 NM east
const NM = 0.5 * Math.cos((60 * Math.PI) / 180) * 60 // ≈ 15 NM, the route length
const at = (lng: number) => Math.round(((lng - 15) / 0.5) * NM * 100) / 100

describe('fetchTerrainProfile: a sample the elevation API has no value for', () => {
  const realFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = realFetch })
  /** API answering metres per sample index; null = no value. */
  const api = (elev: (i: number, n: number) => number | null) => {
    globalThis.fetch = vi.fn(async (u: string) => {
      const n = new URL(u, 'http://x').searchParams.get('locations')!.split('|').length
      return new Response(JSON.stringify({ status: 'OK', results: Array.from({ length: n }, (_, i) => ({ elevation: elev(i, n) })) }), { status: 200 })
    }) as unknown as typeof fetch
  }

  it('is a gap (noData) at the higher known neighbour, not 0 ft', async () => {
    // 300 m before the gap, 100 m after it.
    api((i, n) => (i === Math.floor(n / 2) ? null : i < n / 2 ? 300 : 100))
    const pts = await fetchTerrainProfile(route, '')
    const gap = pts.filter((p) => p.noData)
    expect(gap).toHaveLength(1)
    expect(gap[0]!.elevFt).toBe(Math.round(300 * 3.28084))
    expect(pts.filter((p) => !p.noData).every((p) => p.elevFt > 0)).toBe(true)
  })

  it('the MSA over a gap is built on the higher neighbour, not on 0 ft', async () => {
    api((i, n) => (i >= n - 3 ? null : 600))
    const pts = await fetchTerrainProfile(route, '')
    const msa = computeMsaProfile(pts, { abeamNm: 1 })
    // 600 m = 1 969 ft, + 800 ft clearance, rounded up to 100 ft
    expect(msa[msa.length - 1]!.msaFt).toBe(Math.ceil((Math.round(600 * 3.28084) + 800) / 100) * 100)
  })
})

describe('fillTerrainGaps / terrainProfileFromLookup', () => {
  it('takes the higher of the known neighbours on both sides (not just the last one)', () => {
    const pts: TerrainPoint[] = [
      { distNm: 0, elevFt: 100 }, { distNm: 1, elevFt: 0, noData: true }, { distNm: 2, elevFt: 0, noData: true }, { distNm: 3, elevFt: 900 },
    ]
    expect(fillTerrainGaps(pts).map((p) => p.elevFt)).toEqual([100, 900, 900, 900])
    expect(fillTerrainGaps(pts).map((p) => !!p.noData)).toEqual([false, true, true, false])
  })
  it('the DEM path does too', async () => {
    const samples = [0, 1, 2].map((d) => ({ distNm: d, lat: 60, lng: 15 + d }))
    const out = await terrainProfileFromLookup(samples, { elevationFt: async (_lat, lng) => (lng === 15 ? 100 : lng === 17 ? 900 : null) })
    expect(out.map((p) => p.elevFt)).toEqual([100, 900, 900])
    expect(out[1]!.noData).toBe(true)
  })
})

describe('resolveTerrainGaps with the terrain grid', () => {
  const g = grid()
  const gapAt = (lng: number): TerrainPoint => ({ distNm: at(lng), elevFt: 500, noData: true })

  it('open sea (no data inside the grid) is real sea level: 0 ft and no gap, so no "no terrain" badge', () => {
    const pts = [{ distNm: 0, elevFt: 500 }, gapAt(15.25), gapAt(15.3), gapAt(15.35), { distNm: at(15.5), elevFt: 0 }]
    const out = resolveTerrainGaps(route, pts, [g])
    expect(out.slice(1, 4)).toEqual([{ distNm: at(15.25), elevFt: 0 }, { distNm: at(15.3), elevFt: 0 }, { distNm: at(15.35), elevFt: 0 }])
    expect(terrainGapNm(out)).toBe(0)
  })
  it('in a grid built without the land mask, no data may be a DEM void over land: the gap stays', () => {
    const pts = [{ distNm: 0, elevFt: 500 }, gapAt(15.3), { distNm: at(15.5), elevFt: 0 }]
    expect(resolveTerrainGaps(route, pts, [grid(false)])[1]).toEqual(gapAt(15.3))
  })
  it('a 0 ft cell (coast at sea level) is sea level too', () => {
    const out = resolveTerrainGaps(route, [{ distNm: 0, elevFt: 500 }, gapAt(15.45)], [g])
    expect(out[1]).toEqual({ distNm: at(15.45), elevFt: 0 })
  })
  it('over land the gap takes the cell maximum and stays a gap', () => {
    const out = resolveTerrainGaps(route, [{ distNm: 0, elevFt: 300 }, gapAt(15.1)], [g])
    expect(out[1]).toEqual({ distNm: at(15.1), elevFt: 1200, noData: true, elevIsMax: true })
    // idempotent, and unchanged input comes back as is
    expect(resolveTerrainGaps(route, out, [g])).toBe(out)
  })
  it('outside every grid, or without one: unchanged', () => {
    const pts = [{ distNm: 0, elevFt: 300 }, gapAt(15.1)]
    expect(resolveTerrainGaps(route, pts, [])).toBe(pts)
    const far = [{ lat: 50, lng: 5 }, { lat: 50, lng: 5.5 }]
    expect(resolveTerrainGaps(far, pts, [g])).toBe(pts)
  })
  it('terrainForLimits: without samples the grid bounds the ceiling, and no floor sits on its maxima', () => {
    const pts = terrainForLimits(route, [], [g])
    const land = pts.find((p) => p.elevFt === 1200)!
    expect(land).toMatchObject({ noData: true, elevIsMax: true })
    const b = { entryNm: land.distNm, exitNm: land.distNm, lower_ft: 500, upper_ft: 1000, lowerAgl: true, upperAgl: true }
    expect(applyTerrainToBands([b], pts)[0]).toMatchObject({ lower_ft: 500, upper_ft: 2200 })
    expect(terrainForLimits(route, [], [])).toEqual([])
  })
  it('terrainForMsa uses the settled samples', () => {
    const t = terrainForMsa(route, [{ distNm: 0, elevFt: 300 }, gapAt(15.3), { distNm: at(15.5), elevFt: 0 }], [g], null, false)
    expect(t.pts[1]).toEqual({ distNm: at(15.3), elevFt: 0 })
  })
})

describe('gaps elsewhere', () => {
  it('an AGL floor over a gap sits on sea level (the gap value is only an upper bound); the ceiling on the gap value', () => {
    const terrain: TerrainPoint[] = [{ distNm: 0, elevFt: 800 }, { distNm: 5, elevFt: 800, noData: true, elevIsMax: true }, { distNm: 10, elevFt: 800 }]
    const [r] = applyTerrainToBands([{ entryNm: 4, exitNm: 6, lower_ft: 1000, upper_ft: 2000, lowerAgl: true, upperAgl: true }], terrain)
    expect(r!.lower_ft).toBe(1000)
    expect(r!.upper_ft).toBe(2800)
  })
  it('the look-ahead carry keeps a gap a gap', () => {
    const end = advancePosition(59.5, 17, 90, 30)
    const prev = [{ lat: 59.5, lng: 17 }, { lat: end.lat, lng: end.lng }]
    const pts: TerrainPoint[] = Array.from({ length: 31 }, (_, i) => (i >= 10 && i <= 12 ? { distNm: i, elevFt: 400, noData: true as const } : { distNm: i, elevFt: 100 }))
    const p = advancePosition(59.5, 17, 90, 5)
    const s = advancePosition(p.lat, p.lng, 90, 30)
    const out = carryLookaheadTerrain(prev, pts, [{ lat: p.lat, lng: p.lng }, { lat: s.lat, lng: s.lng }])!
    expect(out.filter((q) => q.noData).map((q) => Math.round(q.distNm))).toEqual([5, 6, 7, 26, 27, 28, 29, 30])
  })
})

describe('MSA over known sea and over unknown ground (grid only: the elevation fetch failed)', () => {
  const g = grid()
  it('a route over the grid\'s open sea only still gets an MSA: the terrain clearance', () => {
    const sea = [{ lat: 60, lng: 15.25, name: 'S1' }, { lat: 60, lng: 15.35, name: 'S2' }]
    const t = terrainForMsa(sea, [], [g], null, true)
    expect(t.pts.length).toBeGreaterThan(0)
    expect(t.pts.every((p) => !p.noData && p.elevFt === 0)).toBe(true)
    // never 0 (unknown); at least the clearance over the sea (land within the abeam distance raises it)
    expect(computeMsaProfile(t.pts, null, [], t.corridorFt).every((p) => p.msaFt >= 800)).toBe(true)
    expect(computeMsaProfile(t.pts.map((p) => ({ ...p })), { abeamNm: 0.5 }).every((p) => p.msaFt === 800)).toBe(true)   // no corridor, sea only
  })
  it('the stretch of a route outside every grid is unknown (noData, MSA 0), never sea', () => {
    const leaving = [{ lat: 60, lng: 15.25, name: 'S' }, { lat: 60, lng: 15.9, name: 'OUT' }]
    const t = terrainForMsa(leaving, [], [g], null, true)
    const outside = t.pts.filter((p) => p.distNm > at(15.55))
    expect(outside.length).toBeGreaterThan(0)
    expect(outside.every((p) => p.noData)).toBe(true)
    const msa = computeMsaProfile(t.pts, null, [], t.corridorFt)
    const lastOut = msa[msa.length - 1]!
    expect(lastOut.msaFt).toBe(0)
    expect(terrainForMsa([{ lat: 61, lng: 16, name: 'X' }, { lat: 61, lng: 16.3, name: 'Y' }], [], [g], null, true).pts).toEqual([])   // nothing known at all
  })
  it('an unknown sample next to known sea stays unknown', () => {
    const pts: TerrainPoint[] = [{ distNm: 0, elevFt: 0 }, { distNm: 1, elevFt: 0, noData: true }]
    expect(computeMsaProfile(pts).map((p) => p.msaFt)).toEqual([800, 0])
  })
})

import { raiseGroundLine } from './virtualRadarCalc'
describe('raiseGroundLine', () => {
  // Cells of 0.01 deg (0.6 NM north-south); a 9,000 ft ridge between two samples in 2,000 ft valleys.
  const cells = Array.from({ length: 20 }, (_, r) => (r === 9 ? 90 : 20))
  const grid = { codes: Uint8Array.from(cells), cols: 1, rows: 20, west: 11.5, north: 47.2, cellLon: 1, cellLat: 0.01, unitFt: 100 }
  const wps = [{ lat: 47.16, lng: 12, name: 'A' }, { lat: 47.04, lng: 12, name: 'B' }] as never
  const pts = [{ distNm: 0, elevFt: 1950 }, { distNm: 3.6, elevFt: 1900 }, { distNm: 7.2, elevFt: 1950 }]
  it('adds the ridge between two samples and keeps the valleys', () => {
    const out = raiseGroundLine(wps, pts, [grid])
    expect(out.filter((p) => p.elevFt < 2000)).toEqual(pts)
    expect(out.filter((p) => p.elevFt === 9000)).toHaveLength(1)
    const ridge = out.find((p) => p.elevFt === 9000)!
    expect(ridge.distNm).toBeGreaterThan(2.9)
    expect(ridge.distNm).toBeLessThan(3.7)
  })
  it('returns the input when the grid says nothing new', () => {
    expect(raiseGroundLine(wps, pts, [])).toBe(pts)
    expect(raiseGroundLine(wps, pts, [{ ...grid, codes: new Uint8Array(20).fill(20) }])).toBe(pts)
  })
})
