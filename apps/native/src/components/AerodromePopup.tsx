/**
 * AerodromePopup — modal popup for aerodrome features tapped on the map.
 *
 * Native port of web's weather-dashboard-style redesign (see web's
 * AerodromePopup.tsx doc comment / commit 375e2de): Info / Wx / NOTAMs tabs,
 * graphical wind compass + speed dial (WindGauges.tsx), cloud-layer altitude
 * chart (CloudProfile.tsx), hour-by-hour decoded TAF table (TafTimeline.tsx),
 * plain-English METAR narrative, nearest-station METAR/TAF fallback, and a
 * multi-runway picker for which runway the compass shows. All formatting/
 * tone/fallback logic (@open-vfr/shared/{wxFormat,wxStations,fetchWx,
 * parseTaf,runwayWind}) is shared verbatim with web -- only the rendering
 * primitives (View/Text/Svg instead of div/svg/CSS modules) differ.
 */

import { aerodromeTypeLabel } from '@open-vfr/shared/waypointLabels'
import { pprBadge, pprExplain, pprModeOf } from '@open-vfr/shared/pprMode'
import { aerodromeActivityBadges, isOsmStrip, OSM_STRIP_NOTE } from '@open-vfr/shared/aerodromeSymbol'
import { splitPhoneNumbers } from '@open-vfr/shared/phoneTextSegments'
import React, { useEffect, useState } from 'react'
import { aerodromeFuelLabel } from '@open-vfr/shared/fuelTypes'
import { formatCallsign } from '@open-vfr/shared/callsignFormat'
import { queryAirspaceAtPoint } from '@open-vfr/shared/airspaceQuery'
import { serviceLabel, sortFrequencies } from '@open-vfr/shared/radioFrequencies'
import { airspaceUnitFrequencies, type AirspaceUnitFrequency } from '@open-vfr/shared/airspaceUnits'
import { loadTileGeoJson } from '../utils/geoJsonCache'
import { tileUrlReady } from '../config'
import * as Application from 'expo-application'
import { buildReportProblemMailto, REPORT_PROBLEM_EMAIL } from '@open-vfr/shared/reportProblem'
import { openExternal } from '../utils/openExternal'
import { updateForReport } from '../appUpdates'
import { getCachedTileManifest } from '@open-vfr/shared/tileManifest'
import { AppIcon } from './AppIcon'
import { RouteActionPill } from './RouteActionPill'
import {
  View, Text, ScrollView, TouchableOpacity, Pressable, Platform,
} from 'react-native'
import { theme, useScaledTheme, useThemedStyles, type ScaledTheme } from '../styles/theme'
import { computeRunwayWind, fmtRunwayWindShort, type RunwayWindEnd } from '@open-vfr/shared/runwayWind'
import { runwayDeclaredLines, type DeclaredDistances, type RunwayThreshold } from '@open-vfr/shared/runwayDistances'
import { sunriseSunset, fmtSunTime } from '@open-vfr/shared/sunCalc'
import { periodLabel } from '@open-vfr/shared/notamView'
import { aerodromeClosure, closureInWindow, closureLabel, closureWhen } from '@open-vfr/shared/aerodromeClosure'
import { computeAtcStatus, anyNotamAtcRelated, anyNotamHoursChangeRelated } from '@open-vfr/shared/atcStatus'
import type { NotamItem } from '@open-vfr/shared/fetchNotam'
import type { RoutePoint } from '@open-vfr/shared/notamRouteFilter'
import { useAerodromeBriefing } from '../hooks/useAerodromeBriefing'
import { useSettingsContext } from '../context/SettingsContext'
import { deriveWxDisplay } from '../utils/deriveWxDisplay'
import { Section, FR_COLOR } from './AerodromeBriefShared'
import AerodromeWxSection from './AerodromeWxSection'
import AerodromeNotamSection, { useNotamLists, type RegionalNotamStatus } from './AerodromeNotamSection'
import { NativeSheet } from './NativeSheet'
import LocalInfoSection from './LocalInfoSection'
import ChartsSection from './ChartsSection'
import type { LocalInfo } from '@open-vfr/shared/aerodromeDetails'
import { setCircuitFocus, useCircuitFocus } from '../utils/circuitFocus'
import { setRelevantAerodrome } from '../utils/relevantAerodrome'
import { CIRCUIT_FOCUS_COLOR } from '@open-vfr/shared/featureColors'

interface Frequency {
  service:  string
  freq_mhz: number
  callsign: string
}

/** One runway end (`runways[].thresholds[]`): an end without a surveyed threshold has only its designator. See @open-vfr/shared/runwayDistances. */
type Threshold = RunwayThreshold

