/**
 * Runway distances from the aerodrome data: declared distances per runway
 * end, displaced thresholds, and the distance a decision should use.
 *
 * Data contract (aerodrome feature property `runways[]`, see
 * docs/architecture.md "Aerodrome runways"):
 *   - `runways[].declared_distances` {tora, toda, asda, lda}: strip level,
 *     the SHORTEST over the two ends. Kept for readers that predate per-end
 *     values.
 *   - `runways[].thresholds[]` {designator, lat?, lon?, true_brg?, mag_brg?,
 *     declared_distances?, displaced_m?}: one entry per end. An end without
 *     a surveyed threshold has only `designator` (no position, no bearing).
 *     `declared_distances` are that end's take-off / landing direction,
 *     metres; `displaced_m` is the displaced threshold of that end
 *     (0 or absent = none). `lda_derived: true` = that end's LDA is not
 *     published but calculated (runway length minus displacement).
 *
 * Decisions (runway length checks, fuel-stop and destination filters) use
 * the end's TORA for take-off and LDA for landing when published, else the
 * strip-level value, else the runway length (`runwayAvailable`; the checks use each runway's shortest end).
 */

export interface DeclaredDistances {
  tora?: number
  toda?: number
  asda?: number
  lda?:  number
}

/** One runway end as the aerodrome data carries it. */
export interface RunwayThreshold {
  designator: string
  lat?:       number
  lon?:       number
  true_brg?:  number | null
  mag_brg?:   number | null
  declared_distances?: DeclaredDistances | null
  /** Displaced threshold of this end, metres; 0 / absent = none. */
  displaced_m?: number | null
  /** This end's LDA was calculated (length minus displacement), not published. */
  lda_derived?: boolean | null
}

/** A runway entry of an aerodrome feature (`properties.runways[]`). */
export interface AerodromeRunway {
  designator: string
  length_m?:  number | null
  width_m?:   number | null
  surface?:   string
  thresholds?: RunwayThreshold[]
  /** Strip level: the shortest over both ends. */
  declared_distances?: DeclaredDistances | null
}

export type RunwayOp = 'takeoff' | 'landing'

const KEYS = ['tora', 'toda', 'asda', 'lda'] as const

const positive = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined

/** Declared distances with only positive finite numbers kept; null when none is left. */
export function parseDeclaredDistances(v: unknown): DeclaredDistances | null {
  if (!v || typeof v !== 'object') return null
  const src = v as Record<string, unknown>
  const out: DeclaredDistances = {}
  for (const k of KEYS) {
    const n = positive(src[k])
    if (n != null) out[k] = n
  }
  return Object.keys(out).length > 0 ? out : null
}

/** Displaced threshold of an end, metres (0 = none). */
export function displacedM(t: Pick<RunwayThreshold, 'displaced_m'> | null | undefined): number {
  return positive(t?.displaced_m) ?? 0
}

/** "TORA 600 · TODA 650 · ASDA 600 · LDA 625"; '' when nothing is published. */
export function fmtDeclaredDistances(dd: DeclaredDistances | null | undefined): string {
  const d = parseDeclaredDistances(dd)
  if (!d) return ''
  const parts: string[] = []
  if (d.tora != null) parts.push(`TORA ${d.tora}`)
  if (d.toda != null) parts.push(`TODA ${d.toda}`)
  if (d.asda != null) parts.push(`ASDA ${d.asda}`)
  if (d.lda  != null) parts.push(`LDA ${d.lda}`)
  return parts.join(' · ')
}

const thresholdsOf = (r: Pick<AerodromeRunway, 'thresholds'>): RunwayThreshold[] =>
  Array.isArray(r.thresholds) ? r.thresholds.filter((t): t is RunwayThreshold => !!t && typeof t === 'object') : []

/** True when any end of the runway carries its own declared distances or a displaced threshold. */
export function hasPerEndDistances(r: Pick<AerodromeRunway, 'thresholds'>): boolean {
  return thresholdsOf(r).some(t => parseDeclaredDistances(t.declared_distances) != null || displacedM(t) > 0)
}

