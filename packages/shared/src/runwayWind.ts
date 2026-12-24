/**
 * runwayWind — decomposes a surface wind (METAR) into per-runway-end
 * headwind/tailwind and crosswind components, so AerodromePopup can
 * highlight which runway end is currently favoured and colour-code the
 * crosswind severity per end.
 *
 * Deliberately separate from windRelative.ts: that module is track-relative
 * (aircraft heading in flight), this one is runway-heading-relative (static
 * ground reference, no aircraft state). They share the crosswind severity
 * classifier/thresholds (imported, not duplicated) so the colour a pilot
 * sees on the ground and in the air means the same thing.
 *
 * Convention:
 *   headwindKt > 0 → headwind at that end (favourable for takeoff/landing)
 *   headwindKt < 0 → tailwind at that end
 *   crosswindKt     → magnitude only (≥ 0); `crossFrom` says which side it comes from
 *   gust*Kt         → the same components at the gust speed (null without a gust)
 *
 * Wind direction (METAR, Open-Meteo) is TRUE, so the components use the
 * runway's TRUE bearing when known (windBearing).
 */

import { classifyCrosswindSeverity, type CrosswindSeverity } from './windRelative'
import type { ParsedWind } from './fetchWx'
import { bearingDeg, distanceNm } from './routeCalc'

export interface RunwayThresholdInput {
  designator: string
  /** Absent on an end without a surveyed threshold (designator only): such an end has no wind components. */
  mag_brg?: number | null
  /** True bearing, degrees -- used as a fallback when `mag_brg` is the data
   *  pipeline's "not yet computed" placeholder (see effectiveMagBrg below). */
  true_brg?: number | null
  /** Threshold position, when surveyed: with the other end's it gives the direction exactly. */
  lat?: number | null
  lon?: number | null
}

/**
 * `mag_brg` is `0` (not `null`) for a still-substantial fraction of
 * thresholds in the underlying aerodrome dataset -- a "not yet computed"
 * placeholder from the data pipeline, not a real magnetic bearing (confirmed
 * against the source data: `true_brg` is always populated and a genuine `0`
 * true bearing essentially never coincides with a `0` mag_brg placeholder in
 * practice, since Sweden's magnetic declination is a few degrees, never
 * exactly zero). Treating that `0` as real would badly corrupt every
 * downstream consumer -- headwind/crosswind direction, which runway end is
 * "favoured", and any compass/heading display -- so every read of a
 * threshold's bearing must go through this, never `t.mag_brg` directly.
 */
export function effectiveMagBrg(mag_brg: number | null | undefined, true_brg?: number | null): number | null {
  if (mag_brg != null && mag_brg !== 0) return mag_brg
  return true_brg ?? null
}

export interface RunwayWindEnd {
  designator: string
  magBrgDeg: number | null
  /** Null when wind or this end's bearing is unknown. */
  headwindKt: number | null
  crosswindKt: number | null
  /** Side the crosswind comes from, seen from the aircraft on this end; null without one. */
  crossFrom: 'left' | 'right' | null
  /** Components at the gust speed; null without a reported gust. */
  gustHeadwindKt: number | null
  gustCrosswindKt: number | null
  /** Severity of the larger of the steady and the gust crosswind. */
  crosswindSeverity: CrosswindSeverity | null
  /** True on the end(s) with the highest headwind component for this runway. */
  favored: boolean
}

const angleDiff = (a: number, b: number) => Math.abs((((a - b + 180) % 360) + 360) % 360 - 180)

/** Direction the end's number stands for (18 -> 180), null when the designator has none. */
function numberBearing(designator: string): number | null {
  const m = /^(\d{2})(?!\d)/.exec(designator)
  return m && Number(m[1]) >= 1 && Number(m[1]) <= 36 ? Number(m[1]) * 10 : null
}

