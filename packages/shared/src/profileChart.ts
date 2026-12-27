/**
 * profileChart — scales, ticks and path helpers for the Virtual Radar /
 * Vertical Profile (web VirtualRadar.tsx, native VerticalProfile.tsx).
 *
 * Both apps draw the chart as plain SVG on top of this module: it owns the
 * geometry (plot rectangle, NM/ft -> px mapping, axis ticks, polyline paths)
 * so the two renderers only differ in their SVG element types and gesture
 * handling. Everything here is pure and platform-free.
 */

export interface ChartMargin { top: number; right: number; bottom: number; left: number }

export interface ProfileChartLayout {
  /** Full drawn width in px (plot + margins); wider than the viewport when scrollable. */
  contentW: number
  plotW: number
  plotH: number
  plotLeft: number
  plotRight: number
  plotTop: number
  plotBottom: number
  /** True when the content is wider than the viewport. */
  scrollable: boolean
  totalNm: number
  yMax: number
  /** Altitude at the plot bottom (0 unless the ground is high). */
  yMin: number
  /** Plot width at zoom 1, and the zoom really applied: `zoom` may ask for more than the limits allow. */
  basePlotW: number
  zoom: number
  /** NM along the route -> px from the content's left edge. */
  xOf: (distNm: number) => number
  /** Feet AMSL -> px from the top. */
  yOf: (altFt: number) => number
  /** px from the content's left edge -> NM along the route, clamped to [0, totalNm]. */
  nmAtX: (px: number) => number
}

/** Most px per NM the zoom may reach (about 1 NM per 3 cm on a phone). */
export const MAX_PROFILE_PX_PER_NM = 120

/** Zoom factor limits: 1 (fit / minimum legible) up to MAX_PROFILE_PX_PER_NM, and not wider than `maxPlotW`. */
export function clampProfileZoom(zoom: number, basePlotW: number, totalNm: number, maxPlotW = Infinity): number {
  const max = basePlotW > 0 && totalNm > 0 ? Math.max(1, Math.min(MAX_PROFILE_PX_PER_NM * totalNm, maxPlotW) / basePlotW) : 1
  if (!Number.isFinite(zoom)) return 1
  return Math.max(1, Math.min(max, zoom))
}

/**
 * New horizontal scroll offset after the plot width changed from `oldPlotW` to
 * `newPlotW`, keeping the route position under viewport x `anchorPx` still
 * (pinch centre, cursor, or the viewport middle for the zoom buttons).
 */
export function scrollAfterZoom(o: {
  scrollLeft: number; anchorPx: number; plotLeft: number
  oldPlotW: number; newPlotW: number; viewportW: number; newContentW: number
}): number {
  const { scrollLeft, anchorPx, plotLeft, oldPlotW, newPlotW, viewportW, newContentW } = o
  const frac = oldPlotW > 0 ? (scrollLeft + anchorPx - plotLeft) / oldPlotW : 0
  const next = plotLeft + frac * newPlotW - anchorPx
  const maxScroll = Math.max(0, newContentW - viewportW)
  return Math.max(0, Math.min(maxScroll, next))
}

/** Largest chart bitmap: well under the 100 MB Android refuses, because several of these layers are in memory at once. */
export const MAX_CHART_BITMAP_BYTES = 64_000_000
/**
 * Widest plot (dp) that a chart drawn as ONE bitmap may have. react-native-svg does that on Android, the part scrolled out of view
 * included, and Android throws on a bitmap over 100 MB ("trying to draw too large bitmap"): a route of some hundred NM, or a shorter
 * one zoomed in, crashed the app, and at every start after it, because the route is stored.
 */
export function maxBitmapPlotW(chartH: number, pixelRatio: number, marginW: number): number {
  const px = MAX_CHART_BITMAP_BYTES / 4 / Math.max(1, chartH * pixelRatio)
  return Math.max(0, Math.floor(px / Math.max(1, pixelRatio)) - marginW)
}

/**
 * Plot geometry for a route of `totalNm` drawn into a viewport `viewportW` px
 * wide. The plot never gets narrower than `minPxPerNm` per NM: a long route
 * grows the content past the viewport (and the caller scrolls it) instead of
 * being squeezed until short legs and their labels become unreadable.
 */
