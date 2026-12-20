/**
 * Spoken alerts: what to say for an alert, when to say it, and in which order.
 *
 * A pilot with the device on the kneeboard, the screen off or another app in
 * front still has to hear a warning, so the alert stack can also be spoken
 * (into the headset when the device's audio is connected to it). A spoken
 * alert that is long, late or repeated teaches the pilot to turn it off, so:
 *
 *   - Phrases are short and say the kind of hazard, not its name: "Restricted
 *     area ahead" is understood at once, a synthetic voice reading "ESR 12
 *     Ronneby" is not. The name is on the screen.
 *   - Numbers are rounded the way a pilot would say them: distance to half a
 *     nautical mile ("close" below that), heights to 100 ft ("same level").
 *   - Abbreviations are written out ("control zone", not "C T R").
 *   - An alert is spoken when it first shows, not on every update. It is
 *     spoken again only after it has been gone for a while, or when it got
 *     worse (yellow to red).
 *   - The queue speaks the most urgent first and drops what has gone stale
 *     while waiting: a warning read out a minute late is noise.
 *
 * Pure functions and plain data; the native glue (audio, the speech engine)
 * lives in apps/native (hooks/useVoiceAlerts.ts, modules/openvfr-voice).
 * English only: the phrases are built here, not translated by the engine.
 */
import { pointInPolygon } from './airspaceGeometry'
import { quickDistNm } from './quickDist'

export type VoiceSeverity = 'red' | 'yellow' | 'blue'
/** Tone played before the words: urgent (red), caution (yellow), info (blue / advisories). */
export type VoiceTone = 'urgent' | 'caution' | 'info'
/** alert: a hazard. advisory: good to know (aerodrome nearby, entered/left an airspace, a waypoint note). */
export type VoiceClass = 'alert' | 'advisory'

export interface VoicePhrase {
  text: string
  severity: VoiceSeverity
  cls: VoiceClass
}

// ── Wording ────────────────────────────────────────────────────────────────

/** Spoken kind of an airspace, from its display class and raw type (see AGENTS.md: class vs type). */
export function airspaceKindPhrase(cls: string, type: string): string {
  if (cls === 'R') {
    if (type === 'D') return 'Danger area'
    if (type === 'P') return 'Prohibited area'
    return 'Restricted area'
  }
  switch (type) {
    case 'CTR': return 'Control zone'
    case 'TMA': return 'Terminal area'
    case 'CTA': return 'Control area'
    case 'ATZ': return 'Traffic zone'
    case 'RMZ': return 'Radio mandatory zone'
    case 'TMZ': return 'Transponder mandatory zone'
  }
  switch (cls) {
    case 'TRA':   return 'Reserved area'
    case 'TSA':   return 'Segregated area'
    case 'GLDR':  return 'Glider area'
    case 'MODEL': return 'Model flying area'
    case 'PARA':  return 'Parachute drop zone'
    case 'NRA':   return 'Nature reserve'
    case 'LFA':   return 'Low flying area'
  }
  if (/^[A-G]$/.test(cls)) return `Class ${cls} airspace`
  return 'Airspace'
}

/** "300 feet above" / "1200 feet below" / "same level", rounded to 100 ft. Positive = above the aircraft. */
export function relativeLevelPhrase(feetAbove: number): string {
  const ft = Math.round(Math.abs(feetAbove) / 100) * 100
  if (ft === 0) return 'same level'
  return `${ft} feet ${feetAbove > 0 ? 'above' : 'below'}`
}

/** "2 miles" / "1.5 miles" / "1 mile", rounded to half a mile; "close" below `closeNm`. Nautical miles, as on the alert cards. */
export function distancePhrase(nm: number, closeNm = 0.5): string {
  if (!Number.isFinite(nm) || nm < closeNm) return 'close'
  const r = Math.round(nm * 2) / 2
  if (r < closeNm) return 'close'
  const s = Number.isInteger(r) ? String(r) : r.toFixed(1)
  return `${s} ${r === 1 ? 'mile' : 'miles'}`
}

export interface AirspaceAlertLike {
  cls: string
  type: string
  severity: VoiceSeverity
  inside: boolean
  verticalClosure?: 'floor' | 'ceiling'
  gapFt?: number
}

/**
 * One airspace warning. `floor`: climbing towards its floor, which is
 * `gapFt` above; `ceiling`: descending towards its ceiling, `gapFt` below.
 */
export function airspaceAlertPhrase(a: AirspaceAlertLike): VoicePhrase {
  const kind = airspaceKindPhrase(a.cls, a.type)
  let text: string
  if (a.verticalClosure === 'floor' && a.gapFt != null) text = `${kind}, ${relativeLevelPhrase(a.gapFt)}`
  else if (a.verticalClosure === 'ceiling' && a.gapFt != null) text = `${kind}, ${relativeLevelPhrase(-a.gapFt)}`
  else if (a.inside) text = `Inside ${lowerFirst(kind)}`
  else text = `${kind} ahead`
  return { text, severity: a.severity, cls: 'alert' }
}

