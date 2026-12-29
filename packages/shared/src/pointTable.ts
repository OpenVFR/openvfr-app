/**
 * Obstacles or landmarks of whole countries as columns of numbers instead of one JS object per point, for native: parsed,
 * the files of a route over Germany, Denmark and Sweden (158,000 points) held ~250 MB, of which a flight reads the few near it.
 *
 * Only what the readers use is kept (alerts, vertical profile, MSA, declutter): position, kind, name, ground elevation, height
 * and the height estimate. The rest (grouping, sources) is for the map, which draws from its own files.
 *
 * `pointsIn` gives the points in a box back as the GeoJSON features they were, in file order, so every reader runs the SAME
 * code for a table and for a FeatureCollection (web, api): nothing about which obstacle counts is decided here.
 */
import type { Feature, FeatureCollection, Point } from 'geojson'

export interface PointTable {
  readonly type: 'PointTable'
  readonly length: number
  readonly lng: Float64Array
  readonly lat: Float64Array
  /** Numbers as in the data; NaN = the file has none. */
  readonly elevationFt: Float64Array
  readonly heightM: Float64Array
  readonly heightEstM: Float64Array
  /** Index into `kinds`. */
  readonly kind: Uint16Array
  readonly kinds: readonly (string | undefined)[]
  readonly names: readonly string[]
  /** `icao` / `id` of the few points that have one: like the name, it tells duplicates of two countries apart. */
  readonly ids: ReadonlyMap<number, string>
  /** Point indexes ordered by latitude band, ascending within each; band b is order[bandStart[b] .. bandStart[b + 1]]. */
  readonly order: Uint32Array
  readonly bandStart: Uint32Array
  /** Countries whose file could not be loaded (see missingCountriesOf). */
  readonly missingCountries?: readonly string[]
}

/** What the readers of obstacles and landmarks take. */
export type PointSource = FeatureCollection | PointTable
/** [minLng, minLat, maxLng, maxLat], edges included. */
export type PointBox = readonly [number, number, number, number]

export function isPointTable(s: PointSource): s is PointTable {
  return s.type === 'PointTable'
}

const BANDS_PER_DEG = 10
const BANDS = 180 * BANDS_PER_DEG
const band = (lat: number): number => Math.max(0, Math.min(BANDS - 1, Math.floor((lat + 90) * BANDS_PER_DEG)))

function indexBands(lat: Float64Array): { order: Uint32Array; bandStart: Uint32Array } {
  const bandStart = new Uint32Array(BANDS + 1)
  for (let i = 0; i < lat.length; i++) bandStart[band(lat[i]!) + 1]!++
  for (let b = 0; b < BANDS; b++) bandStart[b + 1]! += bandStart[b]!
  const next = bandStart.slice()
  const order = new Uint32Array(lat.length)
  for (let i = 0; i < lat.length; i++) order[next[band(lat[i]!)]!++] = i
  return { order, bandStart }
}

const num = (v: unknown): number => (v == null ? NaN : Number(v))

/** The points of a parsed file. Features that are no points with a position are left out: no reader uses them. */
export function pointTableOf(fc: FeatureCollection): PointTable {
  const isPlace = (f: Feature): boolean => f.geometry?.type === 'Point' && Number.isFinite(f.geometry.coordinates[0]) && Number.isFinite(f.geometry.coordinates[1])
  let n = 0
  for (const f of fc.features) if (isPlace(f)) n++
  const lng = new Float64Array(n), lat = new Float64Array(n)
  const elevationFt = new Float64Array(n), heightM = new Float64Array(n), heightEstM = new Float64Array(n)
  const kind = new Uint16Array(n), kinds: (string | undefined)[] = [], kindIndex = new Map<string | undefined, number>()
  const names: string[] = [], ids = new Map<number, string>()
  let i = 0
  for (const f of fc.features) {
    if (!isPlace(f)) continue
    const c = (f.geometry as Point).coordinates
    const p = (f.properties ?? {}) as Record<string, unknown>
    lng[i] = c[0]!; lat[i] = c[1]!
    elevationFt[i] = num(p['elevation_ft']); heightM[i] = num(p['height_m']); heightEstM[i] = num(p['height_est_m'])
    const k = p['kind'] == null ? undefined : String(p['kind'])
    let ki = kindIndex.get(k)
    if (ki === undefined) { ki = kinds.length; kinds.push(k); kindIndex.set(k, ki) }
    kind[i] = ki
    names.push(String(p['name'] ?? ''))
    const id = p['icao'] ?? p['id']
    if (id != null) ids.set(i, String(id))
    i++
  }
  return { type: 'PointTable', length: n, lng, lat, elevationFt, heightM, heightEstM, kind, kinds, names, ids, ...indexBands(lat) }
}

