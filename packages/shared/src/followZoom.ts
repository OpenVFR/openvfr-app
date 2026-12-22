/**
 * Map follow and auto-zoom rules for flying mode (pure, shared by web and
 * native; the apps only apply the result to their camera).
 *
 * - recenterNeeded(): follow in steps instead of on every position tick. The
 *   map is re-issued only after the aircraft has moved a meaningful distance
 *   across the screen, or the map heading is off by a set angle.
 * - chooseAutoZoom(): destination-aware zoom. Zoom in as far as possible while
 *   the aircraft AND the focus point (departure or destination) stay on screen.
 * - createFocusTracker(): picks that focus point from the flight so far and
 *   the planned route.
 * - followOffset(): where the aircraft sits on screen (bottom edge in track/course up, opposite the track in north up).
 * - zoomForScale(): the pilot's cruise map scale (1:N) as a zoom level.
 * - followCountdownSecs(): seconds left until a panned map returns to the
 *   aircraft.
 *
 * Distances on screen are in density-independent pixels (dp / CSS px).
 */

export interface LatLng { lat: number; lng: number }

/** A panned map returns to following the aircraft after this long. */
export const FOLLOW_RETURN_MS = 15_000
/** In track / course up the aircraft sits this fraction of the screen height below the centre. */
export const FOLLOW_LOOKAHEAD_RATIO = 0.25
/** Heading change that justifies re-orienting the map. */
export const FOLLOW_HEADING_STEP_DEG = 15
/** Roughly 15 mm on a phone, in dp (160 dp per inch). */
const FOLLOW_MIN_STEP_DP = (15 / 25.4) * 160
/** Roughly 20 mm, in dp. */
const AUTO_ZOOM_MARGIN_DP = (20 / 25.4) * 160
/** Fallback cruise zoom (no cruise scale given). */
export const AUTO_ZOOM_PREFERRED = 11
/** Fallback closest zoom when no latitude-based limit is given (see AUTO_ZOOM_CLOSEST_SCALE). */
export const AUTO_ZOOM_MAX = 13
/** In flight auto-zoom never goes closer than 1:N, measured on the real screen (about our 1:35k, see CRUISE_SCALE_DEFAULT).
 *  Closer only adds runway and taxiway outlines and loses the circuit's
 *  surroundings. */
export const AUTO_ZOOM_CLOSEST_SCALE = 35_000
/** Stopped at an aerodrome: taxi view 1:N. */
export const TAXI_SCALE = 7_000
/** Stopped: below this ground speed (kt)... */
export const STOPPED_KTS = 10
/** ...for this long after a flight (with the altitude check below, no terrain check)... */
export const STOPPED_CONFIRM_MS = 10_000
/** ...with the GPS altitude steady within this (ft): a gyro hovering into the wind or a slow descent is not stopped. */
export const STOPPED_ALT_RANGE_FT = 60
/** "At an aerodrome": within this distance (NM) of one of its runway thresholds. */
export const AT_AERODROME_NM = 1.5
/** Cruise map scale (1:N): the widest view auto-zoom uses, and where it returns
 *  once the departure / destination no longer fits. The pilot's preferred map
 *  scale, measured on the real screen (our 1:N label counts a 96 dpi CSS pixel). */
export const CRUISE_SCALE_DEFAULT = 350_000
export const CRUISE_SCALE_MIN = 50_000
export const CRUISE_SCALE_MAX = 2_000_000
export const CRUISE_SCALE_STEP = 50_000
/** Setting choices, CRUISE_SCALE_MIN..MAX in CRUISE_SCALE_STEP steps. */
export const CRUISE_SCALE_OPTIONS: readonly number[] = [
  ...Array.from({ length: 40 }, (_, i) => 50000 + i * 50000),
]
/** Ground speed from which the aircraft counts as airborne for the follow offset and the take-off zoom. */
export const AIRBORNE_KTS = 30
/** Track / course up: the aircraft sits this far (dp) above the bottom edge of the map. */
export const FOLLOW_EDGE_DP = 48
/** North up: the aircraft sits this fraction of the way from the centre to the edge, opposite its track. */
export const NORTH_UP_OFFSET = 0.75
/** Zoom step matching a 10% scale change. */
const ZOOM_STEP = Math.log2(1 / 0.9)
/** "At the field" radius, and the radius for having left it. */
export const AT_FIELD_NM = 1
export const NEAR_FIELD_NM = 5

const M_PER_DEG_LAT = 110_574
const NM_M = 1852

export function distNm(a: LatLng, b: LatLng): number {
  const R = 6371008.8
  const toRad = Math.PI / 180
  const dLat = (b.lat - a.lat) * toRad
  const dLng = (b.lng - a.lng) * toRad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.sin(dLng / 2) ** 2
  return (2 * R * Math.asin(Math.sqrt(h))) / NM_M
}