/**
 * Several yellow airspaces merged into one card (stacked sectors, a CTR inside a TMA). With `lead` (the caller's first
 * spoken airspace: inside ones first, planned-route ones left out) it names that kind and counts the rest: "Class C
 * airspace ahead, plus 3 more" says more than "4 airspaces". `count` is the number spoken for (two or more).
 */
export function airspaceGroupPhrase(count: number, anyInside: boolean, lead?: { cls: string; type: string }): VoicePhrase {
  if (lead) {
    const kind = airspaceKindPhrase(lead.cls, lead.type)
    const more = `plus ${count - 1} more`
    return { text: anyInside ? `Inside ${lowerFirst(kind)}, ${more}` : `${kind} ahead, ${more}`, severity: 'yellow', cls: 'alert' }
  }
  return { text: anyInside ? `Inside ${count} airspaces` : `${count} airspaces ahead`, severity: 'yellow', cls: 'alert' }
}

/** The merged obstacles-ahead card: nearest distance and the altitude that clears the highest. */
export function obstaclePhrase(count: number, nearestNm: number, clearFt: number): VoicePhrase {
  const what = count === 1 ? 'Obstacle' : 'Obstacles'
  return { text: `${what} ${distancePhrase(nearestNm)} ahead, climb above ${Math.ceil(clearFt / 100) * 100} feet`, severity: 'yellow', cls: 'alert' }
}

/** Unplanned aerodrome nearby. `elevationFt` / `altFt` both AMSL; the level is left out without an altitude. */
export function aerodromePhrase(distNm: number, elevationFt: number, altFt: number | null): VoicePhrase {
  const where = distancePhrase(distNm, 1)
  const text = altFt == null
    ? `Aerodrome ${where}`
    : `Aerodrome ${where}, ${relativeLevelPhrase(elevationFt - altFt)}`
  return { text, severity: 'blue', cls: 'advisory' }
}

/** Entered / left an airspace. */
export function airspaceEventPhrase(cls: string, type: string, direction: 'entered' | 'left', severity: VoiceSeverity): VoicePhrase {
  const kind = lowerFirst(airspaceKindPhrase(cls, type))
  return { text: direction === 'entered' ? `Entering ${kind}` : `Leaving ${kind}`, severity, cls: 'advisory' }
}

/**
 * No GPS fix for a while in flight: the position, the alerts and the moving
 * map are no longer current. Red: every other warning depends on it.
 */
export function gpsLostPhrase(): VoicePhrase {
  return { text: 'GPS signal lost', severity: 'red', cls: 'alert' }
}

/** A pilot-written waypoint note, read as written (after expandForSpeech). */
export function waypointNotePhrase(text: string): VoicePhrase {
  return { text: `Note. ${expandForSpeech(text)}`, severity: 'yellow', cls: 'advisory' }
}

const ABBREVIATIONS: [RegExp, string][] = [
  [/\bCTR\b/g, 'control zone'],
  [/\bTMA\b/g, 'terminal area'],
  [/\bCTA\b/g, 'control area'],
  [/\bATZ\b/g, 'traffic zone'],
  [/\bRMZ\b/g, 'radio mandatory zone'],
  [/\bTMZ\b/g, 'transponder mandatory zone'],
  [/\bTRA\b/g, 'reserved area'],
  [/\bTSA\b/g, 'segregated area'],
  [/\bNOTAM\b/gi, 'notam'],
  [/\bMETAR\b/gi, 'meetar'],
  [/\bQNH\b/g, 'Q N H'],
  [/\bAGL\b/g, 'above ground'],
  [/\bAMSL\b|\bMSL\b/g, 'above sea level'],
  [/\bRWY\b/gi, 'runway'],
  [/\bFREQ\b/gi, 'frequency'],
  [/\bft\b/g, 'feet'],
  [/\bNM\b/g, 'miles'],
  [/\bkt\b|\bkts\b/g, 'knots'],
]

/**
 * Prepare free text for a speech engine: flight levels ("FL065" -> "flight
 * level 6 5"), runways ("RWY 24L" -> "runway 2 4 left") and common
 * abbreviations written out. Text that is already plain passes through.
 */
export function expandForSpeech(text: string): string {
  let s = text.replace(/\bFL\s?(\d{2,3})\b/g, (_, n: string) => `flight level ${digits(String(Number(n)))}`)
  s = s.replace(/\b(?:RWY|runway)\s?(\d{2})([LRC]?)\b/gi, (_, n: string, side: string) =>
    `runway ${digits(n)}${side ? ` ${({ L: 'left', R: 'right', C: 'center' } as Record<string, string>)[side.toUpperCase()]}` : ''}`)
  for (const [re, word] of ABBREVIATIONS) s = s.replace(re, word)
  return s.replace(/\s+/g, ' ').trim()
}