function reciprocalDesignator(designator: string): string | null {
  const m = /^(\d{2})([LRC]?)$/.exec(designator)
  if (!m || Number(m[1]) < 1 || Number(m[1]) > 36) return null
  return `${String(((Number(m[1]) + 17) % 36) + 1).padStart(2, '0')}${m[2] === 'L' ? 'R' : m[2] === 'R' ? 'L' : m[2]}`
}

/** Turn a bearing round when it points the other way than the runway number says. */
const withNumber = (brg: number, designator: string): number => {
  const n = numberBearing(designator)
  return n != null && angleDiff(brg, n) > 90 ? (brg + 180) % 360 : brg
}

/** Two thresholds closer than this do not give a direction (NM). */
const MIN_STRIP_NM = 0.08

/**
 * Bearing to compare a TRUE wind direction with. From this threshold to the runway's other one when both are surveyed
 * (`ends`), else the true bearing, else the (non-placeholder) magnetic one; and never against the runway number: the
 * source gives some ends the bearing of the opposite direction, which marked the downwind end as the one to use.
 */
export function windBearing(t: RunwayThresholdInput, ends: readonly RunwayThresholdInput[] = []): number | null {
  const otherName = reciprocalDesignator(t.designator)
  const other = otherName ? ends.find((e) => e !== t && e.designator === otherName) : undefined
  if (other && t.lat != null && t.lon != null && other.lat != null && other.lon != null) {
    const a = { lat: t.lat, lng: t.lon }, b = { lat: other.lat, lng: other.lon }
    if (distanceNm(a, b) >= MIN_STRIP_NM) return withNumber(bearingDeg(a, b), t.designator)
  }
  const published = t.true_brg ?? effectiveMagBrg(t.mag_brg, null)
  return published == null ? null : withNumber(published, t.designator)
}

/** Rounded to whole knots, with -0 normalised to 0 (a pure crosswind must not read as "0 kt tail"). */
const roundKt = (v: number): number => Math.round(v) + 0

/**
 * Computes per-end wind components for one runway's thresholds (normally 2,
 * e.g. "09" and "27"). Returns nulled-out entries (no favoured end) when
 * wind is calm/variable/unknown, so callers can render the runway plainly
 * rather than special-casing "no wind" themselves.
 */
export function computeRunwayWind(
  thresholds: RunwayThresholdInput[],
  wind: ParsedWind | null,
): RunwayWindEnd[] {
  if (!wind || wind.calm || wind.dirDeg == null) {
    return thresholds.map((t) => ({
      designator: t.designator,
      magBrgDeg: effectiveMagBrg(t.mag_brg, t.true_brg),
      headwindKt: null,
      crosswindKt: null,
      crossFrom: null,
      gustHeadwindKt: null,
      gustCrosswindKt: null,
      crosswindSeverity: null,
      favored: false,
    }))
  }

  const ends: RunwayWindEnd[] = thresholds.map((t) => {
    const mag = effectiveMagBrg(t.mag_brg, t.true_brg)
    const magBrg = mag == null ? null : withNumber(mag, t.designator)
    const brg = windBearing(t, thresholds)
    if (brg == null) {
      return {
        designator: t.designator,
        magBrgDeg: magBrg,
        headwindKt: null,
        crosswindKt: null,
        crossFrom: null,
        gustHeadwindKt: null,
        gustCrosswindKt: null,
        crosswindSeverity: null,
        favored: false,
      }
    }
    const diffRad = (wind.dirDeg! - brg) * Math.PI / 180
    const cos = Math.cos(diffRad)
    const sin = Math.sin(diffRad)
    const headwindKt = roundKt(wind.speedKt * cos)
    const crosswindKt = Math.round(Math.abs(wind.speedKt * sin))
    const gust = wind.gustKt != null && wind.gustKt > wind.speedKt ? wind.gustKt : null
    const gustHeadwindKt = gust != null ? roundKt(gust * cos) : null
    const gustCrosswindKt = gust != null ? Math.round(Math.abs(gust * sin)) : null
    return {
      designator: t.designator,
      magBrgDeg: magBrg,
      headwindKt,
      crosswindKt,
      // Wind direction clockwise of the runway heading = from the right.
      crossFrom: crosswindKt === 0 ? null : sin > 0 ? 'right' : 'left',
      gustHeadwindKt,
      gustCrosswindKt,
      crosswindSeverity: classifyCrosswindSeverity(Math.max(crosswindKt, gustCrosswindKt ?? 0)),
      favored: false,
    }
  })

  const withWind = ends.filter((e) => e.headwindKt != null)
  if (withWind.length > 0) {
    const bestHw = Math.max(...withWind.map((e) => e.headwindKt!))
    // The best end known has a tailwind: the other direction (an end without a surveyed threshold, or one the source
    // does not list at all) is the better one, so nothing is marked favoured.
    if (bestHw < 0) return ends
    for (const e of ends) {
      if (e.headwindKt === bestHw) e.favored = true
    }
  }
  return ends
}