interface Runway {
  designator: string
  length_m?: number
  surface?: string
  thresholds?: Threshold[]
  lighting?: string[]
  visual_approach_aids?: string[]
  /** Strip level (the shortest over both ends); per-end values are on the thresholds. */
  declared_distances?: DeclaredDistances | null
}

interface HoursEntry {
  day: string | null
  start: string | null
  end: string | null
  sunrise: boolean
  sunset: boolean
  by_notam: boolean
  remarks: string
}

const LIGHTING_LABEL: Record<string, string> = {
  REIL: 'REIL', REL: 'REL', EDGE: 'Edge', CENTERLINE: 'Centerline',
  TDZ: 'TDZ', TAXI_LEAD_OFF: 'Taxi Lead-off', TAXI_LEAD_ON: 'Taxi Lead-on',
  LAHSO: 'LAHSO', ALS: 'ALS', THRESHOLD: 'Threshold', OTHER: 'Lighting',
}

const VASI_LABEL: Record<string, string> = {
  VASI: 'VASI', PAPI: 'PAPI', TRI_COLOR_VASI: 'Tri-Color VASI',
  PULSATING_VASI: 'Pulsating VASI', AOES: 'AOES', OTHER: 'Visual Aid',
}

const HANDLING_LABEL: Record<string, string> = {
  CARGO: 'Cargo', DE_ICING: 'De-Icing', MAINTENANCE: 'Maintenance',
  SECURITY: 'Security', SHELTER: 'Shelter', OTHER: 'Handling',
}

const PASSENGER_LABEL: Record<string, string> = {
  BANK: 'Bank', POST: 'Post', CUSTOMS: 'Customs', LODGING: 'Lodging',
  MEDICAL: 'Medical', RESTAURANT: 'Restaurant', SANITATION: 'Sanitation',
  TRANSPORTATION: 'Transport', LAUNDRY: 'Laundry', CAMPING: 'Camping', OTHER: 'Facility',
}

const DAY_LABEL: Record<string, string> = {
  MON: 'Mon', TUE: 'Tue', WED: 'Wed', THU: 'Thu', FRI: 'Fri', SAT: 'Sat', SUN: 'Sun',
}

function fmtHoursEntry(h: HoursEntry): string {
  const day = h.day ? DAY_LABEL[h.day] ?? h.day : 'Daily'
  let time: string
  if (h.by_notam) time = 'By NOTAM'
  else if (h.sunrise && h.sunset) time = 'SR–SS'
  else if (h.sunrise && h.end) time = `SR–${h.end}`
  else if (h.start && h.sunset) time = `${h.start}–SS`
  else if (h.start && h.end) time = `${h.start}–${h.end}`
  else time = '—'
  return `${day}  ${time}`
}

/** Same severity-tier colours as GaugesBar's in-flight crosswind gauge (theme.statusOk/Warn/Danger). */
function xwindColor(sev: RunwayWindEnd['crosswindSeverity']): string {
  if (sev === 'strong') return theme.statusDanger
  if (sev === 'moderate') return theme.statusWarn
  if (sev === 'calm') return theme.statusOk
  return theme.textFaint
}

export interface AerodromeFeatureProps {
  icao:         string
  /** Experimental aerodrome details: curated local information (circuits, rules, holdings, ...). */
  local?:       LocalInfo
  /** Chart symbol class; 'closed' = permanently closed (openAIP, or a curated decision). */
  ad_use?:      string
  /** Not in the official sources: added from a club or the airfield owner. */
  unofficial?:  boolean
  /** 'osm': an unverified strip only OpenStreetMap knows (isOsmStrip). */
  source?:      string
  /** Activities at the field (data pipeline flags, aerodromeActivityBadges). */
  parachuting?: boolean
  model_flying?: boolean
  name:         string
  type?:        string
  elevation_ft?: number
  /** 'terrain': no source gives a usable figure, this one is read from the terrain model. */
  elevation_src?: string
  frequencies?: Frequency[]
  fuel?:        string[]
  ppr?:         boolean
  /** always | conditional | none | unknown (see @open-vfr/shared/pprMode); absent in older data. */
  ppr_mode?:    string
  ppr_remarks?: string[]
  runways?:     Runway[]
  /** Derived at data-prep time: true if any frequency has service === 'TWR'. */
  towered?:     boolean
  hours_of_operation?:   HoursEntry[]
  handling_facilities?:  string[]
  passenger_facilities?: string[]
  /** WGS84 coordinates, needed for the sunrise/sunset-based ATC status calc
   *  and the METAR/TAF nearest-station fallback distance search. */
  lng?: number
  lat?: number
}

