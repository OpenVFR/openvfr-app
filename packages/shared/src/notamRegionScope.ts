/**
 * notamRegionScope.ts -- which regional (non-aerodrome) NOTAMs a client
 * actually needs, given the countries it is working in.
 *
 * The API server ingests NOTAMs for a much wider area than any one pilot
 * needs (the military classification is kept for all of Europe, see
 * apps/api/src/notam.ts). Shipping all of that to every client meant
 * Spanish and Greek military notices on a Swedish pilot's map, a larger
 * payload on every 5-minute poll, and per-tick warning/airspace matching
 * over NOTAMs nobody could fly into. Instead the client sends the set of
 * region codes it cares about (`GET /api/notam/regional?regions=se,dk`)
 * and the server filters with notamInRegions() below.
 *
 * The region set must never be just "the selected country": a route that
 * leaves it, or a GPS position across the border, needs the neighbouring
 * country's NOTAMs too. notamRegionsFor() builds the set from the selected
 * region(s) plus every country a route leg or the current position lies in
 * (land outlines, offshore the nearest country).
 *
 * Every test here errs toward inclusion. Region bounding boxes are rough
 * and overlap near borders, so a NOTAM near a border is usually kept for
 * both neighbours -- the safe direction for flight-relevant data.
 */
import { EUROPEAN_REGIONS, REGION_PARTS, type Region } from './regions'
import { REGION_ICAO_PREFIXES } from './notamRelevance'
import { countryAt, nearestCountry } from './countryShapes'
import { OFFSHORE_NEAREST_KM } from './countryScope'
import {
  circleIntersectsBbox, pointNearBbox, polygonNearBbox,
  circleNearOutline, pointNearOutline, polygonNearOutline,
  type CoverageBbox, type NotamPolygonGeometry, type PreparedOutline,
} from './notamCoverageArea'

export interface LatLng { lat: number; lng: number }

/** Region code -> region, for validating client-supplied codes. */
const REGION_BY_CODE: ReadonlyMap<string, Region> = new Map(EUROPEAN_REGIONS.map(r => [r.code, r]))

export function isKnownRegion(code: string): boolean {
  return REGION_BY_CODE.has(code)
}

/** Margin (degrees) around a region bbox for point/polygon geometry with no radius. */
export const REGION_MARGIN_DEG = 0.75

/**
 * Radii above this are treated as "no usable radius". Upstream uses 999 NM
 * as the whole-FIR sentinel; a circle that large would intersect every
 * region and defeat the filter.
 */
const MAX_SANE_RADIUS_NM = 100

/** Spacing (NM) of the samples taken along each route leg. */
const LEG_SAMPLE_NM = 10

function toBbox(r: Region): CoverageBbox {
  const [south, west, north, east] = r.bbox
  return { south, west, north, east }
}

/**
 * Points every LEG_SAMPLE_NM along each leg (straight lat/lon
 * interpolation: plenty accurate for "which countries does this leg pass
 * over" at these leg lengths). Catches a country the route crosses without
 * having a waypoint in it, e.g. a Sweden -> Germany leg over Denmark.
 */
export function sampleRoute(points: LatLng[]): LatLng[] {
  if (points.length < 2) return points.slice()
  const out: LatLng[] = [points[0]!]
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!
    const b = points[i]!
    const dLatNm = (b.lat - a.lat) * 60
    const dLngNm = (b.lng - a.lng) * 60 * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180)
    const steps = Math.max(1, Math.ceil(Math.hypot(dLatNm, dLngNm) / LEG_SAMPLE_NM))
    for (let s = 1; s <= steps; s++) {
      const t = s / steps
      out.push({ lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t })
    }
  }
  return out
}

/**
 * Sorted, de-duplicated region codes a client should request NOTAMs for:
 * the selected region(s), plus every region containing a sampled point of
 * the route, plus the region containing the current position. Unknown
 * selected codes are dropped. Sorted so the result can be used directly as
 * a stable cache / effect key.
 */
export function notamRegionsFor(opts: {
  selected: string[]
  route?: LatLng[]
  position?: LatLng | null
}): string[] {
  const out = new Set<string>()
  for (const code of opts.selected) if (REGION_BY_CODE.has(code)) out.add(code)
  const points = sampleRoute(opts.route ?? [])
  if (opts.position) points.push(opts.position)
  // Each point adds the country whose land outline contains it, over the sea the nearest one (whose airspace it lies
  // in) -- @open-vfr/shared/countryShapes. Not the rough region boxes: they overlap (Bornholm lay in Germany's box, so a
  // Malmö-Bornholm route fetched Germany's NOTAMs). No margin: a NOTAM across a border that reaches the route's country
  // is kept by its own geometry (notamInRegions); a route that crosses into the neighbour adds it.
  for (const p of points) {
    const cc = countryAt(p.lat, p.lng) ?? nearestCountry(p.lat, p.lng, OFFSHORE_NEAREST_KM)
    if (cc && REGION_BY_CODE.has(cc)) out.add(cc)
  }
  return [...out].sort()
}

/**
 * Region codes whose ICAO prefixes cover the given aerodrome ICAOs, sorted
 * -- e.g. the aerodromes currently loaded on the map -> the regions to ask
 * for their NOTAM texts.
 */
export function regionsForIcaos(icaos: Iterable<string>): string[] {
  const prefixes = new Set<string>()
  for (const icao of icaos) if (/^[A-Z]{4}$/.test(icao)) prefixes.add(icao.slice(0, 2))
  const out: string[] = []
  for (const [code, pres] of Object.entries(REGION_ICAO_PREFIXES)) {
    if (pres.some(p => prefixes.has(p))) out.push(code)
  }
  return out.sort()
}