/**
 * Crosswind against the aircraft's maximum demonstrated crosswind: 'over' at
 * or above it, 'near' from 80 % of it, else 'ok'. Null without a limit (the
 * UI then colours by crosswindSeverity). Uses the gust crosswind when there is one.
 */
export type CrosswindLimitStatus = 'ok' | 'near' | 'over'
export function crosswindLimitStatus(end: RunwayWindEnd, limitKt: number | null | undefined): CrosswindLimitStatus | null {
  if (!limitKt || limitKt <= 0 || end.crosswindKt == null) return null
  const xw = Math.max(end.crosswindKt, end.gustCrosswindKt ?? 0)
  if (xw >= limitKt) return 'over'
  if (xw >= 0.8 * limitKt) return 'near'
  return 'ok'
}

/** How alarming an end's crosswind is: against the aircraft's limit when set, else by the general severity. Each platform maps it to its colour. */
export type CrosswindTone = 'ok' | 'warn' | 'danger'
export function crosswindTone(end: RunwayWindEnd, status: CrosswindLimitStatus | null): CrosswindTone {
  if (status === 'over') return 'danger'
  if (status === 'near') return 'warn'
  if (status === 'ok') return 'ok'
  if (end.crosswindSeverity === 'strong') return 'danger'
  if (end.crosswindSeverity === 'moderate') return 'warn'
  return 'ok'
}

/** Wording of a limit status, e.g. "near aircraft limit 15 kt". */
export function crosswindLimitText(status: CrosswindLimitStatus, limitKt: number): string {
  const word: Record<CrosswindLimitStatus, string> = { ok: 'within', near: 'near', over: 'over' }
  return `${word[status]} aircraft limit ${limitKt} kt`
}

/**
 * One-line summary of an end's components for compact lists, e.g.
 * "8 kt head · 9 kt cross from right · gusts 13 / 15". Null without wind.
 */
export function fmtRunwayWindShort(e: RunwayWindEnd): string | null {
  if (e.headwindKt == null || e.crosswindKt == null) return null
  const along = e.headwindKt >= 0 ? `${e.headwindKt} kt head` : `${-e.headwindKt} kt tail`
  const cross = e.crosswindKt > 0 ? `${e.crosswindKt} kt cross from ${e.crossFrom}` : 'no cross'
  const gust = e.gustCrosswindKt != null && e.gustHeadwindKt != null
    ? ` · gusts ${e.gustHeadwindKt >= 0 ? e.gustHeadwindKt : `${-e.gustHeadwindKt} tail`} / ${e.gustCrosswindKt}`
    : ''
  return `${along} · ${cross}${gust}`
}

/** The ends of one runway in display order: the favoured (most headwind) end first. */
export function runwayEndsFavoredFirst(ends: RunwayWindEnd[]): RunwayWindEnd[] {
  return [...ends].sort((a, b) => Number(b.favored) - Number(a.favored))
}