export interface DeclaredLine {
  /** Runway end the line is for; null for the strip-level line. */
  designator: string | null
  text: string
}

/**
 * Lines to show under a runway: one per end ("09: TORA 600 · LDA 625 m · THR
 * displaced 75 m") when any end carries its own values, else the strip-level
 * line, else nothing. An end without values of its own says so, rather than
 * leaving a gap that reads like the other end's numbers apply to it.
 */
export function runwayDeclaredLines(r: Pick<AerodromeRunway, 'thresholds' | 'declared_distances'>): DeclaredLine[] {
  if (hasPerEndDistances(r)) {
    return thresholdsOf(r).map(t => {
      const dd = fmtDeclaredDistances(t.declared_distances)
      const parts = [dd ? `${dd} m${t.lda_derived === true && t.declared_distances?.lda != null ? ' (LDA calculated)' : ''}` : '']
      const disp = displacedM(t)
      if (disp > 0) parts.push(`THR displaced ${Math.round(disp)} m`)
      const text = parts.filter(Boolean).join(' · ') || 'no declared distances published'
      return { designator: String(t.designator ?? ''), text: `${String(t.designator ?? '?')}: ${text}` }
    })
  }
  const strip = fmtDeclaredDistances(r.declared_distances)
  return strip ? [{ designator: null, text: `${strip} m` }] : []
}

// ── Distances for decisions ──────────────────────────────────────────────────

/** One end, reduced to the two distances decisions use. */
export interface RunwayEndInfo { designator: string; toraM?: number; ldaM?: number; displacedM?: number }

/** A runway reduced to what decisions use (length, surface, declared distances). */
export interface RunwayInfo {
  designator?: string
  lengthM:     number
  surface:     string
  /** Strip-level TORA / LDA (shortest over both ends). */
  toraM?:      number
  ldaM?:       number
  /** Per-end TORA / LDA, when the data has them. */
  ends?:       RunwayEndInfo[]
}

/** Where an available distance came from: the end's declared distance, the strip-level one, the shortest value another
 *  end publishes (an end without its own, no strip-level value), or the runway length. */
export type DistanceSource = 'end' | 'strip' | 'other-end' | 'length'

export interface RunwayAvailable {
  distanceM: number
  /** End the distance is for (the end runwayAvailable picked); null when it applies to the runway as a whole. */
  end:       string | null
  source:    DistanceSource
  /** 'TORA' / 'LDA' when a declared distance was used, null for the plain length. */
  kind:      'TORA' | 'LDA' | null
}

/** Reduces a raw `runways[]` entry (any shape, from GeoJSON) to RunwayInfo. */
export function runwayInfoFromProps(raw: Record<string, unknown>): RunwayInfo {
  const len = Number(raw['length_m'] ?? 0)
  const strip = parseDeclaredDistances(raw['declared_distances'])
  const ends: RunwayEndInfo[] = []
  for (const t of thresholdsOf(raw as Pick<AerodromeRunway, 'thresholds'>)) {
    const dd = parseDeclaredDistances(t.declared_distances)
    const e: RunwayEndInfo = { designator: String(t.designator ?? '') }
    if (dd?.tora != null) e.toraM = dd.tora
    if (dd?.lda != null) e.ldaM = dd.lda
    const d = displacedM(t)
    if (d > 0) e.displacedM = d
    ends.push(e)          // every end, also one without values of its own: it falls back (runwayAvailable), never drops out
  }
  const info: RunwayInfo = {
    designator: String(raw['designator'] ?? ''),
    lengthM:    Number.isFinite(len) && len > 0 ? len : 0,
    surface:    String(raw['surface'] ?? '').toUpperCase(),
  }
  if (strip?.tora != null) info.toraM = strip.tora
  if (strip?.lda != null) info.ldaM = strip.lda
  if (ends.some((e) => e.toraM != null || e.ldaM != null || e.displacedM != null)) info.ends = ends
  return info
}

/** Which end a decision uses: the shortest (the direction is not known, so every end must do) or the longest. */
export type EndPick = 'shortest' | 'longest'

