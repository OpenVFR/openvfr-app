/**
 * Which served countries' data the app needs right now (multi-country model,
 * infra docs/todo.md): there is no country picker online; the app loads the
 * countries that
 *  - the map shows (view + margin; only from MIN_VIEW_ZOOM, zoomed out the
 *    view would pull half of Europe),
 *  - the route touches (legs sampled every LEG_STEP_KM),
 *  - the own position lies in,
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
const LEG_STEP_KM = 20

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

function containsPoint(code: string, lat: number, lng: number): boolean {
  const b = BOX.get(code)
  return !!b && lat >= b[0] && lat <= b[2] && lng >= b[1] && lng <= b[3]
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
    if (points.some((p) => containsPoint(c, p.lat, p.lng))) { out.add(c); continue }
    if (input.view && (input.zoom ?? 0) >= MIN_VIEW_ZOOM && intersectsView(c, input.view, VIEW_MARGIN_DEG)) out.add(c)
  }
  return [...out].sort()
}
