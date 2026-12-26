import { sortFrequencies, type AirspaceFrequency } from '@open-vfr/shared/radioFrequencies'
import { subjectVsLayer } from '@open-vfr/shared/subjectVsLayer'
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { formatCallsign } from '@open-vfr/shared/callsignFormat'
import { scrollIntoContainer } from '../utils/scrollIntoContainer'
import GroundLine from './GroundLine'
import css from './AirspacePopup.module.css'
import { AIRSPACE_COLORS as AC, DRONE_RULE_TYPE, GLIDING_SECTOR_TYPE, isClasslessControlled, isControlledLayerClass, airspaceBadgeColors, airspaceOutlineColor, controlledStyle } from '@open-vfr/shared/airspaceColors'
import { fmtNotamDate, type NotamItem } from '@open-vfr/shared/fetchNotam'
import { extractDesignators } from '@open-vfr/shared/notamDesignator'
import { notamTitle } from '@open-vfr/shared/notamQCode'
import { notamStatus, fmtUtcClock } from '@open-vfr/shared/notamValidity'
import { notamText } from '@open-vfr/shared/notamIcaoFormat'
import { useNotamPrefs } from '../hooks/useNotamPrefs'
import NotamViewControls from './NotamViewControls'
import NotamBody from './NotamBody'
import { IconX } from '@tabler/icons-react'
import { SYMBOL_PLATE_COLOR } from '@open-vfr/shared/featureColors'
import { loadColoredSvgMarkup } from '../utils/svgIconLoader'
import RouteActionButton, { type RouteActionProps } from './RouteActionButton'
import { obstacleFigureRows, type ObstacleFigures } from '@open-vfr/shared/obstaclePopup'
import { useHoldingRows } from './FeaturePopup'
import { useUnits } from '../db/useSettings'
import { airspaceLimitLabel } from '@open-vfr/shared/units'

// ── Types ─────────────────────────────────────────────────────────────────────

export interface AirspaceFeature {
  class: string      // C | D | E | G | R | TRA | TSA | GLDR | MODEL | PARA (CTR/TMA/CTA: controlled, class unknown)
  type: string       // CTR | TMA | CTA | D | P | R | …  (OFMX codeType)
  name: string
  upper: string      // human-readable ceiling, e.g. "FL095", "UNL", "3000ft MSL"
  lower: string      // human-readable floor,   e.g. "SFC", "1500ft AGL"
  upper_ft: number
  lower_ft: number
  remarks?:     string
  frequencies?: AirspaceFrequency[]
  /** Exterior ring of the polygon [[lng,lat]…] — full, untruncated shape
   *  (resolved via @open-vfr/shared/airspaceGeometryCache), used for the
   *  per-row shape thumbnail. */
  coords?: number[][]
  /** Active regional NOTAM(s) matched to this area by designator code --
   *  see useNotamAirspaceMatch.ts. Undefined/empty = no active NOTAM found
   *  (does NOT mean none exists -- only permanent charted areas can match;
   *  see that hook's own caveat about temporary areas). */
  notams?: NotamItem[]
}

/** An ad-hoc regional NOTAM hit at the click point, plus its actual
 *  rendered shape (extracted straight from the queried map feature's own
 *  geometry -- circle/polygon fill layers both produce Polygon geometry
 *  already matching what's drawn on the map, so this is never a separate
 *  re-derivation). Undefined coords (point-only NOTAMs, no area extent)
 *  falls back to PolygonThumb's plain-square placeholder, same as an
 *  airspace feature with no resolved geometry.
 *
 *  `notams` is a group, not always a single NOTAM: a temporary area with
 *  no charted polygon yet (see useNotamAirspaceMatch.ts's own caveat --
 *  that hook only groups matches against STATIC charted areas) commonly
 *  gets re-published as several NOTAM numbers over its lifetime (e.g. one
 *  per day of a recurring military exercise, or an amendment superseding
 *  the previous number) that all reference the same designator and land
 *  on the exact same ad-hoc circle. groupRegionalNotamHits() below merges
 *  those into one card instead of one per NOTAM number -- see that
 *  function's own comment. */
export interface RegionalNotamHit {
  notams: NotamItem[]
  coords?: number[][]
}