function digits(n: string): string {
  return n.split('').join(' ')
}

function lowerFirst(s: string): string {
  // Keep "Class C" capitalised: the letter is the name.
  return s.startsWith('Class ') ? s : s.charAt(0).toLowerCase() + s.slice(1)
}

// ── When to speak ──────────────────────────────────────────────────────────

/** After an alert has been spoken, the same alert is not spoken again within this time unless it got worse. */
export const VOICE_REPEAT_MS = 3 * 60_000

export interface SpeakableItem {
  key: string
  severity: VoiceSeverity
  /** Not spoken when missing or null. */
  phrase?: VoicePhrase | null
  /**
   * What the item stands for, for deciding when it is new (default [key]). A
   * merged card ("2 airspaces") lists its members: it is spoken when one of
   * them is new, not when one leaves, and a member that had its own card
   * before is not news.
   */
  members?: readonly string[]
}

/** The identities an item stands for (see SpeakableItem.members). */
export function voiceIds(it: SpeakableItem): readonly string[] {
  return it.members ?? [it.key]
}

/** red: only red alerts; red-yellow: red and yellow (default); tones: as red-yellow, but the tone only, no words. */
export type VoiceLevel = 'red' | 'red-yellow' | 'tones'

export interface VoiceFilter {
  /** Speak advisories (aerodrome nearby, entered/left, waypoint notes) as well as alerts. */
  advisories: boolean
  /** Which severities are spoken (default red-yellow). */
  level?: VoiceLevel
  /** Near the departure or destination (see nearRouteEnds), where most radio calls are: red alerts only. */
  quiet?: boolean
}

export type VoiceMemory = Map<string, { at: number; severity: VoiceSeverity }>

const RANK: Record<VoiceSeverity, number> = { red: 0, yellow: 1, blue: 2 }

/**
 * Which of the items now on screen should be spoken: those with a member
 * (voiceIds) that was not on screen before (`prevKeys`, member ids) and was
 * not spoken within VOICE_REPEAT_MS, plus any whose severity rose since it
 * was last spoken. Blue alerts (advisory airspace) are never spoken. Updates
 * `memory` (per member id) for what it returns.
 */
export function itemsToSpeak(
  items: readonly SpeakableItem[],
  prevKeys: ReadonlySet<string>,
  memory: VoiceMemory,
  filter: VoiceFilter,
  nowMs: number,
): SpeakableItem[] {
  const out: SpeakableItem[] = []
  for (const it of items) {
    const p = it.phrase
    if (!p) continue
    if (p.cls === 'advisory' && !filter.advisories) continue
    if (p.cls === 'alert' && p.severity === 'blue') continue
    if (filter.level === 'red' && p.severity !== 'red') continue
    if (filter.quiet && (p.cls === 'advisory' || p.severity !== 'red')) continue
    const ids = voiceIds(it)
    let worse = false, fresh = false
    for (const id of ids) {
      const last = memory.get(id)
      if (last != null && RANK[p.severity] < RANK[last.severity]) worse = true
      if (!prevKeys.has(id) && (last == null || nowMs - last.at >= VOICE_REPEAT_MS)) fresh = true
    }
    if (!worse && !fresh) continue
    for (const id of ids) memory.set(id, { at: nowMs, severity: p.severity })
    out.push(it)
  }
  // Forget entries old enough that they can no longer block a repeat.
  for (const [k, v] of memory) if (nowMs - v.at > VOICE_REPEAT_MS * 2) memory.delete(k)
  return out
}

// ── Keeping quiet on the radio ─────────────────────────────────────────────
//
// A phone cannot tell when the pilot is talking to ATC (the intercom audio
// never reaches it), so voice alerts stay out of the way where radio calls
// are most likely and what they would say is already known.

/** Within this distance of the route's first or last point (circuit, approach, departure) only red alerts are spoken. */
export const VOICE_QUIET_NM = 5


/** Whether `pos` is within `nm` of the first or last point of a planned route (two or more points). */
export function nearRouteEnds(
  pos: { lat: number; lng: number } | null,
  waypoints: readonly { lat: number; lng: number }[],
  nm: number = VOICE_QUIET_NM,
): boolean {
  if (!pos || waypoints.length < 2) return false
  const first = waypoints[0]!, last = waypoints[waypoints.length - 1]!
  return quickDistNm(pos.lat, pos.lng, first.lat, first.lng) <= nm || quickDistNm(pos.lat, pos.lng, last.lat, last.lng) <= nm
}

