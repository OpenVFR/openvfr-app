/**
 * Where the flight instrument may sit on the map, and the pilot's own place for it (pure, tested).
 *
 * All coordinates are dp from the top-left corner of the map area; a position is the instrument's top-left corner.
 * The allowed area is one rectangle that stays clear of the control column, the compass, the info pill, the
 * alert-history pill and the usual alert stack, so wherever the instrument is dropped it covers no control and an
 * alert does not hide the wings. A map too short to hold the alerts above the instrument (phones in landscape) has
 * its cards in the middle and room at both sides: there the instrument stays at a side.
 *
 * The place is stored as fractions of that rectangle (0,0 top left; 1,1 bottom right), per orientation: it stays
 * valid when the map gets shorter (profile opened), on a rotation and with another UI scale.
 */

export type InstrumentPlace = { fx: number; fy: number }
export type InstrumentPlaces = { portrait?: InstrumentPlace | null; landscape?: InstrumentPlace | null }
export type InstrumentArea = {
  minX: number; maxX: number; minY: number; maxY: number
  /** Left edges between these two would put it under the alert cards (short maps only); null = none. */
  hole: { x0: number; x1: number } | null
}

/** Bottom left, above the alert-history pill. */
export const DEFAULT_INSTRUMENT_PLACE: InstrumentPlace = { fx: 0, fy: 1 }
export const isDefaultPlace = (p: InstrumentPlace) => p.fx === DEFAULT_INSTRUMENT_PLACE.fx && p.fy === DEFAULT_INSTRUMENT_PLACE.fy
/** Room kept above the instrument for alerts: the tallest card (several airspaces in one, 133 dp) and a one-line chip
 *  under it. Only a stack of red cards reaches further down. */
export const ALERT_ROOM = 164

/** Below this diameter the instrument is not shown at all (and its sensors stay off). */
export const INSTRUMENT_MIN_SIZE = 96

/** About a third of the map's shorter side, 110-200 dp, never taller than the map leaves room for (landscape phones
 *  with the profile open). */
export function instrumentSizeFor(o: { mapH: number; windowW: number; gap: number; bottomClearance: number }): number {
  const room = o.mapH - o.bottomClearance - o.gap * 2
  return Math.round(Math.min(room, Math.max(110, Math.min(200, Math.min(o.windowW, o.mapH) * 0.34))))
}

/** Where the alert cards are when the controls are a row (NotificationCenter `controlsInset`): centred, at most `maxW`. */
export function alertExtent(o: { mapW: number; railRight: number; margin: number; maxW: number }): { x0: number; x1: number } {
  const room = o.mapW - o.margin * 2 - o.railRight
  const x0 = Math.round(o.margin + Math.max(0, room - o.maxW) / 2)
  return { x0, x1: Math.round(x0 + Math.min(room, o.maxW)) }
}

export function instrumentArea(o: {
  mapW: number
  mapH: number
  size: number
  /** Gap to the map's edges and to the controls. */
  gap: number
  /** Lowest allowed bottom edge, from the map's bottom. */
  bottom: number
  /** Width the controls column (and the compass under it) takes at the right, from the map's right edge. */
  columnW: number
  /** The controls are a row along the top instead of a column. */
  controlsRow: boolean
  /** Bottom of that row, and its width from the map's right edge (0 = not measured yet). */
  rowBottom: number
  rowW: number
  /** Horizontal extent of the alert cards, from the map's left edge. */
  alerts: { x0: number; x1: number }
}): InstrumentArea {
  const { mapW, mapH, size, gap } = o
  const minX = gap
  const maxY = Math.max(0, mapH - o.bottom - size)
  // Too short for the instrument under the row: it can only sit beside it.
  const besideRow = o.controlsRow && maxY < o.rowBottom + gap
  const rightTaken = besideRow ? (o.rowW > 0 ? Math.max(o.columnW, o.rowW) : mapW) : o.columnW
  const top = o.controlsRow && !besideRow ? o.rowBottom + gap : gap
  const maxX = Math.max(minX, mapW - rightTaken - gap - size)
  const area: InstrumentArea = { minX, maxX, minY: Math.min(maxY, top + ALERT_ROOM), maxY, hole: null }
  if (maxY >= top + ALERT_ROOM) return area
  const x0 = o.alerts.x0 - gap - size, x1 = o.alerts.x1 + gap
  const left = x0 >= minX, right = x1 <= maxX
  if (left && right) area.hole = { x0, x1 }
  else if (left) area.maxX = Math.min(maxX, x0)
  else if (right) area.minX = x1
  // Room at neither side: the edge with more of it, where the cards cover the least of the instrument.
  else if (o.alerts.x0 - minX >= maxX + size - o.alerts.x1) area.maxX = minX
  else area.minX = maxX
  return area
}

export function clampToArea(x: number, y: number, a: InstrumentArea): { x: number; y: number } {
  'worklet'
  let cx = Math.min(a.maxX, Math.max(a.minX, x))
  const h = a.hole
  if (h && cx > h.x0 && cx < h.x1) cx = cx - h.x0 <= h.x1 - cx ? h.x0 : h.x1
  return { x: cx, y: Math.min(a.maxY, Math.max(a.minY, y)) }
}

const fraction = (v: unknown, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback

/** The stored place as a position in the area; anything unusable falls back to the default place. */
export function placeToPosition(place: InstrumentPlace | null | undefined, a: InstrumentArea): { x: number; y: number } {
  const fx = fraction(place?.fx, DEFAULT_INSTRUMENT_PLACE.fx)
  const fy = fraction(place?.fy, DEFAULT_INSTRUMENT_PLACE.fy)
  const p = clampToArea(a.minX + fx * (a.maxX - a.minX), a.minY + fy * (a.maxY - a.minY), a)
  return { x: Math.round(p.x), y: Math.round(p.y) }
}

/** A drop position as fractions. With no room to move along an axis the previous fraction is kept: a drag on a short
 *  map must not forget the height chosen on a tall one. */
export function positionToPlace(x: number, y: number, a: InstrumentArea, previous?: InstrumentPlace | null): InstrumentPlace {
  const p = clampToArea(x, y, a)
  const w = a.maxX - a.minX, h = a.maxY - a.minY
  return {
    fx: w >= 1 ? (p.x - a.minX) / w : fraction(previous?.fx, DEFAULT_INSTRUMENT_PLACE.fx),
    fy: h >= 1 ? (p.y - a.minY) / h : fraction(previous?.fy, DEFAULT_INSTRUMENT_PLACE.fy),
  }
}
