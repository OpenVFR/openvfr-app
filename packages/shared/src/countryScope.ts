/**
 * Which served countries' data the app needs right now (multi-country model):
 * there is no country picker online; the app loads the
 * countries that
 *  - the map shows (view + margin; only from MIN_VIEW_ZOOM, zoomed out the
 *    view would pull half of Europe),
 *  - the route touches (legs sampled every LEG_STEP_KM),
 *  - the own position lies in,
 *  (position and route: every country within POINT_MARGIN_KM of them, and over the sea the nearest one)
 *  - plus the home country (start position, fallback).
 * Countries are their coarse land outlines (./countryShapes; the rough region boxes of ./regions only for a code without
 * an outline): the boxes overlap -- Bornholm lay in Germany's box, so a Malmö-Bornholm route loaded Germany's whole data
 * for the alerts (release build ~1.6 GB on a device).
 * Pure: the caller passes everything, nothing global is read.
 */
import { EUROPEAN_REGIONS } from './regions'
import { countriesWithin, countryAt, countryPartBounds, nearestCountry, type LonLatBounds } from './countryShapes'
import { samplesAlongRoute } from './routeSamples'

export type { LonLatBounds }

export const MIN_VIEW_ZOOM = 6
export const VIEW_MARGIN_DEG = 0.3
/**
 * Wider ring for prefetching (countriesNearView): a served country this close to the view has its aviation files fetched
 * ahead (not shown), so panning across the border shows its airspace at once instead of after the download.
 */
export const PREFETCH_MARGIN_DEG = 1.5
const LEG_STEP_KM = 20
/**
 * Own position and route samples count for every country within this distance of them, not only the one they are in:
 * the alerts look ahead across a border before the aircraft reaches it, and the outlines are coarse (~3-4 km). ~16 NM.
 */
export const POINT_MARGIN_KM = 30
/**
 * Over the sea (no outline within POINT_MARGIN_KM) the nearest country within this distance counts: a point offshore
 * normally lies in that country's airspace (Kattegat, the Baltic between Skåne and Bornholm).
 */
export const OFFSHORE_NEAREST_KM = 150

export interface ScopeInput {
  /** Served countries (only these can be returned). */
  served: readonly string[]
  /** Map view, if the map scope counts (null: ignore the view). */
  view?: LonLatBounds | null
  zoom?: number
  /** Route waypoints, in order. */
  route?: readonly { lat: number; lng: number }[]
  /** Own position. */
  position?: { lat: number; lng: number } | null
  home?: string | null
}

const BOX = new Map(EUROPEAN_REGIONS.map((r) => [r.code, r.bbox])) // [s, w, n, e]

/** The boxes of a country: its outline parts, else its region box. [w, s, e, n] each. */
const _bounds = new Map<string, readonly LonLatBounds[]>()
function boundsOf(code: string): readonly LonLatBounds[] {
  let b = _bounds.get(code)
  if (!b) {
    const parts = countryPartBounds(code)
    const box = BOX.get(code)
    b = parts.length > 0 ? parts : box ? [[box[1], box[0], box[3], box[2]] as const] : []
    _bounds.set(code, b)
  }
  return b
}

/** Countries a point counts for: within POINT_MARGIN_KM, or over the sea the nearest within OFFSHORE_NEAREST_KM
 *  (of `served` when given, so an unserved coast never shadows a served neighbour). */
export function countriesForPoint(lat: number, lng: number, served?: readonly string[]): string[] {
  const near = countriesWithin(lat, lng, POINT_MARGIN_KM)
  if (near.length > 0 && (!served || near.some((c) => served.includes(c)))) return near
  // On land (inside an outline) only the countries around count: a point abroad must not pull in a served country
  // up to OFFSHORE_NEAREST_KM away.
  if (near.length > 0 && countryAt(lat, lng) !== null) return near
  const nearest = nearestCountry(lat, lng, OFFSHORE_NEAREST_KM, served)
  if (!nearest) return near
  return near.includes(nearest) ? near : [...near, nearest].sort()
}

function intersectsView(code: string, v: LonLatBounds, margin: number): boolean {
  const [w, s, e, n] = [v[0] - margin, v[1] - margin, v[2] + margin, v[3] + margin]
  return boundsOf(code).some(b => !(b[0] > e || b[2] < w || b[1] > n || b[3] < s))
}

