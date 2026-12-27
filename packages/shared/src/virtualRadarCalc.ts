/**
 * Virtual Radar profile engine — shared between web and native.
 *
 * Given a planned route (array of RouteWaypoints) and the full airspace
 * GeoJSON, this module computes everything needed to render the vertical
 * profile chart:
 *
 *   • Cumulative distance ticks along the route
 *   • Per-leg planned altitude bands
 *   • Airspace cross-sections that intersect the route
 *   • Obstacle markers that fall within a configurable lateral corridor
 *
 * ── Static-pressure / barometric-altitude limitation ────────────────────────
 * Airspace vertical boundaries are defined as barometric altitude (FL = over
 * the 1013.25 hPa standard datum, or feet over QNH) — not geometric/GPS
 * altitude. Converting one to the other exactly requires knowing the local
 * offset between pressure altitude and true altitude, which depends on real
 * atmospheric conditions (temperature deviation from ISA, actual QNH) and can
 * only be measured with a real static-pressure sensor (FLARM, ADS-B/GDL90
 * receiver, panel-mount altimeter feed) — not from GPS altitude alone.
 *
 * Some EFB apps refuse to render vertical airspace boundaries without a
 * real static-pressure source, on grounds of precision. This module takes
 * the practical approach used by most consumer EFBs: treat FL boundaries
 * as literal feet (FL100 = 10,000
 * ft) and QNH-referenced boundaries as literal feet AMSL, compared directly
 * against GPS/geometric altitude. This is an approximation (ISA standard
 * atmosphere assumed, no live QNH/temperature correction) with typically a
 * few hundred feet of error, more in non-standard temperature conditions
 * ("from hot to cold, look out below"). It is NOT a substitute for a properly
 * set barometric altimeter — the chart is situational awareness, not
 * airspace-boundary-compliance proof. See docs/architecture.md and
 * AGENTS.md § Static-pressure limitation for the full discussion.
 *
 * Future upgrade path: if/when a real static-pressure feed becomes available
 * (GDL90/FLARM ownship report includes pressure altitude), calibrate a
 * pressure↔geometric-altitude offset from it and apply that offset when
 * converting FL/QNH boundaries, instead of assuming they are already MSL
 * feet.
 */

import { resolveMsaMargins, type MsaMargins } from './msaMargins'
import { distanceNm } from './routeCalc'
import { GRID_OVER_DEM_FT, mefCellAt, mefFtAt, segmentStripMaxFt, waypointCapMaxFt, type MefGrid } from './mefGrid'
import along from '@turf/along'
import length from '@turf/length'
import booleanIntersects from '@turf/boolean-intersects'
import booleanPointInPolygon from '@turf/boolean-point-in-polygon'
import lineIntersect from '@turf/line-intersect'
import nearestPointOnLine from '@turf/nearest-point-on-line'
import {
  lineString,
  point,
} from '@turf/helpers'
import type { Feature, Geometry, Polygon, MultiPolygon } from 'geojson'
import type { RouteWaypoint, LegOverride } from './types'
import { iasToTas } from './airspeed'
import { DRONE_RULE_TYPE, GLIDING_SECTOR_TYPE } from './airspaceColors'
import { apiAuthHeaders } from './apiAuth'
import { AIRSPACE_COLORS, CONTROLLED_CLASSES, airspaceDisplayClass, controlledStyle, isClasslessControlled, isControlledLayerClass, isTemporaryReserved } from './airspaceColors'
import { limitIsAgl } from './airspaceAltitude'
import { airspaceEnded } from './airspaceInForce'
import type { ElevationLookup } from './terrainDem'
import { fetchWithRetry } from './fetchWithRetry'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ProfilePoint = {
  distNm: number   // cumulative distance from departure
  altFt:  number   // planned altitude at this point (cruise level for the leg)
  /** Set on a leg's end point when the route lands there (a fuel stop): the
   *  planned path descends to the ground there and climbs out again. */
  landing?: true
  /** Field elevation of that landing, ft, when known. */
  groundFt?: number
}

/** Distances (NM along the route) of the intermediate landings in a step profile. */
export function profileLandingsNm(altitudeProfile: readonly ProfilePoint[]): number[] {
  return altitudeProfile.filter(p => p.landing).map(p => p.distNm)
}

/** A "band" of airspace that crosses the route, for rendering as a floating band. */
export type AirspaceCrossSection = {
  class:    string   // 'C' | 'D' | 'E' | 'G' | 'R' | 'TRA' | 'TSA' | 'GLDR' | 'MODEL' | 'PARA' | 'NRA' | 'LFA'
  type:     string   // raw OFMX codeType (CTR, TMA, D, R…)
  name:     string
  /** Limits in the published reference. AGL limits are the raw height above
   *  ground here; applyTerrainToBands() lifts them to ft AMSL for drawing. */
  lower_ft: number
  upper_ft: number
  /** True when the corresponding published limit is AGL/GND (height, not altitude). */
  lowerAgl?: boolean
  upperAgl?: boolean
  /** The ceiling is given above ground and nothing bounds the ground there: `upper_ft` is UNKNOWN_CEILING_FT, not a published limit. */
  upperUnknown?: true
  entryNm:  number   // distance along route where airspace starts
  exitNm:   number   // distance along route where airspace ends
  /** The route starts / ends inside this airspace, so it does not really end at the chart edge. */
  openStart?: boolean
  openEnd?:   boolean
  fill:     string   // colour for the band fill
  border:   string   // colour for the band border
  /** Label chip: class letter (or designator for restricted areas) + first radio frequency. */
  tag:      string
  freq?:    string
}

/** Identity of a point feature: its kind and position (the data has one of a kind at a spot). */
const pointId = (kind: unknown, lng: number, lat: number): string => `${String(kind ?? '')}@${lng.toFixed(5)},${lat.toFixed(5)}`

/** Side of the route a point is on, in the direction of its segment. */
export function sideOfRoute(coords: readonly (readonly number[])[], segment: number | undefined, lng: number, lat: number): 'left' | 'right' | undefined {
  const i = Math.min(segment ?? -1, coords.length - 2)
  if (i < 0) return undefined
  const [aLng, aLat] = coords[i]!, [bLng, bLat] = coords[i + 1]!
  const k = Math.cos((lat * Math.PI) / 180)
  const cross = (bLng! - aLng!) * k * (lat - aLat!) - (bLat! - aLat!) * (lng - aLng!) * k
  return cross > 0 ? 'left' : cross < 0 ? 'right' : undefined
}

/** An obstacle marker on the profile floor. */
export type ObstacleMarker = {
  distNm:      number
  /** Distance off the route line (NM), for fading far-off obstacles. */
  lateralNm:   number
  side?:       'left' | 'right'
  /** The same for the same obstacle whatever the route (pointId); missing on markers built elsewhere. */
  id?:         string
  /** Surveyed GROUND elevation of the structure (ft AMSL), 0 if unknown. The tip
   *  is this (or the terrain) plus the height: see obstacleHeights.ts. */
  elevationFt: number
  heightM:     number   // AGL height (0 if unknown)
  /** The data's own estimate when heightM is unknown (`height_est_m`), else 0. */
  heightEstM?: number
  kind:        string   // 'wind_turbine' | 'tower' | 'chimney' | …
  name:        string
}

/**
 * A visual landmark marker on the profile floor (church, mast, windmill,
 * water tower…). OSM/Overpass landmark data (`se-landmarks.geojson`) carries
 * no elevation/height fields, unlike OpenAIP obstacles — elevationFt/heightM
 * are always 0 here, so the renderer floors the marker at the sampled
 * terrain elevation for that distance (same fallback obstacle markers use
 * when their own elevation is below terrain).
 */
export type LandmarkMarker = {
  distNm: number
  /** Distance off the route line (NM): near ones win a crowded spot on the chart (profileSymbolPriority). Optional for
   *  markers built elsewhere (flight-log profiles); missing = treated as on the line. */
  lateralNm?: number
  side?: 'left' | 'right'
  /** As ObstacleMarker.id. */
  id?: string
  /** OSM height in metres, 0 when unknown (an estimate is used then). */
  heightM: number
  /** The data's own estimate when heightM is unknown (`height_est_m`, e.g. a floodlight mast), else 0. */
  heightEstM?: number
  kind:   string   // 'church' | 'mast' | 'windmill' | 'water_tower' | 'chimney' | 'lighthouse' | …
  name:   string
}

/** A sampled terrain elevation point along the route. */
export type TerrainPoint = {
  distNm: number
  elevFt: number
  /** No elevation known here (no value from the elevation API, offline DEM without coverage, e.g. a country whose
   *  terrain is not downloaded): `elevFt` is a conservative stand-in -- the higher known neighbour (fillTerrainGaps)
   *  or the terrain grid's cell maximum (resolveTerrainGaps) -- so the profile must say the ground line is incomplete. */
  noData?: true
  /** With `noData`: `elevFt` is the grid's cell maximum, so the ground is not higher. A neighbour's height bounds nothing. */
  elevIsMax?: true
}

/** Waypoint tick on the X axis. */
export type WaypointTick = {
  distNm: number
  name:   string
}

/**
 * Minimum Safe Altitude at a point along the route.
 * = highest terrain within the corridor half-width either side + 1,000 ft clearance.
 */
export type MsaPoint = {
  distNm: number
  msaFt:  number
}

export type VirtualRadarProfile = {
  /** Total route length in NM. */
  totalNm: number
  /** Altitude breakpoints forming the planned cruise profile (step function). */
  altitudeProfile: ProfilePoint[]
  /** Max planned altitude across all legs (for Y-axis scaling). */
  maxPlannedAltFt: number
  /** Airspace cross-sections to render as floating bands. */
  airspaceBands: AirspaceCrossSection[]
  /** Obstacle tick marks along the ground. */
  obstacles: ObstacleMarker[]
  /** Visual landmark tick marks along the ground (churches, masts…). */
  landmarks: LandmarkMarker[]
  /** Water (lake/reservoir) crossings along the route. */
  /** Waypoint labels for the X axis. */
  waypointTicks: WaypointTick[]
}

// ---------------------------------------------------------------------------
// Airspace class → display colours (from the canonical shared palette)
// ---------------------------------------------------------------------------
type ClassColours = { fill: string; border: string }

const AIRSPACE_COLOURS: Record<string, ClassColours> = {
  C_CTR: { fill: AIRSPACE_COLORS.cCtrFill, border: AIRSPACE_COLORS.cCtrBorder },
  C:     { fill: AIRSPACE_COLORS.cTmaFill, border: AIRSPACE_COLORS.cTmaBorder },
  D:     { fill: AIRSPACE_COLORS.dFill,    border: AIRSPACE_COLORS.dBorder },
  E:     { fill: AIRSPACE_COLORS.eFill,    border: AIRSPACE_COLORS.eBorder },
  G:     { fill: AIRSPACE_COLORS.gFill,    border: AIRSPACE_COLORS.gBorder },
  R:     { fill: AIRSPACE_COLORS.rFill,    border: AIRSPACE_COLORS.rBorder },
  TRA:   { fill: AIRSPACE_COLORS.traFill,  border: AIRSPACE_COLORS.traBorder },
  TSA:   { fill: AIRSPACE_COLORS.traFill,  border: AIRSPACE_COLORS.traBorder },
  GLDR:  { fill: AIRSPACE_COLORS.gldrFill, border: AIRSPACE_COLORS.gldrBorder },
  MODEL: { fill: AIRSPACE_COLORS.modelFill, border: AIRSPACE_COLORS.modelBorder },
  PARA:  { fill: AIRSPACE_COLORS.paraFill,  border: AIRSPACE_COLORS.paraBorder },
  NRA:   { fill: AIRSPACE_COLORS.nraFill,   border: AIRSPACE_COLORS.nraBorder },
  LFA:   { fill: AIRSPACE_COLORS.lfaFill,   border: AIRSPACE_COLORS.lfaBorder },
}