export function profileChartLayout(o: {
  viewportW: number
  height: number
  margin: ChartMargin
  totalNm: number
  yMax: number
  /** Altitude at the bottom of the plot (default 0). Raised for high ground so the route is not squashed. */
  yMin?: number
  minPxPerNm: number
  /** User zoom on the distance axis, 1 = the base width (default). */
  zoom?: number
  /** The plot is never wider than this, whatever the route and the zoom (maxBitmapPlotW); the panel's own width always fits. */
  maxPlotW?: number
}): ProfileChartLayout {
  const { viewportW, height, margin: m, totalNm, yMax, minPxPerNm } = o
  const yMin = Math.max(0, Math.min(o.yMin ?? 0, yMax - 1))
  const availablePlotW = Math.max(0, viewportW - m.left - m.right)
  const maxPlotW = Math.max(availablePlotW, o.maxPlotW ?? Infinity)
  const basePlotW = Math.max(availablePlotW, Math.min(totalNm * minPxPerNm, maxPlotW))
  const zoom = clampProfileZoom(o.zoom ?? 1, basePlotW, totalNm, maxPlotW)
  const plotW = basePlotW * zoom
  const plotH = Math.max(0, height - m.top - m.bottom)
  const contentW = plotW + m.left + m.right
  const plotLeft = m.left
  const plotTop = m.top
  const plotBottom = m.top + plotH
  return {
    contentW, plotW, plotH, plotLeft, plotTop, plotBottom,
    plotRight: plotLeft + plotW,
    scrollable: contentW > viewportW + 0.5,
    totalNm, yMax, yMin, basePlotW, zoom,
    xOf: (distNm) => plotLeft + (totalNm > 0 ? (distNm / totalNm) * plotW : 0),
    yOf: (altFt) => plotBottom - (yMax > 0 ? ((altFt - yMin) / (yMax - yMin)) * plotH : 0),
    nmAtX: (px) => (plotW > 0 ? Math.max(0, Math.min(totalNm, ((px - plotLeft) / plotW) * totalNm)) : 0),
  }
}

/**
 * Altitude scale top: the highest planned altitude plus headroom (25 % and at
 * least 1000 ft, so a low route is not squashed against the top and a high one
 * does not leave most of the chart empty), always clear of the terrain and at
 * least 3000 ft, rounded up to the next 1000 ft.
 * Airspace ceilings deliberately don't count (one FL660 CTA must not flatten
 * the whole chart; bands are clamped to the top instead).
 */
export function profileYMax(maxPlannedAltFt: number, terrainPts: readonly { elevFt: number }[]): number {
  const planned = Math.max(maxPlannedAltFt, 1000)
  const maxTerrain = terrainPts.reduce((m, p) => Math.max(m, p.elevFt), 0)
  const raw = Math.max(planned * 1.25, planned + 1000, maxTerrain * 1.2, 3000)
  return Math.ceil(raw / 1000) * 1000
}

/** 1-2-5-10 step for roughly `targetTicks` intervals over `range`. */
export function niceStep(range: number, targetTicks: number): number {
  if (!(range > 0) || !(targetTicks > 0)) return 1
  const raw = range / targetTicks
  const mag = Math.pow(10, Math.floor(Math.log10(raw)))
  const norm = raw / mag
  const step = norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10
  return step * mag
}

/**
 * Altitude axis ticks from 0 to `yMax`. Levels are assigned in round
 * increments, so ticks land on FL020/FL025/FL050-style values, never below a
 * 500 ft step (anything finer means nothing on a VFR profile).
 */
export function altitudeTicks(yMax: number, targetTicks = 5): number[] {
  const step = yMax > 0 ? Math.max(500, niceStep(yMax, targetTicks)) : 500
  const ticks: number[] = []
  for (let v = 0; v <= yMax + 1e-6; v += step) ticks.push(Math.round(v))
  return ticks
}

/**
 * Altitude tick label, always in feet. The profile's scale is QNH altitude
 * (terrain, MSA and the planned line are all ft AMSL), so a flight level --
 * pressure altitude on 1013.25 hPa, used above the transition altitude --
 * would be the wrong reference at any height. The 0 tick carries the unit.
 * Airspace limits keep their own published reference (ft / FL / AGL)
 * elsewhere; this is only the scale.
 */
export function formatAltitudeTick(ft: number): string {
  const v = Math.round(ft)
  return v === 0 ? '0 ft' : `${v}`
}

/** An altitude readout in feet, e.g. "3500 ft" (see formatAltitudeTick). */
export function formatAltitudeFt(ft: number): string {
  return `${Math.round(ft)} ft`
}