// ── Map-level highlight (favored runway end pops on the map itself) ────────
// Shared between web (map-style.ts's 'runway-threshold-label' layer, applied
// imperatively via map.setPaintProperty) and native (AviationMap.tsx's same
// layer, applied declaratively via its paint prop) so both platforms agree
// on exactly what "favored" looks like -- one definition, not two drifting
// copies. Returns plain arrays/values (not maplibre-gl's ExpressionSpecification
// type, same convention as terrainColor.ts's buildTerrainColorExpr) so this
// file has no web-only import; each caller casts to whatever expression type
// its own MapLibre binding expects.

// Big enough to read at a glance on a knee-mounted phone/tablet: 10 px at z12 up to 22 px at z17+.
const RWY_SIZE_Z12 = 10
const RWY_SIZE_Z16 = 18
const RWY_SIZE_Z18 = 24
// The wind-favoured / chosen end is drawn this much bigger (relative, so it stands out at every zoom).
const RWY_BOOST = 1.25
const boosted = (size: number): number => Math.round(size * RWY_BOOST * 2) / 2
export const RUNWAY_LABEL_DEFAULT_SIZE: unknown[] =
  ['interpolate', ['linear'], ['zoom'], 12, RWY_SIZE_Z12, 16, RWY_SIZE_Z16, 18, RWY_SIZE_Z18]
export const RUNWAY_LABEL_DEFAULT_OPACITY: unknown[] =
  ['interpolate', ['linear'], ['zoom'], 12, 0, 13, 1]
export const RUNWAY_LABEL_DEFAULT_COLOR = '#ffffff'
export const RUNWAY_LABEL_DEFAULT_HALO = '#333840'
// Matches AerodromePopup's favored-end pill fill (see AerodromePopup.module.css
// .rwyDesigFavored / native AerodromePopup.tsx's runwayStyles.desigPill) --
// same visual language, map end and popup end, both platforms.
export const RUNWAY_FAVORED_COLOR = '#22c55e'
export const RUNWAY_FAVORED_HALO = '#0d3d1f'

// The runway end the pilot chose to see circuits for (card button or a tap on the number): sky blue like the circuit lines,
// bigger, so it never reads as the green wind-favoured end.
export const RUNWAY_CHOSEN_COLOR = '#38bdf8'
export const RUNWAY_CHOSEN_HALO = '#0c2d48'

export interface RunwayWindHighlightEnd {
  designator: string
  favored: boolean
}

export interface RunwayWindHighlightExpressions {
  color: unknown[] | string
  haloColor: unknown[] | string
  size: unknown[]
  opacity: unknown[]
}

/**
 * Builds paint-property expressions for the 'runway-threshold-label' layer
 * that make the wind-favored runway end pop on the map itself (not just in
 * AerodromePopup's detail panel) -- bigger, green text with a dark-green
 * halo; the OTHER end of that same runway is dimmed so the favored one
 * draws the eye. All other airports/runways on the map are unaffected.
 *
 * Pass an empty `ends` array (or `icao=''`) to get back the plain defaults --
 * used to clear a highlight when the aerodrome popup closes.
 */
export function buildRunwayWindHighlight(
  icao: string,
  ends: RunwayWindHighlightEnd[],
  chosen: { aerodrome: string; runway: string } | null = null,
): RunwayWindHighlightExpressions {
  return windHighlight(icao, ends, chosen ? `${chosen.aerodrome}/${chosen.runway}` : null)
}

