import { describe, expect, it } from 'vitest'
import type { Feature, FeatureCollection } from 'geojson'
import { mergeFeatureCollections } from './countryData'
import { buildObstructionPoints, obstructionBox, obstructionThreatDistNm } from './obstructionPoints'
import { eachPlaceIn, mergePointTables, pointsIn, pointTableOf, type PointBox } from './pointTable'
import { buildVirtualRadarProfile, EMPTY_FEATURES } from './virtualRadarCalc'

/** The same numbers every run. */
function random(seed: number): () => number {
  let s = seed
  return () => { s = (Math.imul(s, 1664525) + 1013904223) | 0; return (s >>> 0) / 2 ** 32 }
}
const KINDS = ['wind_turbine', 'tower', 'mast', 'church', undefined]
function file(seed: number, n: number): FeatureCollection {
  const r = random(seed)
  const some = (v: number) => (r() < 0.3 ? undefined : r() < 0.1 ? null : v)
  return { type: 'FeatureCollection', features: Array.from({ length: n }, (_, i): Feature => ({
    type: 'Feature', geometry: { type: 'Point', coordinates: [10 + Math.round(r() * 3e7) / 1e7, 54 + Math.round(r() * 2e7) / 1e7] },
    properties: { kind: KINDS[Math.floor(r() * KINDS.length)], name: r() < 0.5 ? '' : `T${i}`, elevation_ft: some(Math.round(r() * 900)), height_m: some(r() * 200), height_est_m: some(45.5), n12: 1, n13: 1 },
  })) }
}
const a = file(1, 4000), b0 = file(2, 1500)
// what two countries both publish, and one at the same place under another name
const b: FeatureCollection = { ...b0, features: [...b0.features, ...a.features.slice(100, 160), { ...a.features[7]!, properties: { ...a.features[7]!.properties, name: 'other' } }] }
const merged = mergeFeatureCollections([a, b])
const table = mergePointTables([pointTableOf(a), pointTableOf(b)])
const ALL: PointBox = [-180, -90, 180, 90]

describe('a point table answers as the collection it was made of', () => {
  it('merging drops the same duplicates and keeps the order', () => {
    expect(table.length).toBe(merged.features.length)
    expect(merged.features.length).toBe(4000 + 1501)
    expect([...pointsIn(table, ALL)].map(({ index, feature }) => [index, feature.geometry])).toEqual(merged.features.map((f, i) => [i, f.geometry]))
  })
  it('a box holds exactly the points in it, edges included', () => {
    const c = (merged.features[3]!.geometry as GeoJSON.Point).coordinates as [number, number]
    for (const box of [[11, 54.5, 11.4, 54.9], [c[0], c[1], c[0], c[1]], [11, 55, 11, 54], [-10, 0, 0, 10]] as PointBox[]) {
      const want: [number, number][] = [], got: [number, number][] = []
      eachPlaceIn(merged, box, (x, y) => want.push([x, y]))
      eachPlaceIn(table, box, (x, y) => got.push([x, y]))
      expect(got).toEqual(want)
    }
  })
  it('alerts: every obstacle in reach, with the same key, tip and distance', () => {
    const r = random(3), full = buildObstructionPoints(merged, b, [])
    let found = 0
    for (let i = 0; i < 400; i++) {
      const own = { lat: 54 + r() * 2, lng: 10 + r() * 3, trackDeg: r() * 360, speedKts: 20 + r() * 200, accuracyM: r() * 400 }
      const threats = (pts: typeof full) => pts.map((o) => ({ ...o, dist: obstructionThreatDistNm(own, o) })).filter((o) => o.dist != null)
      const want = threats(full)
      expect(threats(buildObstructionPoints(table, pointTableOf(b), [], obstructionBox(own)))).toEqual(want)
      found += want.length
    }
    expect(found).toBeGreaterThan(200)
  })
  it('profile: the same obstacles and landmarks (MSA is worked out from these)', () => {
    const r = random(4)
    const wp = (i: number) => ({ name: `W${i}`, lat: 54 + r() * 2, lng: 10 + r() * 3 })
    let found = 0
    for (let i = 0; i < 12; i++) {
      const route = Array.from({ length: 2 + (i % 3) }, (_, k) => wp(k))
      const build = (o: Parameters<typeof buildVirtualRadarProfile>[3], l: Parameters<typeof buildVirtualRadarProfile>[4]) =>
        buildVirtualRadarProfile(route, [], EMPTY_FEATURES, o, l, Infinity, undefined, { obstacleNm: 3, landmarkNm: 2 })
      const want = build(merged, b)
      expect(build(table, pointTableOf(b))).toEqual(want)
      found += want.obstacles.length + want.landmarks.length
    }
    expect(found).toBeGreaterThan(200)
  })
  it('a collection is cut to the box too, its points keep their index', () => {
    const box: PointBox = [11, 54.5, 11.4, 54.9]
    const at = (s: Parameters<typeof pointsIn>[0]) => [...pointsIn(s, box)].map(({ index, feature }) => [index, feature.geometry.coordinates])
    expect(at(merged)).toEqual(at(table))
    expect(at(merged).length).toBeLessThan(merged.features.length / 4)
  })
  it('what is no place is left out, an empty file is an empty table', () => {
    const odd = { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: null, properties: null }, { type: 'Feature', geometry: { type: 'Point', coordinates: [] }, properties: {} }, a.features[0]] } as unknown as FeatureCollection
    expect(pointTableOf(odd).length).toBe(1)
    expect([...pointsIn(pointTableOf(EMPTY_FEATURES), ALL)]).toEqual([])
  })
})