/** Groups ad-hoc regional-NOTAM hits that share a designator code (e.g.
 *  "ESR374", extracted from free text -- same regex as
 *  useNotamAirspaceMatch.ts, shared via notamDesignator.ts) into a single
 *  card. Unlike that hook, this runs on EVERY ad-hoc hit reaching this
 *  popup (not just ones matching a charted polygon) -- these are exactly
 *  the temporary-area NOTAMs that hook's own doc comment says won't have
 *  a charted polygon to match against, which is why they piled up here
 *  one-card-per-NOTAM-number instead of being deduplicated already.
 *  Hits with no extractable designator (free-text administrative notices,
 *  genuinely distinct areas) stay one card each, keyed by nmsId so they
 *  never accidentally merge with each other. First-seen shape (`coords`)
 *  wins for the group's thumbnail -- they're the same real-world area, so
 *  any one of the group's shapes is representative. */
function groupRegionalNotamHits(hits: RegionalNotamHit[]): RegionalNotamHit[] {
  const byKey = new Map<string, RegionalNotamHit>()
  const order: string[] = []
  for (const hit of hits) {
    for (const notam of hit.notams) {
      // Designator match first (temporary restricted/danger areas -- see
      // this function's own doc comment). Falls back to the NOTAM's own
      // lat/lon/radiusNm (rounded -- floating-point round-trip through the
      // API, not real position variance) when no designator is found:
      // confirmed live, several distinct single-airport NOTAMs (e.g.
      // different runway-closure notices, a docking-guidance-system caveat)
      // for the SAME foreign aerodrome -- pulled in via the cross-border
      // geometry-inclusion path, see notam.ts's isNearCoverageArea() -- all
      // share the exact same ARP coordinates+radius but reference no
      // designator at all in free text, and NMS-API's icaoLocation was null
      // for every one of them (an upstream data gap, not something this
      // client can fix) so that can't be the grouping key either. Last
      // resort is nmsId (never merges with anything) for genuinely
      // positionless administrative text-only NOTAMs.
      const designators = extractDesignators(notam.text)
      const geoKey = (notam.lat !== null && notam.lon !== null)
        ? `geo:${notam.lat.toFixed(3)}|${notam.lon.toFixed(3)}|${notam.radiusNm ?? ''}`
        : null
      const key = designators[0] ?? geoKey ?? `nmsId:${notam.nmsId}`
      let group = byKey.get(key)
      if (!group) {
        group = { notams: [], coords: hit.coords }
        byKey.set(key, group)
        order.push(key)
      }
      if (!group.notams.some((n) => n.nmsId === notam.nmsId)) group.notams.push(notam)
    }
  }
  return order.map((key) => byKey.get(key)!)
}

/** Stable identity of one popup row, used to focus the row matching what
 *  was actually clicked on the map (see MapView's click handler). Airspace
 *  rows use the same name|lower|upper tuple as this popup's own dedup key;
 *  NOTAM rows key by nmsId (a grouped card matches ANY of its members). */
export function airspaceRowKey(f: { name: string; lower_ft: number; upper_ft: number }): string {
  return `a:${f.name}|${Number(f.lower_ft)}|${Number(f.upper_ft)}`
}
export function notamRowKey(nmsId: string): string {
  return `n:${nmsId}`
}

type RowItem =
  | { kind: 'airspace'; feature: AirspaceFeature }
  | { kind: 'notam'; hit: RegionalNotamHit }

// ── Constants ─────────────────────────────────────────────────────────────────

/** upper_ft at or above this → treat as Unlimited. */
const UNL_THRESHOLD_FT = 60_000
/** Y-axis cap for the altitude diagram when UNL is present (FL200). */
const DIAGRAM_CAP_FT   = 20_000

// ── Label / colour maps ──────────────────────────────────────────────
// Sourced entirely from @open-vfr/shared/airspaceColors — the single
// canonical palette also used by the map (map-style.ts). A previous
// hand-copied approximation here didn't match what's actually drawn on
// the map (and, like the native theme.ts bug fixed earlier, collapsed the
// CTR-vs-TMA distinction to one colour). Never re-introduce a local copy.