function airspaceColours(cls: string, type: string): ClassColours {
  if (isControlledLayerClass(cls)) {
    const c = controlledStyle(cls, type)
    return { fill: c.fill, border: c.border }
  }
  return AIRSPACE_COLOURS[cls] ?? { fill: 'rgba(128,128,128,0.15)', border: 'rgba(128,128,128,0.6)' }
}

/** Short chip tag: ICAO class letter for controlled airspace (its type and "?"
 *  when the class is unknown, "CTR?"), the designator (first word of the name)
 *  for restricted/danger/TRA/TSA, else the type. */
export function bandTag(cls: string, type: string, name: string): string {
  if ((CONTROLLED_CLASSES as readonly string[]).includes(cls)) return cls
  if (isClasslessControlled(cls)) return `${cls}?`
  if (cls === 'R' || isTemporaryReserved(cls)) return name.trim().split(/\s+/)[0] || cls
  return type || cls
}

/**
 * Drop a parent area whose sub-sectors already cover it along the route.
 *
 * A restricted area split into sectors (ESR121 -> ESR121A + ESR121B) is
 * published as three polygons with identical limits. Along the route the
 * parent's span is then fully covered by its children, so its band and chip
 * add nothing -- except the radio frequency, which is usually only listed on
 * the parent. That moves to the earliest child that has none.
 * A parent is kept when its limits differ from a child's or a stretch of it
 * is not covered by any child.
 */
export function mergeCoveredParents<T extends {
  class: string; tag: string; freq?: string
  lower_ft: number; upper_ft: number; entryNm: number; exitNm: number
}>(bands: T[]): T[] {
  const TOL_NM = 0.15
  const dropped = new Set<T>()
  const freqFor = new Map<T, string>()
  for (const p of bands) {
    if (p.class !== 'R' && !isTemporaryReserved(p.class)) continue
    const kids = bands
      .filter((c) => c !== p && c.class === p.class && c.lower_ft === p.lower_ft && c.upper_ft === p.upper_ft &&
        c.tag.length === p.tag.length + 1 && c.tag.startsWith(p.tag) && /^[A-Z]$/.test(c.tag.slice(p.tag.length)))
      .sort((a, b) => a.entryNm - b.entryNm)
    if (kids.length === 0) continue
    let reach = p.entryNm
    for (const k of kids) {
      if (k.entryNm <= reach + TOL_NM) reach = Math.max(reach, k.exitNm)
    }
    if (reach < p.exitNm - TOL_NM) continue
    dropped.add(p)
    if (p.freq) {
      const target = kids.find((k) => !k.freq && !freqFor.has(k))
      if (target) freqFor.set(target, p.freq)
    }
  }
  return bands
    .filter((b) => !dropped.has(b))
    .map((b) => (freqFor.has(b) ? { ...b, freq: freqFor.get(b) } : b))
}

function firstFrequency(f: unknown): string | undefined {
  if (!Array.isArray(f) || f.length === 0) return undefined
  const mhz = Number((f[0] as { freq_mhz?: unknown })?.freq_mhz)
  return Number.isFinite(mhz) && mhz > 0 ? mhz.toFixed(3) : undefined
}

// ---------------------------------------------------------------------------
// Default altitude when no leg override is set (ft AMSL)
// ---------------------------------------------------------------------------
const DEFAULT_ALT_FT = 3500

// ---------------------------------------------------------------------------
// Corridor half-width for obstacle inclusion (NM lateral either side of route)
// ---------------------------------------------------------------------------
const OBSTACLE_CORRIDOR_NM = 1.0

// ---------------------------------------------------------------------------
// Cheap bounding-box pre-filter for the per-feature loops below.
//
// airspace/obstacles/landmarks/water GeoJSON are nationwide datasets (Sweden:
// hundreds of airspace polygons, ~3,700 obstacles, thousands of landmarks) --
// but any single route/ruler measurement only ever spans a small local area.
// Without this, every one of those loops ran a real turf geometry op
// (nearestPointOnLine, booleanIntersects, lineIntersect, booleanPointInPolygon
// -- each itself O(route segments)) against EVERY nationwide feature, on the
// JS thread, synchronously, with no yielding. On a mid-range device that took
// long enough (several seconds) to stall the JS thread and make every
// touchable on screen appear unresponsive for that whole window (native map
// pan/zoom kept working since it doesn't depend on the JS thread) -- see
// AGENTS.md-adjacent bug notes for the native ruler freeze this was chasing.
// A plain axis-aligned rectangle overlap check is orders of magnitude cheaper
// than any of the turf calls it guards, and is a safe superset test (it can
// only ever admit MORE features than the exact check needs, never fewer) as
// long as the corridor margin below is generous enough.
// ---------------------------------------------------------------------------
type Bbox = [number, number, number, number]   // [minLng, minLat, maxLng, maxLat]

// Manual coordinate scan rather than pulling in @turf/bbox as a new
// dependency — this file already has every coordinate array it needs
// in-hand at each call site, and it's a plain min/max reduce (cheaper
// than a whole extra package + its own recursive geometry walk).
function bboxOfCoords(coordSets: [number, number][][]): Bbox {
  let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity
  for (const coords of coordSets) {
    for (const [lng, lat] of coords) {
      if (lng < minLng) minLng = lng
      if (lng > maxLng) maxLng = lng
      if (lat < minLat) minLat = lat
      if (lat > maxLat) maxLat = lat
    }
  }
  return [minLng, minLat, maxLng, maxLat]
}

// Flattens a Polygon/MultiPolygon's rings down to a flat list of [lng,lat]
// pairs for bboxOfCoords above — geometry.coordinates nesting depth differs
// (Polygon: rings[point], MultiPolygon: polygons[rings[point]]).
function polygonCoords(geom: Geometry): [number, number][] {
  if (geom.type === 'Polygon') return (geom.coordinates as [number, number][][]).flat()
  if (geom.type === 'MultiPolygon') return (geom.coordinates as [number, number][][][]).flat(2)
  return []
}

function expandBbox(box: Bbox, marginNm: number): Bbox {
  const [minLng, minLat, maxLng, maxLat] = box
  const latMargin = marginNm / 60                                    // 1 NM ≈ 1/60° latitude
  const midLatRad = ((minLat + maxLat) / 2) * (Math.PI / 180)
  const lngMargin = marginNm / (60 * Math.max(0.2, Math.cos(midLatRad)))  // widen near the poles guard
  return [minLng - lngMargin, minLat - latMargin, maxLng + lngMargin, maxLat + latMargin]
}

function bboxesOverlap(a: Bbox, b: Bbox): boolean {
  return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3]
}

function pointInBbox(lng: number, lat: number, box: Bbox): boolean {
  return lng >= box[0] && lng <= box[2] && lat >= box[1] && lat <= box[3]
}

// ---------------------------------------------------------------------------
// GeoJSON feature types for airspace + obstacle data
// ---------------------------------------------------------------------------
interface AirspaceProps {
  class:    string
  type:     string
  name:     string
  upper:    string
  lower:    string
  upper_ft: number
  lower_ft: number
  frequencies?: { freq_mhz: number }[]
}

interface ObstacleProps {
  kind:         string
  name:         string
  elevation_ft: number
  height_m:     number
  height_est_m?: number
}

interface LandmarkProps {
  kind: string
  name: string
  height_m?: number
  height_est_m?: number
}

// ---------------------------------------------------------------------------
// Main profile builder
// ---------------------------------------------------------------------------

/**
 * Build the full virtual-radar profile for a route.
 *
 * @param waypoints     The planned route waypoints (≥ 2 required)
 * @param legOverrides  Per-leg altitude/speed overrides
 * @param airspaceGeoJson  Raw GeoJSON FeatureCollection loaded from se-airspace.geojson
 * @param obstacleGeoJson  Raw GeoJSON FeatureCollection loaded from se-obstacles.geojson
 * @param landmarkGeoJson  Raw GeoJSON FeatureCollection loaded from se-landmarks.geojson
 *                         (optional — omitted/undefined simply yields no landmark markers,
 *                         same graceful degradation as the other optional layers)
 */
