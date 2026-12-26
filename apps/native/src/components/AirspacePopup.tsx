/**
 * AirspacePopup — accordion list of all airspace zones at the tapped point.
 * Sorted by lower_ft ascending (ground-level first).
 * Each row shows: polygon shape thumbnail, class-colour badges, altitude range.
 * Tap any row to expand for detail.
 */

import { SYMBOL_PLATE_COLOR } from '@open-vfr/shared/featureColors'
import { sortFrequencies, type AirspaceFrequency } from '@open-vfr/shared/radioFrequencies'
import React, { useEffect, useState } from 'react'
import { formatCallsign } from '@open-vfr/shared/callsignFormat'
import {
  View, Text, TouchableOpacity, StyleSheet, Image, type ImageSourcePropType,
} from 'react-native'
import Svg, { Path, Rect, Line } from 'react-native-svg'
import { theme, useActiveThemeName, useScaledTheme, useThemedStyles, type ScaledTheme } from '../styles/theme'
import { AIRSPACE_COLORS as AC, DRONE_RULE_TYPE, GLIDING_SECTOR_TYPE, isClasslessControlled, isControlledLayerClass, airspaceBadgeColors, airspaceOutlineColor, controlledStyle } from '@open-vfr/shared/airspaceColors'
import { fmtNotamDate, type NotamItem } from '@open-vfr/shared/fetchNotam'
import { extractDesignators } from '@open-vfr/shared/notamDesignator'
import { notamTitle } from '@open-vfr/shared/notamQCode'
import { notamStatus } from '@open-vfr/shared/notamValidity'
import { notamText } from '@open-vfr/shared/notamIcaoFormat'
import { useNotamPrefs } from '../hooks/useNotamPrefs'
import NotamBody from './NotamBody'
import { useGroundHere } from '../hooks/useGroundHere'
import { NativeSheet } from './NativeSheet'
import { RouteActionPill, type RouteActionData } from './RouteActionPill'
import { PlaceSymbol, PLACE_ICON } from './PlaceSymbol'
import NotamViewControls from './NotamViewControls'
import { formatNumber } from '@open-vfr/shared/formatNumber'
import { airspaceLimitLabel, heightLabel, type Units } from '@open-vfr/shared/units'
import { subjectVsLayer } from '@open-vfr/shared/subjectVsLayer'
import { obstacleFigureRows, type ObstacleFigures } from '@open-vfr/shared/obstaclePopup'
import { useSettingsContext } from '../context/SettingsContext'

export interface AirspaceFeatureProps {
  name:       string
  class:      string
  type?:      string
  lower?:     string
  upper?:     string
  lower_ft?:  number
  upper_ft?:  number
  remarks?:   string
  frequencies?: AirspaceFrequency[]
  /** Exterior ring of the polygon [[lng,lat]…] */
  coords?:    number[][]
}

/** An ad-hoc regional NOTAM hit (circle/polygon/point) geometrically
 *  covering the tapped point, plus its rendered shape -- mirrors web's
 *  AirspacePopup.tsx RegionalNotamHit exactly (see that file's own doc
 *  comment). Undefined coords (point-only NOTAMs) falls back to
 *  PolygonThumb's plain-square placeholder. */
// `notams` is a group, not always a single NOTAM -- mirrors web's
// RegionalNotamHit exactly (see that file's own comment): a temporary area
// with no charted polygon yet commonly gets re-published as several NOTAM
// numbers (recurring daily activation, amendments), all referencing the
// same designator and landing on the same ad-hoc circle.
export interface RegionalNotamHit {
  notams:  NotamItem[]
  coords?: number[][]
}