/**
 * Distance axis ticks in display units (NM or km), from 0 to `domainMax`, on
 * a 1-2-5 step. Ticks in the last `edgeReserveFrac` of the axis are dropped:
 * that strip holds the unit label ("NM"/"km"), and a tick number there would
 * be painted through it.
 */
export function distanceTicks(domainMax: number, targetTicks = 7, edgeReserveFrac = 0.08): number[] {
  if (!(domainMax > 0)) return [0]
  const step = Math.max(1, niceStep(domainMax, targetTicks))
  const limit = domainMax * (1 - edgeReserveFrac)
  const ticks: number[] = []
  for (let v = 0; v <= limit + 1e-9; v += step) ticks.push(Math.round(v * 1000) / 1000)
  return ticks
}

/** `M x,y L x,y ...` through the points, or '' for fewer than two. */
export function polylinePath(
  points: readonly { distNm: number; altFt: number }[],
  xOf: (nm: number) => number,
  yOf: (ft: number) => number,
): string {
  if (points.length < 2) return ''
  return 'M' + points.map((p) => `${xOf(p.distNm).toFixed(1)},${yOf(p.altFt).toFixed(1)}`).join(' L')
}

/** Closed area under a ground profile, down to 0 ft, across [0, totalNm]. */
export function groundAreaPath(
  terrainPts: readonly { distNm: number; elevFt: number }[],
  xOf: (nm: number) => number,
  yOf: (ft: number) => number,
  totalNm: number,
  dx = 0,
  dy = 0,
): string {
  if (terrainPts.length === 0) return ''
  const base = yOf(0).toFixed(1)
  const pts = terrainPts.map((p) => `${(xOf(p.distNm) + dx).toFixed(1)},${(yOf(p.elevFt) + dy).toFixed(1)}`)
  return `M${xOf(0).toFixed(1)},${base} L${pts.join(' L')} L${xOf(totalNm).toFixed(1)},${base} Z`
}

/** Below-MSA warnings are suppressed this close to departure and destination:
 *  climbing out through MSA and descending through it on approach is normal. */
export const BELOW_MSA_ENDPOINT_SUPPRESS_NM = 5

/**
 * Stretches of the planned line that sit below MSA, as runs of points.
 * Each run includes its safe neighbours on both sides so the red overlay
 * starts and ends exactly on the planned line instead of leaving a gap.
 */
export function belowMsaRuns(o: {
  distNms: readonly number[]
  plannedAlts: readonly number[]
  getMsa: (distNm: number) => number
  totalNm: number
  suppressNm?: number
  /** Intermediate landings (fuel stops), NM along the route: suppressed like the ends. */
  landingsNm?: readonly number[]
}): { distNm: number; altFt: number }[][] {
  const { distNms, plannedAlts, getMsa, totalNm } = o
  const suppress = o.suppressNm ?? BELOW_MSA_ENDPOINT_SUPPRESS_NM
  const landings = o.landingsNm ?? []
  const below = distNms.map((d, i) => {
    const msa = getMsa(d)
    const nearEndpoint = d < suppress || totalNm - d < suppress || landings.some(l => Math.abs(d - l) < suppress)
    return msa > 0 && plannedAlts[i]! < msa && !nearEndpoint
  })
  const runs: { distNm: number; altFt: number }[][] = []
  let cur: { distNm: number; altFt: number }[] = []
  for (let i = 0; i < distNms.length; i++) {
    const include = below[i] || (i > 0 && below[i - 1]) || (i < below.length - 1 && below[i + 1])
    if (include) {
      cur.push({ distNm: distNms[i]!, altFt: plannedAlts[i]! })
    } else if (cur.length > 0) {
      runs.push(cur)
      cur = []
    }
  }
  if (cur.length > 0) runs.push(cur)
  return runs.filter((r) => r.length >= 2)
}

/** Index of the sample nearest to `distNm` in an ascending list (binary search). */
export function nearestSampleIndex(distNms: readonly number[], distNm: number): number {
  if (distNms.length === 0) return -1
  let lo = 0, hi = distNms.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (distNms[mid]! < distNm) lo = mid
    else hi = mid
  }
  return Math.abs(distNms[lo]! - distNm) <= Math.abs(distNms[hi]! - distNm) ? lo : hi
}

// ── Obstacle / landmark symbols ────────────────────────────────────────────