export function buildVirtualRadarProfile(
  waypoints:       RouteWaypoint[],
  legOverrides:    LegOverride[],
  airspaceGeoJson: GeoJSON.FeatureCollection,
  obstacleGeoJson: GeoJSON.FeatureCollection,
  landmarkGeoJson?: GeoJSON.FeatureCollection,
  /** Same ceiling filter as the map's airspace layers (AviationMap.tsx's
   *  ceilingFilter / MapView.tsx equivalent, both `lower_ft <= ceilingFt`)
   *  -- previously never threaded through to VerticalProfile at all, so
   *  the chart always drew every airspace band the route geometrically
   *  crossed regardless of the map's ceiling setting, e.g. still showing a
   *  band up at FL065 with the map ceiling dialed down to 5000ft. Optional
   *  and unfiltered (Infinity) by default so existing callers/tests that
   *  don't pass it are unaffected. */
  ceilingFt: number = Infinity,
  /** Level used for legs without their own override: the aircraft profile's
   *  cruise altitude (as the fuel plan already does), else 3500 ft. */
  defaultAltFt: number = DEFAULT_ALT_FT,
  /** Corridor half-widths (NM either side of the route) for obstacles and
   *  landmarks. Obstacles should use the same abeam value as the MSA
   *  (msaMargins.abeamNm) so an obstacle that raises the MSA is also shown. */
  corridors: { obstacleNm?: number; landmarkNm?: number } = {},
): VirtualRadarProfile {
  const obstacleCorridorNm = corridors.obstacleNm ?? OBSTACLE_CORRIDOR_NM
  const landmarkCorridorNm = corridors.landmarkNm ?? OBSTACLE_CORRIDOR_NM
  if (waypoints.length < 2) {
    return {
      totalNm: 0,
      altitudeProfile: [],
      maxPlannedAltFt: defaultAltFt,
      airspaceBands: [],
      obstacles: [],
      landmarks: [],
      waypointTicks: [],
    }
  }

  // ── 1. Build the route LineString ──────────────────────────────────────────
  const coords = waypoints.map((w) => [w.lng, w.lat] as [number, number])
  const routeLine = lineString(coords)

  // Turf length() uses kilometres by default.
  const totalKm = length(routeLine, { units: 'kilometers' })
  const totalNm = totalKm * 0.539957

  // Cheap reject-boxes for the per-feature loops below (see bboxesOverlap
  // comment above) — a tight one for exact polygon-intersect tests
  // (airspace/water), and a corridor-widened one for the point-in-corridor
  // tests (obstacles/landmarks).
  const routeBbox         = bboxOfCoords([coords])
  const routeBboxCorridor = expandBbox(routeBbox, Math.max(obstacleCorridorNm, landmarkCorridorNm))

  // ── 2. Cumulative distance to each waypoint ────────────────────────────────
  const legDistancesNm: number[] = []
  let cumNm = 0
  for (let i = 0; i < waypoints.length - 1; i++) {
    const segLine = lineString([[waypoints[i]!.lng, waypoints[i]!.lat], [waypoints[i + 1]!.lng, waypoints[i + 1]!.lat]])
    const legNm = length(segLine, { units: 'kilometers' }) * 0.539957
    legDistancesNm.push(legNm)
    cumNm += legNm
  }

  // Waypoint ticks
  const waypointTicks: WaypointTick[] = []
  let cumTick = 0
  for (let i = 0; i < waypoints.length; i++) {
    waypointTicks.push({
      distNm: Math.round(cumTick * 10) / 10,
      name: waypoints[i]!.name ?? `WP${i + 1}`,
    })
    if (i < legDistancesNm.length) cumTick += legDistancesNm[i]!
  }

  // ── 3. Altitude profile (step function: altitude held across each leg) ─────
  // We emit two points per leg boundary so the chart draws sharp vertical steps.
  const altitudeProfile: ProfilePoint[] = []
  let distCursor = 0

  for (let i = 0; i < waypoints.length - 1; i++) {
    const override = legOverrides[i] ?? {}
    const altFt = override.altFt ?? defaultAltFt
    const legNm = legDistancesNm[i]!
    // Start of this leg
    altitudeProfile.push({ distNm: Math.round(distCursor * 100) / 100, altFt })
    distCursor += legNm
    // End of this leg (same altitude — next iteration will push the new level
    // at this same distNm creating the vertical step). A fuel stop at the end
    // of a leg (not the destination) is a landing.
    const end: ProfilePoint = { distNm: Math.round(distCursor * 100) / 100, altFt }
    const next = waypoints[i + 1]
    if (next?.fuelStop && i + 1 < waypoints.length - 1) {
      end.landing = true
      if (typeof next.elevationFt === 'number') end.groundFt = next.elevationFt
    }
    altitudeProfile.push(end)
  }

  const maxPlannedAltFt = altitudeProfile.reduce((m, p) => Math.max(m, p.altFt), 0)

  // ── 4. Airspace cross-sections ─────────────────────────────────────────────
  // Entry/exit distance-along-route for each intersecting airspace polygon is
  // found from the actual route/boundary CROSSING points (line-intersect
  // between the route line and the polygon outline), not by projecting each
  // polygon vertex onto the route and taking min/max — that older approach
  // used whichever vertex happened to be geometrically nearest to some point
  // on the route, which for a circular/curved boundary (most CTRs) can be a
  // vertex on the FAR side of the circle, making the computed entry distance
  // far too short (e.g. chart shows "inside CTR" while the aircraft is still
  // ~1 NM outside on the map).
  const airspaceBands: AirspaceCrossSection[] = []

  for (const feature of airspaceGeoJson.features) {
    const geom = feature.geometry as Geometry
    if (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon') continue
    if (!bboxesOverlap(routeBbox, bboxOfCoords([polygonCoords(geom)]))) continue   // cheap nationwide-dataset reject
    if (!booleanIntersects(routeLine, feature as Feature)) continue

    const p = feature.properties as AirspaceProps
    if (!p) continue
    if (airspaceEnded(p)) continue
    // A federation's soaring sectors (100+ large polygons) are for the map and for glider pilots: on a route profile they are a band per
    // sector crossed with nothing to separate from, and the route check works from these bands, so it never sees them either (the
    // 'Gliding sectors' alert level governs look-ahead alerts and notices only). Glider sites (GLDR) and model areas still draw.
    if (p.type === GLIDING_SECTOR_TYPE || p.type === DRONE_RULE_TYPE) continue

    const lowerFt = Number(p.lower_ft ?? 0)
    const upperFt = Number(p.upper_ft ?? 0)
    if (upperFt <= 0) continue
    if (lowerFt > ceilingFt) continue

    // Distances (NM along the route) of every point where the route crosses
    // the polygon's boundary.
    const crossingDistsNm: number[] = []
    const boundaryHit = lineIntersect(routeLine, feature as Feature<Polygon | MultiPolygon>)
    for (const hit of boundaryHit.features) {
      const snapped = nearestPointOnLine(routeLine, hit, { units: 'kilometers' })
      crossingDistsNm.push((snapped.properties.location ?? 0) * 0.539957)
    }

    // Route endpoints that are themselves inside the polygon (route starts
    // and/or ends inside the airspace — no boundary crossing on that side).
    const startInside = booleanPointInPolygon(coords[0]!, feature as Feature<Polygon | MultiPolygon>)
    const endInside   = booleanPointInPolygon(coords[coords.length - 1]!, feature as Feature<Polygon | MultiPolygon>)

    let minDistNm = crossingDistsNm.length > 0 ? Math.min(...crossingDistsNm) : Infinity
    let maxDistNm = crossingDistsNm.length > 0 ? Math.max(...crossingDistsNm) : -Infinity
    if (startInside) minDistNm = 0
    if (endInside)   maxDistNm = totalNm

    // Degenerate case: route only grazes the boundary (tangent, no proper
    // crossing) with neither endpoint inside — fall back to the old
    // vertex-projection min/max so the band doesn't just disappear.
    if (!Number.isFinite(minDistNm) || !Number.isFinite(maxDistNm)) {
      const extractCoords = (g: Geometry): [number, number][] => {
        if (g.type === 'Polygon') return (g.coordinates as [number, number][][]).flat()
        if (g.type === 'MultiPolygon') return (g.coordinates as [number, number][][][]).flat(2)
        return []
      }
      minDistNm = Infinity
      maxDistNm = -Infinity
      for (const coord of extractCoords(geom)) {
        const pt = point(coord)
        const snapped = nearestPointOnLine(routeLine, pt, { units: 'kilometers' })
        const distNm = (snapped.properties.location ?? 0) * 0.539957
        if (distNm < minDistNm) minDistNm = distNm
        if (distNm > maxDistNm) maxDistNm = distNm
      }
    }

    // Clamp to route bounds
    minDistNm = Math.max(0, minDistNm)
    maxDistNm = Math.min(totalNm, maxDistNm)
    if (maxDistNm <= minDistNm) continue

    // A route can leave an area and come back (a TMA either side of another one):
    // one band per stretch actually inside, not one band from first to last crossing.
    // Each stretch between two crossings is tested at its midpoint.
    const spans: [number, number][] = []
    if (crossingDistsNm.length > 0) {
      const cuts = [...new Set([0, totalNm, ...crossingDistsNm.map((d) => Math.min(totalNm, Math.max(0, d)))])].sort((a, b) => a - b)
      for (let k = 0; k < cuts.length - 1; k++) {
        const a = cuts[k]!, b = cuts[k + 1]!
        if (b - a < 0.02) continue
        const mid = along(routeLine, ((a + b) / 2) / 0.539957, { units: 'kilometers' })
        if (!booleanPointInPolygon(mid, feature as Feature<Polygon | MultiPolygon>)) continue
        const last = spans[spans.length - 1]
        if (last && a - last[1] < 0.05) last[1] = b
        else spans.push([a, b])
      }
    }
    if (spans.length === 0) spans.push([minDistNm, maxDistNm])

    const bandClass = airspaceDisplayClass(String(p.class ?? ''), String(p.type ?? ''))
    const colours = airspaceColours(bandClass, String(p.type ?? ''))

    for (const [spanMin, spanMax] of spans) airspaceBands.push({
      class:    bandClass,
      type:     String(p.type     ?? ''),
      name:     String(p.name     ?? ''),
      lower_ft: lowerFt,
      upper_ft: upperFt,
      lowerAgl: limitIsAgl(p.lower) && lowerFt > 0 ? true : undefined,
      upperAgl: limitIsAgl(p.upper) ? true : undefined,
      entryNm:  Math.round(spanMin * 10) / 10,
      exitNm:   Math.round(spanMax * 10) / 10,
      openStart: startInside && spanMin <= 0.05 ? true : undefined,
      openEnd:   endInside && spanMax >= totalNm - 0.05 ? true : undefined,
      fill:     colours.fill,
      border:   colours.border,
      tag:      bandTag(bandClass, String(p.type ?? ''), String(p.name ?? '')),
      freq:     firstFrequency(p.frequencies),
    })
  }

  // Sort by lower altitude so closer-to-ground bands render first (painter's order)
  airspaceBands.splice(0, airspaceBands.length, ...mergeCoveredParents(airspaceBands))
  airspaceBands.sort((a, b) => a.lower_ft - b.lower_ft)

  // ── 5. Obstacle markers within lateral corridor ────────────────────────────
  const obstacleMarkers: ObstacleMarker[] = []
  const obstacleCorridorKm = obstacleCorridorNm / 0.539957  // NM → km
  const landmarkCorridorKm = landmarkCorridorNm / 0.539957

  for (const feature of obstacleGeoJson.features) {
    if (feature.geometry?.type !== 'Point') continue
    const [ptLng, ptLat] = (feature.geometry as GeoJSON.Point).coordinates as [number, number]
    if (!pointInBbox(ptLng, ptLat, routeBboxCorridor)) continue   // cheap nationwide-dataset reject
    const p = feature.properties as ObstacleProps
    const snapped = nearestPointOnLine(routeLine, feature as Feature<GeoJSON.Point>, { units: 'kilometers' })
    const lateralKm = snapped.properties.dist ?? Infinity
    if (lateralKm > obstacleCorridorKm) continue

    const distNm = (snapped.properties.location ?? 0) * 0.539957
    if (distNm < 0 || distNm > totalNm) continue

    obstacleMarkers.push({
      // not 0.1 NM: zoomed in that is 12 px, and neighbours fell on the same spot
      distNm:      Math.round(distNm * 100) / 100,
      id:          pointId(p.kind, ptLng, ptLat),
      side:        sideOfRoute(coords, snapped.properties.segmentIndex, ptLng, ptLat),
      lateralNm:   Math.round(lateralKm * 0.539957 * 10) / 10,
      elevationFt: Number(p.elevation_ft ?? 0),
      heightM:     Number(p.height_m     ?? 0),
      heightEstM:  Number(p.height_est_m ?? 0) || 0,
      kind:        String(p.kind         ?? ''),
      name:        String(p.name         ?? ''),
    })
  }

  // ── 5b. Landmark markers within lateral corridor ───────────────────────────
  // Same corridor-snap technique as obstacles, but landmarks carry no
  // elevation/height fields — the renderer floors them at sampled terrain.
  const landmarkMarkers: LandmarkMarker[] = []

  for (const feature of landmarkGeoJson?.features ?? []) {
    if (feature.geometry?.type !== 'Point') continue
    const [ptLng, ptLat] = (feature.geometry as GeoJSON.Point).coordinates as [number, number]
    if (!pointInBbox(ptLng, ptLat, routeBboxCorridor)) continue   // cheap nationwide-dataset reject
    const p = feature.properties as LandmarkProps
    const snapped = nearestPointOnLine(routeLine, feature as Feature<GeoJSON.Point>, { units: 'kilometers' })
    const lateralKm = snapped.properties.dist ?? Infinity
    if (lateralKm > landmarkCorridorKm) continue

    const distNm = (snapped.properties.location ?? 0) * 0.539957
    if (distNm < 0 || distNm > totalNm) continue

    landmarkMarkers.push({
      distNm: Math.round(distNm * 100) / 100,
      id: pointId(p?.kind, ptLng, ptLat),
      side: sideOfRoute(coords, snapped.properties.segmentIndex, ptLng, ptLat),
      lateralNm: Math.round(lateralKm * 0.539957 * 10) / 10,
      heightM: Number(p?.height_m ?? 0) || 0,
      heightEstM: Number(p?.height_est_m ?? 0) || 0,
      kind:   String(p?.kind ?? ''),
      name:   String(p?.name ?? ''),
    })
  }

  return {
    totalNm,
    altitudeProfile,
    maxPlannedAltFt,
    airspaceBands,
    obstacles: obstacleMarkers,
    landmarks: landmarkMarkers,
    waypointTicks,
  }
}

// ---------------------------------------------------------------------------
// Aircraft performance model — projected flight path
// ---------------------------------------------------------------------------

export type AircraftPerfModel = {
  rocSlFpm:         number  // rate of climb at sea level, fpm
  rocCeilingFpm:    number  // rate of climb at service ceiling, fpm (minimum)
  serviceCeilingFt: number  // service ceiling, ft AMSL
  climbIas:         number  // climb indicated airspeed, kts
  descentFpm:       number  // descent rate, fpm (positive)
  descentIas:       number  // descent indicated airspeed, kts
}

/** Rate of climb at a given altitude using the linear ICAO model. */
function rocAtAlt(alt: number, perf: AircraftPerfModel): number {
  if (perf.rocSlFpm <= 0 || perf.serviceCeilingFt <= 0) return 300
  const frac   = Math.min(1, Math.max(0, alt / perf.serviceCeilingFt))
  const minRoc = perf.rocCeilingFpm > 0 ? perf.rocCeilingFpm : 50
  return Math.max(minRoc, perf.rocSlFpm * (1 - frac))
}

/** Horizontal distance (NM) to climb from fromFt to toFt. */
function climbDistNm(fromFt: number, toFt: number, perf: AircraftPerfModel): number {
  if (toFt <= fromFt || perf.climbIas <= 0) return 0
  const avgRoc  = (rocAtAlt(fromFt, perf) + rocAtAlt(toFt, perf)) / 2
  const minutes = (toFt - fromFt) / avgRoc
  return (minutes / 60) * iasToTas(perf.climbIas, (fromFt + toFt) / 2)
}

/** Horizontal distance (NM) to descend from fromFt to toFt. */
function descentDistNm(fromFt: number, toFt: number, perf: AircraftPerfModel): number {
  if (fromFt <= toFt || perf.descentFpm <= 0 || perf.descentIas <= 0) return 0
  const minutes = (fromFt - toFt) / perf.descentFpm
  return (minutes / 60) * iasToTas(perf.descentIas, (fromFt + toFt) / 2)
}

/**
 * Given the planned step-function altitude profile and an aircraft performance
 * model, compute a realistic projected altitude at each sample distance.
 *
 * The algorithm:
 *  • Departure at departureElevFt (defaults to 0 ft); climbs to the first leg's
 *    cruise level as quickly as performance allows.
 *  • Between legs: climbs immediately at the leg start, or descends as late as
 *    possible before the next waypoint.
 *  • Final descent begins as late as possible so the aircraft arrives at
 *    arrivalElevFt (defaults to 0 ft) at the destination.
 */
export function projectFlightPath(
  altitudeProfile:  ProfilePoint[],
  totalNm:          number,
  perf:             AircraftPerfModel,
  sampleDistNm:     number[],
  departureElevFt = 0,
  arrivalElevFt   = 0,
): number[] {
  if (altitudeProfile.length === 0 || sampleDistNm.length === 0) {
    return sampleDistNm.map(() => departureElevFt)
  }
  const verts = buildFlightVertices(altitudeProfile, totalNm, perf, departureElevFt, arrivalElevFt)
  return sampleDistNm.map(d => interpolateVertices(verts, d))
}

/** Generic light-aircraft climb/descent model, used for the planned-altitude
 *  line when no aircraft profile is configured. */
/** An empty FeatureCollection, for building a profile without obstacles / airspace. */
export const EMPTY_FEATURES: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] }