// Groups ad-hoc hits sharing a designator code into one card -- mirrors
// web's AirspacePopup.tsx groupRegionalNotamHits() exactly, see that
// function's own comment for the full rationale.
function groupRegionalNotamHits(hits: RegionalNotamHit[]): RegionalNotamHit[] {
  const byKey = new Map<string, RegionalNotamHit>()
  const order: string[] = []
  for (const hit of hits) {
    for (const notam of hit.notams) {
      // Designator match first, else the NOTAM's own lat/lon/radiusNm
      // (rounded) -- mirrors web's AirspacePopup.tsx exactly, see that
      // file's own comment: confirmed live, several distinct single-
      // airport NOTAMs for the SAME foreign aerodrome (pulled in via the
      // cross-border geometry-inclusion path) share exact ARP coordinates
      // but reference no designator and have a null icaoLocation upstream.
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

/** The obstacle / landmark that was tapped: shown as a card above the layers around and above it. */
export interface AirspaceSubject {
  /** The map's symbol for the object (image), else an emoji. */
  icon:     ImageSourcePropType | string
  title:    string
  subtitle?: string
  /** Its figures in ft, formatted in the pilot's units here; the top is also what each layer is marked against. */
  figures?: ObstacleFigures
  /** Other plain rows (a VOR's frequency, a reporting point's aerodrome ...), shown before the figures. */
  rows?:    { label: string; value: string; plain?: boolean }[]
  /** Where a route point would go: the sheet builds its route action from this when it is drawn, so it always acts on the current route. */
  routeWp?: { lng: number; lat: number; name: string }
}

interface Props {
  features: AirspaceFeatureProps[]
  /** The tapped point of a plain airspace lookup: its ground height is shown. */
  at?: { lat: number; lng: number } | null
  /** Tapped obstacle / landmark, shown above the layers. */
  subject?: AirspaceSubject | null
  /** The route action for the subject point (a pill in the header), built by the screen from the current route and flight state. */
  routeAction?: RouteActionData
  // Ad-hoc regional NOTAM circles/polygons/points geometrically covering the
  // tapped point -- rendered as their own sibling cards ahead of charted
  // airspace rows, same ordering/merge rationale as web's AirspacePopup.tsx.
  regionalNotams?: RegionalNotamHit[]
  onClose:  () => void
}

const NOTAM_COLOR = '#e64980'

/** Class/type chip: the class colour as a solid background with white or
 *  dark text (airspaceBadgeColors), readable on every theme in flight. */
function Chip({ color, label }: { color: string; label: string }) {
  const styles = useThemedStyles(makeStyles)
  const { bg, fg } = airspaceBadgeColors(color)
  return (
    <View style={[styles.badge, { backgroundColor: bg, borderColor: bg }]}>
      <Text style={[styles.badgeTxt, { color: fg }]}>{label}</Text>
    </View>
  )
}

// ── colour map ────────────────────────────────────────────────────────────────
// class C needs the type (CTR vs TMA) to pick the right shade — a flat
// class-only lookup previously always showed the CTR colour for TMA too,
// same bug class as the web popup and the native map layer fixed earlier.
function classBorderColor(cls: string, type?: string): string {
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
function classFillColor(cls: string, type?: string): string {
  if (isControlledLayerClass(cls)) return controlledStyle(cls, type ?? '').fill
  switch (cls) {
    case 'D':     return AC.dFill
    case 'E':     return AC.eFill
    case 'G':     return AC.gFill
    case 'R':     return AC.rFill
    case 'TRA':   return AC.traFill
    case 'TSA':   return AC.traFill
    case 'GLDR':  return AC.gldrFill
    case 'MODEL': return AC.modelFill
    case 'PARA':  return AC.paraFill
    case 'NRA':   return AC.nraFill
    case 'LFA':   return AC.lfaFill
    default:      return 'rgba(128,128,128,0.1)'
  }
}
const CLASS_LABEL: Record<string, string> = {
  A: 'Class A', B: 'Class B', C: 'Class C', D: 'Class D', E: 'Class E', F: 'Class F', G: 'Class G',
  R: 'Restricted', TRA: 'TRA', TSA: 'TSA', GLDR: 'Glider', MODEL: 'Model', PARA: 'Parachuting', NRA: 'Advisory', LFA: 'Military',
}
/** Class pill text; controlled airspace without a class in the data (class = its type) reads "Unknown class". */
const classLabel = (cls: string): string => (isClasslessControlled(cls) ? 'Unknown class' : CLASS_LABEL[cls] ?? cls)
const TYPE_LABEL: Record<string, string> = {
  CTR: 'CTR', TMA: 'TMA', CTA: 'CTA', FIR: 'FIR', UIR: 'UIR',
  D: 'Danger', R: 'Restricted', P: 'Prohibited',
  TRA: 'TRA', TSA: 'TSA', GLDR: 'Glider', [GLIDING_SECTOR_TYPE]: 'Gliding sector', [DRONE_RULE_TYPE]: 'Drones only', MODEL: 'Model', PARA: 'Parachute drop zone', NRA: 'Nature reserve', LFA: 'Low-flying area',
}

// ── polygon → SVG path ───────────────────────────────────────────────────────
const VB    = 100   // viewBox size
const MARG  =   8   // margin inside viewBox

function coordsToPath(ring: number[][]): string {
  if (!ring || ring.length < 3) return ''

  // Apply Mercator-like longitude correction for the polygon's latitude
  // so the thumbnail aspect ratio matches what's drawn on the map.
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
  const use = VB - 2 * MARG

  // Uniform scale — preserve aspect ratio (same as map projection)
  const scale = Math.min(use / rX, use / rY)
  const drawW = rX * scale
  const drawH = rY * scale
  const offX  = MARG + (use - drawW) / 2
  const offY  = MARG + (use - drawH) / 2

  const pts = ring.map(([lng, lat]) => {
    const x  = lng * cosLat
    const sx = offX + ((x   - minX) / rX) * drawW
    const sy = offY + ((maxY - lat)  / rY) * drawH  // flip Y: lat↑ → SVG y↓
    return `${sx.toFixed(2)},${sy.toFixed(2)}`
  })
  return `M${pts.join('L')}Z`
}

// ── sub-components ───────────────────────────────────────────────────────────
function PolygonThumb({ coords, strokeColor, fillColor, active }: {
  coords?:     number[][]
  strokeColor: string
  fillColor:   string
  active:      boolean
}) {
  const thumbStyles = useThemedStyles(makeThumbStyles)
  // Opaque, and lightened on dark sheets: the plain class colour (dark blue
  // for TMA/CTA) all but vanished on the dark sheet.
  const dark = useActiveThemeName() !== 'light'
  const stroke = airspaceOutlineColor(strokeColor, dark)
  const d = coords ? coordsToPath(coords) : ''
  return (
    <View style={[thumbStyles.wrap, active && thumbStyles.active]}>
      <Svg viewBox={`0 0 ${VB} ${VB}`} width="100%" height="100%">
        {d ? (
          <Path
            d={d}
            fill={fillColor}
            stroke={stroke}
            strokeWidth={active ? 3 : 2}
            vectorEffect="non-scaling-stroke"
          />
        ) : (
          /* fallback: simple coloured square when no geometry */
          <Path
            d={`M${MARG},${MARG}L${VB-MARG},${MARG}L${VB-MARG},${VB-MARG}L${MARG},${VB-MARG}Z`}
            fill={fillColor}
            stroke={stroke}
            strokeWidth={2}
          />
        )}
      </Svg>
    </View>
  )
}

function makeThumbStyles(theme: ScaledTheme) {
 return {
  wrap: {
    width: 44, height: 44,
    borderRadius: theme.radiusSm,
    overflow: 'hidden',
    flexShrink: 0,
  },
  active: {
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.15)',
  },
} as const
}

// ── Shared altitude-relationship strip ───────────────────────────
// Ported from web's AirspacePopup.tsx — shows how ALL zones at this point
// stack vertically (SFC to ceiling) at a glance, complementary to the
// per-row polygon shape thumbnails (which show geographic outline, not
// altitude relationship). Genuinely different information, not redundant.
/** upper_ft at or above this → treat as Unlimited. */
const UNL_THRESHOLD_FT = 60_000
/** Y-axis cap for the diagram when UNL is present (FL200). */
const DIAGRAM_CAP_FT   = 20_000

function diagramMaxFt(list: AirspaceFeatureProps[]): number {
  const raw = Math.max(...list.map((f) => f.upper_ft ?? 0))
  return raw >= UNL_THRESHOLD_FT ? DIAGRAM_CAP_FT : raw
}

/** Y = 0 (top) is maximum altitude; Y = 100 (bottom) is SFC (0 ft). */
function diagramY(ft: number, maxFt: number): number {
  return 100 - (Math.min(ft, maxFt) / maxFt) * 100
}

function AltitudeStrip({ list, height }: { list: AirspaceFeatureProps[]; height: number }) {
  const stripStyles = useThemedStyles(makeStripStyles)
  const dark = useActiveThemeName() !== 'light'
  const withAlt = list.filter(f => f.upper_ft != null && f.lower_ft != null)
  if (withAlt.length === 0 || height <= 0) return null
  const maxFt  = diagramMaxFt(withAlt)
  const hasUnl = withAlt.some(f => (f.upper_ft ?? 0) >= UNL_THRESHOLD_FT)
  const topLabel = hasUnl ? 'UNL' : `${withAlt.reduce((m, f) => Math.max(m, f.upper_ft ?? 0), 0)} ft`
  // Reserve space for the top/bottom text labels so the SVG rail doesn't
  // overlap them — mirrors web's stripWrap flex column (label/svg/label).
  const svgH = Math.max(20, height - stripStyles.label.fontSize * 2 - 16)

  return (
    <View style={[stripStyles.wrap, { height }]}>
      <Text style={stripStyles.label} numberOfLines={1}>{topLabel}</Text>
      <Svg viewBox="0 0 12 100" width={12} height={svgH} preserveAspectRatio="none">
        <Rect x={3} y={0} width={6} height={100} fill="rgba(128,128,128,0.15)" rx={1.5} />
        {withAlt.map((f, i) => {
          const topY = diagramY(f.upper_ft ?? 0, maxFt)
          const botY = diagramY(f.lower_ft ?? 0, maxFt)
          return (
            <Rect
              key={i}
              x={3}
              y={topY}
              width={6}
              height={Math.max(botY - topY, 1.5)}
              fill={airspaceOutlineColor(classBorderColor(f.class ?? '', f.type), dark)}
            />
          )
        })}
        {/* A gap in the sheet colour at every layer boundary, so stacked layers
            of the same class (MALMÖ A / E / SUECIA) read as separate pieces. */}
        {withAlt.flatMap((f, i) => [f.upper_ft ?? 0, f.lower_ft ?? 0].map((ft, j) => (
          ft > 0 && ft < maxFt
            ? <Line key={`${i}-${j}`} x1={0} x2={12} y1={diagramY(ft, maxFt)} y2={diagramY(ft, maxFt)}
                stroke={theme.surfaceSheet} strokeWidth={3} vectorEffect="non-scaling-stroke" />
            : null
        )))}
        <Line x1={1} y1={100} x2={11} y2={100} stroke={theme.textMuted} strokeWidth={1} vectorEffect="non-scaling-stroke" />
      </Svg>
      <Text style={stripStyles.label}>SFC</Text>
    </View>
  )
}

function makeStripStyles(theme: ScaledTheme) {
 return {
  wrap: {
    width: theme.scale(40),
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: theme.space1,
    flexShrink: 0,
  },
  label: {
    color: theme.textSecondary,
    fontSize: theme.textXs,
    fontWeight: '700',
  },
} as const
}

function DetailRow({ label, value }: { label: string; value: string }) {
  const detailStyles = useThemedStyles(makeDetailStyles)
  return (
    <View style={detailStyles.row}>
      <Text style={detailStyles.label}>{label}</Text>
      <Text style={detailStyles.value}>{value}</Text>
    </View>
  )
}
function makeDetailStyles(theme: ScaledTheme) {
 return {
  row:   { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: theme.scale(4) },
  label: { color: theme.textSecondary, fontSize: theme.textSm },
  value: { color: theme.textPrimary,   fontSize: theme.textSm, fontWeight: '700' },
} as const
}

// ── helpers ───────────────────────────────────────────────────────────────────
// The limits as published, in the pilot's unit system (a model area is published in metres, the rest in feet / FL).
function limitText(label: string | undefined | null, ft: number | null | undefined, fallback: string, units: Units): string {
  if (label) return airspaceLimitLabel(label, units)
  return ft != null ? heightLabel(ft, units) : fallback
}
function altBadge(f: AirspaceFeatureProps, units: Units): string {
  return `${limitText(f.lower, f.lower_ft, 'GND', units)} – ${limitText(f.upper, f.upper_ft, '—', units)}`
}
function utcNow(): string {
  const d   = new Date()
  const hh  = String(d.getUTCHours()).padStart(2, '0')
  const mm  = String(d.getUTCMinutes()).padStart(2, '0')
  const day = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][d.getUTCDay()]
  const mon = d.toLocaleString('en', { month: 'short', timeZone: 'UTC' })
  return `${day} ${String(d.getUTCDate()).padStart(2,'0')} ${mon} ${hh}:${mm}z`
}
function sortByLower(list: AirspaceFeatureProps[]) {
  return [...list].sort((a, b) => (a.lower_ft ?? 0) - (b.lower_ft ?? 0))
}

// ── main component ────────────────────────────────────────────────────────────
export function AirspacePopup({ features, regionalNotams = [], subject = null, at = null, routeAction, onClose }: Props) {
  const { settings } = useSettingsContext()
  const here = useGroundHere(at, settings.units)
  const scaledTheme = useScaledTheme()
  const subjectRows = subject ? [...(subject.rows ?? []), ...obstacleFigureRows(subject.figures ?? {}, settings.units)] : []
  // Re-render every 30 s while open so the UTC clock and NOTAM validity
  // countdowns ("Starts in 12m") stay current.
  // Only ticks while open: this component stays mounted and renders null
  // when there's nothing to show.
  const isOpen = features.length > 0 || regionalNotams.length > 0
  const { textView } = useNotamPrefs()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!isOpen) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [isOpen])
  const styles = useThemedStyles(makeStyles)
  // Independently-collapsible rows -- keyed by string so NOTAM and charted
  // airspace rows (each own index space) never collide, and multiple rows
  // can be expanded at once (not a single-open accordion). Collapsed
  // (default) shows only the header line -- name/badges/altitude; expanded
  // reveals remarks, frequencies, and NOTAM detail. Mirrors web's
  // AirspacePopup.tsx `expanded` Set exactly.
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set())
  const toggleRow = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key); else next.add(key)
      return next
    })
  }
  const [rowsHeight, setRowsHeight] = useState(0)

  // Dedup regional NOTAMs by nmsId (NOT the display id -- different issuing
  // authorities reuse the same published NOTAM number, see
  // apps/api/src/notam.ts's NotamItem.nmsId comment), THEN group same-
  // designator hits into one card -- mirrors web exactly, see
  // groupRegionalNotamHits()'s own comment.
  const seenNotamIds = new Set<string>()
  const dedupedNotams = groupRegionalNotamHits(regionalNotams).map((h) => ({
    ...h,
    notams: h.notams.filter((n) => {
      if (seenNotamIds.has(n.nmsId)) return false
      seenNotamIds.add(n.nmsId)
      return true
    }),
  })).filter((h) => h.notams.length > 0)

  if (features.length === 0 && dedupedNotams.length === 0) return null
  const sorted = sortByLower(features)

  return (
    <NativeSheet
      isPresented
      onDismiss={onClose}
      testID="airspace-sheet"
      header={(
        <View style={styles.sheetHeader}>
          {/* A tapped obstacle / landmark is the header: its symbol and name, the airspace around it below. */}
          {subject && (
            subject.icon === PLACE_ICON
              ? <PlaceSymbol size={scaledTheme.scale(32)} style={{ marginRight: scaledTheme.space3 }} />
              : typeof subject.icon === 'string'
                ? <Text style={styles.subjectIcon}>{subject.icon}</Text>
                : <View style={styles.subjectPlate}><Image source={subject.icon} style={styles.subjectIconImg} resizeMode="contain" /></View>
          )}
          <View style={{ flex: 1 }}>
            <Text style={styles.countTxt} numberOfLines={2}>
              {subject ? subject.title : 'Airspace'}
            </Text>
            {/* The clock only belongs to a plain airspace lookup (activations, NOTAM validity); an object's sheet is about the object. */}
            {subject
              ? (subject.subtitle ? <Text style={styles.timeTxt}>{subject.subtitle}</Text> : null)
              : <Text style={styles.timeTxt}>Now: {utcNow()}</Text>}
          </View>
          {subject && routeAction && <RouteActionPill action={routeAction} onDone={onClose} />}
          <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
            <Text style={styles.closeTxt}>✕</Text>
          </TouchableOpacity>
        </View>
      )}
    >
        {/* accordion + altitude-relationship strip — the strip spans the full
            measured height of the row list, acting as a persistent ruler
            alongside it (mirrors web's absolutely-positioned stripWrap).
            Only reflects charted airspace (regional NOTAMs carry no
            comparable vertical-extent shape), same as web. */}
        {subject && subjectRows.length > 0 && (
          <View style={styles.subject}>
            {subjectRows.map((r, i) => (
              <View key={i} style={styles.subjectRow}>
                <Text style={styles.subjectLabel}>{r.label}</Text>
                <Text style={'plain' in r && r.plain ? styles.subjectValuePlain : styles.subjectValue}>{r.value}</Text>
              </View>
            ))}
          </View>
        )}
        {at && (
          <View style={[styles.subject, styles.ground]}>
            <Text style={styles.groundTxt}>{here.ground ?? (here.loading ? 'Ground …' : 'Ground height not known')}</Text>
            {here.around && <Text style={styles.subjectLabel}>{here.around}</Text>}
          </View>
        )}
        {subject && <Text style={styles.airspaceHere}>Airspace here</Text>}
        <View style={styles.listRow}>
          <AltitudeStrip list={sorted} height={rowsHeight} />
          <View style={styles.rowsCol} onLayout={(e) => setRowsHeight(e.nativeEvent.layout.height)}>
          {dedupedNotams.map((hit, i) => {
            const group = hit.notams
            const n     = group[0]
            const validity = notamStatus(n, now)
            const validityColor =
              validity.state === 'active'   ? NOTAM_COLOR
              : validity.state === 'upcoming' ? theme.textPrimary
              : theme.textFaint
            const key   = `notam-${i}`
            const isOpen = expandedKeys.has(key)
            return (
              <View key={key} style={styles.item}>
                <TouchableOpacity
                  style={styles.row}
                  onPress={() => toggleRow(key)}
                  activeOpacity={0.7}
                >
                  <PolygonThumb
                    coords={hit.coords}
                    strokeColor={NOTAM_COLOR}
                    fillColor="rgba(230,73,128,0.13)"
                    active={isOpen}
                  />
                  <View style={styles.info}>
                    <View style={styles.badges}>
                      <Chip color={NOTAM_COLOR} label="NOTAM" />
                      {group.length > 1 && <Chip color={NOTAM_COLOR} label={String(group.length)} />}
                      {validity.state !== 'unknown' && (
                        <View style={[styles.badge, { borderColor: validityColor }]}>
                          <Text style={[styles.badgeTxt, { color: validityColor }]}>{validity.label.toUpperCase()}</Text>
                        </View>
                      )}
                      {(n.effective || n.expires) && (
                        <Text style={styles.dateTxt} numberOfLines={1}>
                          {fmtNotamDate(n.effective) ?? '—'} – {fmtNotamDate(n.expires) ?? '—'}
                        </Text>
                      )}
                    </View>
                    <Text style={styles.name} numberOfLines={1}>
                      {notamTitle(n)}{group.length > 1 ? ` +${group.length - 1} more` : ''}
                    </Text>
                  </View>
                  <Text style={[styles.chevron, isOpen && styles.chevronOpen]}>›</Text>
                </TouchableOpacity>
                {isOpen && (
                  <View style={styles.expandedContent}>
                    <NotamViewControls showVfr={false} />
                    {group.map((gn) => (
                      <View key={gn.nmsId} style={{ marginBottom: 6 }}>
                        {group.length > 1 && (
                          <Text style={[styles.notamText, { fontWeight: '700' }]}>
                            {notamTitle(gn)}{gn.effective ? ` · ${fmtNotamDate(gn.effective)}` : ''}{gn.expires ? ` – ${fmtNotamDate(gn.expires)}` : ''}
                          </Text>
                        )}
                        <Text style={[styles.notamText, textView === 'raw' && { fontFamily: 'monospace' }]}><NotamBody text={notamText(gn, textView)} /></Text>
                      </View>
                    ))}
                  </View>
                )}
              </View>
            )
          })}
          {sorted.map((f, i) => {
            const cls    = f.class ?? ''
            const color  = classBorderColor(cls, f.type)
            const fill   = classFillColor(cls, f.type)
            const key    = `feature-${i}`
            const isOpen = expandedKeys.has(key)

            return (
              <View key={i} style={styles.item}>
                <TouchableOpacity
                  style={styles.row}
                  onPress={() => toggleRow(key)}
                  activeOpacity={0.7}
                >
                  <PolygonThumb
                    coords={f.coords}
                    strokeColor={color}
                    fillColor={fill}
                    active={isOpen}
                  />

                  <View style={styles.info}>
                    <Text style={styles.name} numberOfLines={2}>{f.name}</Text>
                    {/* Altitude first and biggest: the one thing a pilot
                        needs from this row at a glance. */}
                    <View style={styles.badgesSplit}>
                      <Text style={styles.altTxt}>{altBadge(f, settings.units)}</Text>
                      <View style={styles.chipsRight}>
                        {/* A restricted area is type "Restricted" and class "Restricted": one pill says it once. */}
                        {f.type && (TYPE_LABEL[f.type] ?? f.type).toLowerCase() !== classLabel(cls).toLowerCase() && <Chip color={color} label={TYPE_LABEL[f.type] ?? f.type} />}
                        {cls && <Chip color={color} label={classLabel(cls)} />}
                      </View>
                    </View>
                    {(() => {
                      // Only the one that matters: the object's top reaches into this layer (below / above is plain from the list).
                      const rel = subject ? subjectVsLayer(subject.figures?.topFt, f) : null
                      return rel === 'Reaches into this layer' ? <Text style={styles.subjectRelWarn}>{rel}</Text> : null
                    })()}
                  </View>

                  <Text style={[styles.chevron, isOpen && styles.chevronOpen]}>›</Text>
                </TouchableOpacity>

                {isOpen && (
                  <View style={styles.expandedContent}>
                    {f.type && <DetailRow label="Type"  value={TYPE_LABEL[f.type] ?? f.type} />}
                    <DetailRow label="Lower" value={limitText(f.lower, f.lower_ft, 'GND', settings.units)} />
                    <DetailRow label="Upper" value={limitText(f.upper, f.upper_ft, '—', settings.units)} />
                    {f.lower_ft != null && f.upper_ft != null && (
                      <DetailRow label="Thickness" value={heightLabel(f.upper_ft - f.lower_ft, settings.units)} />
                    )}
                    {f.frequencies && f.frequencies.length > 0 && (
                      <View style={styles.section}>
                        <Text style={styles.sectionLabel}>Frequencies</Text>
                        {sortFrequencies(f.frequencies).map((fr, fi) => (
                          <View key={fi} style={styles.freqRow}>
                            <Text style={styles.freqVal}>{fr.freq_mhz.toFixed(3)}</Text>
                            {fr.callsign ? (
                              <Text style={styles.freqCs}>{formatCallsign(fr.callsign)}</Text>
                            ) : null}
                            {fr.note ? <Text style={styles.freqCs}> ({fr.note})</Text> : null}
                          </View>
                        ))}
                      </View>
                    )}
                    {!f.frequencies && f.class === 'G' && (
                      <View style={styles.section}>
                        <Text style={styles.sectionLabel}>Frequencies</Text>
                        <Text style={styles.fisHint}>
                          FIS frequency varies by sector — check nearest aerodrome or AIP ENR 2.2
                        </Text>
                      </View>
                    )}
                    {f.remarks ? (
                      <View style={styles.section}>
                        <Text style={styles.sectionLabel}>Remarks</Text>
                        <Text style={styles.remarksText}>{f.remarks}</Text>
                      </View>
                    ) : null}
                  </View>
                )}
              </View>
            )
          })}
          </View>
        </View>
    </NativeSheet>
  )
}

