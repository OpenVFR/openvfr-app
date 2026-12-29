/**
 * Obstacle points for the in-flight proximity alert: the obstacles file plus
 * the landmarks file (masts, chimneys, churches, ...), each with a tip
 * altitude. Unknown heights get the per-kind estimate (obstacleHeights), the
 * same rule the vertical profile uses, so an obstacle without a recorded
 * height is no longer treated as flush with the ground.
 *
 * Landmarks carry no ground elevation; the terrain maximum grid (conservative:
 * highest terrain in a ~460 m cell) stands in. Without a grid their ground is
 * unknown (`groundKnown` false): the tip is then taken relative to the ground
 * under the aircraft (see obstructionTipFt), valid because alerts only look
 * 1 NM around the aircraft. An obstacle recorded with elevation 0 (unknown) is
 * treated the same way.
 */
import type { Feature, Point } from 'geojson'
import { effectiveHeight, FT_PER_M } from './obstacleHeights'
import { DISMISS_GONE_REARM_MS } from './alertDismiss'
import { mefFtAt, type MefGrid } from './mefGrid'
import { pointsIn, type PointBox, type PointSource } from './pointTable'

export type ObstructionPoint = {
  key: string
  lat: number
  lng: number
  kind: string
  name: string
  /** Ground elevation AMSL; 0 when `groundKnown` is false. */
  elevFt: number
  /** Tip AMSL; when `groundKnown` is false, only the height above ground. */
  tipFt: number
  groundKnown: boolean
  /** True when the height is the per-kind estimate, not a recorded value. */
  estimated: boolean
}

function gridGroundFt(grids: readonly MefGrid[], lat: number, lng: number): number | null {
  for (const g of grids) {
    const v = mefFtAt(g, lat, lng)
    if (v != null) return v
  }
  return null
}

const EVERYWHERE: PointBox = [-Infinity, -Infinity, Infinity, Infinity]

/** The points in `box` (default: all of them). */
export function buildObstructionPoints(
  obstacles: PointSource | null,
  landmarks: PointSource | null,
  grids: readonly MefGrid[],
  box: PointBox = EVERYWHERE,
): ObstructionPoint[] {
  const pts: ObstructionPoint[] = []
  const add = (source: PointSource | null, prefix: string, ground: (lat: number, lng: number, elevProp: unknown) => number | null) => {
    const one = (f: Feature<Point>, i: number) => {
      const [lng, lat] = f.geometry.coordinates
      const p = (f.properties ?? {}) as Record<string, unknown>
      const elevFt = ground(lat, lng, p['elevation_ft'])
      const groundKnown = elevFt != null
      const rawH = p['height_m'] == null ? null : Number(p['height_m'])
      const kind = String(p['kind'] ?? 'other')
      const name = String(p['name'] ?? '').trim()
      const h = effectiveHeight(kind, rawH, p['height_est_m'] == null ? null : Number(p['height_est_m']))
      pts.push({
        key: `${prefix}-${i}`, lat, lng, kind, name, elevFt: elevFt ?? 0,
        tipFt: (elevFt ?? 0) + Math.round(h.heightM * FT_PER_M), groundKnown,
        estimated: h.estimated,
      })
    }
    // `index` is the point's place in the whole source: the same obstacle keeps its key from fix to fix
    for (const { index, feature } of pointsIn(source, box)) one(feature, index)
  }
  add(obstacles, 'obs', (lat, lng, e) => {
    const v = Number(e ?? 0)
    // A recorded 0 ft elevation is usually "unknown": prefer the grid if present, else the ground is unknown (like a
    // landmark's): taking it as sea level put the tip of an inland obstacle hundreds of feet too low.
    return v > 0 ? v : gridGroundFt(grids, lat, lng)
  })
  add(landmarks, 'lm', (lat, lng) => gridGroundFt(grids, lat, lng))
  return pts
}

/**
 * Tip altitude AMSL to compare the aircraft against. Unknown ground is taken as
 * the ground under the aircraft; with that unknown too, as sea level: offshore
 * wind turbines are recorded with elevation 0 and neither the terrain grids nor
 * the elevation service has data over open sea. An obstacle is never skipped
 * because its ground is unknown.
 */