/** Several countries' tables as one, exact duplicates dropped: same place and same id (else name), as mergeFeatureCollections. */
export function mergePointTables(tables: readonly PointTable[]): PointTable {
  if (tables.length === 1) return tables[0]!
  const total = tables.reduce((s, t) => s + t.length, 0)
  const lng = new Float64Array(total), lat = new Float64Array(total)
  const elevationFt = new Float64Array(total), heightM = new Float64Array(total), heightEstM = new Float64Array(total)
  const kind = new Uint16Array(total), kinds: (string | undefined)[] = [], names: string[] = [], ids = new Map<number, string>()
  // points by position: chains of indexes in two number arrays, not a map of 158,000 strings
  let size = 16
  while (size < total * 2) size *= 2
  const head = new Int32Array(size).fill(-1), next = new Int32Array(total)
  const idOf = (i: number): string => ids.get(i) ?? names[i]!
  let n = 0
  for (const t of tables) {
    const kindMap = t.kinds.map((k) => { const at = kinds.indexOf(k); return at >= 0 ? at : kinds.push(k) - 1 })
    for (let j = 0; j < t.length; j++) {
      const x = t.lng[j]!, y = t.lat[j]!, own = t.ids.get(j), id = own ?? t.names[j]!
      const h = (Math.imul(Math.round(x * 1e7), 73856093) ^ Math.imul(Math.round(y * 1e7), 19349663)) & (size - 1)
      let same = head[h]!
      while (same >= 0 && !(lng[same] === x && lat[same] === y && idOf(same) === id)) same = next[same]!
      if (same >= 0) continue
      lng[n] = x; lat[n] = y
      elevationFt[n] = t.elevationFt[j]!; heightM[n] = t.heightM[j]!; heightEstM[n] = t.heightEstM[j]!
      kind[n] = kindMap[t.kind[j]!]!
      names.push(t.names[j]!)
      if (own !== undefined) ids.set(n, own)
      next[n] = head[h]!; head[h] = n
      n++
    }
  }
  const la = lat.slice(0, n)
  return {
    type: 'PointTable', length: n, lng: lng.slice(0, n), lat: la, elevationFt: elevationFt.slice(0, n), heightM: heightM.slice(0, n),
    heightEstM: heightEstM.slice(0, n), kind: kind.slice(0, n), kinds, names, ids, ...indexBands(la),
  }
}

/** Indexes of the points in the box, ascending (= file order). */
function indexesIn(t: PointTable, [minLng, minLat, maxLng, maxLat]: PointBox): number[] {
  const out: number[] = []
  if (!(minLat <= maxLat)) return out
  const end = t.bandStart[band(maxLat) + 1]!
  for (let k = t.bandStart[band(minLat)]!; k < end; k++) {
    const i = t.order[k]!, x = t.lng[i]!, y = t.lat[i]!
    if (x >= minLng && x <= maxLng && y >= minLat && y <= maxLat) out.push(i)
  }
  return out.sort((a, b) => a - b)
}

function featureAt(t: PointTable, i: number): Feature<Point> {
  const properties: Record<string, unknown> = { name: t.names[i]! }
  const kind = t.kinds[t.kind[i]!], elev = t.elevationFt[i]!, height = t.heightM[i]!, est = t.heightEstM[i]!
  if (kind !== undefined) properties['kind'] = kind
  if (!Number.isNaN(elev)) properties['elevation_ft'] = elev
  if (!Number.isNaN(height)) properties['height_m'] = height
  if (!Number.isNaN(est)) properties['height_est_m'] = est
  return { type: 'Feature', geometry: { type: 'Point', coordinates: [t.lng[i]!, t.lat[i]!] }, properties }
}

const isPointIn = (f: Feature, [minLng, minLat, maxLng, maxLat]: PointBox): f is Feature<Point> => {
  if (f.geometry?.type !== 'Point') return false
  const [x, y] = f.geometry.coordinates as [number, number]
  return x >= minLng && x <= maxLng && y >= minLat && y <= maxLat
}

/** The points in the box, each with its index in the whole source, in source order. A table makes its features one at a time. */
export function* pointsIn(source: PointSource | null | undefined, box: PointBox): Generator<{ index: number; feature: Feature<Point> }> {
  if (!source) return
  if (isPointTable(source)) { for (const index of indexesIn(source, box)) yield { index, feature: featureAt(source, index) }; return }
  for (let index = 0; index < source.features.length; index++) {
    const feature = source.features[index]!
    if (isPointIn(feature, box)) yield { index, feature }
  }
}

/** Places only, for readers that need nothing else (declutter): called with each position in the box. */
export function eachPlaceIn(source: PointSource | null | undefined, box: PointBox, use: (lng: number, lat: number) => void): void {
  if (!source) return
  if (isPointTable(source)) { for (const i of indexesIn(source, box)) use(source.lng[i]!, source.lat[i]!); return }
  for (const f of source.features) if (isPointIn(f, box)) use(f.geometry.coordinates[0]!, f.geometry.coordinates[1]!)
}

export function pointCount(source: PointSource | null | undefined): number {
  return !source ? 0 : isPointTable(source) ? source.length : source.features.length
}