/**
 * Distance available on a runway for an operation at the end `pick` chooses, by TORA (take-off) / LDA (landing).
 * The runway checks use 'shortest': the wind, and so the direction, is not known when planning, so the shortest end must be
 * sufficient. An end without a value of its own uses the strip-level value, else the shortest value another end publishes,
 * and the runway length only when no end publishes that kind at all; for landing, an end with a displaced threshold and no
 * LDA uses that value minus the displacement (which can be 0 m: a computed distance, unlike "nothing known", see
 * runwayDistanceKnown). Distance 0 also when nothing is known.
 */
export function runwayAvailable(r: RunwayInfo, op: RunwayOp, pick: EndPick): RunwayAvailable {
  const fallback = runwayFallback(r, op)
  let chosen: RunwayAvailable | null = null
  for (const e of r.ends ?? []) {
    const cand = endAvailable(e, op, fallback)
    if (!chosen || (pick === 'shortest' ? cand.distanceM < chosen.distanceM : cand.distanceM > chosen.distanceM)) chosen = cand
  }
  return chosen ?? fallback
}

/** True when the runway has any distance for the operation (a declared distance or a length): then a runwayAvailable of
 *  0 m is a computed shortfall, not missing data. */
export function runwayDistanceKnown(r: RunwayInfo, op: RunwayOp): boolean {
  return runwayFallback(r, op).distanceM > 0
}

const ownM = (e: RunwayEndInfo, op: RunwayOp): number | undefined => (op === 'takeoff' ? e.toraM : e.ldaM)

/** What an end without a value of its own gets: the strip-level value, else the shortest value another end publishes,
 *  else the runway length. Taken from the WHOLE runway (every end), never from one end alone. */
function runwayFallback(r: RunwayInfo, op: RunwayOp): RunwayAvailable {
  const kind = op === 'takeoff' ? 'TORA' : 'LDA'
  const published = (r.ends ?? []).map(e => ownM(e, op)).filter((m): m is number => m != null && m > 0)
  const stripM = op === 'takeoff' ? r.toraM : r.ldaM
  if (stripM != null && stripM > 0) return { distanceM: stripM, end: null, source: 'strip', kind }
  if (published.length > 0) return { distanceM: Math.min(...published), end: null, source: 'other-end', kind }
  return { distanceM: r.lengthM > 0 ? r.lengthM : 0, end: null, source: 'length', kind: null }
}

/** One end's available distance for an operation, with the runway's fallback for a value it does not publish. */
function endAvailable(e: RunwayEndInfo, op: RunwayOp, fallback: RunwayAvailable): RunwayAvailable {
  const m = ownM(e, op)
  if (m != null && m > 0) return { distanceM: m, end: e.designator || null, source: 'end', kind: fallback.kind ?? (op === 'takeoff' ? 'TORA' : 'LDA') }
  if (op === 'landing' && e.displacedM) {
    return { distanceM: Math.max(0, fallback.distanceM - e.displacedM), end: e.designator || null, source: fallback.source, kind: fallback.kind }
  }
  return fallback
}

/** Distance available for both take-off and landing (the smaller of the two): for "shortest runway I accept" filters. */
export function runwayUsableM(r: RunwayInfo): number {
  if (!r.ends?.length) return Math.min(runwayFallback(r, 'takeoff').distanceM, runwayFallback(r, 'landing').distanceM)
  // Per end: take-off and landing in the SAME direction (the best end's TORA paired with the other end's LDA is no
  // runway anyone can use both ways). The fallbacks come from the whole runway, as in runwayAvailable. The best such end:
  // these filters ask whether the runway can be used at all, not whether every direction can.
  const toFall = runwayFallback(r, 'takeoff'), ldgFall = runwayFallback(r, 'landing')
  let best = 0
  for (const e of r.ends) {
    best = Math.max(best, Math.min(endAvailable(e, 'takeoff', toFall).distanceM, endAvailable(e, 'landing', ldgFall).distanceM))
  }
  return best
}