/** Room (px) between two symbols. */
export const GROUND_SYMBOL_GAP_PX = 2
/** A landmark that only gives way to a `reserved` symbol joins a group at most this far away (px), else it is drawn after all. */
const JOIN_MAX_PX = 40

/**
 * Which of the profile's ground symbols (obstacles and landmarks together, by their real drawn width) are drawn: as many as fit
 * without touching. Seen from the side only the highest top at a spot matters, so obstacles that set the MSA (`setsMsa`) go first,
 * then the highest priority; ties go left to right. A symbol that would touch a drawn one is left out, but only beside one whose tip
 * (`tipFt`) is at least as high, whatever its kind: the chart must never show a spot lower than it is, so a higher one that only
 * touches lower ones (a mast beside the lower obstacle that sets the MSA) is drawn too, over them. Landmarks (`yields`) also keep
 * clear of `reserved` (the aerodrome / navaid / reporting point symbols, which are always drawn); an obstacle does not: it must not
 * vanish behind an aerodrome. Returns the drawn symbols, each with the ids of all it stands for, itself first (a tap on the symbol
 * lists them, profileGroupList.ts). No numbers on the chart: with several kinds at one spot they covered each other.
 */
export function groupGroundSymbols(
  symbols: readonly { id: string; x: number; halfW: number; tipFt: number; priority: number; setsMsa?: boolean; yields?: boolean }[],
  reserved: readonly { x: number; halfW: number }[] = [],
  gapPx = GROUND_SYMBOL_GAP_PX,
): Map<string, string[]> {
  type Extent = { x: number; halfW: number }
  type Item = (typeof symbols)[number]
  const placed: { item: Item; members: string[] }[] = []
  const waiting: Item[] = []
  const place = (s: Item) => { placed.push({ item: s, members: [s.id] }) }
  /** The nearest drawn symbol that may stand for `s`. */
  const hostOf = (s: Item, reach: (o: Item) => boolean) => placed
    .filter((o) => o.item.tipFt >= s.tipFt && reach(o.item))
    .reduce<(typeof placed)[number] | undefined>((best, o) => (!best || Math.abs(o.item.x - s.x) < Math.abs(best.item.x - s.x) ? o : best), undefined)
  const order = [...symbols].sort((a, b) => Number(!!b.setsMsa) - Number(!!a.setsMsa) || b.priority - a.priority || a.x - b.x)
  for (const s of order) {
    const touches = (o: Extent) => Math.abs(o.x - s.x) < o.halfW + s.halfW + gapPx
    const host = hostOf(s, touches)
    if (host) host.members.push(s.id)
    else if (s.yields && reserved.some((o) => Math.abs(o.x - s.x) < o.halfW + s.halfW)) waiting.push(s)
    else place(s)
  }
  for (const s of waiting) {
    const host = hostOf(s, (o) => Math.abs(o.x - s.x) <= JOIN_MAX_PX)
    if (host) host.members.push(s.id)
    else place(s)
  }
  return new Map(placed.map((p) => [p.item.id, p.members]))
}

/** Puts a labelled obstacle before every unlabelled one: more than any tip altitude (ft). */
const LABELLED_RANK_FT = 1_000_000
/** Priority among the obstacles that set the MSA (groupGroundSymbols `setsMsa`): the one carrying the label first, then the highest tip. */
export const limitingRank = (tipFt: number, labelled: boolean): number => tipFt + (labelled ? LABELLED_RANK_FT : 0)

/** Obstacles near the route line are drawn at full strength, those out to the
 *  display limit fade towards 65 % so the ones that matter stand out (but stay readable). */
export const OBSTACLE_FULL_STRENGTH_NM = 1
/**
 * How far off the route line an obstacle is drawn on the chart. The MSA looks
 * at the whole abeam corridor (5 NM by default), but a pilot flying the route
 * sees, and can meet, only what is near it: a wind farm 4 NM to the side filled
 * the chart with turbines nobody could see from the cockpit. Beyond this
 * distance an obstacle is drawn only when it sets the MSA (see isLimitingObstacle).
 */
export const OBSTACLE_DISPLAY_NM = 2
export function obstacleDisplayNm(abeamNm: number): number {
  return Math.min(abeamNm, OBSTACLE_DISPLAY_NM)
}
/** Tie-breaks of profileSymbolPriority, in ft. Each outweighs all the ones after it, and together they stay below 1 ft: a higher tip always wins. */
const TIE_OBSTACLE = 0.5, TIE_ESTIMATED = 0.25, TIE_LATERAL_MAX = 0.2, TIE_PER_NM = 0.02

