/**
 * Which served countries' data the app needs right now (multi-country model,
 * infra docs/todo.md): there is no country picker online; the app loads the
 * countries that
 *  - the map shows (view + margin; only from MIN_VIEW_ZOOM, zoomed out the
 *    view would pull half of Europe),
 *  - the route touches (legs sampled every LEG_STEP_KM),
 *  - the own position lies in,
 *  (position and route: also a country within POINT_MARGIN_KM of them)
 *  - plus the home country (start position, fallback).
 * Country extents are the rough region boxes of ./regions (they overlap at
 * borders, which errs toward loading a neighbour too -- fine).
 * Pure: the caller passes everything, nothing global is read.
 */
import { EUROPEAN_REGIONS } from './regions'

/** [west, south, east, north] in degrees. */
export type LonLatBounds = readonly [number, number, number, number]

export const MIN_VIEW_ZOOM = 6
export const VIEW_MARGIN_DEG = 0.3
/**
 * Wider ring for prefetching (countriesNearView): a served country this close to the view has its aviation files fetched
 * ahead (not shown), so panning across the border shows its airspace at once instead of after the download.
 */
export const PREFETCH_MARGIN_DEG = 1.5
const LEG_STEP_KM = 20
/**
 * Own position and route samples count for every country whose box lies within this distance, not only the box they are
 * in: the boxes leave gaps over the sea (55.2 N 15.4 E, by Bornholm's danger areas, is in none of SE, DK, PL) and the
 * alerts look ahead across a border before the aircraft reaches it. ~16 NM.
 */
export const POINT_MARGIN_KM = 30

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

function nearPoint(code: string, lat: number, lng: number): boolean {
  const b = BOX.get(code)
  if (!b) return false
  const dLat = POINT_MARGIN_KM / 111
  const dLng = POINT_MARGIN_KM / (111 * Math.max(0.1, Math.cos((lat * Math.PI) / 180)))
  return lat >= b[0] - dLat && lat <= b[2] + dLat && lng >= b[1] - dLng && lng <= b[3] + dLng
}

function intersectsView(code: string, v: LonLatBounds, margin: number): boolean {
  const b = BOX.get(code)
  if (!b) return false
  const [w, s, e, n] = [v[0] - margin, v[1] - margin, v[2] + margin, v[3] + margin]
  return !(b[0] > n || b[2] < s || b[1] > e || b[3] < w)
}

function samplesAlong(a: { lat: number; lng: number }, b: { lat: number; lng: number }): { lat: number; lng: number }[] {
  const km = Math.hypot((b.lat - a.lat) * 111, (b.lng - a.lng) * 111 * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180))
  const n = Math.max(1, Math.ceil(km / LEG_STEP_KM))
  const out = []
  for (let i = 0; i <= n; i++) out.push({ lat: a.lat + (b.lat - a.lat) * i / n, lng: a.lng + (b.lng - a.lng) * i / n })
  return out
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

/** Served countries in scope, sorted. */
export function countriesInScope(input: ScopeInput): string[] {
  const served = [...new Set(input.served.map((c) => c.toLowerCase()))]
  const out = new Set<string>()
  if (input.home && served.includes(input.home)) out.add(input.home)
  const points: { lat: number; lng: number }[] = []
  if (input.position) points.push(input.position)
  const route = input.route ?? []
  for (let i = 0; i < route.length; i++) {
    if (i === 0) points.push(route[0]!)
    else points.push(...samplesAlong(route[i - 1]!, route[i]!))
  }
  for (const c of served) {
    if (out.has(c)) continue
    if (points.some((p) => nearPoint(c, p.lat, p.lng))) { out.add(c); continue }
    if (input.view && (input.zoom ?? 0) >= MIN_VIEW_ZOOM && intersectsView(c, input.view, VIEW_MARGIN_DEG)) out.add(c)
  }
  return [...out].sort()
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
 * position, home) always stay, the others are added nearest to the view centre first until `max` (a device-memory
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
  const dist = (c: string) => {
    const b = BOX.get(c)
    if (!b || !view) return Infinity
    const lat = Math.max(b[0], Math.min(b[2], cy)), lng = Math.max(b[1], Math.min(b[3], cx))
    return Math.hypot(lat - cy, (lng - cx) * Math.cos((cy * Math.PI) / 180))
  }
  const room = Math.max(0, max - kept.length)
  return [...kept, ...extras.sort((a, b) => dist(a) - dist(b)).slice(0, room)].sort()
}

/**
 * The view box around a centre at a zoom on a screen of width x height pixels (MapLibre's 512 px world tile, Web
 * Mercator), for when the map moved by code and its own camera event has not arrived (a link opening the map on a
 * place): good enough for the country scope, which uses rough boxes anyway.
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