export const DEFAULT_PERF_MODEL: AircraftPerfModel = {
  rocSlFpm: 700, rocCeilingFpm: 100, serviceCeilingFt: 14000,
  climbIas: 75, descentFpm: 500, descentIas: 90,
}

/**
 * Planned-altitude line as polyline vertices: starts at departure elevation,
 * ramps linearly up to the first leg's planned altitude, follows later leg
 * changes, and ramps linearly down to arrival elevation at the destination.
 * Falls back to DEFAULT_PERF_MODEL when no aircraft performance is known.
 */
export function plannedAltitudeLine(
  altitudeProfile: ProfilePoint[],
  totalNm:         number,
  perf:            AircraftPerfModel | null | undefined,
  departureElevFt = 0,
  arrivalElevFt   = 0,
): ProfilePoint[] {
  if (altitudeProfile.length === 0) return []
  return buildFlightVertices(altitudeProfile, totalNm, perf ?? DEFAULT_PERF_MODEL, departureElevFt, arrivalElevFt)
}

function interpolateVertices(verts: ProfilePoint[], d: number): number {
  for (let i = 0; i < verts.length - 1; i++) {
    const { distNm: v1, altFt: a1 } = verts[i]!
    const { distNm: v2, altFt: a2 } = verts[i + 1]!
    if (d >= v1 && d <= v2) {
      if (v2 === v1) return a1
      return Math.round(a1 + ((d - v1) / (v2 - v1)) * (a2 - a1))
    }
  }
  return verts[verts.length - 1]!.altFt
}

/**
 * Smooth planned path for the whole route. Intermediate landings (fuel stops)
 * split it into flights that each climb from the ground and descend to it;
 * the stop's field elevation is used when known, else 0 ft.
 */
function buildFlightVertices(
  altitudeProfile:  ProfilePoint[],
  totalNm:          number,
  perf:             AircraftPerfModel,
  departureElevFt:  number,
  arrivalElevFt:    number,
): ProfilePoint[] {
  const nLegs = Math.floor(altitudeProfile.length / 2)
  const cuts: number[] = []   // leg indices that end in a landing
  for (let i = 0; i < nLegs - 1; i++) if (altitudeProfile[i * 2 + 1]!.landing) cuts.push(i)
  if (cuts.length === 0) return buildSegmentVertices(altitudeProfile, totalNm, perf, departureElevFt, arrivalElevFt)

  const out: ProfilePoint[] = []
  let firstLeg = 0
  let startNm = 0
  let depElev = departureElevFt
  for (const endLeg of [...cuts, nLegs - 1]) {
    const isLast = endLeg === nLegs - 1
    const endPt = altitudeProfile[endLeg * 2 + 1]!
    const endNm = isLast ? totalNm : endPt.distNm
    const arrElev = isLast ? arrivalElevFt : (endPt.groundFt ?? 0)
    const part = altitudeProfile.slice(firstLeg * 2, endLeg * 2 + 2).map(p => ({ distNm: p.distNm - startNm, altFt: p.altFt }))
    const verts = buildSegmentVertices(part, endNm - startNm, perf, depElev, arrElev)
    for (let k = out.length === 0 ? 0 : 1; k < verts.length; k++) {
      out.push({ distNm: Math.round((verts[k]!.distNm + startNm) * 100) / 100, altFt: verts[k]!.altFt })
    }
    firstLeg = endLeg + 1
    startNm = endNm
    depElev = arrElev
  }
  return out
}

function buildSegmentVertices(
  altitudeProfile:  ProfilePoint[],
  totalNm:          number,
  perf:             AircraftPerfModel,
  departureElevFt:  number,
  arrivalElevFt:    number,
): ProfilePoint[] {

  // Extract leg altitudes and waypoint end-distances from the step profile.
  // Profile pairs: [legStart, legEnd] with same altFt per leg.
  const nLegs = Math.floor(altitudeProfile.length / 2)
  const legAlts:    number[] = []
  const wpEndDists: number[] = []
  for (let i = 0; i < nLegs; i++) {
    legAlts.push(altitudeProfile[i * 2]!.altFt)
    wpEndDists.push(altitudeProfile[i * 2 + 1]!.distNm)
  }

  // Build smooth profile vertices using a state machine.
  const verts: ProfilePoint[] = [{ distNm: 0, altFt: departureElevFt }]
  let curAlt  = departureElevFt
  let curDist = 0

  for (let i = 0; i < nLegs; i++) {
    const legEndNm  = wpEndDists[i]!
    const targetAlt = legAlts[i]!

    if (targetAlt > curAlt) {
      // Climb immediately at the start of the leg (or continuing from before).
      const tocNm = Math.min(curDist + climbDistNm(curAlt, targetAlt, perf), legEndNm)
      verts.push({ distNm: tocNm, altFt: targetAlt })
      curAlt  = targetAlt
      curDist = tocNm
      if (curDist < legEndNm) {
        verts.push({ distNm: legEndNm, altFt: targetAlt })
        curDist = legEndNm
      }
    } else if (targetAlt < curAlt) {
      // Descend as late as possible before the end of the leg.
      const todNm = Math.max(legEndNm - descentDistNm(curAlt, targetAlt, perf), curDist)
      if (todNm > curDist) {
        verts.push({ distNm: todNm, altFt: curAlt })
      }
      verts.push({ distNm: legEndNm, altFt: targetAlt })
      curAlt  = targetAlt
      curDist = legEndNm
    } else {
      // Same altitude — cruise.
      verts.push({ distNm: legEndNm, altFt: targetAlt })
      curDist = legEndNm
    }
  }

  // Final descent to arrivalElevFt at destination.
  // After the leg loop, the last vertex is usually at totalNm (cruise altitude),
  // so we cannot simply append — the TOD falls BEFORE that vertex.
  // Solution: pop verts strictly past todNm, then insert the descent ramp.
  if (curAlt > arrivalElevFt) {
    const descentDist = descentDistNm(curAlt, arrivalElevFt, perf)
    // The descent may start no earlier than where the final level was first reached. On a short route
    // the full descent does not fit, and starting before that point used to pop every vertex: the whole
    // plan (each leg's climb) vanished and the line ran straight from departure to arrival.
    let levelReachedNm = 0
    for (let k = verts.length - 1; k >= 0 && verts[k]!.altFt === curAlt; k--) levelReachedNm = verts[k]!.distNm
    const todNm = Math.max(totalNm - descentDist, levelReachedNm)

    if (todNm >= totalNm) {
      // Route is too short to complete a full descent — force arrival altitude.
      if (verts[verts.length - 1]!.distNm < totalNm) {
        verts.push({ distNm: totalNm, altFt: arrivalElevFt })
      } else {
        verts[verts.length - 1]!.altFt = arrivalElevFt
      }
    } else {
      // Backtrack: remove vertices strictly after the TOD so we can insert
      // a proper cruise → descent ramp.
      while (verts.length > 1 && verts[verts.length - 1]!.distNm > todNm) {
        verts.pop()
      }
      // Extend cruise to TOD if the last vertex ends before it.
      if (verts[verts.length - 1]!.distNm < todNm) {
        verts.push({ distNm: todNm, altFt: curAlt })
      }
      // Descend to arrival elevation at the destination.
      verts.push({ distNm: totalNm, altFt: arrivalElevFt })
    }
  } else if (verts[verts.length - 1]!.distNm < totalNm) {
    verts.push({ distNm: totalNm, altFt: arrivalElevFt })
  }

  return verts
}

// ---------------------------------------------------------------------------
// Terrain profile (async, OpenTopoData EU-DEM 25 m)
// ---------------------------------------------------------------------------

const TERRAIN_MAX_PTS = 100   // single request; API limit is 100 per call
/** Local-DEM sample cap for denseLookup (a recorded flight): ~0.5 NM spacing up to 300 NM. */
const TERRAIN_DENSE_MAX_PTS = 600