/**
 * Rank of an obstacle or landmark symbol when a crowd is grouped (groupGroundSymbols): the highest tip stands for the
 * group, whichever dataset and however far off the line, because the others are only a number on it and the chart must
 * never show a crowd lower than it is. At the same tip altitude (whole feet) the obstacle goes first, then a measured
 * height before an estimate, then the nearer one. Obstacles setting the MSA go before all of these (`setsMsa`).
 */
export function profileSymbolPriority(tipFt: number, lateralNm: number, isObstacle: boolean, estimated = false): number {
  return Math.round(tipFt) + (isObstacle ? TIE_OBSTACLE : 0) - (estimated ? TIE_ESTIMATED : 0) - Math.min(TIE_LATERAL_MAX, Math.max(0, lateralNm) * TIE_PER_NM)
}

/** Whether to draw an obstacle: it is near the route, or it is what sets the MSA. */
export function obstacleShownOnChart(lateralNm: number, limiting: boolean, abeamNm: number): boolean {
  return limiting || lateralNm <= obstacleDisplayNm(abeamNm)
}
export function obstacleOpacity(lateralNm: number, abeamNm: number): number {
  const limit = obstacleDisplayNm(abeamNm)
  if (lateralNm <= OBSTACLE_FULL_STRENGTH_NM || limit <= OBSTACLE_FULL_STRENGTH_NM) return 1
  const f = Math.min(1, (lateralNm - OBSTACLE_FULL_STRENGTH_NM) / (limit - OBSTACLE_FULL_STRENGTH_NM))
  return 1 - 0.35 * f
}

/** True when this obstacle is what sets the MSA at its position: tip plus the
 *  obstacle clearance, rounded up to 100 ft, reaches the MSA there. */
export function isLimitingObstacle(tipFt: number, obstacleClearanceFt: number, msaFt: number): boolean {
  if (msaFt <= 0 || tipFt <= 0) return false
  return Math.ceil((tipFt + obstacleClearanceFt) / 100) * 100 >= msaFt
}

/**
 * Altitude window for a live chart that follows the aircraft (no planned route).
 * At least 3500 ft tall; grows to the aircraft's altitude (capped at 6000 ft) when
 * high, and to 5 x the vertical speed so the climb or descent fits. Level flight keeps
 * the aircraft near the top with ~1000 ft of sky above; a climb puts it 20 % up from
 * the bottom, a descent 80 %, leaving room in the direction it is going.
 * Both ends are rounded to 500 ft so the scale does not jitter with every GPS fix.
 */
export function liveAltitudeWindow(altFt: number, vsFpm = 0): { yMin: number; yMax: number } {
  const alt = Number.isFinite(altFt) ? Math.max(0, altFt) : 0
  let h = 3500
  if (alt > 3500) h = Math.max(h, Math.min(alt, 6000))
  if (vsFpm > 200) h = Math.max(h, vsFpm * 5)
  else if (vsFpm < -200) h = Math.max(h, Math.min(-vsFpm * 5, alt + 1000))
  const below = vsFpm > 200 ? h * 0.2 : vsFpm < -200 ? h * 0.8 : h - 1000
  const bottom = Math.max(0, alt - below)
  const yMin = Math.floor(bottom / 500) * 500
  const yMax = Math.max(yMin + 2000, Math.ceil((bottom + h) / 500) * 500)
  return { yMin, yMax }
}

/**
 * Bottom of the scale: the lowest ground / planned altitude along the route less
 * 500 ft (rounded to 500), so a route over high ground is not squashed against an
 * axis that starts at sea level. 0 near the coast, and never within 2000 ft of yMax.
 */
export function profileYMin(groundElevsFt: readonly number[], plannedAltsFt: readonly number[], yMax: number): number {
  if (groundElevsFt.length === 0) return 0
  let lo = Math.min(...groundElevsFt)
  if (plannedAltsFt.length > 0) lo = Math.min(lo, ...plannedAltsFt)
  return Math.min(Math.max(0, Math.floor((lo - 500) / 500) * 500), Math.max(0, yMax - 2000))
}

/** Altitude ticks for a scale that may start above 0: the floor itself, then every tick above it. */
export function altitudeTicksFrom(yMax: number, yMin: number): number[] {
  const t = altitudeTicks(yMax)
  return yMin > 0 ? [yMin, ...t.filter((ft) => ft > yMin)] : t
}