/** Comma-separated, sorted region list for the `regions` query parameter. */
export function regionsParam(regions: string[]): string {
  return [...new Set(regions)].sort().join(',')
}

/** `?regions=se,dk` suffix for a request URL; '' for an empty list (the server then uses its default region). */
export function regionsQueryString(regions: string[] | undefined): string {
  const v = regions && regions.length > 0 ? regionsParam(regions) : ''
  return v ? `?regions=${encodeURIComponent(v)}` : ''
}

/**
 * Parses a `regions` query value. Returns null when the parameter is
 * absent/empty (caller decides the fallback), or `{ error }` naming the
 * first unknown code.
 */
export function parseRegionsParam(raw: string | undefined | null): string[] | null | { error: string } {
  if (raw === undefined || raw === null || raw.trim() === '') return null
  const codes = raw.split(',').map(s => s.trim().toLowerCase()).filter(Boolean).map(c => REGION_PARTS[c] ?? c)   // an older app still asks for `lu`
  if (codes.length > EUROPEAN_REGIONS.length) return { error: 'Too many regions.' }
  for (const c of codes) if (!REGION_BY_CODE.has(c)) return { error: `Unknown region: ${c.slice(0, 8)}` }
  return [...new Set(codes)]
}

/** The subset of NotamItem this module reads. */
export interface RegionScopeInput {
  icaoLocation?: string | null
  affectedFir?: string | null
  polygon?: NotamPolygonGeometry | null
  lat: number | null
  lon: number | null
  radiusNm?: number | null
}

/** Precomputed lookup for a region set -- build once per request, not per NOTAM. */
export interface RegionScope {
  prefixes: Set<string>
  bboxes: CoverageBbox[]
  /** Real country outlines (when supplied) -- used instead of the bboxes. */
  outlines?: PreparedOutline[]
}

/**
 * How close (NM) a foreign NOTAM's geometry must come to a country's real
 * outline to count as relevant: the 12 NM territorial sea, i.e. the
 * country's own airspace. Islands (Gotland, Öland, ...) are part of the
 * outline.
 */
export const OUTLINE_BUFFER_NM = 12

/**
 * Buffer for a foreign NOTAM that is a bare point (aerodrome procedure or
 * hours, obstacle light, navaid). It affects only that spot, so a point 10
 * NM into Finland says nothing about Swedish airspace -- only points on the
 * outline itself (coast, islands, the border) count.
 */
export const POINT_BUFFER_NM = 3

/**
 * `outlines`: real country outlines by region code (server side; see
 * apps/api country-outlines.json). Without them the geometry test falls
 * back to the region bounding boxes, which are far too coarse for
 * filtering (Sweden's covers the coasts of Finland and the Baltics) and
 * only good enough for the broad ingest scope.
 */
export function regionScope(
  regions: string[],
  outlines?: Readonly<Record<string, PreparedOutline>>,
): RegionScope {
  const prefixes = new Set<string>()
  const bboxes: CoverageBbox[] = []
  const prepared: PreparedOutline[] = []
  for (const code of regions) {
    const r = REGION_BY_CODE.get(code)
    if (!r) continue
    bboxes.push(toBbox(r))
    const o = outlines?.[code]
    if (o) prepared.push(o)
    for (const p of REGION_ICAO_PREFIXES[code] ?? []) prefixes.add(p)
  }
  return { prefixes, bboxes, outlines: outlines ? prepared : undefined }
}

/**
 * True when a NOTAM is relevant to the region set. Kept if EITHER:
 *  - it is filed in one of the regions (ICAO prefix of its FIR or location
 *    indicator), wherever its geometry is; or
 *  - its own geometry (polygon, sane-radius circle, or bare point) comes
 *    within OUTLINE_BUFFER_NM of one of the regions' real outlines (or,
 *    without outlines, reaches into their bounding boxes) -- the
 *    cross-border case, e.g. a German-filed exercise area reaching the
 *    Swedish coast.
 * A NOTAM with neither a recognisable filing location nor any geometry is
 * kept: nothing says it is irrelevant, and dropping it would be silent.
 */
export function notamInRegions(n: RegionScopeInput, scope: RegionScope): boolean {
  const filed = [n.affectedFir, n.icaoLocation]
    .filter((s): s is string => typeof s === 'string' && s.length >= 2)
    .map(s => s.slice(0, 2).toUpperCase())
  if (filed.some(p => scope.prefixes.has(p))) return true

  const outlines = scope.outlines
  if (n.polygon) {
    return outlines
      ? outlines.some(o => polygonNearOutline(n.polygon!, OUTLINE_BUFFER_NM, o))
      : scope.bboxes.some(b => polygonNearBbox(n.polygon!, REGION_MARGIN_DEG, b))
  }

  if (n.lat !== null && n.lon !== null) {
    const r = n.radiusNm
    if (typeof r === 'number' && Number.isFinite(r) && r > 0 && r <= MAX_SANE_RADIUS_NM) {
      return outlines
        ? outlines.some(o => circleNearOutline(n.lat!, n.lon!, r, OUTLINE_BUFFER_NM, o))
        : scope.bboxes.some(b => circleIntersectsBbox(n.lat!, n.lon!, r, b))
    }
    // No usable radius (point, or the 999 NM whole-FIR sentinel whose
    // coordinate is just the FIR's reference point): the point itself.
    return outlines
      ? outlines.some(o => pointNearOutline(n.lat!, n.lon!, POINT_BUFFER_NM, o))
      : scope.bboxes.some(b => pointNearBbox(n.lat!, n.lon!, REGION_MARGIN_DEG, b))
  }

  return filed.length === 0
}

export function filterNotamsToRegions<T extends RegionScopeInput>(notams: T[], regions: string[]): T[] {
  const scope = regionScope(regions)
  return notams.filter(n => notamInRegions(n, scope))
}
