/**
 * findDestination — "Find a Destination" aerodrome finder logic, shared by
 * web's FindDestPanel.tsx and native's FindDestinationSheet.tsx.
 *
 * Parses the se-aerodromes.geojson FeatureCollection into a flat searchable
 * list, then filters/sorts by free-text search, fuel type, surface, minimum
 * runway distance (declared distances when published), and (when airborne with a known glide ratio) glide range.
 */

import { pprModeOf, type PprMode } from './pprMode'
import type { AircraftProfileDocType, FuelCode } from './types'
import { sellsAnyFuel } from './fuelTypes'
import { distanceNm, bearingDeg, type RouteWaypoint } from './routeCalc'
import { foldForSearch } from './searchFold'
import { matchingAlias } from './airfieldAliases'
import { runwayInfoFromProps, runwayUsableM, type RunwayInfo } from './runwayDistances'

export interface AerodromeEntry {
  icao:        string
  name:        string
  lat:         number
  lng:         number
  elevationFt: number
  maxRunwayM:  number
  surfaces:    string[]   // unique surface codes: ASPH, GRASS, CONC, SAND
  fuel:        string[]
  type:        string
  /** Each runway's length, surface code and declared distances (for "paved runway of at least N m" and the runway checks). */
  runways?:    RunwayInfo[]
  /** Longest distance usable for both take-off and landing over all runways (end TORA / LDA, else strip value, else
   *  length; see runwayUsableM). The minimum-runway filters compare with this; absent = use maxRunwayM. */
  usableRunwayM?: number
  /** Prior permission in four states (always, conditional, none, unknown): see pprMode. */
  pprMode:     PprMode
  /** The PPR sentences of the aerodrome (the limits of a conditional PPR). */
  pprRemarks:  string[]
  /** False when the data has no elevation (elevationFt is then 0): never tagged as within glide (it might be high
   *  ground). Absent = known (entries built by hand); parseAerodromesGeoJson always sets it. */
  elevationKnown?: boolean
}

export interface AerodromeResult extends AerodromeEntry {
  dist:        number  // NM from centre
  bearing:     number  // deg true from centre
  withinGlide: boolean
}

/** 'aircraft' = any grade in `FindDestFilters.fuelCodes` (the aircraft profile's fuel types). */
export type FuelFilter    = 'any' | 'avgas' | 'jet' | 'aircraft'
export type SurfaceFilter = 'any' | 'hard'  | 'grass'

export interface FindDestCentre {
  lat: number
  lng: number
  /** altitude ft — used for glide range when > 200 ft */
  altFt?: number
}

export interface FindDestFilters {
  search?:      string
  minRunwayM?:  number
  fuelFilter?:  FuelFilter
  /** Grades used by fuelFilter 'aircraft'. */
  fuelCodes?:   readonly FuelCode[]
  surfFilter?:  SurfaceFilter
}

// ── GeoJSON parsing ─────────────────────────────────────────────────────────

function parseMaybeJsonArray<T>(val: unknown): T[] {
  if (Array.isArray(val))          return val as T[]
  if (typeof val === 'string') {
    try { return JSON.parse(val) as T[] } catch { return [] }
  }
  return []
}

/** Minimal shape needed from the se-aerodromes.geojson FeatureCollection —
 *  avoids a hard dependency on @types/geojson from this shared package. */
export interface AerodromeFeatureCollectionLike {
  features: {
    geometry:   { coordinates: [number, number] }
    properties: Record<string, unknown>
  }[]
}

export function parseAerodromesGeoJson(fc: AerodromeFeatureCollectionLike): AerodromeEntry[] {
  const entries: AerodromeEntry[] = []
  for (const f of fc.features) {
    const p = f.properties
    const runways = parseMaybeJsonArray<Record<string, unknown>>(p.runways)
    let maxRunwayM = 0
    const surfSet = new Set<string>()
    const rwyList: RunwayInfo[] = []
    let usableRunwayM = 0
    for (const rwy of runways) {
      if (!rwy || typeof rwy !== 'object') continue
      const info = runwayInfoFromProps(rwy)
      if (info.lengthM > maxRunwayM) maxRunwayM = info.lengthM
      if (info.surface) surfSet.add(info.surface)
      usableRunwayM = Math.max(usableRunwayM, runwayUsableM(info))
      rwyList.push(info)
    }
    entries.push({
      icao:        String(p.icao  ?? ''),
      name:        String(p.name  ?? ''),
      lat:         f.geometry.coordinates[1],
      lng:         f.geometry.coordinates[0],
      elevationFt: Number(p.elevation_ft ?? 0),
      elevationKnown: p.elevation_ft != null && p.elevation_ft !== '' && Number.isFinite(Number(p.elevation_ft)),
      maxRunwayM,
      surfaces:    [...surfSet],
      fuel:        parseMaybeJsonArray<string>(p.fuel),
      type:        String(p.type ?? 'AD'),
      runways:     rwyList,
      usableRunwayM,
      pprMode:     pprModeOf(p),
      pprRemarks:  parseMaybeJsonArray<string>(p.ppr_remarks),
    })
  }
  return entries
}

// ── Filter helpers ──────────────────────────────────────────────────────────

/**
 * Minimum-runway filter: the distance usable for both take-off and landing (declared distances when published, see
 * runwayUsableM) against `minM`. An aerodrome with no runway distance at all is kept (unknown, not too short).
 */
export function runwayMeetsMin(a: Pick<AerodromeEntry, 'maxRunwayM' | 'usableRunwayM'>, minM: number): boolean {
  const m = a.usableRunwayM != null && a.usableRunwayM > 0 ? a.usableRunwayM : a.maxRunwayM
  return !(minM > 0 && m > 0 && m < minM)
}

