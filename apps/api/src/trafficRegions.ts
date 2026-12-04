/**
 * trafficRegions.ts -- region scoping for the traffic feeds (pure, no env, no I/O).
 *
 * The OpenSky poll is ONE Europe-wide call (one rectangle costs 4 credits no
 * matter how big, so there is nothing to save by polling less area). The cost
 * is the payload: thousands of state vectors per cycle. Each client therefore
 * names the regions it works in (`?regions=se,dk`, same codes and same
 * selection logic as /api/notam/regional: selected countries + route + own
 * position) and gets only the targets inside those regions' boxes (+ margin).
 *
 * Boxes are the rough region bboxes from @open-vfr/shared/regions and overlap
 * near borders, which errs toward inclusion (safe for traffic awareness).
 */
import { DEFAULT_REGION_CODES, EUROPEAN_REGIONS } from '@open-vfr/shared/regions'
import { cellBox, cellId } from '@open-vfr/shared/trafficCells'
import type { TrafficBatch, TrafficState } from './traffic'

/** [latMin, lonMin, latMax, lonMax] */
export type Box = readonly [number, number, number, number]

/** Margin (degrees) around each region box: traffic just across the border still matters. */
export const REGION_MARGIN_DEG = 0.5

const BOX_BY_CODE = new Map<string, Box>(
  EUROPEAN_REGIONS.map(r => {
    const [s, w, n, e] = r.bbox
    return [r.code, [s - REGION_MARGIN_DEG, w - REGION_MARGIN_DEG, n + REGION_MARGIN_DEG, e + REGION_MARGIN_DEG] as Box]
  }),
)

/** Boxes of every known region: post-poll prune of the Europe-wide batch (dead space between countries). */
export const ALL_BOXES: readonly Box[] = [...BOX_BY_CODE.values()]

/** Boxes for the known codes in `codes` (unknown ones ignored). */
export function boxesFor(codes: Iterable<string>): Box[] {
  const out: Box[] = []
  for (const c of codes) { const b = BOX_BY_CODE.get(c); if (b) out.push(b) }
  return out
}

export function inAnyBox(lat: number | null, lon: number | null, boxes: readonly Box[]): boolean {
  if (lat == null || lon == null) return false
  for (const [s, w, n, e] of boxes) if (lat >= s && lat <= n && lon >= w && lon <= e) return true
  return false
}

/** The batch reduced to targets inside the boxes. Same object when nothing is dropped. */
export function filterBatch(batch: TrafficBatch, boxes: readonly Box[]): TrafficBatch {
  const states = batch.states.filter((s: TrafficState) => inAnyBox(s.lat, s.lon, boxes))
  return states.length === batch.states.length ? batch : { ...batch, states }
}

/** Canonical key of a region set (sorted, unique, known codes only). */
export function regionKey(codes: Iterable<string>): string {
  return [...new Set([...codes].filter(c => BOX_BY_CODE.has(c)))].sort().join(',')
}

/** Smallest box around all of `boxes`, [latMin, lonMin, latMax, lonMax]. */
export function unionBox(boxes: readonly Box[]): Box {
  return [
    Math.min(...boxes.map(b => b[0])), Math.min(...boxes.map(b => b[1])),
    Math.max(...boxes.map(b => b[2])), Math.max(...boxes.map(b => b[3])),
  ]
}

/** Default OpenSky poll area: every known region (Iceland to Cyprus). One call, 4 credits whatever the size. */
export const EUROPE_BOX: Box = unionBox(ALL_BOXES)

/** A validated region set, computed once and shared: key for maps, codes for the OGN filter, boxes for filtering. */
export interface RegionScope {
  readonly key: string
  readonly codes: readonly string[]
  readonly boxes: readonly Box[]
  /** Cell scopes only: the subscribed cell ids (filterScope). */
  readonly cells?: ReadonlySet<string>
}

const _scopes = new Map<string, RegionScope>()
const MAX_CACHED_SCOPES = 512

/**
 * Scope for a client's `regions` list: unknown codes dropped, empty/absent =
 * the default region (clients predating the parameter only had its data).
 * Same set -> same object.
 */
export function makeScope(regions?: readonly string[] | null): RegionScope {
  let key = regionKey(regions ?? [])
  if (key === '') key = regionKey(DEFAULT_REGION_CODES)
  const hit = _scopes.get(key)
  if (hit) return hit
  const codes = key.split(',')
  const scope: RegionScope = { key, codes, boxes: boxesFor(codes) }
  if (_scopes.size >= MAX_CACHED_SCOPES) _scopes.clear()
  _scopes.set(key, scope)
  return scope
}

// ── Cell scopes (subscription by area, @open-vfr/shared/trafficCells) ─────────

/** A scope for a client's `cells` list: targets inside those 1-degree cells; `codes` = the regions the cells touch (for
 *  the OGN filter); same cell set -> same object. */
export function makeCellScope(cells: readonly string[]): RegionScope {
  const ids = [...new Set(cells)].filter(c => cellBox(c)).sort()
  const key = `c:${ids.join(',')}`
  const hit = _scopes.get(key)
  if (hit) return hit
  const cellBoxes = ids.map(c => cellBox(c)!) as Box[]
  const codes = [...BOX_BY_CODE.entries()]
    .filter(([, b]) => cellBoxes.some(c => !(c[0] > b[2] || c[2] < b[0] || c[1] > b[3] || c[3] < b[1])))
    .map(([code]) => code).sort()
  const scope: RegionScope = { key, codes, boxes: cellBoxes, cells: new Set(ids) }
  if (_scopes.size >= MAX_CACHED_SCOPES) _scopes.clear()
  _scopes.set(key, scope)
  return scope
}

/** What a client asks for: region codes (released apps) or cells (current apps). */
export interface ScopeRequest {
  regions?: readonly string[] | null
  cells?: readonly string[] | null
}

/** Scope for a request: cells win when given, else regions (absent = default region). Accepts a bare region list too. */
export function scopeForRequest(req?: ScopeRequest | readonly string[] | null): RegionScope {
  const r: ScopeRequest = Array.isArray(req) ? { regions: req as readonly string[] } : ((req as ScopeRequest | null | undefined) ?? {})
  return r.cells && r.cells.length > 0 ? makeCellScope(r.cells) : makeScope(r.regions)
}

/** The batch reduced to a scope: a set lookup per target for cell scopes, the region boxes otherwise. */
export function filterScope(batch: TrafficBatch, scope: RegionScope): TrafficBatch {
  if (!scope.cells) return filterBatch(batch, scope.boxes)
  const cells = scope.cells
  const states = batch.states.filter((s: TrafficState) => s.lat != null && s.lon != null && cells.has(cellId(s.lat, s.lon)))
  return states.length === batch.states.length ? batch : { ...batch, states }
}