/** Ground metres per dp at a latitude and (512 px tile) zoom level. */
export function metersPerDp(lat: number, zoom: number): number {
  return (78271.517 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom
}

/** Smallest absolute difference between two bearings, degrees (0..180). */
export function angleDiff(a: number, b: number): number {
  const d = Math.abs(((a - b) % 360 + 540) % 360 - 180)
  return d
}

/** Screen offset (dp, x right / y down) of `p` from `centre` for a map turned so `bearing` points up. */
export function screenOffset(centre: LatLng, p: LatLng, zoom: number, bearing: number): { x: number; y: number } {
  const mpp = metersPerDp(centre.lat, zoom)
  const east = ((p.lng - centre.lng) * Math.cos((centre.lat * Math.PI) / 180) * 111_320) / mpp
  const north = ((p.lat - centre.lat) * M_PER_DEG_LAT) / mpp
  const b = (bearing * Math.PI) / 180
  return { x: east * Math.cos(b) - north * Math.sin(b), y: -(east * Math.sin(b) + north * Math.cos(b)) }
}

export interface FollowSnapshot { lat: number; lng: number; bearing: number }

/**
 * Does following need to move the map now? `last` is where the previous move
 * put the aircraft (null forces a move: follow just resumed, orientation
 * changed...). `targetBearing` is the bearing the map should have.
 */
export function recenterNeeded(opts: {
  last: FollowSnapshot | null
  pos: LatLng
  targetBearing: number
  zoom: number
  viewW: number
  viewH: number
  headingStepDeg?: number
}): boolean {
  const { last, pos, targetBearing, zoom, viewW, viewH } = opts
  if (!last) return true
  const step = opts.headingStepDeg ?? FOLLOW_HEADING_STEP_DEG
  if (angleDiff(last.bearing, targetBearing) >= step) return true
  const mpp = metersPerDp(pos.lat, zoom)
  const dEast = (pos.lng - last.lng) * Math.cos((pos.lat * Math.PI) / 180) * 111_320
  const dNorth = (pos.lat - last.lat) * M_PER_DEG_LAT
  const movedDp = Math.hypot(dEast, dNorth) / mpp
  const threshold = Math.min(0.25 * Math.min(viewW, viewH), FOLLOW_MIN_STEP_DP)
  return movedDp >= threshold
}

export interface AutoZoomChoice {
  zoom: number
  /** Camera centre; null = the aircraft (caller's usual follow centre). */
  centre: LatLng | null
}

/**
 * Zoom in as far as AUTO_ZOOM_MAX while aircraft and focus both stay on screen
 * (inset by a margin). Near the focus the camera centres between the two; away
 * from it the aircraft stays at its usual place and only the focus must fit.
 * `aheadOffsetDp` is how far below the screen centre the aircraft sits (the
 * look-ahead offset). Returns null when nothing fits even at the widest zoom.
 */
export function chooseAutoZoom(opts: {
  pos: LatLng
  focus: LatLng
  near: boolean
  bearing: number
  viewW: number
  viewH: number
  aheadOffsetDp?: number
  /** Sideways offset of the aircraft from the screen centre (dp, right positive). */
  aheadOffsetXDp?: number
  preferred?: number
  max?: number
}): AutoZoomChoice | null {
  const { pos, focus, near, bearing, viewW, viewH } = opts
  const off = opts.aheadOffsetDp ?? 0
  const offX = opts.aheadOffsetXDp ?? 0
  const preferred = opts.preferred ?? AUTO_ZOOM_PREFERRED
  const max = opts.max ?? Math.max(preferred, zoomForScale(pos.lat, AUTO_ZOOM_CLOSEST_SCALE))
  const margin = Math.min(AUTO_ZOOM_MARGIN_DP, 0.2 * Math.min(viewW, viewH))
  const halfW = viewW / 2 - margin
  const halfH = viewH / 2 - margin
  const mid: LatLng = { lat: (pos.lat + focus.lat) / 2, lng: (pos.lng + focus.lng) / 2 }
  let best: AutoZoomChoice | null = null
  for (let z = preferred; z <= max + 1e-9; z += ZOOM_STEP) {
    let fits: boolean
    if (near) {
      const a = screenOffset(mid, pos, z, bearing)
      const f = screenOffset(mid, focus, z, bearing)
      fits = Math.abs(a.x) <= halfW && Math.abs(a.y) <= halfH && Math.abs(f.x) <= halfW && Math.abs(f.y) <= halfH
    } else {
      const f = screenOffset(pos, focus, z, bearing)
      const fy = f.y + off
      const fx = f.x + offX
      fits = Math.abs(fx) <= halfW && Math.abs(fy) <= halfH
    }
    if (!fits) {
      // Wider views fit more, narrower fit less: the first miss ends the search.
      break
    }
    best = { zoom: z, centre: near ? mid : null }
  }
  return best
}

export interface FocusInput {
  pos: LatLng
  speedKts: number
  /** Planned route points while it is visible; empty or one point = none. */
  route: LatLng[]
  /** Below this ground speed the aircraft counts as parked (departure is recorded). */
  parkedKts: number
}

export interface FocusResult {
  focus: LatLng
  /** Radius (NM) inside which the aircraft counts as "at" the focus. */
  nearNm: number
  /** Changes when the focus changes (auto-zoom resumes then). */
  key: string
}

export interface FocusTracker {
  update(input: FocusInput): FocusResult | null
  reset(): void
}

const keyOf = (p: LatLng) => `${p.lat.toFixed(3)},${p.lng.toFixed(3)}`

/**
 * Focus point for auto-zoom:
 *  - route, A to B: the destination (or the start when the flight began at the destination);
 *  - route, back to the start (local flight) or no route: the departure point,
 *    close up while still at it (1 NM), then within 5 NM once left.
 */
export function createFocusTracker(): FocusTracker {
  let departure: LatLng | null = null
  let departed = false
  return {
    reset() { departure = null; departed = false },
    update({ pos, speedKts, route, parkedKts }) {
      if (speedKts < parkedKts) { departure = pos; departed = false }
      if (!departure) departure = pos
      if (!departed && distNm(pos, departure) >= NEAR_FIELD_NM) departed = true

      if (route.length >= 2) {
        const start = route[0]
        const finish = route[route.length - 1]
        const local = distNm(start, finish) < AT_FIELD_NM
        if (!local) {
          const focus = distNm(departure, finish) < AT_FIELD_NM ? start : finish
          return { focus, nearNm: NEAR_FIELD_NM, key: keyOf(focus) }
        }
        if (!departed && distNm(pos, departure) < AT_FIELD_NM) return { focus: departure, nearNm: AT_FIELD_NM, key: keyOf(departure) }
        if (departed) return { focus: start, nearNm: NEAR_FIELD_NM, key: keyOf(start) }
        return null
      }
      if (!departed && distNm(pos, departure) < AT_FIELD_NM) return { focus: departure, nearNm: AT_FIELD_NM, key: keyOf(departure) }
      if (departed) return { focus: departure, nearNm: NEAR_FIELD_NM, key: keyOf(departure) }
      return null
    },
  }
}

/**
 * Where the aircraft sits on screen while following, as an offset (dp, x right
 * / y down) from the centre of the usable map area:
 *  - track / course up: at the bottom edge, one symbol size above it, so
 *    nearly the whole map shows what lies ahead;
 *  - north up: opposite its track on an ellipse at 75% of the way from the
 *    centre to the edge (flying east: near the left edge).
 * Only while airborne (`airborne` false: centred).
 *
 * `avoid`: a box over the map (same offset coordinates, dp) the aircraft must
 * never sit under, such as an instrument drawn over the map (the pilot can put
 * it anywhere). A spot inside it (with a symbol-sized margin) moves straight up
 * to just above it; with no room there, straight down; with neither, to the
 * side with more room.
 */
export function followOffset(opts: {
  orientation: 'north' | 'track' | 'course'
  trackDeg: number
  viewW: number
  viewH: number
  airborne: boolean
  avoid?: FollowAvoidBox | null
}): { x: number; y: number } {
  const { viewW, viewH } = opts
  let x = 0, y = 0
  if (opts.airborne) {
    if (opts.orientation !== 'north') y = Math.max(0, Math.round(viewH / 2 - FOLLOW_EDGE_DP))
    else {
      const t = (opts.trackDeg * Math.PI) / 180
      x = Math.round(-Math.sin(t) * NORTH_UP_OFFSET * (viewW / 2))
      y = Math.round(Math.cos(t) * NORTH_UP_OFFSET * (viewH / 2))
    }
  }
  const a = opts.avoid
  if (a) {
    const m = AVOID_MARGIN_DP
    if (x > a.x0 - m && x < a.x1 + m && y > a.y0 - m && y < a.y1 + m) {
      if (a.y0 - m >= -viewH / 2 + m) y = Math.round(a.y0 - m)
      else if (a.y1 + m <= viewH / 2 - m) y = Math.round(a.y1 + m)
      else x = Math.round(viewW / 2 - a.x1 >= a.x0 + viewW / 2 ? a.x1 + m : a.x0 - m)
    }
  }
  return { x: x + 0, y: y + 0 }
}

/** Box the followed aircraft keeps clear of: offsets (dp) from the centre of the usable map area, x right, y down. */
export type FollowAvoidBox = { x0: number; y0: number; x1: number; y1: number }
/** Clearance between the aircraft symbol's centre and an avoided box (about one symbol size). */
export const AVOID_MARGIN_DP = 28

/** Zoom level showing the map at representative-fraction scale 1:`ratio`
 *  (same convention as the map's own 1:N label, see mapScale.ts). */
export function zoomForScale(lat: number, ratio: number): number {
  const cssPxM = 0.0254 / 96
  return Math.log2((40_075_016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * ratio * cssPxM))
}

/**
 * The flight situation, as far as the map needs it: tells when the
 * aircraft has just become stopped -- on the first fix while slow (flying mode
 * started on the ground), or after a flight once it has been below STOPPED_KTS
 * for STOPPED_CONFIRM_MS with a steady altitude. `update` returns true only on
 * that change; flying again (>= AIRBORNE_KTS) re-arms it.
 */
export interface StopTracker {
  update(fix: { speedKts: number; altFt: number | null; nowMs: number }): boolean
  reset(): void
}

export function createStopTracker(): StopTracker {
  let situation: 'none' | 'stopped' | 'flying' = 'none'
  let slowSince: number | null = null
  let altMin = Infinity
  let altMax = -Infinity
  return {
    reset() { situation = 'none'; slowSince = null },
    update({ speedKts, altFt, nowMs }) {
      if (speedKts >= AIRBORNE_KTS) { situation = 'flying'; slowSince = null; return false }
      if (situation === 'none') {
        if (speedKts < STOPPED_KTS) { situation = 'stopped'; return true }
        return false
      }
      if (situation !== 'flying') return false
      if (speedKts >= STOPPED_KTS) { slowSince = null; return false }
      if (slowSince == null || (altFt != null && (Math.max(altMax, altFt) - Math.min(altMin, altFt) >= STOPPED_ALT_RANGE_FT))) {
        // A new slow spell, or the altitude moved too much: count from here.
        slowSince = nowMs
        altMin = altMax = altFt ?? NaN
        if (altFt == null) { altMin = Infinity; altMax = -Infinity }
        return false
      }
      if (altFt != null) { altMin = Math.min(altMin, altFt); altMax = Math.max(altMax, altFt) }
      if (nowMs - slowSince >= STOPPED_CONFIRM_MS) { situation = 'stopped'; slowSince = null; return true }
      return false
    },
  }
}

/** Is `pos` within `nm` of any of `points` (e.g. runway thresholds)? */
export function nearAnyPoint(pos: LatLng, points: readonly LatLng[], nm: number): boolean {
  const dLat = nm / 60
  for (const p of points) {
    if (Math.abs(p.lat - pos.lat) > dLat) continue
    if (distNm(pos, p) <= nm) return true
  }
  return false
}

/** Whole seconds left on the follow-return timer, or null when none is pending. */
export function followCountdownSecs(returnAtMs: number | null, nowMs: number): number | null {
  if (returnAtMs == null) return null
  const left = returnAtMs - nowMs
  return left > 0 ? Math.ceil(left / 1000) : null
}

/** An own-ship fix reduced to what is drawn: the aircraft symbol and its trajectory. */
export interface OwnshipFix { lat: number; lng: number; speedKts: number; trackDeg: number }

/** Own-ship is redrawn once it has moved this many dp on screen. */
export const OWNSHIP_MIN_MOVE_DP = 8
/** ...or its track changed this much (degrees). */
export const OWNSHIP_MIN_TRACK_DEG = 2
/** Trajectory is not drawn below this speed (kt), see the map's trajectory source. */
const OWNSHIP_TRAJECTORY_MIN_KTS = 5

/**
 * Does the own-ship symbol / trajectory need a new map update?
 *
 * Every update of a map source makes the map re-render at display rate for a
 * good part of a second, and a fix arrives every second. At cruise zoom a second of
 * flight is about one dp on screen, so most updates would change nothing the pilot can
 * see: skip them until the aircraft has visibly moved or turned, which at wide zoom
 * is every few seconds and at close zoom every fix.
 */
export function ownshipUpdateNeeded(prev: OwnshipFix | null, next: OwnshipFix, zoom: number): boolean {
  if (!prev) return true
  if ((prev.speedKts < OWNSHIP_TRAJECTORY_MIN_KTS) !== (next.speedKts < OWNSHIP_TRAJECTORY_MIN_KTS)) return true
  if (angleDiff(prev.trackDeg, next.trackDeg) >= OWNSHIP_MIN_TRACK_DEG) return true
  // The trajectory's tick marks scale with speed.
  if (Math.abs(prev.speedKts - next.speedKts) > Math.max(3, 0.05 * prev.speedKts)) return true
  const mpp = metersPerDp(next.lat, zoom)
  const dEast = (next.lng - prev.lng) * Math.cos((next.lat * Math.PI) / 180) * 111_320
  const dNorth = (next.lat - prev.lat) * M_PER_DEG_LAT
  return Math.hypot(dEast, dNorth) / mpp >= OWNSHIP_MIN_MOVE_DP
}