interface Props {
  feature: AerodromeFeatureProps | null
  /** Selected aircraft's maximum demonstrated crosswind (kt); 0 / undefined = not set. */
  maxCrosswindKts?: number
  onClose: () => void
  /**
   * Reports the current wind-derived per-end favored/severity state so
   * AviationMap's 'runway-threshold-label' layer can highlight the same
   * favored runway end shown here (see MapScreen's runwayWindHighlight
   * state) — not just inside this modal. Called with an empty array to
   * clear whenever there's no usable wind, and on every icao change (this
   * modal is reused across selections, not remounted, so the clear can't
   * rely on unmount alone — see the effect below).
   */
  onRunwayWind?: (icao: string, ends: RunwayWindEnd[]) => void
  /** FIR-wide NOTAMs (unfiltered) + the planned route -- forwarded straight
   *  to AerodromeNotamSection's own "Other NOTAMs" section (see its doc
   *  comment). Undefined = section omitted, same as before this capability
   *  existed. */
  regionalNotams?: NotamItem[]
  /** Whether the latest regional NOTAM request failed (the list is then the last good one), its age, and a retry. */
  regionalStatus?: RegionalNotamStatus
  routeWaypoints?: RoutePoint[]
  /** Route action in the header: on the ground add to / start the route,
   *  in flight Direct To / Take shortcut. `short` is the pill text, `label`
   *  the full description (accessibility). Closes the popup after. */
  routeAction?: { short: string; label: string; icon: 'add' | 'planeFilled'; onPress: () => void }
}