/**
 * Fetch ground elevations along the route from OpenTopoData (EU-DEM 25 m).
 * Samples up to TERRAIN_MAX_PTS evenly-spaced points → one POST request.
 * Pass an AbortSignal to cancel on route change.
 *
 * @param waypoints route waypoints (≥2 required)
 * @param baseUrl   pass '' for web (relative URL via Vite proxy / nginx same-origin);
 *                  pass API_BASE for native (absolute URL to the api server's
 *                  nginx proxy at /api/elevation/eudem25m) -- NOT TILE_BASE,
 *                  which in production points at a different host (the R2
 *                  tiles bucket domain) and 401s on this path
 */
export async function fetchTerrainProfile(
  waypoints: RouteWaypoint[],
  baseUrl = '',
  signal?:   AbortSignal,
  /** Offline fallback (e.g. the hillshade DEM, @open-vfr/shared/terrainDem):
   *  used when the elevation API is unreachable. Sampled sequentially so
   *  only a handful of DEM tiles are ever decoded at once. */
  fallback?: ElevationLookup | null,
  /** preferLookup: ask `fallback` first and the API only when it does not
   *  cover every sample. For terrain asked for again and again in flight (the
   *  look-ahead profile that moves with the aircraft): a local DEM answers
   *  at once, offline, and costs the shared elevation budget nothing. */
  /** denseLookup: with preferLookup, sample the local DEM every ~0.5 NM (up to
   *  TERRAIN_DENSE_MAX_PTS) instead of the API's 100-point cap. For long paths
   *  (a recorded flight): the DEM costs nothing per sample, the API has a
   *  per-call limit and a shared budget, so the API keeps its 100 points. */
  /** allowPartial: when the API cannot be reached after a DEM-first try that failed only for want of FULL coverage,
   *  return what the DEM has with the gaps marked `noData` instead of throwing. Only for a caller that shows those gaps
   *  (the native vertical profile); the API's route terrain and the web chart rely on the throw. */
  opts?: { preferLookup?: boolean; denseLookup?: boolean; allowPartial?: boolean },
): Promise<TerrainPoint[]> {
  if (waypoints.length < 2) return []

  const coords    = waypoints.map((w) => [w.lng, w.lat] as [number, number])
  const routeLine = lineString(coords)
  const totalKm   = length(routeLine, { units: 'kilometers' })
  const totalNm   = totalKm * 0.539957

  const sampleAlong = (n: number) => {
    const stepKm = totalKm / (n - 1)
    const out: { distNm: number; lat: number; lng: number }[] = []
    for (let i = 0; i < n; i++) {
      const distKm = Math.min(i * stepKm, totalKm)
      const pt     = along(routeLine, distKm, { units: 'kilometers' })
      out.push({ distNm: distKm * 0.539957, lng: pt.geometry.coordinates[0]!, lat: pt.geometry.coordinates[1]! })
    }
    return out
  }
  // Choose sample count so spacing is ~1 NM but capped at TERRAIN_MAX_PTS.
  const samples = sampleAlong(Math.min(TERRAIN_MAX_PTS, Math.max(10, Math.ceil(totalNm))))

  const triedLookup = !!(opts?.preferLookup && fallback)
  if (triedLookup) {
    try {
      // Every sample must hit the DEM: a route leaving its coverage (archive
      // edge, border) would otherwise get flat carried-forward values there.
      const lookupSamples = opts?.denseLookup
        ? sampleAlong(Math.min(TERRAIN_DENSE_MAX_PTS, Math.max(10, Math.ceil(totalNm * 2))))
        : samples
      return await terrainProfileFromLookup(lookupSamples, fallback!, signal, { requireFull: true })
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') throw err
      // DEM does not cover the whole route: ask the API below.
    }
  }

  const locStr = samples.map((s) => `${s.lat.toFixed(5)},${s.lng.toFixed(5)}`).join('|')

  try {
    // GET, not POST: the same route then maps to the same URL, so the web
    // service worker can cache the response (terrain does not change) and a
    // repeat route keeps its terrain/MSA offline. 100 points is ~1.7 KB of
    // query string, well inside any URL limit.
    // Session required (API server proxy, apps/api externalProxy.ts).
    // Retries network blips / 502 / 504 only: a 429/503 from the proxy means
    // the shared OpenTopoData budget is used up for now -- fall back to the
    // DEM below instead of asking again.
    const resp = await fetchWithRetry(
      `${baseUrl}/api/elevation/eudem25m?${new URLSearchParams({ locations: locStr }).toString()}`,
      { signal, headers: await apiAuthHeaders() },
      { retryStatuses: [502, 504] },
    )
    if (!resp.ok) throw new Error(`OpenTopoData HTTP ${resp.status}`)

    const data = await resp.json() as {
      results: { elevation: number | null }[]
      status:  string
    }
    if (data.status !== 'OK') throw new Error(`OpenTopoData: ${data.status}`)

    // A sample without a value is unknown ground, never 0 ft: it becomes a gap (noData) at the higher known
    // neighbour (fillTerrainGaps). Over the sea the API has no value either: resolveTerrainGaps turns a gap the
    // terrain grid confirms as sea back into 0 ft (and no gap), and gives a land gap the grid's cell maximum.
    // (The DEM is not asked per gap: on the web it is remote, and every coastal route would fetch tiles for its sea.)
    return fillTerrainGaps(samples.map((s, i): TerrainPoint => {
      const distNm = Math.round(s.distNm * 100) / 100
      const m = data.results[i]?.elevation
      return typeof m === 'number' && Number.isFinite(m) ? { distNm, elevFt: Math.round(m * 3.28084) } : { distNm, elevFt: 0, noData: true }
    }))
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError' || !fallback) throw err
    // After a DEM-first try that failed for want of full coverage: throw, unless the caller shows gaps (allowPartial) --
    // in flight a route leaving the stored terrain would otherwise lose its whole ground line offline, the covered part too.
    if (triedLookup && !opts?.allowPartial) throw err
    // The API is not there (offline): what the DEM has, gaps marked noData.
    return terrainProfileFromLookup(samples, fallback, signal)
  }
}

/** Sample a route's terrain from a local elevation lookup (DEM fallback).
 *  Sequential on purpose: consecutive samples share tiles, so the DEM's small
 *  LRU is enough and nothing is decoded in parallel. Throws when the lookup
 *  has no coverage for the whole route (caller treats it like an API failure). */
export async function terrainProfileFromLookup(
  samples: { distNm: number; lat: number; lng: number }[],
  lookup:  ElevationLookup,
  signal?: AbortSignal,
  /** requireFull: throw unless every sample has a DEM value (used when the
   *  DEM goes first and the API is still there to fill gaps). */
  opts?: { requireFull?: boolean },
): Promise<TerrainPoint[]> {
  const out: TerrainPoint[] = []
  let hits = 0
  for (const s of samples) {
    if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    const ft = await lookup.elevationFt(s.lat, s.lng)
    if (ft != null) hits++
    const distNm = Math.round(s.distNm * 100) / 100
    out.push(ft != null ? { distNm, elevFt: ft } : { distNm, elevFt: 0, noData: true })
  }
  if (hits === 0) throw new Error('terrain: no DEM coverage along route')
  if (opts?.requireFull && hits < samples.length) throw new Error('terrain: DEM covers only part of the route')
  // Gaps (no tile, edge of coverage) take the higher known neighbour.
  return fillTerrainGaps(out)
}

/**
 * Give every gap (`noData` sample) the HIGHER of the nearest known samples before and after it (0 when there is none),
 * so the MSA and terrain clearance built on the samples err high over unknown ground. Known samples are unchanged.
 */
export function fillTerrainGaps(pts: readonly TerrainPoint[]): TerrainPoint[] {
  if (!pts.some((p) => p.noData)) return pts as TerrainPoint[]
  const before: (number | null)[] = []
  let last: number | null = null
  for (const p of pts) { before.push(last); if (!p.noData) last = p.elevFt }
  const out = pts.map((p) => ({ ...p }))
  let next: number | null = null
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i]!
    if (!p.noData) { next = p.elevFt; continue }
    out[i]!.elevFt = Math.max(before[i] ?? 0, next ?? 0)
  }
  return out
}

/**
 * Settle terrain gaps (`noData` samples) with the maximum-elevation grid (mefGrid.ts), which knows land from sea:
 *  - a grid cell with land in it: the gap takes the cell's highest terrain (an upper bound for the ground there) and
 *    stays a gap (the ground line there is still not measured);
 *  - a cell the grid holds as sea (no data inside the grid, or the 0 ft code) and no grid with land there: real sea
 *    level, 0 ft, and NOT a gap -- a sea crossing is not "missing terrain";
 *  - outside every grid: unchanged (the higher-neighbour fill of fillTerrainGaps).
 * Returns the input itself when nothing changed (stable for memoised callers). Idempotent.
 */
export function resolveTerrainGaps(
  waypoints: readonly RouteWaypoint[],
  pts: readonly TerrainPoint[],
  grids: readonly MefGrid[],
): TerrainPoint[] {
  if (grids.length === 0 || waypoints.length < 2 || !pts.some((p) => p.noData)) return pts as TerrainPoint[]
  const line = lineString(waypoints.map((w) => [w.lng, w.lat]))
  const totalKm = length(line, { units: 'kilometers' })
  let changed = false
  const out = pts.map((p) => {
    if (!p.noData) return p
    const c = along(line, Math.max(0, Math.min(totalKm, p.distNm / 0.539957)), { units: 'kilometers' }).geometry.coordinates
    const lng = c[0]!, lat = c[1]!
    let land: number | null = null
    let sea = false
    for (const g of grids) {
      const cell = mefCellAt(g, lat, lng)
      // 0 ft = highest ground at or below sea level; 'sea' = no data in a grid built with the land mask; 'unknown' says nothing
      if (cell.kind === 'sea' || (cell.kind === 'land' && cell.ft === 0)) sea = true
      else if (cell.kind === 'land') land = Math.max(land ?? 0, cell.ft)
    }
    if (land != null) {
      if (p.elevFt === land && p.elevIsMax) return p
      changed = true
      return { distNm: p.distNm, elevFt: land, noData: true as const, elevIsMax: true as const }
    }
    if (sea) {
      changed = true
      return { distNm: p.distNm, elevFt: 0 }
    }
    return p
  })
  return changed ? out : (pts as TerrainPoint[])
}

/** Spacing of the grid look-ups along the track in raiseGroundLine: shorter than a cell (~0.13 x 0.25 NM). */
const GRID_STEP_NM = 0.08

/**
 * Terrain samples for DRAWING the ground line: every sample stays, and where the track crosses a grid cell clearly
 * higher (GRID_OVER_DEM_FT) than the line between two samples, that cell is added as a point. A ridge or summit can lie
 * between samples 1 NM apart, and the elevation model used in flight is smoothed (see mefGrid cautiousGroundFt); raising
 * the samples themselves would fill the valleys. Not for lifting AGL limits, which must not err high for a floor.
 * Returns the input itself when nothing was added.
 */