export function obstructionTipFt(o: ObstructionPoint, ownTerrainFt: number | null | undefined): number {
  if (o.groundKnown) return o.tipFt
  if (ownTerrainFt == null || !Number.isFinite(ownTerrainFt)) return o.tipFt
  return Math.max(0, ownTerrainFt) + o.tipFt
}

export type GroupableAlert = {
  key: string
  kind: string
  name: string
  elevationFt: number
  tipFt: number
  estimated: boolean
  distNm: number
}

/**
 * One alert per obstacle kind instead of one per obstacle (a mast field would
 * otherwise stack five identical cards): the nearest obstacle gives the
 * distance and name, the highest tip is shown, `count` says how many. The key
 * is per kind; what closing the card silences is decided in filterDismissedObstructions.
 */
export function groupObstructionAlerts<T extends GroupableAlert>(items: readonly T[]): Array<T & { count: number; members: ObstructionMember[] }> {
  const byKind = new Map<string, T[]>()
  for (const it of items) {
    const arr = byKind.get(it.kind)
    if (arr) arr.push(it); else byKind.set(it.kind, [it])
  }
  const out: Array<T & { count: number; members: ObstructionMember[] }> = []
  for (const [kind, arr] of byKind) {
    const nearest = arr.reduce((a, b) => (b.distNm < a.distNm ? b : a))
    const highest = arr.reduce((a, b) => (b.tipFt > a.tipFt ? b : a))
    out.push({ ...nearest, key: `kind:${kind}`, tipFt: highest.tipFt, estimated: highest.estimated, elevationFt: highest.elevationFt, count: arr.length, members: arr.map((a) => ({ key: a.key, tipFt: a.tipFt })) })
  }
  return out.sort((a, b) => a.distNm - b.distNm)
}

/** One obstacle of a grouped alert. */
export type ObstructionMember = { key: string; tipFt: number }
type ObstructionGroup = { key: string; tipFt: number; members: readonly ObstructionMember[] }

/** What the pilot closed: the group's highest tip, and the obstacles that were at his level then. */
export type ObstructionMute = { seenAt: number; tipFt: number; atLevel: ReadonlySet<string> }

/** An obstacle whose tip is less than this below the aircraft is at its level: it can be hit. */
export const OBSTRUCTION_AT_LEVEL_FT = 100
/** Slack when recording what was at the pilot's level, so a small altitude change does not bring the card back. */
const AT_LEVEL_SLACK_FT = 100
/** A closed group comes back when a tip this much higher than any it had turns up. */
export const OBSTRUCTION_HIGHER_FT = 100

/** Records the pilot closing the card of `group`. `altFt` null: own altitude unknown. */
export function dismissObstructionGroup(
  muted: Map<string, ObstructionMute>, group: ObstructionGroup, altFt: number | null, now: number,
): void {
  const level = altFt == null ? -Infinity : altFt - OBSTRUCTION_AT_LEVEL_FT - AT_LEVEL_SLACK_FT
  muted.set(group.key, { seenAt: now, tipFt: group.tipFt, atLevel: new Set(group.members.filter((m) => m.tipFt >= level).map((m) => m.key)) })
}

/**
 * Groups without the ones the pilot closed. Closing the card covers the obstacles it showed, not every later one of
 * the kind: in wind-farm country there is always another turbine ahead, so a mute per kind never ended and turbines
 * above the aircraft came up without a word. A closed group therefore alerts again when
 *  - it has an obstacle at the aircraft's level (or above) that was not so when the card was closed, or
 *  - its highest tip is clearly higher than what the card showed.
 * Otherwise it stays quiet until none has been detected for `rearmMs` (as in alertDismiss). Mutates `muted`.
 */
export function filterDismissedObstructions<G extends ObstructionGroup>(
  muted: Map<string, ObstructionMute>, groups: readonly G[], altFt: number | null, now: number, rearmMs: number = DISMISS_GONE_REARM_MS,
): G[] {
  if (muted.size === 0) return groups as G[]
  const byKey = new Map(groups.map((g) => [g.key, g]))
  for (const [key, m] of muted) {
    const g = byKey.get(key)
    if (!g) { if (now - m.seenAt >= rearmMs) muted.delete(key); continue }
    const newAtLevel = altFt != null && g.members.some((o) => o.tipFt >= altFt - OBSTRUCTION_AT_LEVEL_FT && !m.atLevel.has(o.key))
    if (newAtLevel || g.tipFt >= m.tipFt + OBSTRUCTION_HIGHER_FT) muted.delete(key)
    else m.seenAt = now
  }
  return groups.filter((g) => !muted.has(g.key))
}