export function AerodromePopup({ feature, maxCrosswindKts, onClose, onRunwayWind, regionalNotams, regionalStatus, routeWaypoints, routeAction }: Props) {
  const scaledTheme = useScaledTheme()
  const styles = useThemedStyles(makeStyles)
  const runwayStyles = useThemedStyles(makeRunwayStyles)
  const { settings, update } = useSettingsContext()
  const isHome = !!feature?.icao && settings.homeAirfield.toUpperCase() === feature.icao.toUpperCase()
  // Hooks must be declared before any conditional return (Rules of Hooks)
  const [activeTab, setActiveTab] = useState<'info' | 'wx' | 'notam'>('info')
  const pprMode = pprModeOf(feature)
  // Which wx tab is displayed -- see AerodromeWxSection.tsx's doc comment.
  // Reset alongside activeTab on every feature change (this modal is
  // reused across selections, not remounted).
  const [wxSource, setWxSource] = useState<'metar' | 'station'>('metar')

  const { wx, wxLoading, wxSourceName, ambientWx, notams, nowNotams, nowNote, notamPeriod, notamLoading, wxFetchFailed, notamFetchFailed, notamFetchedAt, retryNotams, notamNoIcao } =
    useAerodromeBriefing(feature?.icao ?? null, feature?.lat, feature?.lng)
  // Badge counts what the NOTAMs tab lists (after the VFR-only filter).
  const ownNotamCount = useNotamLists({ notams }).notams.length

  useEffect(() => {
    setActiveTab('info')
    setWxSource('metar')
  }, [feature?.icao])

  // METAR whenever there is a METAR/TAF (own or the nearest station's); the Weather station tab only when
  // there is none anywhere, instead of an empty METAR panel. Decided once per loaded answer, so a manual
  // pick the user made for this aerodrome stays.
  useEffect(() => {
    if (wxLoading) return
    // Both ways: on an aerodrome change this first runs with the previous aerodrome's (stale) answer, which
    // may have been empty; the run when this one's answer arrives must put METAR back.
    setWxSource(!wx?.metar && !wx?.taf ? 'station' : 'metar')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wxLoading, feature?.icao])

  const runways = feature?.runways ?? []
  // Runway focus (experimental aerodrome details). The sheet covers the map, so unlike web the focus outlives it:
  // ended by the map banner (MapScreen) or by opening another aerodrome.
  const circuitFocus = useCircuitFocus()
  const focusOn = (d: string) => circuitFocus?.aerodrome === feature?.icao && circuitFocus?.runway === d
  useEffect(() => {
    if (feature?.icao && circuitFocus && circuitFocus.aerodrome !== feature.icao) setCircuitFocus(null)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feature?.icao])
  // The club reporting points of this aerodrome are drawn from now on (they stay after the sheet closes).
  useEffect(() => { if (feature?.icao) setRelevantAerodrome(feature.icao) }, [feature?.icao])
  const { metar, effectiveWind, allRunwayWindEnds } = deriveWxDisplay(wx, runways, feature?.icao, null, wxSource, ambientWx)

  useEffect(() => {
    if (!onRunwayWind || !feature) return
    const withWind = allRunwayWindEnds.filter((e) => e.headwindKt != null)
    onRunwayWind(feature.icao, withWind)
    return () => onRunwayWind(feature.icao, [])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feature?.icao, JSON.stringify(allRunwayWindEnds)])

  // Units of the airspace the aerodrome lies in (approach / information), shown apart from its own frequencies
  const [unitFreqs, setUnitFreqs] = useState<AirspaceUnitFrequency[]>([])
  useEffect(() => {
    let live = true
    setUnitFreqs([])
    if (feature?.lat == null || feature?.lng == null) return
    const { lat, lng } = feature
    tileUrlReady('airspace')
      .then((key) => queryAirspaceAtPoint(lng, lat, { key, load: () => loadTileGeoJson('airspace') }))
      .then((asp) => { if (live) setUnitFreqs(airspaceUnitFrequencies(asp, feature.elevation_ft, feature.frequencies ?? [])) })
      .catch(() => {})
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feature?.icao, feature?.lat, feature?.lng])

  if (!feature) return null

  const freqs   = sortFrequencies(feature.frequencies ?? [])
  const fuel    = feature.fuel ?? []
  const hours     = feature.hours_of_operation ?? []
  const handling  = feature.handling_facilities ?? []
  const passenger = feature.passenger_facilities ?? []

  const sunTimes = feature.lat != null && feature.lng != null
    ? sunriseSunset(feature.lat, feature.lng)
    : { rise: null, set: null }
  const atc = feature.towered ? computeAtcStatus(hours, sunTimes, undefined, { remarks: feature.local?.hoursRemarks, icao: feature.icao }) : null
  const activeNotamTexts = nowNotams
    .filter((n) => {
      const now = Date.now()
      const eff = n.effective ? Date.parse(n.effective) : null
      const exp = n.expires ? Date.parse(n.expires) : null
      if (eff != null && now < eff) return false
      if (exp != null && now > exp) return false
      return true
    })
    .map((n) => n.text)
  const closure = feature.lat != null && feature.lng != null
    ? aerodromeClosure(nowNotams, { lat: feature.lat, lon: feature.lng })
    : null
  const plannedClosure = notamPeriod && feature.lat != null && feature.lng != null
    ? closureInWindow(notams, { lat: feature.lat, lon: feature.lng }, notamPeriod.window.fromMs, notamPeriod.window.toMs)
    : null
  const notamAtcHint = feature.towered && anyNotamAtcRelated(activeNotamTexts)
  const notamHoursHint = feature.towered && anyNotamHoursChangeRelated(activeNotamTexts)
  const atcColor = atc?.status === 'open' ? theme.statusOk : atc?.status === 'closed' ? theme.statusDanger : theme.textFaint

  return (
    <NativeSheet
      isPresented
      onDismiss={onClose}
      testID="aerodrome-sheet"
      contentContainerStyle={styles.body}
      header={(
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <Text style={styles.icao}>{feature.icao}</Text>
            <Text style={styles.name}>{feature.name}</Text>
            {atc && (
              <View style={[styles.atcBadge, { borderColor: atcColor }]}>
                <Text style={[styles.atcBadgeTxt, { color: atcColor }]}>
                  ATC {atc.status === 'open' ? 'Open' : atc.status === 'closed' ? 'Closed' : 'hours?'}
                </Text>
              </View>
            )}
            {feature.ad_use === 'closed' && (
              <Text style={styles.closureBanner}>⛔ Permanently closed — do not plan to land here</Text>
            )}
            {feature.unofficial && (
              <Text style={styles.notamHint}>Unofficial: not in the official sources (club / airfield owner)</Text>
            )}
            {isOsmStrip(feature) && <Text style={styles.notamHint}>⚠ {OSM_STRIP_NOTE}</Text>}
            {aerodromeActivityBadges(feature).map(b => (
              <View key={b.key} style={[styles.atcBadge, { borderColor: theme.textSecondary }]}>
                <Text style={[styles.atcBadgeTxt, { color: theme.textSecondary }]}>{b.label}</Text>
              </View>
            ))}
            {closure && (
              <Text style={styles.closureBanner}>⛔ {closureLabel(closure)} — see NOTAMs</Text>
            )}
            {plannedClosure && notamPeriod && (
              <Text style={styles.closureBanner}>⛔ Planned flight, {periodLabel(notamPeriod.window)}: {closureWhen(plannedClosure, notamPeriod.window.fromMs)} — see NOTAMs</Text>
            )}
            {nowNote && <Text style={styles.notamHint}>⚠ {nowNote}</Text>}
            {notamAtcHint && (
              <Text style={styles.notamHint}>⚠ Active NOTAM may affect ATC/tower — see NOTAMs</Text>
            )}
            {notamHoursHint && (
              <Text style={styles.notamHint}>⏰ Active NOTAM may have changed opening hours — see NOTAMs</Text>
            )}
          </View>
          <View style={styles.headerActions}>
            {routeAction && feature.lat != null && feature.lng != null && (
              <RouteActionPill action={routeAction} onDone={onClose} testID="aerodrome-route-action" />
            )}
            {!!feature.icao && (
              <TouchableOpacity
                onPress={() => update({ homeAirfield: isHome ? '' : feature.icao.toUpperCase() })}
                style={styles.closeBtn}
                accessibilityLabel={isHome ? 'Home airfield (tap to clear)' : 'Set as home airfield'}
              >
                <AppIcon name={isHome ? 'homeFilled' : 'home'} size={20} color={isHome ? theme.accentBlue : theme.textMuted} />
              </TouchableOpacity>
            )}
            <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
              <AppIcon name="close" size={22} color={theme.textMuted} />
            </TouchableOpacity>
          </View>
        </View>
      )}
      fixedTop={(
        <View style={styles.tabBar}>
          <TabBtn label="Info" active={activeTab === 'info'} onPress={() => setActiveTab('info')} />
          <TabBtn
            label="Weather"
            active={activeTab === 'wx'}
            onPress={() => setActiveTab('wx')}
            dotColor={metar?.flightRule ? FR_COLOR[metar.flightRule] : undefined}
          />
          <TabBtn
            label="NOTAMs"
            active={activeTab === 'notam'}
            onPress={() => setActiveTab('notam')}
            count={!notamLoading && ownNotamCount > 0 ? ownNotamCount : undefined}
          />
        </View>
      )}
    >
          {/* ── Info tab ─────────────────────────────────────────────── */}
          {activeTab === 'info' && (
            <>
              {feature.elevation_ft !== undefined && (
                <Row label="Elevation" value={`${feature.elevation_ft} ft AMSL${feature.elevation_src === 'terrain' ? ' (terrain model)' : ''}`} />
              )}
              {feature.type && <Row label="Type" value={aerodromeTypeLabel(feature.type)} />}
              {pprBadge(pprMode) && (
                <View style={styles.badge}>
                  <Text style={styles.badgeTxt}>{pprExplain(pprMode)}</Text>
                </View>
              )}
              {(feature.ppr_remarks ?? []).map((r, i) => (
                <Text key={i} style={styles.remark}>
                  {/* Phone numbers in the remark are tappable (e.g. the number to call for PPR). */}
                  {splitPhoneNumbers(r).map((s, j) =>
                    s.kind === 'phone'
                      ? <Text key={j} style={styles.phoneLink} onPress={() => openExternal(`tel:${s.tel}`, 'the phone app', s.text)}>{s.text}</Text>
                      : <Text key={j}>{s.text}</Text>)}
                </Text>
              ))}

              {/* Sunrise / Sunset */}
              <Section title="Sun (UTC)">
                <View style={runwayStyles.desigRow}>
                  <Text style={styles.value}>Sunrise {fmtSunTime(sunTimes.rise)}   Sunset {fmtSunTime(sunTimes.set)}</Text>
                </View>
              </Section>

              {freqs.length > 0 && (
                <Section title="Frequencies">
                  {freqs.map((f, i) => (
                    <Row
                      key={i}
                      label={`${serviceLabel(f.service, f.callsign)}${f.callsign ? ` — ${formatCallsign(f.callsign)}` : ''}`}
                      value={f.freq_mhz.toFixed(3)}
                    />
                  ))}
                </Section>
              )}

              {unitFreqs.length > 0 && (
                <Section title="Airspace frequencies">
                  {unitFreqs.map((f, i) => (
                    <Row
                      key={i}
                      label={`${serviceLabel(f.service, f.callsign)} — ${formatCallsign(f.callsign)} (${f.airspace})`}
                      sub={f.note}
                      value={f.freq_mhz.toFixed(3)}
                    />
                  ))}
                </Section>
              )}

              {fuel.length > 0 && (
                <Section title="Fuel">
                  <Text style={styles.value}>{fuel.map(aerodromeFuelLabel).join(', ')}</Text>
                </Section>
              )}

              {runways.length > 0 && (
                <Section title="Runways">
                  {runways.map((r, i) => {
                    const windEnds = r.thresholds ? computeRunwayWind(r.thresholds, effectiveWind) : []
                    const hasWind = windEnds.some((e) => e.headwindKt != null)
                    return (
                      <View key={i} style={{ marginBottom: scaledTheme.space2, paddingBottom: scaledTheme.space1 }}>
                        {windEnds.length > 0 ? (
                          <View style={runwayStyles.desigRow}>
                            {windEnds.map((e, j) => (
                              <React.Fragment key={e.designator}>
                                {j > 0 && <Text style={runwayStyles.slash}>/</Text>}
                                <Pressable
                                  disabled={!feature?.icao}
                                  accessibilityRole="button"
                                  accessibilityState={{ selected: focusOn(e.designator) }}
                                  accessibilityLabel={`Runway ${e.designator}: show only its circuits on the map`}
                                  onPress={() => feature?.icao && setCircuitFocus(focusOn(e.designator) ? null : { aerodrome: feature.icao, runway: e.designator })}
                                  style={[
                                    runwayStyles.desigPill,
                                    { borderColor: xwindColor(e.crosswindSeverity) },
                                    e.favored ? { backgroundColor: theme.accentGreen, borderColor: theme.accentGreen } : null,
                                    focusOn(e.designator) ? runwayStyles.desigFocused : null,
                                  ]}>
                                  <Text style={[runwayStyles.desigTxt, e.favored ? { color: theme.onAccentGreen } : null]}>{e.designator}</Text>
                                </Pressable>
                              </React.Fragment>
                            ))}
                            <Text style={runwayStyles.detail}>
                              {[r.length_m ? `${r.length_m} m` : null, r.surface ?? null].filter(Boolean).join(' · ')}
                            </Text>
                          </View>
                        ) : (
                          <Row
                            label={r.designator}
                            value={[r.length_m ? `${r.length_m} m` : null, r.surface ?? null].filter(Boolean).join(' · ')}
                          />
                        )}
                        {hasWind && (
                          <View style={runwayStyles.windRow}>
                            {windEnds.map((e) => e.headwindKt != null && (
                              <Text key={e.designator} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}
                                style={[runwayStyles.windTxt, { color: xwindColor(e.crosswindSeverity) }]}>
                                {e.designator}: {fmtRunwayWindShort(e)}
                              </Text>
                            ))}
                          </View>
                        )}
                        {((r.visual_approach_aids?.length ?? 0) > 0 || (r.lighting?.length ?? 0) > 0) && (
                          <Text style={styles.muted}>
                            {[...(r.visual_approach_aids ?? []).map(v => VASI_LABEL[v] ?? v),
                              ...(r.lighting ?? []).map(l => LIGHTING_LABEL[l] ?? l)].join(', ')}
                          </Text>
                        )}
                        {/* One line per end when the data has per-end values ("09: TORA 600 · LDA 625 m · THR displaced 75 m"), else the strip line. */}
                        {runwayDeclaredLines(r).map((l, i) => (
                          <Text key={`${i}:${l.designator ?? 'strip'}`} style={styles.muted}>{l.text}</Text>
                        ))}
                      </View>
                    )
                  })}
                </Section>
              )}

              <LocalInfoSection info={feature?.local} icao={feature?.icao} />

              <ChartsSection icao={feature?.icao} onShowOnMap={onClose} />

              {hours.length > 0 && (
                <Section title="Hours of Operation">
                  {hours.map((h, i) => (
                    <Row key={i} label={fmtHoursEntry(h)} value={h.remarks ?? ''} />
                  ))}
                </Section>
              )}

              {(handling.length > 0 || passenger.length > 0) && (
                <Section title="Facilities">
                  <Text style={styles.value}>
                    {[...handling.map(h => HANDLING_LABEL[h] ?? h),
                      ...passenger.map(p2 => PASSENGER_LABEL[p2] ?? p2)].join(', ')}
                  </Text>
                </Section>
              )}

              <Pressable
                onPress={() => {
                  openExternal(buildReportProblemMailto({
                    appUpdate: updateForReport(),
                    icao: feature?.icao, localId: (feature as { local_id?: string | null } | undefined)?.local_id, name: feature?.name, appVersion: Application.nativeApplicationVersion,
                    platform: Platform.OS, dataGeneratedAt: getCachedTileManifest()?.generated_at,
                  }), 'the mail app', `Write to ${REPORT_PROBLEM_EMAIL} instead.`)
                }}
                accessibilityRole="link"
                accessibilityLabel="Report incorrect or missing information"
                hitSlop={{ top: 8, bottom: 8 }}
                testID="report-problem"
              >
                <View style={styles.reportRow}>
                  <AppIcon name="report" size={16} color={theme.textSecondary} />
                  <Text style={styles.reportLink}>Report incorrect or missing information</Text>
                </View>
              </Pressable>
            </>
          )}

          {/* ── Wx tab ───────────────────────────────────────────────── */}
          {activeTab === 'wx' && (
            <AerodromeWxSection
              // A new aerodrome starts with empty OAT / QNH and runway choice (not the previous one's).
              key={feature.icao}
              icao={feature.icao}
              maxCrosswindKts={maxCrosswindKts}
              lat={feature.lat}
              lng={feature.lng}
              elevationFt={feature.elevation_ft}
              runways={runways}
              wx={wx}
              ambientWx={ambientWx}
              wxSource={wxSource}
              onSourceChange={setWxSource}
              wxLoading={wxLoading}
              wxSourceName={wxSourceName}
              wxFetchFailed={wxFetchFailed}
            />
          )}

          {/* ── NOTAMs tab ───────────────────────────────────────────── */}
          {activeTab === 'notam' && (
            <AerodromeNotamSection
              notams={notams}
              notamLoading={notamLoading}
              notamFetchFailed={notamFetchFailed}
              notamFetchedAt={notamFetchedAt}
              onRetryNotams={retryNotams}
              notamNoIcao={notamNoIcao}
              regionalNotams={regionalNotams}
              regionalStatus={regionalStatus}
              routeWaypoints={routeWaypoints}
              centre={feature.lat !== undefined && feature.lng !== undefined ? { lat: feature.lat, lng: feature.lng } : undefined}
              icao={feature.icao}
            />
          )}
    </NativeSheet>
  )
}