// The route part is recomputed on every camera move (the view changes, the route does not): the last route's countries
// are kept.
let _routeKey = ''
let _routeCountries: string[] = []
function routePointCountries(route: readonly { lat: number; lng: number }[], served: readonly string[]): string[] {
  const key = served.join(',') + ';' + route.map(p => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join('|')
  if (key === _routeKey) return _routeCountries
  const out = new Set<string>()
  for (const p of samplesAlongRoute(route, LEG_STEP_KM)) for (const c of countriesForPoint(p.lat, p.lng, served)) out.add(c)
  _routeKey = key
  _routeCountries = [...out]
  return _routeCountries
}

/**
 * Served countries whose box lies within `margin` degrees of the view (only from MIN_VIEW_ZOOM, like the map scope), sorted:
 * candidates for prefetching their files before they enter the scope.
 */
export function countriesNearView(
  served: readonly string[], view: LonLatBounds | null | undefined, zoom: number | undefined, margin = PREFETCH_MARGIN_DEG,
): string[] {
  if (!view || (zoom ?? 0) < MIN_VIEW_ZOOM) return []
  return [...new Set(served.map((c) => c.toLowerCase()))].filter((c) => intersectsView(c, view, margin)).sort()
}

/** The airspace display tiles start here: below it there is nothing to draw. */
export const AIRSPACE_VIEW_MIN_ZOOM = 4

/**
 * Served countries whose airspace the map draws for this view, sorted: every one in it, also zoomed out (below MIN_VIEW_ZOOM). Only for
 * the airspace display tiles, which are a few tens of KB per screen; a country's other files are megabytes and keep MIN_VIEW_ZOOM.
 */
export function airspaceCountriesInView(served: readonly string[], view: LonLatBounds | null | undefined, zoom: number | undefined): string[] {
  if (!view || (zoom ?? 0) < AIRSPACE_VIEW_MIN_ZOOM) return []
  return [...new Set(served.map((c) => c.toLowerCase()))].filter((c) => intersectsView(c, view, VIEW_MARGIN_DEG)).sort()
}

/** Served countries in scope, sorted. */
export function countriesInScope(input: ScopeInput): string[] {
  const served = [...new Set(input.served.map((c) => c.toLowerCase()))]
  const out = new Set<string>()
  if (input.home && served.includes(input.home)) out.add(input.home)
  const touched = new Set(routePointCountries(input.route ?? [], served))
  if (input.position) for (const c of countriesForPoint(input.position.lat, input.position.lng, served)) touched.add(c)
  for (const c of served) {
    if (out.has(c)) continue
    if (touched.has(c)) { out.add(c); continue }
    if (input.view && (input.zoom ?? 0) >= MIN_VIEW_ZOOM && intersectsView(c, input.view, VIEW_MARGIN_DEG)) out.add(c)
  }
  return [...out].sort()
}

/**
 * The two sets the apps keep (web MapView, native MapScreen -- one helper so they stay in step): `active` = view +
 * route + position + home (map layers, lookups), `safety` = the same without the view (alerts, profile, data kept on
 * the device). Set safety before active: the caches release by both.
 */
export function scopeSets(input: ScopeInput): { active: string[]; safety: string[] } {
  return { active: countriesInScope(input), safety: countriesInScope({ ...input, view: null }) }
}

/**
 * Countries a planned route crosses that are NOT on the device, for the offline screen's warning. What counts is what is
 * stored, not what is ticked: a country ticked for download (the home country is pre-ticked) but never downloaded has
 * no data in the air either.
 *  - `notSelected`: not downloaded and not ticked -> "route leaves the downloaded countries, tap to add";
 *  - `notDownloaded`: ticked but not downloaded yet -> "selected, not downloaded yet: download before flying".
 * A country downloaded at a lower detail level than ticked is NOT reported: it still shows the country (only less detail).
 */
export function routeOfflineGaps(
  routeCountries: readonly string[], downloaded: (cc: string) => boolean, chosen: ReadonlySet<string>,
): { notSelected: string[]; notDownloaded: string[] } {
  const missing = routeCountries.filter((c) => !downloaded(c))
  return {
    notSelected: missing.filter((c) => !chosen.has(c)),
    notDownloaded: missing.filter((c) => chosen.has(c)),
  }
}

/**
 * Below this zoom (a route overview over several countries, a whole-country view) the per-country ground sources (basemap,
 * landuse, relief, contours) are not mounted: the shared overview archive draws the map there, and each of those sources
 * holds the tiles of its whole country in memory at that zoom (device test 2026-12-10, a 561 NM route over four countries
 * at 1:6.5M: about 220 MB more at cold start).
 */
export const GROUND_SOURCES_MIN_ZOOM = 6

/** Whether the ground sources should be mounted at this zoom; hysteresis so a zoom hovering at the limit does not
 *  mount and unmount them repeatedly. `wasOn`: whether they are mounted now. */
export function groundSourcesWanted(zoom: number, wasOn: boolean): boolean {
  return wasOn ? zoom >= GROUND_SOURCES_MIN_ZOOM - 0.3 : zoom >= GROUND_SOURCES_MIN_ZOOM + 0.2
}

/** How long a country's optional map sources stay mounted after it left the scope (native: landuse/relief/contours). */
export const OVERLAY_KEEP_MS = 3 * 60_000

/**
 * Countries whose optional per-country map sources stay mounted: every country in `current` now, plus those seen in it
 * within `keepMs` (so panning back and forth over a border does not remount them every time). Each source keeps its own
 * tile cache once used -- on a release build ~100-200 MB per visited country never came back (device test 2026-12-05) --
 * so countries out of scope for longer are dropped. Pure: returns the updated last-seen map and the sorted list.
 */
export function retainRecentCountries(
  lastSeen: Readonly<Record<string, number>>, current: readonly string[], now: number, keepMs = OVERLAY_KEEP_MS,
): { lastSeen: Record<string, number>; countries: string[] } {
  const next: Record<string, number> = {}
  for (const [cc, t] of Object.entries(lastSeen)) if (now - t < keepMs) next[cc] = t
  for (const cc of current) next[cc] = now
  return { lastSeen: next, countries: Object.keys(next).sort() }
}

/**
 * Caps the countries whose map sources are mounted (native, basemap by view): the `keep` countries (safety set: route,
 * position, home) always stay, the others are added, the one the view centre lies in and then the nearest, until `max` (a device-memory
 * budget) is reached. Sorted. Without a view the extras are dropped first.
 */
export function capMapCountries(
  countries: readonly string[], keep: readonly string[], view: LonLatBounds | null | undefined, max: number,
): string[] {
  const kept = countries.filter((c) => keep.includes(c))
  const extras = countries.filter((c) => !keep.includes(c))
  if (kept.length + extras.length <= max) return [...countries].sort()
  const cx = view ? (view[0] + view[2]) / 2 : 0
  const cy = view ? (view[1] + view[3]) / 2 : 0
  // The country the centre lies in first: Munich is inside Austria's box too, and with room for one the map stayed empty.
  const centre = view ? countryAt(cy, cx) : null
  const dist = (c: string) => {
    if (!view) return Infinity
    if (c === centre) return -1
    let best = Infinity
    for (const b of boundsOf(c)) {
      const lat = Math.max(b[1], Math.min(b[3], cy)), lng = Math.max(b[0], Math.min(b[2], cx))
      best = Math.min(best, Math.hypot(lat - cy, (lng - cx) * Math.cos((cy * Math.PI) / 180)))
    }
    return best
  }
  const room = Math.max(0, max - kept.length)
  return [...kept, ...extras.sort((a, b) => dist(a) - dist(b)).slice(0, room)].sort()
}

/**
 * The view box around a centre at a zoom on a screen of width x height pixels (MapLibre's 512 px world tile, Web
 * Mercator), for when the map moved by code and its own camera event has not arrived (a link opening the map on a
 * place): good enough for the country scope.
 */
export function approxViewBounds(center: { lat: number; lng: number }, zoom: number, widthPx: number, heightPx: number): LonLatBounds {
  const worldPx = 512 * 2 ** zoom
  const halfLng = (widthPx / worldPx) * 180
  const halfLat = Math.min(85, ((heightPx / worldPx) * 180) * Math.cos((center.lat * Math.PI) / 180))
  return [center.lng - halfLng, Math.max(-85, center.lat - halfLat), center.lng + halfLng, Math.min(85, center.lat + halfLat)]
}

/**
 * Served countries a logged track passes over (every 20th point and the last; the legs between them are sampled), for
 * loading only those countries' airspace for a log's events instead of every served country's. Bad JSON -> [].
 */
export function trackCountries(trackJson: string, served: readonly string[]): string[] {
  try {
    const track = JSON.parse(trackJson || '[]') as { lat: number; lng: number }[]
    if (!Array.isArray(track)) return []
    const route = track.filter((p, i) => (i % 20 === 0 || i === track.length - 1) && Number.isFinite(p?.lat) && Number.isFinite(p?.lng))
    return countriesInScope({ served, route })
  } catch { return [] }
}