export function raiseGroundLine(waypoints: readonly RouteWaypoint[], pts: readonly TerrainPoint[], grids: readonly MefGrid[]): TerrainPoint[] {
  if (grids.length === 0 || waypoints.length < 2 || pts.length < 2) return pts as TerrainPoint[]
  const legs: { a: RouteWaypoint; b: RouteWaypoint; from: number; nm: number }[] = []
  let total = 0
  for (let k = 1; k < waypoints.length; k++) {
    const nm = distanceNm(waypoints[k - 1]!, waypoints[k]!)
    if (nm > 0) legs.push({ a: waypoints[k - 1]!, b: waypoints[k]!, from: total, nm })
    total += nm
  }
  const cellMaxAt = (distNm: number): number | null => {
    const leg = legs.find((l) => distNm <= l.from + l.nm) ?? legs[legs.length - 1]
    if (!leg) return null
    const t = Math.min(1, Math.max(0, (distNm - leg.from) / leg.nm))
    const lat = leg.a.lat + t * (leg.b.lat - leg.a.lat), lng = leg.a.lng + t * (leg.b.lng - leg.a.lng)
    let max: number | null = null
    for (const g of grids) { const ft = mefFtAt(g, lat, lng); if (ft != null && (max == null || ft > max)) max = ft }
    return max
  }
  const out: TerrainPoint[] = [pts[0]!]
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i - 1]!, q = pts[i]!
    const span = q.distNm - p.distNm
    // The highest cell of each run that stands clear of the line p-q: one point per ridge, not one per look-up.
    let peak: TerrainPoint | null = null
    for (let d = p.distNm + GRID_STEP_NM / 2; d < q.distNm; d += GRID_STEP_NM) {
      const ft = cellMaxAt(d)
      const line = p.elevFt + ((d - p.distNm) / span) * (q.elevFt - p.elevFt)
      if (ft != null && ft - line > GRID_OVER_DEM_FT) {
        if (!peak || ft > peak.elevFt) peak = { distNm: Math.round(d * 100) / 100, elevFt: ft }
      } else if (peak) { out.push(peak); peak = null }
    }
    if (peak) out.push(peak)
    out.push(q)
  }
  return out.length === pts.length ? (pts as TerrainPoint[]) : out
}

/** Route distance (NM) whose terrain is unknown (`noData` samples, each counted for the half-gaps to its neighbours). */
export function terrainGapNm(pts: readonly TerrainPoint[]): number {
  let nm = 0
  for (let i = 0; i < pts.length; i++) {
    if (!pts[i]!.noData) continue
    const prev = i > 0 ? pts[i - 1]!.distNm : pts[i]!.distNm
    const next = i < pts.length - 1 ? pts[i + 1]!.distNm : pts[i]!.distNm
    nm += (next - prev) / 2
  }
  return nm
}

// ---------------------------------------------------------------------------
// MSA computation — Minimum Safe Altitude per terrain sample point
// ---------------------------------------------------------------------------


/**
 * Returns the aircraft's current distance in nautical miles along a planned
 * route by projecting `pos` onto the nearest point of the route polyline.
 * Used to drive the "you are here" marker on the VirtualRadar chart.
 */
export function distanceAlongRouteNm(
  waypoints: RouteWaypoint[],
  pos: { lat: number; lng: number },
  /**
   * Where the aircraft was last (NM along the route). A route that runs over its own track (out and back,
   * a closed circuit) has several points equally near `pos`; with a hint the one closest to it is taken,
   * so the marker does not jump to the other pass. Without it the first (smallest distance) wins.
   */
  hintNm?: number,
): number {
  if (waypoints.length < 2) return 0
  const target = point([pos.lng, pos.lat])
  // Per leg: nearest point on that leg alone, and the distance along the route to its start.
  const cands: { dist: number; along: number }[] = []
  let legStartKm = 0
  for (let i = 1; i < waypoints.length; i++) {
    const a = waypoints[i - 1]!, b = waypoints[i]!
    const leg = lineString([[a.lng, a.lat], [b.lng, b.lat]])
    const snapped = nearestPointOnLine(leg, target, { units: 'kilometers' })
    cands.push({ dist: snapped.properties.dist ?? 0, along: legStartKm + (snapped.properties.location ?? 0) })
    legStartKm += length(leg, { units: 'kilometers' })
  }
  const minDist = Math.min(...cands.map((c) => c.dist))
  // Passes within 0.5 km of the nearest are "the same place"; pick among them.
  const near = cands.filter((c) => c.dist <= minDist + 0.5)
  const best = hintNm != null
    ? near.reduce((p, c) => (Math.abs(c.along / 1.852 - hintNm) < Math.abs(p.along / 1.852 - hintNm) ? c : p))
    : near[0]!
  return best.along / 1.852 // km → NM
}

/** Total length of a route in NM, on the same geodesic as distanceAlongRouteNm (so the two are comparable). */
export function routeLengthNm(waypoints: RouteWaypoint[]): number {
  if (waypoints.length < 2) return 0
  return length(lineString(waypoints.map((w) => [w.lng, w.lat])), { units: 'kilometers' }) / 1.852
}

/**
 * Perpendicular (lateral) distance in nautical miles from `pos` to the
 * nearest point on the planned route polyline — the cross-track error.
 * Used to flag the VirtualRadar/VerticalProfile chart as showing a route
 * the aircraft is no longer actually on: the chart's terrain/airspace/MSA
 * data is always sampled along the *planned* corridor (see module header),
 * so once the aircraft has meaningfully diverged from that line, what's
 * drawn ahead of the "you are here" marker no longer reflects the terrain
 * the aircraft will actually overfly. Cheap early-warning companion to
 * distanceAlongRouteNm above — a separate turf call rather than folding into
 * that function's return value, so existing call sites (which only need the
 * along-route distance) don't have to change shape.
 */
export function routeCrossTrackNm(
  waypoints: RouteWaypoint[],
  pos: { lat: number; lng: number },
): number {
  if (waypoints.length < 2) return 0
  const routeLine = lineString(waypoints.map((w) => [w.lng, w.lat]))
  const snapped = nearestPointOnLine(routeLine, point([pos.lng, pos.lat]), { units: 'kilometers' })
  const km = snapped.properties.dist ?? 0
  return km / 1.852 // km → NM
}

/**
 * Inverse of distanceAlongRouteNm — given a cumulative NM distance along the
 * route, return the corresponding geographic coordinate.
 * Uses @turf/along which interpolates along the LineString.
 */
export function coordinateAlongRouteNm(
  waypoints: RouteWaypoint[],
  distNm: number,
): { lng: number; lat: number } {
  if (waypoints.length < 2) return { lng: waypoints[0]?.lng ?? 0, lat: waypoints[0]?.lat ?? 0 }
  const routeLine = lineString(waypoints.map((w) => [w.lng, w.lat]))
  const km = distNm * 1.852
  const totalKm = length(routeLine, { units: 'kilometers' })
  // Clamp to route extents
  const clampedKm = Math.max(0, Math.min(km, totalKm))
  const pt = along(routeLine, clampedKm, { units: 'kilometers' })
  const [lng, lat] = pt.geometry.coordinates as [number, number]
  return { lng, lat }
}

/**
 * Compute MSA at each terrain sample point.
 *
 * For each point, scan all other terrain samples within the abeam margin (default 5 NM)
 * window along the route (i.e. the route-distance axis, not lateral distance —
 * this is a conservative simplification appropriate for VFR planning: it
 * effectively checks a "sausage" of terrain either side of the route segment).
 * MSA = max(terrain + terrain clearance, obstacle tip + obstacle clearance).
 * Margins: see msaMargins.ts.
 *
 * msaFt 0 means UNKNOWN ground (no grid value and no elevation for the
 * sample, no obstacle): callers must treat it as "no MSA", never as 0 ft.
 * Known ground at or below sea level (open sea, a polder) gets
 * max(0, terrain) + terrain clearance, so over water the MSA is the clearance.
 *
 * The corridor is sampled along the route distance axis rather than laterally
 * because we only have elevation data along the centreline.  For a proper
 * lateral scan the user would need a full DEM raster (Phase 2 deferred task).
 * This approach is standard for single-corridor MSA used in VFR planning tools.
 */
export function computeMsaProfile(
  terrainPts: TerrainPoint[],
  margins?: Partial<MsaMargins> | null,
  /** Obstacle tips (AMSL) along the route (within the abeam distance of it);
   *  each raises the MSA to tip + obstacle clearance where it is abeam.
   *  Optional: terrain only if omitted. */
  obstacles?: readonly { distNm: number; elevationFt: number }[],
  /** Highest terrain in each sample's stretch of the abeam corridor (same
   *  indexing as `terrainPts`, from corridorTerrainAlongRoute); null where the
   *  grid has no data. */
  corridorMaxFt?: readonly (number | null)[] | null,
): MsaPoint[] {
  if (terrainPts.length === 0) return []
  const m = resolveMsaMargins(margins)
  const obs = obstacles ?? []

  return terrainPts.map((pt, i) => {
    const corridor = corridorMaxFt?.[i]
    // A sample stands for the stretch from the previous sample to the next
    // (see corridorTerrainAlongRoute): the step lookup and the line drawn
    // between two samples then never fall below what lies in between.
    let lo: number, hi: number, maxElev: number
    // Whether the ground HERE is known: a grid value for this stretch, or this sample's own elevation (a gap the grid settled
    // as sea is known: 0 ft). Only then does low ground (sea, at or below 0 ft) get the terrain clearance; a neighbour's
    // value does not make an unknown sample known (higher neighbours still raise maxElev).
    let known: boolean
    if (corridor != null) {
      lo = terrainPts[i - 1]?.distNm ?? pt.distNm
      hi = terrainPts[i + 1]?.distNm ?? pt.distNm
      maxElev = Math.max(corridor, pt.elevFt)
      known = true
    } else {
      // No grid: nothing is known beside the track, so stay conservative and
      // take the centreline maximum within the abeam distance along it.
      lo = pt.distNm - m.abeamNm
      hi = pt.distNm + m.abeamNm
      maxElev = 0
      known = !pt.noData
      for (const q of terrainPts) {
        if (q.distNm >= lo && q.distNm <= hi && q.elevFt > maxElev) maxElev = q.elevFt
      }
    }
    let maxTip = 0
    for (const o of obs) {
      if (o.distNm < lo || o.distNm > hi) continue
      if (o.elevationFt > maxTip) maxTip = o.elevationFt
    }

    // Round up to the next 100 ft for a conventional MSA presentation. Known ground at or below 0 ft gets the terrain
    // clearance above 0 ft; ground nothing is known about gives 0 (unknown).
    const forTerrain  = maxElev > 0 || known ? Math.max(0, maxElev) + m.terrainClearanceFt : 0
    const forObstacle = maxTip  > 0 ? maxTip  + m.obstacleClearanceFt : 0
    const rawMsa = Math.max(forTerrain, forObstacle)
    return { distNm: pt.distNm, msaFt: rawMsa > 0 ? Math.ceil(rawMsa / 100) * 100 : 0 }
  })
}

/** Cumulative distance (NM, same measure as the terrain samples) of every waypoint. */
function waypointDistsNm(waypoints: readonly RouteWaypoint[]): number[] {
  const out = [0]
  for (let k = 1; k < waypoints.length; k++) {
    const a = waypoints[k - 1]!, b = waypoints[k]!
    out.push(out[k - 1]! + length(lineString([[a.lng, a.lat], [b.lng, b.lat]]), { units: 'kilometers' }) * 0.539957)
  }
  return out
}

/** Highest grid terrain in the corridor between route distances lo..hi (strips only, no caps). */
function stripMaxAlongRoute(
  waypoints: readonly RouteWaypoint[], wpDist: readonly number[], grids: readonly MefGrid[], lo: number, hi: number, abeamNm: number,
): number | null {
  let best: number | null = null
  for (let k = 0; k + 1 < waypoints.length; k++) {
    const from = Math.max(lo, wpDist[k]!), to = Math.min(hi, wpDist[k + 1]!)
    if (to < from) continue
    const legNm = wpDist[k + 1]! - wpDist[k]!
    if (!(legNm > 0)) continue
    const v = segmentStripMaxFt(grids, waypoints[k]!, waypoints[k + 1]!, legNm, from - wpDist[k]!, to - wpDist[k]!, abeamNm)
    if (v != null && (best == null || v > best)) best = v
  }
  return best
}