/** Human-readable labels for OFMX codeType values. */
const TYPE_LABEL: Record<string, string> = {
  CTR:   'CTR',
  TMA:   'TMA',
  CTA:   'CTA',
  FIR:   'FIR',
  UIR:   'UIR',
  D:     'Danger',
  R:     'Restricted',
  P:     'Prohibited',
  TRA:   'TRA',
  TSA:   'TSA',
  GLDR:  'Glider',
  [GLIDING_SECTOR_TYPE]: 'Gliding sector',
  [DRONE_RULE_TYPE]: 'Drones only',
  MODEL: 'Model',
  PARA:  'Parachute drop zone',
  NRA:   'Nature reserve',
  LFA:   'Low-flying area',
  RMZ:   'RMZ',
  ATZ:   'ATZ',
  TMZ:   'TMZ',
}

const CLASS_LABEL: Record<string, string> = {
  A:     'Class A',
  B:     'Class B',
  C:     'Class C',
  D:     'Class D',
  E:     'Class E',
  F:     'Class F',
  G:     'Class G',
  R:     'Restricted',
  TRA:   'TRA',
  TSA:   'TSA',
  GLDR:  'Activity',
  MODEL: 'Activity',
  PARA:  'Parachuting',
  NRA:   'Advisory',
  LFA:   'Military',
}

/** Class pill text; controlled airspace without a class in the data (class = its type) reads "Unknown class". */
const classLabel = (cls: string): string => (isClasslessControlled(cls) ? 'Unknown class' : CLASS_LABEL[cls] ?? cls)

/** Re-express an rgba()/rgb() colour string with a different alpha — used for
 *  translucent fills/backgrounds derived from the (now rgba-based) border
 *  colour. The old `${hex}22` suffix trick only worked with hex strings. */
function withAlpha(color: string, alpha: number): string {
  const m = color.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/)
  if (!m) return color
  return `rgba(${m[1]}, ${m[2]}, ${m[3]}, ${alpha})`
}

/** Class chip: the class colour as a solid background with white or dark
 *  text (airspaceBadgeColors) -- class-colour text on the dark panel (the
 *  TMA/CTA blue) was unreadable in flight. */
function chipStyle(color: string): CSSProperties {
  const { bg, fg } = airspaceBadgeColors(color)
  return { color: fg, background: bg, borderColor: bg }
}

function bandColor(cls: string, type?: string): string {
  if (isControlledLayerClass(cls)) return controlledStyle(cls, type ?? '').border
  switch (cls) {
    case 'D':     return AC.dBorder
    case 'E':     return AC.eBorder
    case 'G':     return AC.gBorder
    case 'R':     return AC.rBorder
    case 'TRA':   return AC.traBorder
    case 'TSA':   return AC.traBorder   // drawn like a TRA
    case 'GLDR':  return AC.gldrBorder
    case 'MODEL': return AC.modelBorder
    case 'PARA':  return AC.paraBorder
    case 'NRA':   return AC.nraBorder
    case 'LFA':   return AC.lfaBorder
    default:      return AC.gBorder
  }
}

// ── Altitude diagram helpers ──────────────────────────────────────────────────

function diagramMaxFt(features: AirspaceFeature[]): number {
  const raw = Math.max(...features.map((f) => f.upper_ft))
  return raw >= UNL_THRESHOLD_FT ? DIAGRAM_CAP_FT : raw
}

/**
 * Maps an altitude in feet to a Y coordinate in a viewBox with height 100.
 * Y = 0   → top of SVG    = maximum altitude
 * Y = 100 → bottom of SVG = SFC (0 ft)
 */
function svgY(ft: number, maxFt: number): number {
  return 100 - (Math.min(ft, maxFt) / maxFt) * 100
}

// ── Polygon shape thumbnail ──────────────────────────────────────────────
// Same math as native's AirspacePopup.tsx PolygonThumb/coordsToPath — shows
// each zone's actual geographic outline, not just its altitude band. Ported
// here (not moved to shared) since it produces markup for two different
// rendering targets (DOM <svg> vs react-native-svg <Svg>/<Path>).
const THUMB_VB   = 100   // viewBox size
const THUMB_MARG =   8   // margin inside viewBox

