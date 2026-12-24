import { describe, it, expect, vi, afterEach } from 'vitest'
import { carryLookaheadTerrain, carryRouteTerrain } from './lookaheadTerrain'
import { advancePosition } from './routeCalc'
import { fetchTerrainProfile } from './virtualRadarCalc'
import type { ElevationLookup } from './terrainDem'

const route = (lat: number, lng: number, trk: number, nm = 30) => {
  const end = advancePosition(lat, lng, trk, nm)
  return [{ lat, lng, name: 'Position' }, { lat: end.lat, lng: end.lng, name: 'end' }]
}
const pts = Array.from({ length: 31 }, (_, i) => ({ distNm: i, elevFt: i * 100 }))

describe('carryLookaheadTerrain', () => {
  const prev = route(59.5, 17.0, 90)

  it('shifts the samples by the distance flown along the same track', () => {
    const p = advancePosition(59.5, 17.0, 90, 2)
    const out = carryLookaheadTerrain(prev, pts, route(p.lat, p.lng, 90))!
    expect(out).not.toBeNull()
    expect(out[0].distNm).toBe(0)
    expect(out[0].elevFt).toBeCloseTo(200, -1)   // the old 2 NM ground is now under the aircraft
    const known = out.filter((q) => !q.noData), beyond = out.filter((q) => q.noData)
    expect(known[known.length - 1].distNm).toBeCloseTo(28, 1)
    // the 2 NM the old samples do not reach are unknown ground, to the end of the line
    expect(beyond.map((q) => Math.round(q.distNm))).toEqual([29, 30])
    expect(out.length).toBeGreaterThanOrEqual(28)
  })

  it('same position (time-based refresh): unchanged', () => {
    expect(carryLookaheadTerrain(prev, pts, route(59.5, 17.0, 90.5))).toEqual(pts)
  })

  it('a turn drops it', () => {
    const p = advancePosition(59.5, 17.0, 90, 1)
    expect(carryLookaheadTerrain(prev, pts, route(p.lat, p.lng, 100))).toBeNull()
  })

  it('off the old line or behind its start drops it', () => {
    const side = advancePosition(59.5, 17.0, 0, 1)
    expect(carryLookaheadTerrain(prev, pts, route(side.lat, side.lng, 90))).toBeNull()
    const back = advancePosition(59.5, 17.0, 270, 1)
    expect(carryLookaheadTerrain(prev, pts, route(back.lat, back.lng, 90))).toBeNull()
  })

  it('only two-point routes, with something left to show', () => {
    expect(carryLookaheadTerrain([...prev, prev[1]], pts, prev)).toBeNull()
    const far = advancePosition(59.5, 17.0, 90, 29.5)
    expect(carryLookaheadTerrain(prev, pts, route(far.lat, far.lng, 90))).toBeNull()
  })
})

describe('fetchTerrainProfile preferLookup', () => {
  const realFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = realFetch })
  const dem = (ft: number | null): ElevationLookup => ({ elevationFt: async () => ft })
  const api = () => {
    const fn = vi.fn(async (u: string) => {
      const n = new URL(u, 'http://x').searchParams.get('locations')!.split('|').length
      return new Response(JSON.stringify({ status: 'OK', results: Array.from({ length: n }, () => ({ elevation: 10 })) }), { status: 200 })
    })
    globalThis.fetch = fn as unknown as typeof fetch
    return fn
  }
  const r = route(59.5, 17.0, 90, 5)

  it('DEM first: no API call when it covers the route', async () => {
    const f = api()
    const out = await fetchTerrainProfile(r, '', undefined, dem(500), { preferLookup: true })
    expect(out.every((p) => p.elevFt === 500)).toBe(true)
    expect(f).not.toHaveBeenCalled()
  })

  it('DEM without coverage: API', async () => {
    const f = api()
    const out = await fetchTerrainProfile(r, '', undefined, dem(null), { preferLookup: true })
    expect(f).toHaveBeenCalledTimes(1)
    expect(out[0].elevFt).toBe(Math.round(10 * 3.28084))
  })

  it('DEM covering only part of the route: API, not carried-flat DEM values', async () => {
    const f = api()
    let n = 0
    const partial: ElevationLookup = { elevationFt: async () => (n++ < 3 ? 500 : null) }
    const out = await fetchTerrainProfile(r, '', undefined, partial, { preferLookup: true })
    expect(f).toHaveBeenCalledTimes(1)
    expect(out.every((p) => p.elevFt === Math.round(10 * 3.28084))).toBe(true)
  })

  it('DEM covering only part of the route and no API (offline), allowPartial: the covered part, the rest marked noData', async () => {
    globalThis.fetch = vi.fn(async () => { throw new TypeError('Network request failed') }) as unknown as typeof fetch
    const lngs = r.map((w) => w.lng)
    const mid = (Math.min(...lngs) + Math.max(...lngs)) / 2
    // the western half of the route is covered (stored terrain), the eastern half not
    const partial: ElevationLookup = { elevationFt: async (_lat, lng) => (lng <= mid ? 500 : null) }
    const out = await fetchTerrainProfile(r, '', undefined, partial, { preferLookup: true, allowPartial: true })
    expect(out.some((p) => p.elevFt === 500 && !p.noData)).toBe(true)
    expect(out.some((p) => p.noData)).toBe(true)
    // without allowPartial (the API's route terrain, web): the failure, as before
    await expect(fetchTerrainProfile(r, '', undefined, partial, { preferLookup: true })).rejects.toThrow()
  })

  it('default: API first', async () => {
    const f = api()
    await fetchTerrainProfile(r, '', undefined, dem(500))
    expect(f).toHaveBeenCalledTimes(1)
  })
})

describe('carryRouteTerrain (route ahead, with waypoints)', () => {
  // 20 NM east, then 20 NM north; samples every NM of the first 30
  const A = { lat: 47, lng: 11 }, B = advancePosition(A.lat, A.lng, 90, 20), C = advancePosition(B.lat, B.lng, 0, 20)
  const horizon = (nm: number) => advancePosition(B.lat, B.lng, 0, nm - 20)
  const prev = [A, B, horizon(30)]
  const height = (nm: number) => 1000 + nm * 100

  it('slides along the route, round the turn; what is new at the horizon is unknown', () => {
    const start = advancePosition(A.lat, A.lng, 90, 3)
    const out = carryRouteTerrain(prev, Array.from({ length: 31 }, (_, i) => ({ distNm: i, elevFt: height(i) })), [start, B, horizon(33)])!
    for (const p of out.filter((q) => !q.noData)) expect(Math.abs(p.elevFt - height(p.distNm + 3))).toBeLessThan(10)
    expect(out[0]!.distNm).toBe(0)
    expect(out.filter((q) => q.noData).map((q) => Math.round(q.distNm))).toEqual([28, 29, 30])
  })
  it('a changed route, or one left behind, carries nothing', () => {
    const pts30 = Array.from({ length: 31 }, (_, i) => ({ distNm: i, elevFt: 0 }))
    const D = advancePosition(A.lat, A.lng, 45, 30)
    expect(carryRouteTerrain(prev, pts30, [A, D])).toBeNull()
    expect(carryRouteTerrain(prev, pts30, [advancePosition(A.lat, A.lng, 0, 2), B, C])).toBeNull()
    expect(carryRouteTerrain(prev, pts30, [advancePosition(B.lat, B.lng, 0, 5), C])).toBeNull()
  })
})