function TabBtn({ label, active, onPress, dotColor, count }: {
  label: string; active: boolean; onPress: () => void; dotColor?: string; count?: number
}) {
  const tabStyles = useThemedStyles(makeTabStyles)
  return (
    <TouchableOpacity style={[tabStyles.tab, active ? tabStyles.tabActive : null]} onPress={onPress}>
      <View style={tabStyles.tabInner}>
        {dotColor && <View style={[tabStyles.dot, { backgroundColor: dotColor }]} />}
        <Text style={[tabStyles.tabTxt, active ? tabStyles.tabTxtActive : null]} numberOfLines={1}>{label}</Text>
        {count != null && (
          <View style={tabStyles.count}>
            <Text style={tabStyles.countTxt}>{count}</Text>
          </View>
        )}
      </View>
    </TouchableOpacity>
  )
}

function Row({ label, value, sub }: { label: string; value: string; sub?: string }) {
  const rowStyles = useThemedStyles(makeRowStyles)
  return (
    <View style={rowStyles.row}>
      <Text style={rowStyles.label}>{label}{sub ? `\n${sub}` : ''}</Text>
      <Text style={rowStyles.value}>{value}</Text>
    </View>
  )
}

function makeStyles(theme: ScaledTheme) {
 return {
  backdrop: {
    flex:            1,
    backgroundColor: 'rgba(0,0,0,0.4)',
  },
  sheet: {
    backgroundColor: theme.surfaceSheet,
    borderTopLeftRadius:  theme.radiusLg,
    borderTopRightRadius: theme.radiusLg,
    borderTopWidth:  1,
    borderColor:     theme.borderDefault,
    maxHeight:       '80%',
  },
  header: {
    flexDirection:   'row',
    alignItems:      'flex-start',
    justifyContent:  'space-between',
    padding:         theme.space4,
    borderBottomWidth: 1,
    borderBottomColor: theme.borderSubtle,
  },
  headerLeft: {
    flex: 1,
  },
  icao: {
    color:      theme.textPrimary,
    fontSize:   theme.textLg,
    fontWeight: '800',
    letterSpacing: 1,
  },
  name: {
    color:    theme.textSecondary,
    fontSize: theme.textSm,
    marginTop: 2,
  },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: theme.space1 },
  closeBtn: {
    width: 36, height: 36, alignItems: 'center', justifyContent: 'center',
  },
  routeActionBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 3,
    paddingHorizontal: theme.space2, paddingVertical: theme.space1,
    height: 32,
    borderRadius: theme.radiusFull, backgroundColor: theme.accentBlue,
  },
  routeActionTxt: { color: '#0b1220', fontSize: theme.textXs, fontWeight: '700' },
  tabBar: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: theme.borderSubtle,
  },
  atcBadge: {
    alignSelf:       'flex-start',
    borderWidth:     1,
    borderRadius:    theme.radiusSm,
    paddingHorizontal: theme.space2,
    paddingVertical:   1,
    marginTop:       4,
  },
  atcBadgeTxt: {
    fontSize:   theme.textXs,
    fontWeight: '700',
  },
  closureBanner: {
    color:    theme.statusDanger,
    fontSize: theme.textXs,
    fontWeight: '700',
    marginTop: 3,
    maxWidth: 260,
  },
  notamHint: {
    color:    theme.statusWarn,
    fontSize: theme.textXs,
    fontWeight: '600',
    marginTop: 3,
    maxWidth: 260,
  },
  closeTxt: {
    color:    theme.textMuted,
    fontSize: theme.textMd,
  },
  body: {
    padding: theme.space4,
    gap:     theme.space2,
  },
  badge: {
    alignSelf:       'flex-start',
    backgroundColor: 'rgba(220,100,0,0.15)',
    borderRadius:    theme.radiusSm,
    paddingHorizontal: theme.space2,
    paddingVertical:   2,
    borderWidth:     1,
    borderColor:     'rgba(220,100,0,0.4)',
  },
  reportRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space2, marginTop: theme.space3, marginBottom: theme.space2 },
  reportLink: { color: theme.textSecondary, fontSize: 12, textDecorationLine: 'underline', flexShrink: 1 },
  badgeTxt: {
    color:    '#dc6400',
    fontSize: theme.textXs,
    fontWeight: '600',
  },
  remark: {
    color:    theme.textMuted,
    fontSize: theme.textXs,
  },
  phoneLink: {
    color: theme.accentBlue,
    textDecorationLine: 'underline',
  },
  value: {
    color:    theme.textPrimary,
    fontSize: theme.textSm,
  },
  muted: {
    color:    theme.textSecondary,
    fontSize: theme.textSm,
    fontStyle: 'italic',
  },
  frBadge: {
    alignSelf:       'flex-start',
    borderWidth:     1.5,
    borderRadius:    theme.radiusSm,
    paddingHorizontal: theme.space3,
    paddingVertical:   4,
    marginBottom:    theme.space2,
  },
  frTxt: {
    fontSize:   theme.textMd,
    fontWeight: '800',
    letterSpacing: 1,
  },
  rawMetar: {
    color:      theme.textSecondary,
    fontSize:   12,
    marginTop:  theme.space2,
    fontFamily: 'monospace',
    lineHeight: 17,
  },
  tafToggle: {
    marginTop: theme.space2,
  },
  tafToggleTxt: {
    color:    theme.accentBlue,
    fontSize: theme.textMd,
    fontWeight: '700',
  },
  tafText: {
    color:      theme.textSecondary,
    fontSize:   12,
    marginTop:  theme.space1,
    fontFamily: 'monospace',
    lineHeight: 17,
  },
  notamRow: {
    gap:          3,
    paddingVertical: theme.space2,
    borderBottomWidth: 1,
    borderBottomColor: theme.borderSubtle,
  },
  notamId: {
    color:      theme.accentBlue,
    fontSize:   theme.textMd,
    fontWeight: '700',
  },
  notamDate: {
    color:    theme.textSecondary,
    fontSize: theme.textXs,
  },
  notamText: {
    color:    theme.textSecondary,
    fontSize: theme.textSm,
    lineHeight: 17,
    marginTop: 2,
  },
} as const
}