function coordsToPath(ring: number[][]): string {
  if (!ring || ring.length < 3) return ''

  // Mercator-like longitude correction for the polygon's latitude so the
  // thumbnail aspect ratio matches what's drawn on the map.
  let sumLat = 0
  for (const [, lat] of ring) sumLat += lat
  const cosLat = Math.cos((sumLat / ring.length) * Math.PI / 180)

  let minX = Infinity, maxX = -Infinity
  let minY = Infinity, maxY = -Infinity
  for (const [lng, lat] of ring) {
    const x = lng * cosLat
    if (x < minX) minX = x; if (x > maxX) maxX = x
    if (lat < minY) minY = lat; if (lat > maxY) maxY = lat
  }
  const rX = maxX - minX || 1
  const rY = maxY - minY || 1
  const use = THUMB_VB - 2 * THUMB_MARG

  // Uniform scale — preserve aspect ratio (same as map projection)
  const scale = Math.min(use / rX, use / rY)
  const drawW = rX * scale
  const drawH = rY * scale
  const offX  = THUMB_MARG + (use - drawW) / 2
  const offY  = THUMB_MARG + (use - drawH) / 2

  const pts = ring.map(([lng, lat]) => {
    const x  = lng * cosLat
    const sx = offX + ((x   - minX) / rX) * drawW
    const sy = offY + ((maxY - lat)  / rY) * drawH  // flip Y: lat↑ → SVG y↓
    return `${sx.toFixed(2)},${sy.toFixed(2)}`
  })
  return `M${pts.join('L')}Z`
}

/** Dark UI theme (dark / high-contrast): <html data-theme>, set by useTheme. */
function isDarkTheme(): boolean {
  return typeof document === 'undefined' || document.documentElement.dataset.theme !== 'light'
}

function PolygonThumb({ coords, strokeColor, fillColor }: {
  coords?:     number[][]
  strokeColor: string
  fillColor:   string
}) {
  const d = coords ? coordsToPath(coords) : ''
  // Opaque, and lightened on dark panels: the plain class colour (dark blue
  // for TMA/CTA) all but vanished there.
  const stroke = airspaceOutlineColor(strokeColor, isDarkTheme())
  return (
    <svg className={css.polyThumb} viewBox={`0 0 ${THUMB_VB} ${THUMB_VB}`} aria-hidden="true">
      {d ? (
        <path d={d} fill={fillColor} stroke={stroke} strokeWidth={2} vectorEffect="non-scaling-stroke" />
      ) : (
        <rect x={THUMB_MARG} y={THUMB_MARG} width={THUMB_VB - 2 * THUMB_MARG} height={THUMB_VB - 2 * THUMB_MARG}
          fill={fillColor} stroke={stroke} strokeWidth={2} />
      )}
    </svg>
  )
}

// ── Component ─────────────────────────────────────────────────────────────────

/** The obstacle / landmark that was tapped: a card above the layers around and above it. */
export interface AirspaceSubject {
  /** The map's symbol for the object: its SVG (public/poi_icons) tinted with the symbol's colour. */
  symbol?: { url: string; color: string }
  kindLabel: string
  name?: string
  /** Its figures in ft (formatted in the pilot's units here); the top is also what each layer is marked against. */
  figures?: ObstacleFigures
  /** Other plain rows (a VOR's frequency, a reporting point's aerodrome ...), before the figures. */
  rows?: { label: string; value: string }[]
  /** A holding point: its orbit and where to hold are added to the rows (from the aerodrome's local information). */
  holding?: { aerodrome: string; name: string }
  source?: string
}

interface Props {
  features: AirspaceFeature[]
  /** The tapped point of a plain airspace lookup: its ground height is shown. */
  at?: { lat: number; lng: number }
  /** Tapped obstacle / landmark, shown above the layers. */
  subject?: AirspaceSubject | null
  /** The route action for a tapped point (start / add / Direct to), in the header like the plain point popup. */
  routeAction?: RouteActionProps
  // Ad-hoc regional NOTAM circles/polygons/points geometrically covering
  // the clicked point -- distinct from each AirspaceFeature's own
  // `notams` (designator-text-matched to THAT specific charted area).
  // Rendered as their own sibling cards, matching a reference NOTAM app's
  // own "click selects everything here, each as its own list entry"
  // pattern -- deliberately NOT nested under any one airspace card, since
  // a temporary/ad-hoc NOTAM area often doesn't correspond to any single
  // charted layer at all (e.g. a cross-border exercise area with no
  // charted Swedish airspace underneath it whatsoever).
  regionalNotams?: RegionalNotamHit[]
  /** Row to auto-expand, scroll to, and highlight -- the specific layer the
   *  pilot clicked (see airspaceRowKey/notamRowKey). Undefined = none. */
  focusKey?: string
  onClose: () => void
}