export function isHard(surfaces: string[])  { return surfaces.some(s => s === 'ASPH' || s === 'CONC') }
export function isGrass(surfaces: string[]) { return surfaces.some(s => s === 'GRASS' || s === 'SAND') }
export function hasAvgas(fuel: string[])    { return fuel.some(f => f === 'AVGAS' || f.startsWith('100')) }
export function hasJet(fuel: string[])      { return fuel.some(f => f === 'A1' || f.startsWith('JET')) }

/** Height above an aerodrome below which it is never offered as a glide target (ft). */
export const GLIDE_MIN_HEIGHT_FT = 200

/**
 * Still-air glide distance (NM) to an aerodrome at `elevationFt` from `altFt`
 * AMSL: the height ABOVE THAT AERODROME times the glide ratio. The range from
 * the altitude above sea level overstates the reach to every aerodrome above
 * sea level (by about 4 NM at 1500 ft elevation and 15:1).
 * null when not at least GLIDE_MIN_HEIGHT_FT above it, or without a glide ratio.
 */
export function glideReachNm(altFt: number, elevationFt: number, glideRatio: number): number | null {
  if (!(glideRatio > 0) || !Number.isFinite(altFt)) return null
  const heightFt = altFt - (Number.isFinite(elevationFt) ? elevationFt : 0)
  if (heightFt <= GLIDE_MIN_HEIGHT_FT) return null
  return (heightFt * glideRatio) / 6076.12
}

/** glideReachNm to an aerodrome entry: null when its elevation is not in the data (it could be high ground). */
export function aerodromeGlideReachNm(
  altFt: number, a: Pick<AerodromeEntry, 'elevationFt' | 'elevationKnown'>, glideRatio: number | null | undefined,
): number | null {
  if (a.elevationKnown === false) return null
  return glideReachNm(altFt, a.elevationFt, glideRatio ?? 0)
}

/** Straight-line glide range in NM down to sea level (the panel header), or null when not airborne / no glide data.
 *  Whether an aerodrome is in reach uses aerodromeGlideReachNm (height above that aerodrome). */
export function computeGlideRangeNm(
  centre: FindDestCentre,
  aircraftProfile?: Pick<AircraftProfileDocType, 'glideRatio'>,
): number | null {
  return glideReachNm(centre.altFt ?? 0, 0, aircraftProfile?.glideRatio ?? 0)
}

/** Filter + sort aerodromes by distance from `centre`, home-airfield-first,
 *  glide-reachable-first (`glideRatio`: the aircraft's; null / 0 = no glide check). */
export function filterAndSortAerodromes(
  aerodromes:   AerodromeEntry[],
  centre:       FindDestCentre,
  homeIcao:     string | null,
  filters:      FindDestFilters,
  glideRatio:   number | null,
): AerodromeResult[] {
  const q = foldForSearch((filters.search ?? '').trim())
  const minRunwayM = filters.minRunwayM ?? 0
  const fuelFilter = filters.fuelFilter ?? 'any'
  const surfFilter = filters.surfFilter ?? 'any'

  return aerodromes
    .filter(a => {
      if (q && !a.icao.includes(q) && !foldForSearch(a.name).includes(q) && !matchingAlias(a.icao, q)) return false
      if (minRunwayM > 0 && !runwayMeetsMin(a, minRunwayM)) return false
      if (fuelFilter === 'avgas' && !hasAvgas(a.fuel)) return false
      if (fuelFilter === 'jet'   && !hasJet(a.fuel))   return false
      if (fuelFilter === 'aircraft' && filters.fuelCodes?.length && !sellsAnyFuel(a.fuel, filters.fuelCodes)) return false
      if (surfFilter === 'hard'  && !isHard(a.surfaces))  return false
      if (surfFilter === 'grass' && !isGrass(a.surfaces)) return false
      return true
    })
    .map(a => {
      const dist    = distanceNm(centre, a)
      const bearing = bearingDeg(centre, a)
      const reach = aerodromeGlideReachNm(centre.altFt ?? 0, a, glideRatio)
      const withinGlide = reach !== null && dist <= reach
      return { ...a, dist, bearing, withinGlide }
    })
    .sort((a, b) => {
      if (a.icao === homeIcao && b.icao !== homeIcao) return -1
      if (b.icao === homeIcao && a.icao !== homeIcao) return  1
      if (a.withinGlide && !b.withinGlide) return -1
      if (!a.withinGlide && b.withinGlide) return  1
      return a.dist - b.dist
    })
}

// ── Formatting ───────────────────────────────────────────────────────────────

export function fmtBrg(d: number): string {
  return Math.round(d).toString().padStart(3, '0') + '°'
}
export function fmtDist(nm: number): string {
  return nm < 10 ? `${nm.toFixed(1)} NM` : `${nm.toFixed(0)} NM`
}

/** Build a RouteWaypoint from an aerodrome result — used by "add to route". */
export function aerodromeToWaypoint(a: AerodromeEntry): RouteWaypoint {
  return { lat: a.lat, lng: a.lng, name: a.icao, elevationFt: a.elevationFt }
}

/** A point this close (NM) to the route's last waypoint is that waypoint: adding it again would only repeat it. */
const SAME_POINT_NM = 0.05

/** Whether (lat, lng) is the route's last waypoint already (the "+" in Find a Destination then has nothing to add). */
export function isRouteEnd(route: readonly { lat: number; lng: number }[] | undefined, lat: number, lng: number): boolean {
  const last = route?.[route.length - 1]
  return !!last && distanceNm(last, { lat, lng }) < SAME_POINT_NM
}
