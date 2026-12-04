/**
 * Traffic subscription by area instead of by country (no country picker,
 * infra docs/todo.md multi-country model).
 *
 * The client asks for the cells of a fixed 1-degree grid that cover
 *  - the own position + POSITION_NM (always, it is the safety part),
 *  - the route + ROUTE_NM either side,
 *  - the visible map + a margin, only from VIEW_MIN_ZOOM and only when the
 *    traffic layer is shown (planning around elsewhere),
 * and the server streams only targets inside those cells. A fixed grid keeps
 * the subscription stable: panning or zooming inside the same cells changes
 * nothing, so the stream is not reconnected (and identical requests share
 * the server's per-scope filter work). At most MAX_TRAFFIC_CELLS; above
 * that the view part is dropped first, then the route part is thinned.
 *
 * Cell id: "<floor(lat)>_<floor(lng)>", e.g. "55_13" = 55..56 N, 13..14 E.
 */

export const CELL_DEG = 1
export const POSITION_NM = 50
export const ROUTE_NM = 20
export const VIEW_MIN_ZOOM = 8
export const VIEW_MARGIN_DEG = 0.2
export const MAX_TRAFFIC_CELLS = 400

export type LonLatBounds = readonly [number, number, number, number]  // [w, s, e, n]
export interface LatLng { lat: number; lng: number }

export function cellId(lat: number, lng: number): string {
  return `${Math.floor(lat / CELL_DEG) * CELL_DEG}_${Math.floor(lng / CELL_DEG) * CELL_DEG}`
}

/** [south, west, north, east] of a cell id, or null if malformed. */
export function cellBox(id: string): [number, number, number, number] | null {
  const m = /^(-?\d{1,2})_(-?\d{1,3})$/.exec(id)
  if (!m) return null
  const lat = Number(m[1]), lng = Number(m[2])
  if (lat < -90 || lat >= 90 || lng < -180 || lng >= 180) return null
  return [lat, lng, lat + CELL_DEG, lng + CELL_DEG]
}

function addBox(out: Set<string>, s: number, w: number, n: number, e: number): void {
  for (let lat = Math.floor(s / CELL_DEG) * CELL_DEG; lat < n; lat += CELL_DEG) {
    for (let lng = Math.floor(w / CELL_DEG) * CELL_DEG; lng < e; lng += CELL_DEG) {
      out.add(`${lat}_${lng}`)
    }
  }
}

function addAround(out: Set<string>, p: LatLng, nm: number): void {
  const dLat = nm / 60
  const dLng = nm / (60 * Math.max(0.2, Math.cos(p.lat * Math.PI / 180)))
  addBox(out, p.lat - dLat, p.lng - dLng, p.lat + dLat, p.lng + dLng)
}

function routeSamples(route: readonly LatLng[]): LatLng[] {
  if (route.length < 2) return [...route]
  const out: LatLng[] = [route[0]!]
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1]!, b = route[i]!
    const nm = Math.hypot((b.lat - a.lat) * 60, (b.lng - a.lng) * 60 * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180))
    const n = Math.max(1, Math.ceil(nm / ROUTE_NM))
    for (let k = 1; k <= n; k++) out.push({ lat: a.lat + (b.lat - a.lat) * k / n, lng: a.lng + (b.lng - a.lng) * k / n })
  }
  return out
}

export interface TrafficCellInput {
  position?: LatLng | null
  route?: readonly LatLng[]
  view?: LonLatBounds | null
  zoom?: number
}

/** Sorted, unique cell ids for the input (see the module comment). */
export function trafficCells(input: TrafficCellInput): string[] {
  const safety = new Set<string>()
  if (input.position) addAround(safety, input.position, POSITION_NM)
  const route = new Set<string>()
  for (const p of routeSamples(input.route ?? [])) addAround(route, p, ROUTE_NM)
  const view = new Set<string>()
  if (input.view && (input.zoom ?? 0) >= VIEW_MIN_ZOOM) {
    const [w, s, e, n] = input.view
    addBox(view, s - VIEW_MARGIN_DEG, w - VIEW_MARGIN_DEG, n + VIEW_MARGIN_DEG, e + VIEW_MARGIN_DEG)
  }
  const out = new Set([...safety, ...route])
  for (const c of view) {
    if (out.size >= MAX_TRAFFIC_CELLS) break
    out.add(c)
  }
  return [...out].slice(0, MAX_TRAFFIC_CELLS).sort()
}

/** Query string for the traffic endpoints: "?cells=55_12,55_13" ('' for none). */
export function cellsQueryString(cells: readonly string[] | undefined): string {
  return cells && cells.length > 0 ? `?cells=${encodeURIComponent(cells.join(','))}` : ''
}

/** Parses a `cells` query value: null when absent/empty, `{ error }` for a malformed id or too many cells. */
export function parseCellsParam(raw: string | undefined | null): string[] | { error: string } | null {
  if (!raw) return null
  const ids = [...new Set(raw.split(',').map((s) => s.trim()).filter(Boolean))]
  if (ids.length === 0) return null
  if (ids.length > MAX_TRAFFIC_CELLS) return { error: `At most ${MAX_TRAFFIC_CELLS} cells.` }
  for (const id of ids) if (!cellBox(id)) return { error: `Bad cell id: ${id.slice(0, 20)}` }
  return ids.sort()
}

/**
 * Hysteresis for a moving view: cells that left the wanted set stay subscribed
 * for HOLD_MS, so panning back and forth across a cell edge does not reconnect
 * the stream each time. Returns the set to subscribe to now.
 */
export function holdCells(wanted: readonly string[], held: Map<string, number>, now: number, holdMs = 60_000): string[] {
  for (const c of wanted) held.set(c, now)
  for (const [c, at] of held) if (now - at > holdMs) held.delete(c)
  return [...held.keys()].sort().slice(0, MAX_TRAFFIC_CELLS)
}