/** Current time, re-rendered every 30 s -- drives the UTC clock and the
 *  NOTAM validity countdowns while the popup stays open. */
function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(id)
  }, [intervalMs])
  return now
}

const VALIDITY_CLASS = {
  active:   css.validityActive,
  scheduled: css.validityEnded,
  upcoming: css.validityUpcoming,
  ended:    css.validityEnded,
} as const

const NO_NOTAM_HITS: RegionalNotamHit[] = []

/** The map's picture itself (a mask in one colour would make a blob of the white turbine), on a light plate: most symbols are dark. */
function SubjectSymbol({ url, color }: { url: string; color: string }) {
  const [markup, setMarkup] = useState('')
  useEffect(() => {
    let live = true
    setMarkup('')
    loadColoredSvgMarkup(url, color).then((m) => { if (live) setMarkup(m) }).catch(() => { /* offline: an empty plate */ })
    return () => { live = false }
  }, [url, color])
  return <span className={css.subjectSymbol} style={{ background: SYMBOL_PLATE_COLOR }} aria-hidden="true" dangerouslySetInnerHTML={{ __html: markup }} />
}

export default function AirspacePopup({ features, regionalNotams = NO_NOTAM_HITS, subject = null, at, focusKey, routeAction, onClose }: Props) {
  const [units] = useUnits()
  const holdRows = useHoldingRows(subject?.holding)
  const subjectRows = subject ? [...(subject.rows ?? []), ...holdRows, ...obstacleFigureRows(subject.figures ?? {}, units)] : []
  const now = useNow()
  const { textView } = useNotamPrefs()
  // Independently-collapsible rows -- collapsed (default) shows only the
  // header line (icon, name, type/class/altitude badges); expanded reveals
  // remarks, frequencies, and matched NOTAM detail. Keyed by row index into
  // `items` (built below), so toggling one row never affects any other.
  const [expanded, setExpanded] = useState<Set<number>>(new Set())
  const toggleRow = (i: number) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(i)) next.delete(i); else next.add(i)
      return next
    })
  }

  // Deduplicate (same polygon may render from multiple tile edges) then sort
  // ceiling-first so the list reads top-down = high → low altitude.
  const seen = new Set<string>()
  const sorted = features
    .filter((f) => {
      const key = `${f.name}|${f.lower_ft}|${f.upper_ft}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .sort((a, b) => b.upper_ft - a.upper_ft)

  // Dedup regional NOTAMs by nmsId (NOT the display id -- different issuing
  // authorities reuse the same published NOTAM number, see
  // apps/api/src/notam.ts's NotamItem.nmsId comment) in case the same
  // ad-hoc area was somehow queried twice (e.g. a circle spanning a tile
  // boundary), THEN group same-designator hits into one card -- see
  // groupRegionalNotamHits()'s own comment for why this is necessary
  // (recurring/amended NOTAM numbers for one temporary area with no
  // charted polygon yet, otherwise one card each).
  const seenNotamIds = new Set<string>()
  const dedupedNotams = groupRegionalNotamHits(regionalNotams).map((h) => ({
    ...h,
    notams: h.notams.filter((n) => {
      if (seenNotamIds.has(n.nmsId)) return false
      seenNotamIds.add(n.nmsId)
      return true
    }),
  })).filter((h) => h.notams.length > 0)

  // No "uncontrolled" rows between the layers: worked out from neighbouring rows they were wrong wherever a deeper area
  // stands higher in the list ("uncontrolled 2500-3500 ft" inside FRANKFURT class C from 2500), and AGL limits do not compare.
  // Regional NOTAMs shown first, matching a reference NOTAM app's own
  // ordering (its own "Activity NOTAM" entries lead a multi-select list,
  // charted airspace layers follow).
  const items: RowItem[] = dedupedNotams.map((h) => ({ kind: 'notam' as const, hit: h }))
  for (const f of sorted) items.push({ kind: 'airspace', feature: f })

  const focusIdx = focusKey
    ? items.findIndex((it) =>
        (it.kind === 'airspace' && airspaceRowKey(it.feature) === focusKey) ||
        (it.kind === 'notam' && it.hit.notams.some((n) => notamRowKey(n.nmsId) === focusKey)))
    : -1

  // New click (new features/regionalNotams arrays from MapView) -> collapse
  // everything except the clicked row, which is expanded, scrolled into view
  // and briefly highlighted. Row indices from a previous click's stack are
  // meaningless for the new one, so the old expand set is dropped, not kept.
  const rowRefs = useRef(new Map<number, HTMLDivElement>())
  const [flashIdx, setFlashIdx] = useState(-1)
  useLayoutEffect(() => {
    setExpanded(focusIdx >= 0 ? new Set([focusIdx]) : new Set())
    setFlashIdx(focusIdx)
    if (focusIdx < 0) return
    // rAF: wait for the expanded row (and a freshly-opened drawer section)
    // to lay out before measuring.
    const raf = requestAnimationFrame(() => {
      const el = rowRefs.current.get(focusIdx)
      if (el) scrollIntoContainer(el)
    })
    const t = setTimeout(() => setFlashIdx(-1), 1600)
    return () => { cancelAnimationFrame(raf); clearTimeout(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [features, regionalNotams, focusKey])
  const rowRef = (i: number) => (el: HTMLDivElement | null) => {
    if (el) rowRefs.current.set(i, el); else rowRefs.current.delete(i)
  }
  const rowClass = (i: number) =>
    `${css.row}${i === focusIdx ? ` ${css.rowFocused}` : ''}${i === flashIdx ? ` ${css.rowFlash}` : ''}`

  const maxFt  = diagramMaxFt(sorted)
  const hasUnl = sorted.some((f) => f.upper_ft >= UNL_THRESHOLD_FT)

  return (
    <div className={css.panel}>

      {/* ── Header ─────────────────────────────────────────────────────── */}
      <div className={css.header}>
        {/* A tapped obstacle / landmark is the header: its symbol and name, the airspace around it below. */}
        {subject?.symbol && (
          <SubjectSymbol {...subject.symbol} />
        )}
        {subject ? (
          <div className={css.titleBlock}>
            <span className={`${css.title} ${css.titleSubject}`}>{subject.name || subject.kindLabel}</span>
            {subject.name && <span className={css.subTitle}>{subject.kindLabel}</span>}
          </div>
        ) : (
          <span className={css.title}>Airspace</span>
        )}
        {!subject && <span className={css.utcClock} title="Current time (UTC)">{fmtUtcClock(now)}</span>}
        {routeAction && <span className={css.routeAction}><RouteActionButton {...routeAction} /></span>}
        <button className={css.close} onClick={onClose} aria-label="Close"><IconX size={14} aria-hidden="true" /></button>
      </div>

      {at && <GroundLine lat={at.lat} lng={at.lng} />}

      {subject && (subjectRows.length > 0 || subject.source) && (
        <div className={css.subject}>
          {subjectRows.map((r, i) => (
            <div key={i} className={css.subjectRow}>
              <span className={css.subjectLabel}>{r.label}</span>
              <span className={css.subjectValue}>{r.value}</span>
            </div>
          ))}
          {subject.source && <div className={css.subjectSource}>{subject.source}</div>}
        </div>
      )}

      {subject && <div className={css.airspaceHere}>Airspace here</div>}

      {/* ── Body: altitude strip + rows ────────────────────────────────── */}
      <div className={css.body}>

        {/* Proportional vertical altitude diagram -- skipped entirely when
            only ad-hoc regional NOTAMs matched (no charted airspace at this
            point), since those carry no comparable vertical-extent shape. */}
        {sorted.length > 0 && (
        <div className={css.stripWrap}>
          <span className={css.stripLabel}>
            {hasUnl ? 'UNL' : airspaceLimitLabel(sorted[0]?.upper, units)}
          </span>
          <svg
            className={css.strip}
            viewBox="0 0 12 100"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {/* Background rail */}
            <rect x="3" y="0" width="6" height="100" fill="var(--border-subtle)" rx="1.5" />
            {/* Airspace bands */}
            {sorted.map((f, i) => {
              const topY = svgY(f.upper_ft, maxFt)
              const botY = svgY(f.lower_ft, maxFt)
              return (
                <rect
                  key={i}
                  x="3"
                  y={topY}
                  width="6"
                  height={Math.max(botY - topY, 1.5)}
                  fill={airspaceOutlineColor(bandColor(f.class, f.type), isDarkTheme())}
                />
              )
            })}
            {/* A gap in the panel colour at every layer boundary, so stacked
                layers of the same class read as separate pieces. */}
            {sorted.flatMap((f, i) => [f.upper_ft, f.lower_ft].map((ft, j) => (
              ft > 0 && ft < maxFt
                ? <line key={`${i}-${j}`} x1="0" x2="12" y1={svgY(ft, maxFt)} y2={svgY(ft, maxFt)}
                    stroke="var(--surface-elevated)" strokeWidth="3" vectorEffect="non-scaling-stroke" />
                : null
            )))}
            {/* SFC tick */}
            <line x1="2" y1="100" x2="10" y2="100" stroke="var(--border-default)" strokeWidth="1" />
          </svg>
          <span className={css.stripLabel}>SFC</span>
        </div>
        )}

        {/* Airspace rows + gap markers */}
        <div className={css.rows}>
          {items.map((item, i) => {
            if (item.kind === 'notam') {
              // First (soonest-published) NOTAM in the group drives the
              // header id/dates -- see groupRegionalNotamHits(). A group of
              // >1 shows every member's own dates+text when expanded, most-
              // recent id last, matching how a pilot reads an amendment
              // chain (superseded -> current).
              const group = item.hit.notams
              const n = group[0]
              const validity = notamStatus(n, now)
              const notamColor = '#e64980'
              const isOpen = expanded.has(i)
              return (
                <div
                  key={i}
                  ref={rowRef(i)}
                  className={rowClass(i)}
                  role="button"
                  tabIndex={0}
                  aria-expanded={isOpen}
                  onClick={() => toggleRow(i)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleRow(i) } }}
                >
                  <div className={css.rowInner}>
                    <PolygonThumb coords={item.hit.coords} strokeColor={notamColor} fillColor={withAlpha(notamColor, 0.13)} />
                    <div className={css.rowContent}>
                      <div className={css.bandTop}>
                        <span className={css.typeTag} style={{ color: '#e64980', borderColor: 'rgba(230,73,128,0.4)' }}>NOTAM</span>
                        {group.length > 1 && (
                          <span className={css.classBadge} style={chipStyle(notamColor)}>
                            {group.length}
                          </span>
                        )}
                        {validity.state !== 'unknown' && (
                          <span className={`${css.validity} ${VALIDITY_CLASS[validity.state]}`}>{validity.label}</span>
                        )}
                        {(n.effective || n.expires) && (
                          <span className={css.dateBadge}>
                            {fmtNotamDate(n.effective) ?? '—'} – {fmtNotamDate(n.expires) ?? '—'}
                          </span>
                        )}
                        <button
                          type="button"
                          className={css.chevron}
                          aria-label={isOpen ? 'Collapse' : 'Expand'}
                          onClick={(e) => { e.stopPropagation(); toggleRow(i) }}
                        >
                          {isOpen ? '▲' : '▼'}
                        </button>
                      </div>
                      <div className={css.name}>
                        {notamTitle(n)}{group.length > 1 ? ` +${group.length - 1} more` : ''}
                      </div>
                      {isOpen && (
                        <div
                          className={css.remarks}
                          style={{ borderColor: '#e64980', background: 'rgba(230,73,128,0.1)' }}
                        >
                          <div style={{ marginBottom: 6 }}><NotamViewControls showVfr={false} /></div>
                          {group.map((gn, gi) => (
                            <div key={gn.nmsId} style={{ marginBottom: gi < group.length - 1 ? 6 : 0, whiteSpace: 'pre-line' }}>
                              {group.length > 1 && (
                                <div><strong>{notamTitle(gn)}</strong>{gn.effective && <span> · {fmtNotamDate(gn.effective)}</span>}{gn.expires && <span> – {fmtNotamDate(gn.expires)}</span>}</div>
                              )}
                              <NotamBody text={notamText(gn, textView)} />
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )
            }

            const f        = item.feature
            const c        = bandColor(f.class, f.type)
            const typeText = TYPE_LABEL[f.type] ?? f.type ?? f.class
            const sameLabel = typeText.toLowerCase() === classLabel(f.class).toLowerCase()
            const isUnl    = f.upper_ft >= UNL_THRESHOLD_FT
            const isOpen    = expanded.has(i)
            const hasDetail = !!(f.frequencies?.length || (!f.frequencies && f.class === 'G') || f.notams?.length || f.remarks)

            return (
              <div
                key={i}
                ref={rowRef(i)}
                className={rowClass(i)}
                role="button"
                tabIndex={0}
                aria-expanded={isOpen}
                onClick={() => toggleRow(i)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleRow(i) } }}
              >
              <div className={css.rowInner}>
                <PolygonThumb coords={f.coords} strokeColor={c} fillColor={withAlpha(c, 0.13)} />
                <div className={css.rowContent}>
                {/* Type tag + class badge + altitude badge -- always visible,
                    even collapsed: this is the "only important info" line. */}
                <div className={css.bandTop}>
                  {/* Altitude first and biggest: the one thing a pilot
                      needs from this row at a glance. */}
                  <span className={css.altBadge}>{airspaceLimitLabel(f.lower, units)} – {isUnl ? 'UNL' : airspaceLimitLabel(f.upper, units)}</span>
                  {/* A restricted area is type "Restricted" and class "Restricted": one pill says it once. */}
                  {!sameLabel && <span className={`${css.typeTag} ${css.pushRight}`}>{typeText}</span>}
                  <span className={`${css.classBadge}${sameLabel ? ` ${css.pushRight}` : ''}`} style={chipStyle(c)}>
                    {classLabel(f.class)}
                  </span>
                  {hasDetail ? (
                    <button
                      type="button"
                      className={css.chevron}
                      aria-label={isOpen ? 'Collapse' : 'Expand'}
                      onClick={(e) => { e.stopPropagation(); toggleRow(i) }}
                    >
                      {isOpen ? '\u25b2' : '\u25bc'}
                    </button>
                  ) : (
                    // Keeps the type / class pills right-aligned at the same edge on rows without detail.
                    <span className={css.chevron} style={{ visibility: 'hidden' }} aria-hidden="true">{'\u25bc'}</span>
                  )}
                </div>

                {/* Name */}
                <div className={css.name}>{f.name}</div>
                {(() => {
                  // Only the one that matters: the object's top reaches into this layer.
                  const rel = subject ? subjectVsLayer(subject.figures?.topFt, f) : null
                  return rel === 'Reaches into this layer' ? <div className={css.subjectRelWarn}>{rel}</div> : null
                })()}

                {/* Detail: frequencies / FIS hint / matched NOTAMs / remarks --
                    hidden until this row is expanded (altitude already shown
                    in the always-visible header badge). */}
                {isOpen && (
                <>
                {/* Frequencies */}
                {f.frequencies && f.frequencies.length > 0 && (
                  <div className={css.freqList}>
                    {sortFrequencies(f.frequencies).map((fr, fi) => (
                      <span key={fi} className={css.freqItem}>
                        <b>{fr.freq_mhz.toFixed(3)}</b>
                        {fr.callsign ? ` ${formatCallsign(fr.callsign)}` : ''}
                        {fr.note ? <span className={css.freqNote}> ({fr.note})</span> : null}
                      </span>
                    ))}
                  </div>
                )}
                {!f.frequencies && f.class === 'G' && (
                  <div className={css.fisHint}>
                    FIS frequency — see nearest aerodrome or AIP ENR 2.2
                  </div>
                )}

                {/* Active NOTAM(s), matched by designator code */}
                {f.notams && f.notams.length > 0 && (
                  <div className={css.remarks} style={{ borderColor: '#e64980', background: 'rgba(230,73,128,0.1)' }}>
                    {f.notams.map((n, ni) => (
                      <div key={ni} style={{ marginBottom: ni < f.notams!.length - 1 ? 6 : 0 }}>
                        <strong>{notamTitle(n)}</strong>
                        {n.effective && <span> · {fmtNotamDate(n.effective)}</span>}
                        {n.expires && <span> – {fmtNotamDate(n.expires)}</span>}
                        <div style={{ whiteSpace: 'pre-line' }}><NotamBody text={notamText(n, textView)} /></div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Remarks */}
                {f.remarks && (
                  <div className={css.remarks}>{f.remarks}</div>
                )}
                </>
                )}
                </div>
              </div>
              </div>
            )
          })}
        </div>
      </div>

      {/* ── Footer disclaimer ──────────────────────────────────────────── */}
      <div className={css.footer}>
        ⚠ Static AIRAC data — verify activation via NOTAMs
      </div>
    </div>
  )
}