/**
 * Highest terrain (ft) in each terrain sample's stretch of the abeam
 * corridor, from the offline grid-maximum file (see mefGrid.ts). One entry
 * per `terrainPts` element; null where no grid covers it. Empty `grids` gives
 * all nulls, so callers can pass it straight to computeMsaProfile.
 *
 * Sample i stands for the corridor from sample i-1 to sample i+1 (the strip
 * along the legs there, `abeamNm` either side). Neighbouring stretches
 * overlap, so the step lookup of the MSA (a sample's value holds until the
 * next) and the line drawn between two samples are never below the terrain
 * in between, while a hill only shows where it is abeam -- not, as with a
 * circle around each sample, `abeamNm` before and after it, which drew long
 * flat plateaus. At each waypoint the part of the circle no strip covers
 * (outside of a turn, before the start, after the end) is added to the
 * samples whose stretch includes the waypoint.
 */
export function corridorTerrainAlongRoute(
  waypoints: RouteWaypoint[],
  terrainPts: readonly TerrainPoint[],
  grids: readonly MefGrid[],
  margins?: Partial<MsaMargins> | null,
): (number | null)[] {
  if (grids.length === 0 || waypoints.length < 2) return terrainPts.map(() => null)
  const { abeamNm } = resolveMsaMargins(margins)
  const wpDist = waypointDistsNm(waypoints)
  const caps = waypoints.map((wp, k) =>
    waypointCapMaxFt(grids, wp, waypoints[k - 1] ?? null, waypoints[k + 1] ?? null, abeamNm, true))
  return terrainPts.map((pt, i) => {
    const lo = terrainPts[i - 1]?.distNm ?? pt.distNm
    const hi = terrainPts[i + 1]?.distNm ?? pt.distNm
    let best = stripMaxAlongRoute(waypoints, wpDist, grids, lo, hi, abeamNm)
    // Caps: the first / last sample always (start and end), otherwise when
    // the stretch contains the waypoint.
    for (let k = 0; k < waypoints.length; k++) {
      const c = caps[k]
      if (c == null) continue
      const d = wpDist[k]!
      const owns = (i === 0 && k === 0) || (i === terrainPts.length - 1 && k === waypoints.length - 1) || (d >= lo && d <= hi)
      if (owns && (best == null || c > best)) best = c
    }
    return best
  })
}

/**
 * MSA floor (ft) per leg from the grid: the highest terrain in the leg's
 * strip and in the FULL circle of `abeamNm` around both its ends, + terrain
 * clearance, and obstacles within the abeam distance of the leg or of its
 * ends (by route distance, as listed in the profile), + obstacle clearance;
 * rounded up to 100 ft (sea, 0 ft, still gets the terrain clearance). 0 without grid data.
 *
 * The leg MSA (labels, "leg below MSA") takes the max of this and the
 * per-sample figures, so it covers what a circle around every point of the
 * leg covers: narrowing the per-sample corridor to what is abeam never lowers
 * a leg's MSA.
 */
export function legCorridorMsaFt(
  waypoints: readonly RouteWaypoint[],
  grids: readonly MefGrid[],
  margins?: Partial<MsaMargins> | null,
  obstacles?: readonly { distNm: number; elevationFt: number }[],
): number[] {
  if (waypoints.length < 2) return []
  const m = resolveMsaMargins(margins)
  const wpDist = waypointDistsNm(waypoints)
  const out: number[] = []
  for (let k = 0; k + 1 < waypoints.length; k++) {
    const a = waypoints[k]!, b = waypoints[k + 1]!
    const legNm = wpDist[k + 1]! - wpDist[k]!
    let terrain: number | null = null
    if (grids.length > 0) {
      for (const v of [
        legNm > 0 ? segmentStripMaxFt(grids, a, b, legNm, 0, legNm, m.abeamNm) : null,
        waypointCapMaxFt(grids, a, null, null, m.abeamNm, false),
        waypointCapMaxFt(grids, b, null, null, m.abeamNm, false),
      ]) if (v != null && (terrain == null || v > terrain)) terrain = v
    }
    let tip = 0
    for (const o of obstacles ?? []) {
      if (o.distNm < wpDist[k]! - m.abeamNm || o.distNm > wpDist[k + 1]! + m.abeamNm) continue
      if (o.elevationFt > tip) tip = o.elevationFt
    }
    // a grid value is known ground: sea (0 ft) still gets the terrain clearance; no grid value, nothing
    const raw = Math.max(terrain != null ? Math.max(0, terrain) + m.terrainClearanceFt : 0, tip > 0 ? tip + m.obstacleClearanceFt : 0)
    out.push(raw > 0 ? Math.ceil(raw / 100) * 100 : 0)
  }
  return out
}

/**
 * Terrain for the MSA when there may be no elevation data: the fetched samples
 * (plus the corridor maximum from the offline grid), or, when the fetch failed
 * and the grid is loaded, samples made along the route from the grid alone.
 *
 * Why: the MSA is computed per terrain sample, so a failed elevation fetch (no
 * network, no downloaded hillshade DEM) left no MSA at all even with the small
 * terrain grid cached. The grid holds the highest terrain per ~460 m cell, so an
 * MSA from it alone is never below the real one. Samples made from the grid are
 * for the MSA only: callers must not draw them as the ground line.
 *
 * `allowGridOnly` is false while the fetch is still running (no flicker from a
 * grid MSA to the real one), true once it has failed.
 */
export function terrainForMsa(
  waypoints: RouteWaypoint[],
  terrainPts: readonly TerrainPoint[],
  grids: readonly MefGrid[],
  margins: Partial<MsaMargins> | null | undefined,
  allowGridOnly: boolean,
): { pts: TerrainPoint[]; corridorFt: (number | null)[]; fromGridOnly: boolean } {
  if (terrainPts.length > 0) {
    // Gaps: the grid's cell maximum over land, 0 ft where it confirms sea (resolveTerrainGaps).
    return { pts: [...resolveTerrainGaps(waypoints, terrainPts, grids)], corridorFt: corridorTerrainAlongRoute(waypoints, terrainPts, grids, margins), fromGridOnly: false }
  }
  if (!allowGridOnly || grids.length === 0 || waypoints.length < 2) return { pts: [], corridorFt: [], fromGridOnly: false }
  const totalNm = length(lineString(waypoints.map((w) => [w.lng, w.lat])), { units: 'kilometers' }) * 0.539957
  if (!(totalNm > 0)) return { pts: [], corridorFt: [], fromGridOnly: false }
  const n = Math.min(TERRAIN_MAX_PTS, Math.max(10, Math.ceil(totalNm)))
  const pts: TerrainPoint[] = []
  for (let i = 0; i < n; i++) {
    const distNm = Math.round((totalNm * i) / (n - 1) * 100) / 100
    const c = coordinateAlongRouteNm(waypoints, distNm)
    // Known only where a grid says land (its cell maximum) or open sea (0 ft); outside every grid, or a no-data cell of a grid
    // built without the land mask, is unknown ground (noData), never sea.
    let ft = 0, known = false
    for (const g of grids) {
      const cell = mefCellAt(g, c.lat, c.lng)
      if (cell.kind === 'land') { known = true; if (cell.ft > ft) ft = cell.ft }
      else if (cell.kind === 'sea') known = true
    }
    pts.push(known ? { distNm, elevFt: ft } : { distNm, elevFt: 0, noData: true })
  }
  const corridorFt = corridorTerrainAlongRoute(waypoints, pts, grids, margins)
  // Nothing known anywhere on the route (it lies outside the grids): nothing to base an MSA on. A route over known sea only
  // (every value 0 ft) still gets one.
  if (!pts.some((p) => !p.noData) && !corridorFt.some((v) => v != null)) return { pts: [], corridorFt: [], fromGridOnly: false }
  return { pts, corridorFt, fromGridOnly: true }
}

/**
 * Linearly interpolate ground elevation at an arbitrary distance along the
 * route from the sampled terrain points.
 *
 * Used to floor an obstacle's base elevation before adding its AGL height:
 * obstacles are laterally snapped from up to OBSTACLE_CORRIDOR_NM off the
 * route for corridor inclusion, but plotted using their OWN surveyed ground
 * elevation, which can genuinely be lower than the terrain profile drawn
 * along the route centreline at that x-position (local terrain varies within
 * the corridor). Without this floor an obstacle icon can render
 * behind/below the drawn terrain silhouette. Most obstacles also have
 * height_m: 0 in the source data (AGL height unsurveyed) — in that case this
 * floor IS the rendered tip.
 */
/** No ground samples for this long: the chart treats them as not available (the apps' useOverdue). */
export const TERRAIN_OVERDUE_MS = 5000

/** Stands for a ceiling above ground whose ground is unknown: as the data writes "unlimited". */
export const UNKNOWN_CEILING_FT = 99_900

/**
 * Lift AGL airspace limits to ft AMSL using the terrain along the crossing,
 * so bands draw (and preflight checks compare) at their real altitude.
 * Rectangular bands are kept, resolved conservatively: an AGL floor sits on
 * the LOWEST terrain in the span (airspace shown as low as it can be), an
 * AGL ceiling on the HIGHEST (as high as it can be). Where nothing bounds the
 * ground (no terrain at all, or a gap outside the grid) the ceiling is open:
 * a guess could show a pilot above airspace he is in. Bands with no AGL limit
 * are unchanged. Pass the samples of terrainForLimits().
 */
export function applyTerrainToBands<T extends {
  lower_ft: number; upper_ft: number; lowerAgl?: boolean; upperAgl?: boolean; upperUnknown?: true; entryNm: number; exitNm: number
}>(bands: T[], terrainPts: readonly TerrainPoint[]): T[] {
  if (!bands.some((b) => b.lowerAgl || b.upperAgl)) return bands
  const floorPts = terrainPts.map((p) => (p.noData ? { ...p, elevFt: 0 } : p))
  return bands.map((b) => {
    if (!b.lowerAgl && !b.upperAgl) return b
    let lo = Infinity, hi = -Infinity
    let open = terrainPts.length === 0
    for (const p of terrainPts) {
      if (p.distNm < b.entryNm || p.distNm > b.exitNm) continue
      if (p.noData && !p.elevIsMax) open = true
      // A gap's value is an upper bound (higher neighbour / grid cell maximum): the ground may be anywhere below it,
      // so for the floor it counts as sea level.
      const low = p.noData ? 0 : p.elevFt
      if (low < lo) lo = low
      if (p.elevFt > hi) hi = p.elevFt
    }
    if (!Number.isFinite(lo)) {
      // Span narrower than the sample spacing: interpolate at both ends.
      lo = Math.min(terrainAt(floorPts, b.entryNm), terrainAt(floorPts, b.exitNm))
      hi = Math.max(terrainAt(terrainPts, b.entryNm), terrainAt(terrainPts, b.exitNm))
      const next = terrainPts.findIndex((p) => p.distNm > b.exitNm)
      const around = next < 0 ? terrainPts.slice(-1) : terrainPts.slice(Math.max(0, next - 1), next + 1)
      if (around.some((p) => p.noData && !p.elevIsMax)) open = true
    }
    lo = Math.max(0, lo); hi = Math.max(0, hi)
    return {
      ...b,
      lower_ft: b.lowerAgl ? b.lower_ft + lo : b.lower_ft,
      upper_ft: !b.upperAgl ? b.upper_ft : open ? UNKNOWN_CEILING_FT : b.upper_ft + hi,
      ...(b.upperAgl && open ? { upperUnknown: true as const } : {}),
    }
  })
}