/** Distance as the alert shows it ("<0.1" or one decimal, NM). */
export function obstructionDistLabel(distNm: number): string {
  return distNm < 0.1 ? '<0.1' : distNm.toFixed(1)
}

/**
 * Signature of what the obstruction alerts show. The position hooks only set
 * state when it changes. It uses the distance *as displayed*, not the raw
 * value: the raw distance changes on every GPS tick while an obstacle is in
 * range, so every tick's effect set state, and after 50 such ticks in a row
 * React stops with "Maximum update depth exceeded".
 */
export function obstructionAlertsSig(alerts: readonly (GroupableAlert & { count: number })[]): string {
  return alerts.map((a) => `${a.key}:${a.count}:${a.name}:${a.tipFt}:${a.elevationFt}:${a.estimated ? 1 : 0}:${obstructionDistLabel(a.distNm)}`).join('|')
}

// ── Forward-corridor filter ─────────────────────────────────────────────────
// A fixed obstacle is only a threat when the aircraft is moving towards it. A
// plain circle around the fix warns about every mast beside a parked aircraft
// or a track that is flying away, which is what turned the alert stack into
// background noise. The corridor is the straight projection of the current
// track, a fixed half-width either side of it.

/** Half-width of the corridor either side of the track, NM. */
export const OBSTRUCTION_CORRIDOR_HALF_NM = 0.5
/** Minutes of flight ahead the corridor reaches. */
export const OBSTRUCTION_LOOKAHEAD_MIN = 2
/** Reach is never shorter / longer than this, NM. */
export const OBSTRUCTION_REACH_MIN_NM = 1
export const OBSTRUCTION_REACH_MAX_NM = 5
/** Below this ground speed the aircraft is not "flying towards" anything. */
export const OBSTRUCTION_MIN_SPEED_KTS = 30
/** Anything this close is a threat regardless of heading (turns, GPS error). */
export const OBSTRUCTION_NEAR_NM = 0.25

const NM_PER_DEG = 60

/** Margin above an obstacle tip the aircraft must clear, ft. */
export const OBSTRUCTION_VERTICAL_BUFFER_FT = 500
/** Smoothed descent slower than this is treated as level flight, ft/min. */
export const OBSTRUCTION_DESCENT_MIN_FPM = 200
/** Never credit more than this much descent before reaching the obstacle, ft. */
export const OBSTRUCTION_DESCENT_MAX_FT = 1500

/**
 * Altitude to test against an obstacle tip: where a descending aircraft will be
 * when it reaches the obstacle (so a descent into the obstacle's height band
 * warns early). A climb is never credited: a level or climbing aircraft is
 * tested at its current altitude.
 */
export function obstructionRiskAltFt(altFt: number, climbRateFpm: number, distNm: number, speedKts: number): number {
  if (!(climbRateFpm <= -OBSTRUCTION_DESCENT_MIN_FPM)) return altFt
  const minutes = distNm / Math.max(speedKts, 1) * 60
  return altFt - Math.min(OBSTRUCTION_DESCENT_MAX_FT, -climbRateFpm * minutes)
}

/** Altitude that clears all of the given tips with the standard margin, rounded up to 100 ft. */
export function obstructionClearFt(highestTipFt: number): number {
  return Math.ceil((highestTipFt + OBSTRUCTION_VERTICAL_BUFFER_FT) / 100) * 100
}

/** Corridor length ahead of the aircraft, NM. */
export function obstructionReachNm(speedKts: number): number {
  const nm = (Math.max(speedKts, 0) * OBSTRUCTION_LOOKAHEAD_MIN) / 60
  return Math.min(OBSTRUCTION_REACH_MAX_NM, Math.max(OBSTRUCTION_REACH_MIN_NM, nm))
}

/**
 * Straight distance in NM when the obstacle lies in the forward corridor (or
 * within the near radius), otherwise null. `accuracyM` widens the corridor a
 * little for a poor GPS fix (noise below 30 m is ignored, the extra is capped).
 */