export interface RouteAirspaceFeature {
  key: string
  lower_ft: number
  upper_ft: number
  geometry: { type: 'Polygon'; coordinates: number[][][] } | { type: 'MultiPolygon'; coordinates: number[][][][] }
}

interface Box { minLat: number; maxLat: number; minLng: number; maxLng: number }
/** Bounding boxes per feature list, built once per (immutable, cached) airspace array. */
const boxCache = new WeakMap<readonly RouteAirspaceFeature[], Box[]>()
function boxesOf(features: readonly RouteAirspaceFeature[]): Box[] {
  let boxes = boxCache.get(features)
  if (!boxes) {
    boxes = features.map((f): Box => {
      let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity
      const rings = f.geometry.type === 'Polygon' ? [f.geometry.coordinates[0]] : f.geometry.coordinates.map(p => p[0])
      for (const ring of rings) for (const c of ring ?? []) {
        const lng = c[0]!, lat = c[1]!
        if (lat < minLat) minLat = lat
        if (lat > maxLat) maxLat = lat
        if (lng < minLng) minLng = lng
        if (lng > maxLng) maxLng = lng
      }
      return { minLat, maxLat, minLng, maxLng }
    })
    boxCache.set(features, boxes)
  }
  return boxes
}

/**
 * Keys of the airspaces the planned route flies through at its planned
 * levels (`legAltFt[i]` for leg i, ft AMSL), sampled every `stepNm`. The
 * pilot planned these and is presumably talking to that unit, so their
 * yellow warnings and entered/left notices need not be spoken. Limits are
 * compared raw (an AGL floor at its height above ground): an airspace whose
 * floor is above the planned level is not on the route, so a climb into it
 * is still spoken.
 */
export function airspaceKeysOnRoute(
  features: readonly RouteAirspaceFeature[],
  waypoints: readonly { lat: number; lng: number }[],
  legAltFt: readonly number[],
  stepNm = 0.5,
): Set<string> {
  const out = new Set<string>()
  if (waypoints.length < 2 || features.length === 0) return out
  const boxes = boxesOf(features)
  for (let i = 0; i < waypoints.length - 1; i++) {
    const a = waypoints[i]!, b = waypoints[i + 1]!
    const alt = legAltFt[i]
    if (alt == null) continue
    const n = Math.max(1, Math.ceil(quickDistNm(a.lat, a.lng, b.lat, b.lng) / stepNm))
    for (let k = 0; k <= n; k++) {
      const lat = a.lat + (b.lat - a.lat) * (k / n)
      const lng = a.lng + (b.lng - a.lng) * (k / n)
      for (let j = 0; j < features.length; j++) {
        const f = features[j]!
        if (out.has(f.key) || alt < f.lower_ft || alt > f.upper_ft) continue
        const bb = boxes[j]!
        if (lat < bb.minLat || lat > bb.maxLat || lng < bb.minLng || lng > bb.maxLng) continue
        if (pointInPolygon(lat, lng, f.geometry)) out.add(f.key)
      }
    }
  }
  return out
}

// ── Queue ──────────────────────────────────────────────────────────────────

/** A queued phrase older than this is dropped instead of spoken (red alerts are kept twice as long). */
export const VOICE_STALE_MS = 30_000

export interface QueuedPhrase extends VoicePhrase {
  key: string
  queuedAt: number
}

export function toneFor(p: VoicePhrase): VoiceTone {
  if (p.cls === 'advisory') return p.severity === 'red' ? 'caution' : 'info'
  return p.severity === 'red' ? 'urgent' : p.severity === 'yellow' ? 'caution' : 'info'
}

/** Add a phrase; one entry per key (a newer phrase for the same alert replaces the waiting one). */
export function enqueuePhrase(queue: QueuedPhrase[], key: string, phrase: VoicePhrase, nowMs: number): QueuedPhrase[] {
  return [...queue.filter(q => q.key !== key), { ...phrase, key, queuedAt: nowMs }]
}

/**
 * Take the next phrase to speak: alerts before advisories, red before yellow
 * before blue, then oldest first; stale entries are dropped.
 */
export function takeNextPhrase(queue: QueuedPhrase[], nowMs: number): { next: QueuedPhrase | null; rest: QueuedPhrase[] } {
  const live = queue.filter(q => nowMs - q.queuedAt <= (q.severity === 'red' ? VOICE_STALE_MS * 2 : VOICE_STALE_MS))
  if (live.length === 0) return { next: null, rest: [] }
  const order = (q: QueuedPhrase) => (q.cls === 'alert' ? 0 : 10) + RANK[q.severity]
  const sorted = [...live].sort((a, b) => order(a) - order(b) || a.queuedAt - b.queuedAt)
  return { next: sorted[0], rest: sorted.slice(1) }
}