function windHighlight(
  icao: string,
  ends: RunwayWindHighlightEnd[],
  chosenKey: string | null,
): RunwayWindHighlightExpressions {
  // Unique keys: a `match` with a repeated label is rejected by MapLibre as a whole, so the highlight was lost at
  // aerodromes with two runways of the same designator (an asphalt and a grass 12/30). The label is one per
  // threshold designator, so an end that is favoured on one of those runways counts as favoured.
  const favoredKeys = [...new Set(ends.filter((e) => e.favored).map((e) => `${icao}/${e.designator}`))]
  const otherKeys   = [...new Set(ends.filter((e) => !e.favored).map((e) => `${icao}/${e.designator}`))]
    .filter((k) => !favoredKeys.includes(k))
  const key: unknown[] = ['concat', ['get', 'icao'], '/', ['get', 'id']]

  // The chosen end (circuit focus) wins over the favoured look: blue, same size boost, other ends of its runway untouched.
  const isChosen: unknown[] = ['==', key, chosenKey ?? '']
  const pick = (chosenVal: unknown, rest: unknown): unknown => chosenKey ? ['case', isChosen, chosenVal, rest] : rest

  if (favoredKeys.length === 0) {
    return {
      color: pick(RUNWAY_CHOSEN_COLOR, RUNWAY_LABEL_DEFAULT_COLOR) as string,
      haloColor: pick(RUNWAY_CHOSEN_HALO, RUNWAY_LABEL_DEFAULT_HALO) as string,
      size: chosenKey ? ['interpolate', ['linear'], ['zoom'], 12, pick(boosted(RWY_SIZE_Z12), RWY_SIZE_Z12), 16, pick(boosted(RWY_SIZE_Z16), RWY_SIZE_Z16), 18, pick(boosted(RWY_SIZE_Z18), RWY_SIZE_Z18)] : RUNWAY_LABEL_DEFAULT_SIZE,
      opacity: RUNWAY_LABEL_DEFAULT_OPACITY,
    }
  }

  // `size`/`opacity` must each stay a single TOP-LEVEL ['interpolate', ...,
  // ['zoom'], ...] expression -- the style spec only allows a zoom
  // expression to be the outermost expression for a property (or an
  // interpolate's own stop inputs), never nested as an argument to another
  // operator like `+`/`*`. An earlier version built
  // ['+', RUNWAY_LABEL_DEFAULT_SIZE, 3] (RUNWAY_LABEL_DEFAULT_SIZE already
  // being an ['interpolate', ['zoom'], ...] array) and
  // ['*', RUNWAY_LABEL_DEFAULT_OPACITY, matchExpr] the same way -- both
  // nest a zoom expression inside another operator, which MapLibre Native's
  // stricter validator (unlike the JS/web renderer, which silently
  // tolerated it) rejects at runtime with "zoom expression may only be
  // used as input to a top-level step/interpolate expression" /
  // "Only one zoom-based step/interpolate subexpression may be used".
  // Fix: keep ['interpolate', ['zoom'], ...] as the sole outermost
  // expression and put the favored/other branching in each stop's OUTPUT
  // value instead (a plain ['match', ...] there is fine -- it doesn't
  // itself reference zoom).
  const otherFactor: unknown = otherKeys.length > 0 ? ['match', key, otherKeys, 0.4, 1] : 1

  return {
    color:     pick(RUNWAY_CHOSEN_COLOR, ['match', key, favoredKeys, RUNWAY_FAVORED_COLOR, RUNWAY_LABEL_DEFAULT_COLOR]) as unknown[],
    haloColor: pick(RUNWAY_CHOSEN_HALO,  ['match', key, favoredKeys, RUNWAY_FAVORED_HALO,  RUNWAY_LABEL_DEFAULT_HALO]) as unknown[],
    size: ['interpolate', ['linear'], ['zoom'],
      12, pick(boosted(RWY_SIZE_Z12), ['match', key, favoredKeys, boosted(RWY_SIZE_Z12), RWY_SIZE_Z12]),
      16, pick(boosted(RWY_SIZE_Z16), ['match', key, favoredKeys, boosted(RWY_SIZE_Z16), RWY_SIZE_Z16]),
      18, pick(boosted(RWY_SIZE_Z18), ['match', key, favoredKeys, boosted(RWY_SIZE_Z18), RWY_SIZE_Z18]),
    ],
    opacity: ['interpolate', ['linear'], ['zoom'],
      12, ['*', 0, otherFactor],
      13, ['*', 1, pick(1, otherFactor)],
    ],
  }
}