export function obstructionThreatDistNm(
  own: { lat: number; lng: number; trackDeg: number; speedKts: number; accuracyM?: number },
  obs: { lat: number; lng: number },
): number | null {
  if (!(own.speedKts >= OBSTRUCTION_MIN_SPEED_KTS)) return null
  const north = (obs.lat - own.lat) * NM_PER_DEG
  const east  = (obs.lng - own.lng) * NM_PER_DEG * Math.cos(((own.lat + obs.lat) / 2) * Math.PI / 180)
  const dist  = Math.hypot(north, east)
  if (dist <= OBSTRUCTION_NEAR_NM) return dist
  const t = (own.trackDeg * Math.PI) / 180
  const along = east * Math.sin(t) + north * Math.cos(t)
  const cross = Math.abs(east * Math.cos(t) - north * Math.sin(t))
  const acc   = Math.min(Math.max((own.accuracyM ?? 0) - 30, 0), 270) / 1852
  if (along < 0 || along > obstructionReachNm(own.speedKts)) return null
  if (cross > OBSTRUCTION_CORRIDOR_HALF_NM + acc) return null
  return dist
}

/** Holds every obstacle obstructionThreatDistNm can report for an aircraft here at this speed, with room to spare. */
export function obstructionBox(own: { lat: number; lng: number; speedKts: number }): PointBox {
  const dLat = (obstructionReachNm(own.speedKts) / NM_PER_DEG) * 1.2
  const dLng = dLat / Math.max(0.05, Math.cos((Math.min(89, Math.abs(own.lat) + dLat) * Math.PI) / 180))
  return [own.lng - dLng, own.lat - dLat, own.lng + dLng, own.lat + dLat]
}

export type SummarizableAlert = GroupableAlert & { count: number }

export type ObstructionSummary = {
  /** Obstacles in total across kinds. */
  count: number
  /** Kinds present, most numerous first, e.g. [['mast', 5], ['church', 4]]. */
  kinds: Array<[string, number]>
  nearestNm: number
  /** Highest tip AMSL among all, and whether that value is an estimate. */
  highestTipFt: number
  estimated: boolean
  /** Altitude that clears the highest tip with the standard margin. */
  clearFt: number
  /** Alert keys to dismiss together. */
  keys: string[]
}

/** One summary for the whole set of per-kind alerts (null when empty). */
export function summarizeObstructionAlerts(alerts: readonly SummarizableAlert[]): ObstructionSummary | null {
  if (alerts.length === 0) return null
  let count = 0
  let nearestNm = Infinity
  let highest = alerts[0]
  for (const a of alerts) {
    count += a.count
    if (a.distNm < nearestNm) nearestNm = a.distNm
    if (a.tipFt > highest.tipFt) highest = a
  }
  const kinds = alerts
    .map((a): [string, number] => [a.kind, a.count])
    .sort((a, b) => b[1] - a[1])
  return { count, kinds, nearestNm, highestTipFt: highest.tipFt, estimated: highest.estimated, clearFt: obstructionClearFt(highest.tipFt), keys: alerts.map(a => a.key) }
}

const KIND_LABEL: Record<string, [string, string]> = {
  wind_turbine: ['wind turbine', 'wind turbines'],
  water_tower:  ['water tower', 'water towers'],
  church:       ['church', 'churches'],
  chimney:      ['chimney', 'chimneys'],
}
function kindLabel(kind: string, n: number): string {
  const l = KIND_LABEL[kind]
  if (l) return n === 1 ? l[0] : l[1]
  const base = kind.replace(/_/g, ' ')
  return n === 1 ? base : `${base}s`
}

/** Title and detail line for the single merged obstruction card. */
export function obstructionSummaryText(s: ObstructionSummary, singleName?: string): { title: string; meta: string } {
  const title = s.count === 1 && singleName
    ? singleName
    : s.kinds.slice(0, 3).map(([k, n]) => `${n} \u00d7 ${kindLabel(k, n)}`).join(' \u00b7 ') + (s.kinds.length > 3 ? ' \u2026' : '')
  const meta = `Top ${s.highestTipFt} ft${s.estimated ? ' (est.)' : ''} \u00b7 nearest ${obstructionDistLabel(s.nearestNm)} NM \u00b7 climb above ${s.clearFt} ft`
  return { title, meta }
}