// ── styles ────────────────────────────────────────────────────────────────────
function makeStyles(theme: ScaledTheme) {
 return {
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: {
    backgroundColor:      theme.surfaceSheet,
    borderTopLeftRadius:  theme.radiusLg,
    borderTopRightRadius: theme.radiusLg,
    borderTopWidth:       1,
    borderColor:          theme.borderDefault,
    maxHeight:            '75%',
  },
  sheetHeader: {
    flexDirection:     'row',
    alignItems:        'center',
    justifyContent:    'space-between',
    paddingHorizontal: theme.space4,
    paddingVertical:   theme.space3,
    borderBottomWidth: 1,
    borderBottomColor: theme.borderSubtle,
  },
  countTxt: { color: theme.textPrimary, fontSize: theme.textLg, fontWeight: '700' },
  timeTxt:  { color: theme.textSecondary, fontSize: theme.textSm, marginTop: 2 },
  closeBtn: { padding: theme.space3, minWidth: theme.scale(44), minHeight: theme.scale(44), alignItems: 'center', justifyContent: 'center' },
  closeTxt: { color: theme.textSecondary, fontSize: theme.textLg },
  list:     { paddingBottom: theme.space4 },
  listRow:  { flexDirection: 'row' },
  // The tapped obstacle / landmark above the layers
  subject: {
    paddingHorizontal: theme.space4, paddingVertical: theme.space3,
    borderBottomWidth: 1, borderBottomColor: theme.borderSubtle,
  },
  ground: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: theme.space3 },
  groundTxt: { color: theme.textPrimary, fontSize: theme.textSm, fontWeight: '600' },
  airspaceHere: { color: theme.textSecondary, fontSize: theme.textXs + 1, fontWeight: '700', letterSpacing: 0.8, textTransform: 'uppercase', paddingHorizontal: theme.space4, paddingTop: theme.space3, paddingBottom: theme.space1 },
  subjectIcon:  { fontSize: theme.scale(22), marginRight: theme.space3 },
  // a light plate: most symbols are dark, the card too
  subjectPlate: { marginRight: theme.space3, padding: theme.scale(3), borderRadius: theme.scale(6), backgroundColor: SYMBOL_PLATE_COLOR },
  subjectIconImg: { width: theme.scale(28), height: theme.scale(28) },
  subjectTitle: { color: theme.textPrimary, fontSize: theme.textLg, fontWeight: '700' },
  subjectSub:   { color: theme.textSecondary, fontSize: theme.textSm, marginTop: theme.scale(2), textTransform: 'capitalize' },
  subjectRow:   { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', paddingVertical: theme.scale(3) },
  subjectLabel: { color: theme.textSecondary, fontSize: theme.textSm },
  // Same type as the airspace rows' altitude range (altTxt), so an obstacle's figures read like the layers' limits.
  subjectValue: { color: theme.textPrimary, fontSize: theme.textLg - 1, fontWeight: '700', fontVariant: ['tabular-nums'] },
  // Descriptive text (a note, a source): regular weight, wrapping beside its label, not a figure
  subjectValuePlain: { color: theme.textPrimary, fontSize: theme.textSm, flex: 1, textAlign: 'right' as const, marginLeft: theme.space3 },
  subjectRelWarn: { color: '#f59f00' },
  // alignSelf: flex-start -- the rows column must keep its natural height;
  // stretching to the strip (whose height is measured from this column)
  // creates a feedback loop that grows the content until something caps it.
  rowsCol:  { flex: 1, alignSelf: 'flex-start' as const },

  item: { borderBottomWidth: 1, borderBottomColor: theme.borderSubtle },
  row: {
    flexDirection:     'row',
    alignItems:        'center',
    minHeight:         theme.scale(64),
    paddingVertical:   theme.space3,
    paddingHorizontal: theme.space4,
    gap:               theme.space3,
  },
  info:   { flex: 1, minWidth: 0, gap: theme.scale(4) },
  name:   { color: theme.textPrimary, fontSize: theme.textMd - 1, fontWeight: '600' },
  badges: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space2 },
  // Altitude range left, type / class chips right-aligned. On a narrow phone (iPhone SE) at a large text size they do not fit on one line:
  // the chips then wrap below the altitude range (still right-aligned) instead of running off the edge.
  badgesSplit: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: theme.space2, rowGap: theme.scale(4) },
  chipsRight:  { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space2, marginLeft: 'auto', flexShrink: 1 },

  badge: {
    borderWidth: 1, borderRadius: 4,
    paddingHorizontal: theme.scale(6), paddingVertical: theme.scale(2),
  },
  badgeTxt: { fontSize: theme.textSm, fontWeight: '700' },

  // Altitude range: the most prominent text of the row.
  altTxt:  { fontSize: theme.textLg - 1, fontWeight: '700', color: theme.textPrimary, fontVariant: ['tabular-nums'] },
  dateTxt: { fontSize: theme.textSm, fontWeight: '600', color: theme.textSecondary },

  chevron:     { color: theme.textSecondary, fontSize: theme.scale(24), paddingHorizontal: theme.space1 },
  chevronOpen: { transform: [{ rotate: '90deg' }] },

  expandedContent: {
    paddingHorizontal: theme.space4 + 44 + theme.space3,
    paddingBottom:     theme.space3,
    gap:               2,
  },
  section: {
    marginTop:  theme.space2,
    gap:        2,
  },
  sectionLabel: {
    color:      theme.textSecondary,
    fontSize:   theme.textSm,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing:  0.5,
    marginBottom:   2,
  },
  freqRow: {
    flexDirection: 'row',
    gap:           theme.space2,
    paddingVertical: 1,
  },
  freqVal: {
    color:      theme.accentBlue,
    fontSize:   theme.textMd,
    fontWeight: '700',
    minWidth:   theme.scale(68),
  },
  freqCs: {
    color:    theme.textSecondary,
    fontSize: theme.textSm,
    flexShrink: 1,
  },
  remarksText: {
    color:      theme.textSecondary,
    fontSize:   theme.textSm,
    lineHeight: theme.scale(18),
  },
  fisHint: {
    color:      theme.textMuted,
    fontSize:   theme.textSm,
    fontStyle:  'italic',
    lineHeight: theme.scale(18),
  },
  notamText: {
    color:      theme.textSecondary,
    fontSize:   theme.textSm,
    lineHeight: theme.scale(18),
    marginTop:  2,
  },
} as const
}