function makeTabStyles(theme: ScaledTheme) {
 return {
  tab: {
    flex: 1,
    minWidth: 0,            // a slot never grows with its content: a long label or the count badge must shrink, not spill
    paddingHorizontal: 2,
    paddingVertical: theme.space2,
    alignItems: 'center',
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  tabActive: {
    borderBottomColor: theme.accentBlue,
  },
  tabInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    maxWidth: '100%',
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  tabTxt: {
    color:    theme.textSecondary,
    fontSize: theme.textSm,
    fontWeight: '700',
    flexShrink: 1,
  },
  tabTxtActive: {
    color: theme.textPrimary,
  },
  count: {
    backgroundColor: theme.surfaceHover,
    borderRadius: theme.radiusFull,
    paddingHorizontal: 6,
    minWidth: 18,
    alignItems: 'center',
    flexShrink: 0,
  },
  countTxt: {
    color: theme.textPrimary,
    fontSize: 11,
    fontWeight: '800',
  },
} as const
}

function makeRunwayStyles(theme: ScaledTheme) {
 return {
  desigRow: {
    flexDirection: 'row',
    alignItems:    'center',
    gap:           6,
    flexWrap:      'wrap',
  },
  desigPill: {
    borderWidth:   1,
    borderRadius:  6,
    minWidth:      36,
    alignItems:    'center',
    paddingHorizontal: 9,
    paddingVertical:   5,
  },
  // Runway end whose circuits alone are shown on the map (experimental aerodrome details)
  desigFocused: {
    borderWidth: 2,
    borderColor: CIRCUIT_FOCUS_COLOR,
  },
  desigTxt: {
    color:      theme.textPrimary,
    fontSize:   theme.textSm,
    fontWeight: '700',
  },
  slash: {
    color:    theme.textSecondary,
    fontSize: theme.textSm,
  },
  detail: {
    color:    theme.textSecondary,
    fontSize: theme.textSm,
    marginLeft: theme.space2,
    flexShrink: 1,
  },
  // One line per runway end ("17: 8 kt head · 9 kt cross from right · gusts 13 / 15"); it shrinks a
  // little on a narrow screen or a large UI scale rather than breaking mid-item.
  windRow: {
    marginTop: theme.space1,
    gap:       2,
  },
  windTxt: {
    fontSize: theme.textSm,
    fontWeight: '700',
  },
} as const
}

function makeRowStyles(theme: ScaledTheme) {
 return {
  row: {
    flexDirection:  'row',
    justifyContent: 'space-between',
    paddingVertical: 3,
    gap:            theme.space2,
  },
  label: {
    color:    theme.textSecondary,
    fontSize: theme.textSm,
    flex:     1,
  },
  value: {
    color:      theme.textPrimary,
    fontSize:   theme.textSm,
    fontWeight: '600',
    textAlign:  'right',
    flexShrink: 1,
  },
} as const
}