/**
 * Terrain for applyTerrainToBands: the samples with their gaps settled by the grid. Without samples (loading, or the fetch
 * failed) the grid alone; its cell maxima are upper bounds, so they are marked as gaps and a floor never sits on them.
 */
export function terrainForLimits(
  waypoints: RouteWaypoint[], terrainPts: readonly TerrainPoint[], grids: readonly MefGrid[],
): TerrainPoint[] {
  if (terrainPts.length > 0) return resolveTerrainGaps(waypoints, terrainPts, grids)
  return terrainForMsa(waypoints, [], grids, null, true).pts
    .map((p) => (p.noData || p.elevFt === 0 ? p : { ...p, noData: true as const, elevIsMax: true as const }))
}

export function terrainAt(terrainPts: readonly TerrainPoint[], distNm: number): number {
  if (terrainPts.length === 0) return 0
  if (distNm <= terrainPts[0]!.distNm) return terrainPts[0]!.elevFt
  for (let i = 0; i < terrainPts.length - 1; i++) {
    const a = terrainPts[i]!, b = terrainPts[i + 1]!
    if (distNm >= a.distNm && distNm <= b.distNm) {
      if (b.distNm === a.distNm) return a.elevFt
      const f = (distNm - a.distNm) / (b.distNm - a.distNm)
      return a.elevFt + f * (b.elevFt - a.elevFt)
    }
  }
  return terrainPts[terrainPts.length - 1]!.elevFt
}

// ---------------------------------------------------------------------------
// Chart domain math shared between native's react-native-svg VerticalProfile
// and web's VirtualRadar — anything below here operates purely in
// distNm/altFt/msaFt terms, never pixels. Each platform maps the results
// through xOf()/yOf() (@open-vfr/shared/profileChart) to actually draw them;
// that pixel-mapping step is the only part that has to stay per-platform.
// Before this was pulled out here, getMsa() and the trajectory-tick math
// were independently re-implemented, byte-for-byte identical, in both
// apps/native/src/components/VerticalProfile.tsx and
// apps/web/src/components/VirtualRadar.tsx — exactly the kind of drift risk
// (e.g. one platform's MSA corridor logic silently diverging from the
// other's over time) this consolidation exists to prevent.
// ---------------------------------------------------------------------------

/** Returns a distNm -> MSA(ft) step-lookup closure over a precomputed MsaPoint[]
 *  profile (see computeMsaProfile above). */
export function getMsaLookup(msaPts: MsaPoint[]): (distNm: number) => number {
  if (msaPts.length === 0) return () => 0
  return (distNm: number): number => {
    let msa = msaPts[0]?.msaFt ?? 0
    for (const p of msaPts) {
      if (p.distNm <= distNm) msa = p.msaFt
      else break
    }
    return msa
  }
}

export interface TrajectoryTick {
  distNm:  number
  /** Minutes elapsed (at the given ground speed) to reach this tick —
   *  needed for vertical-speed altitude extrapolation, not just x-position. */
  timeMin: number
}

/**
 * Forward trajectory tick distances ("1 min/3 min/N min ahead" or the NM
 * equivalent) ahead of the aircraft's current position — mirrors the map's
 * own on-map trajectory line marks. `timeMode=true` treats `marks` as
 * minutes (converted to distance via currentSpeedKts); `timeMode=false`
 * treats them as NM directly (still returns elapsed time for each, needed
 * by computeVspeedTrajectory below). Ticks beyond `totalNm` are dropped.
 */
/** Below this ground speed there is no meaningful "ahead". */
export const TRAJECTORY_MIN_SPEED_KTS = 1

export function computeTrajectoryTicks(opts: {
  currentDistNm: number | undefined
  currentSpeedKts: number | undefined
  timeMode: boolean
  marks: number[]
  totalNm: number
}): TrajectoryTick[] {
  const { currentDistNm, currentSpeedKts, timeMode, marks, totalNm } = opts
  if (currentDistNm == null || !((currentSpeedKts ?? 0) >= TRAJECTORY_MIN_SPEED_KTS) || totalNm === 0) return []
  const pairs: TrajectoryTick[] = timeMode
    ? marks.map((min) => ({ distNm: currentDistNm + (min / 60) * currentSpeedKts!, timeMin: min }))
    : marks.map((nm)  => ({ distNm: currentDistNm + nm, timeMin: (nm / currentSpeedKts!) * 60 }))
  return pairs.filter((p) => p.distNm <= totalNm)
}

/**
 * When the farthest trajectory mark lies beyond the end of the route (its tick
 * is dropped by computeTrajectoryTicks), the extrapolated line should still run
 * to the destination instead of stopping at the last whole mark. Returns that
 * extra end-of-route point (same shape as a tick, but not meant to be labelled),
 * or null when every mark is on the route or there is nothing to extend.
 */
export function computeTrajectoryEndTick(opts: {
  currentDistNm: number | undefined
  currentSpeedKts: number | undefined
  timeMode: boolean
  marks: number[]
  totalNm: number
}): TrajectoryTick | null {
  const { currentDistNm, currentSpeedKts, timeMode, marks, totalNm } = opts
  if (currentDistNm == null || !((currentSpeedKts ?? 0) >= TRAJECTORY_MIN_SPEED_KTS) || !(totalNm > currentDistNm)) return null
  const farNm = Math.max(...marks.map((m) => (timeMode ? (m / 60) * currentSpeedKts! : m)))
  if (!(currentDistNm + farNm > totalNm + 1e-6)) return null
  const kept = computeTrajectoryTicks(opts)
  if (kept.length > 0 && totalNm - kept[kept.length - 1]!.distNm < 0.05) return null
  return { distNm: totalNm, timeMin: ((totalNm - currentDistNm) / currentSpeedKts!) * 60 }
}

/**
 * Pitch (degrees, nose up positive) of the aircraft marker from the on-screen
 * slope of the trajectory's first segment, so the symbol tilts exactly as much
 * as the drawn line rises or falls. Pixel coordinates, y pointing down.
 * 0 when the line is only an assumption (unknown vertical speed).
 */
export function trajectoryPitchDeg(
  from: { x: number; y: number } | undefined,
  to: { x: number; y: number } | undefined,
  estimated: boolean,
  maxDeg = 30,
): number {
  if (!from || !to || estimated) return 0
  const dx = to.x - from.x
  if (!(dx > 0)) return 0
  const deg = (Math.atan2(from.y - to.y, dx) * 180) / Math.PI
  return Math.max(-maxDeg, Math.min(maxDeg, deg))
}

export interface VspeedTrajectoryPoint {
  distNm: number
  altFt:  number
  /** True if this point's projected altitude is below MSA there (and MSA
   *  data was actually available — msaFt of 0 means "unknown", not "safe"). */
  below: boolean
}

/**
 * Linear vertical-speed trajectory (constant-rate extrapolation from the
 * *current instantaneous* vspeed) through each trajectory tick — a quick
 * read of current vertical speed and where continuing at that rate would
 * leave you. Deliberately not the full performance-model projection (that needs an
 * aircraft profile and models level-offs at cruise altitude — see
 * projectFlightPath below); this one only needs live GPS/baro data and vspeed.
 * Points are flagged `below` MSA the same way the performance-model
 * projection's safe/danger split works, just checked per sparse tick point
 * rather than at dense terrain resolution (these ticks are inherently sparse
 * — typically 3 points at 2/5/10 min out).
 */
export function computeVspeedTrajectory(opts: {
  currentDistNm: number | undefined
  currentAltFt: number | undefined
  /** Vertical speed in ft/min, or undefined/null when no source knows it. */
  currentVSpeedFpm: number | null | undefined
  ticks: TrajectoryTick[]
  getMsa: (distNm: number) => number
}): { points: VspeedTrajectoryPoint[]; attitude: 'climb' | 'descent' | 'level'; estimated: boolean } {
  const { currentDistNm, currentAltFt, currentVSpeedFpm, ticks, getMsa } = opts
  const LEVEL_VSPEED_FPM = 100
  // Unknown vertical speed is drawn as level flight, flagged `estimated` so the
  // renderer can show it as an assumption (the line is always drawn and a
  // missing rate is treated as 0).
  const estimated = currentVSpeedFpm == null || !Number.isFinite(currentVSpeedFpm)
  const vs = estimated ? 0 : currentVSpeedFpm!
  const attitude: 'climb' | 'descent' | 'level' =
    vs > LEVEL_VSPEED_FPM ? 'climb' :
    vs < -LEVEL_VSPEED_FPM ? 'descent' : 'level'
  if (currentDistNm == null || currentAltFt == null || ticks.length === 0) {
    return { points: [], attitude, estimated }
  }
  const raw = [
    { distNm: currentDistNm, altFt: currentAltFt },
    ...ticks.map((t) => ({ distNm: t.distNm, altFt: currentAltFt + vs * t.timeMin })),
  ]
  const points = raw.map((p) => {
    const msa = getMsa(p.distNm)
    return { ...p, below: msa > 0 && p.altFt < msa }
  })
  return { points, attitude, estimated }
}

export interface WeatherMark<S> {
  station: S
  distNm:  number
  /** Cross-track distance (NM) from the station to the route line. */
  offRouteNm: number
}

/**
 * Projects METAR/TAF stations (from useWeatherAlongRoute) onto the route's
 * distance axis via distanceAlongRouteNm, and drops any that land outside
 * [0, totalNm] — useWeatherAlongRoute's BUFFER_NM only limits candidates by
 * *lateral* distance to the route, so a station abeam the departure or
 * destination can still project outside the plotted span. Generic over the
 * station shape `S` (native and web each have their own RouteWeatherStation
 * type with the same lat/lng fields) so this doesn't need to import either
 * platform's hook types.
 */
/**
 * Evenly-spaced distances (NM) along the route for regular-interval wind
 * sampling, independent of aerodrome positions -- distinct from
 * projectWeatherMarks below, which only ever produces a mark wherever a
 * real reporting station happens to sit. Starts at intervalNm/2 (not 0) so
 * a sample doesn't sit right on top of the departure marker; capped at
 * maxSamples regardless of route length so a long route doesn't fire an
 * unbounded burst of /api/weather + /api/open-meteo requests.
 */
export function regularIntervalDistances(totalNm: number, intervalNm: number, maxSamples: number): number[] {
  if (totalNm <= 0 || intervalNm <= 0) return []
  const out: number[] = []
  for (let d = intervalNm / 2; d < totalNm && out.length < maxSamples; d += intervalNm) {
    out.push(Math.round(d * 10) / 10)
  }
  return out
}

export function projectWeatherMarks<S extends { lat: number; lng: number }>(
  waypoints: RouteWaypoint[],
  stations: S[],
  totalNm: number,
): WeatherMark<S>[] {
  if (stations.length === 0 || waypoints.length < 2) return []
  return stations
    .map((s) => ({
      station: s,
      distNm: distanceAlongRouteNm(waypoints, { lat: s.lat, lng: s.lng }),
      offRouteNm: routeCrossTrackNm(waypoints, { lat: s.lat, lng: s.lng }),
    }))
    .filter((m) => m.distNm >= 0 && m.distNm <= totalNm)
}
