/**
 * MapScreen — full-screen map with aviation overlays and GPS instruments.
 *
 * Tap  aerodrome  → AerodromePopup
 * Tap  airspace   → AirspacePopup
 * Long-press      → add waypoint to route
 * Layers button   → MapDisplaySheet (ceiling + per-class airspace + points)
 * Go Flying       → GPS tracking + screen keep-awake
 */

import { GROUP_INFO_KEY, groupRows, type GroupInfo } from '@open-vfr/shared/pointSymbolStyle'
import { landmarkKind } from '@open-vfr/shared/snapLabels'
import { obstacleFigures, landmarkFigures } from '@open-vfr/shared/obstaclePopup'
import { withTimeout } from '@open-vfr/shared/promiseTimeout'
import React, { useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { View, TouchableOpacity, Text, Alert, TextInput, ScrollView, useWindowDimensions, Linking } from 'react-native'
import { useContentInsets } from '../hooks/useContentInsets'
import * as KeepAwake from 'expo-keep-awake'
import type { Feature, FeatureCollection, Point } from 'geojson'

import { AviationMap, type ProfileCursor } from '../components/AviationMap'
import { MapDisplaySheet, LAYER_DEFAULTS } from '../components/MapDisplaySheet'
import { VicinityBriefSheet } from '../components/VicinityBriefSheet'
import { FindDestinationSheet } from '../components/FindDestinationSheet'
import { useWeatherAlongRoute } from '../hooks/useWeatherAlongRoute'
import { windOverlayAltitude } from '@open-vfr/shared/windGrid'
import type { LayerState }   from '../components/MapDisplaySheet'

import { AerodromePopup }    from '../components/AerodromePopup'
import ChartViewer           from '../components/ChartViewer'
import { ChartOverlayBar }   from '../components/ChartOverlay'
import type { AerodromeFeatureProps } from '../components/AerodromePopup'
import type { RunwayWindEnd } from '@open-vfr/shared/runwayWind'
import { AirspacePopup }     from '../components/AirspacePopup'
import type { AirspaceFeatureProps, AirspaceSubject, RegionalNotamHit } from '../components/AirspacePopup'
import { FeaturePopup }      from '../components/FeaturePopup'
import { obstacleIcon, landmarkIcon, navaidIcon, waypointIcon } from '../utils/poiIcon'
import type { RouteActionData } from '../components/RouteActionPill'
import { PLACE_ICON } from '../components/PlaceSymbol'
import { navaidSubtitle, waypointTypeLabel, navaidBaseRows } from '@open-vfr/shared/waypointLabels'
import type { FeatureInfo }  from '../components/FeaturePopup'
import { isTrafficFeature, trafficFeatureInfo } from '../utils/trafficInfo'
import { useGps }            from '../hooks/useGps'
import { useRouteContext } from '../context/RouteContext'
import { SnapPicker, type SnapCandidate } from '../components/SnapPicker'
import { useTraffic }        from '../hooks/useTraffic'
import { useAppActive }      from '../hooks/useAppActive'
import { useShownRegionalNotams } from '../hooks/useRegionalNotams'
import { notamListStatus } from '@open-vfr/shared/notamView'
import { usePlannedNotamPeriod } from '../hooks/usePlannedNotamPeriod'
import { useNotamAirspaceMatch } from '../hooks/useNotamAirspaceMatch'
import { useDailyUsePlanAreas } from '../hooks/useDailyUsePlanAreas'
import { notamMapFeatures, matchedAirspaceFeatures, notamsInWindow, NOTAM_MAP_HORIZON_MS } from '@open-vfr/shared/notamMapLayers'
import { useNotamPrefs } from '../hooks/useNotamPrefs'
import { isIfrOnly } from '@open-vfr/shared/notamRelevance'
import { notamRegionsFor } from '@open-vfr/shared/notamRegionScope'
import { trafficCells, holdCells } from '@open-vfr/shared/trafficCells'
import { useCountries, useHomeCountry, useServedCountries } from '../hooks/useCountries'
import { getActiveCountries, setActiveCountries, setSafetyCountries, getServedCountries } from '@open-vfr/shared/countryData'
import { useAviationAutoSave } from '../hooks/useAviationAutoSave'
import { useRouteTerrainSave } from '../hooks/useRouteTerrainSave'
import { airacNoticeText } from '@open-vfr/shared/deviceAviationData'
import { OfflineStatusBanner } from '../components/OfflineStatusBanner'
import { airspaceCountriesInView, scopeSets, countriesNearView, retainRecentCountries, capMapCountries, approxViewBounds } from '@open-vfr/shared/countryScope'
import { countryAt } from '@open-vfr/shared/countryShapes'
import { setFlightActive } from '../utils/flightActive'
import { CRASH_CHECK_ROUTE, isCrashCheckRouteLink } from '../utils/crashCheck'
import { nextPlaceName } from '../utils/places'
import type { NotamItem } from '@open-vfr/shared/fetchNotam'
import { makeCirclePolygon } from '@open-vfr/shared/geoCircle'
import { MovableInstrument } from '../components/MovableInstrument'
import { NotificationCenter, ALERTS_BELOW_ROW, ALERT_CARD_MAX_W, ALERT_HISTORY_PILL_H } from '../components/NotificationCenter'
import { queryAirspaceAtPoint } from '@open-vfr/shared/airspaceQuery'
import { homeCountry, tileFileUrlReady } from '../config'
import { tileDataSourceReady, loadCountryGeoJson } from '../utils/geoJsonCache'
import { SEARCH_INDEX_FILE, aerodromeCountry, loadSearchIndex, searchIndexPublished } from '@open-vfr/shared/searchIndex'
import { localInfo, localAreaInfo } from '@open-vfr/shared/aerodromeDetails'
import { setCircuitFocus, useCircuitFocus } from '../utils/circuitFocus'
import { parseMapLink, hasMapLink } from '@open-vfr/shared/deepLink'
import { useDataFreshness } from '../hooks/useDataFreshness'

import { FOLLOW_RETURN_MS } from '@open-vfr/shared/followZoom'
// Vertical space the top-left route-edit banner takes; other top banners step below it.
const EDIT_BANNER_H = 44
/** Height of one banner row at the top right (viewed log, GPS caveat, outdated AIRAC): each shown one pushes the next down. */
const BANNER_ROW_H = 44
/** Height of the route hint pill (two lines) plus a gap. */
const ROUTE_HINT_H = 64
/** The flight instrument (bottom left of the map) sits this far above the map's bottom edge: over the alert-history
 *  pill ("n recent", same corner) with a gap. */
const INSTRUMENT_BOTTOM_CLEARANCE = ALERT_HISTORY_PILL_H + 8

/** How long a tapped point waits for the airspace lookup before it opens without it. */
const AIRSPACE_LOOKUP_TIMEOUT_MS = 1500

/** The airspace at a tapped point: from the active countries and the one tapped, which on a zoomed out map may not be active. */
async function airspaceAtTap(lng: number, lat: number) {
  const active = getActiveCountries()
  const here = countryAt(lat, lng)
  const countries = here && !active.includes(here) && getServedCountries().includes(here) ? [...active, here].sort() : active
  return queryAirspaceAtPoint(lng, lat, await tileDataSourceReady('airspace', countries))
}

const LANDMARK_LABELS: Record<string, string> = {
  church: 'Church',
  mast: 'Radio / telecom mast',
  windmill: 'Windmill',
  water_tower: 'Water tower',
  chimney: 'Chimney',
  lighthouse: 'Lighthouse',
  floodlight: 'Floodlight',
}

/** GeoJSON aerodrome feature properties -> AerodromePopup props. Nested
 *  arrays arrive JSON-stringified from MapLibre feature queries but as real
 *  arrays from a raw GeoJSON fetch -- `parse` accepts both. Shared by the
 *  map-tap path and the shareable-link path. */
function aerodromePropsFromFeature(p: Record<string, unknown>, coords: [number, number] | null): AerodromeFeatureProps {
  const parse = <T,>(v: unknown): T => typeof v === 'string' ? JSON.parse(v) : v as T
  return {
    icao:         aerodromeId(p),
    name:         p.name as string ?? '',
    type:         p.type as string | undefined,
    elevation_ft: typeof p.elevation_ft === 'number' ? p.elevation_ft : undefined,
    elevation_src: typeof p.elevation_src === 'string' ? p.elevation_src : undefined,
    frequencies:  p.frequencies ? parse(p.frequencies) : [],
    fuel:         p.fuel        ? parse(p.fuel)        : [],
    ppr:          p.ppr as boolean | undefined,
    ppr_mode:     typeof p.ppr_mode === 'string' ? p.ppr_mode : undefined,
    ppr_remarks:  p.ppr_remarks ? parse(p.ppr_remarks) : [],
    runways:      p.runways     ? parse(p.runways)     : [],
    towered:      p.towered as boolean | undefined,
    hours_of_operation:   p.hours_of_operation   ? parse(p.hours_of_operation)   : [],
    handling_facilities:  p.handling_facilities  ? parse(p.handling_facilities)  : [],
    passenger_facilities: p.passenger_facilities ? parse(p.passenger_facilities) : [],
    lng: coords ? coords[0] : undefined,
    lat: coords ? coords[1] : undefined,
    ad_use:       typeof p.ad_use === 'string' ? p.ad_use : undefined,
    unofficial:   p.unofficial === true,
    source:       typeof p.source === 'string' ? p.source : undefined,
    parachuting:  p.parachuting === true,
    model_flying: p.model_flying === true,
    local: localInfo(p),
  }
}
import { settings as settingsDb } from '../db'
import { usePositionAlerts, useRouteAirspaceKeys } from '../hooks/usePositionAlerts'
import type { VoiceOptions } from '../hooks/useVoiceAlerts'
import { nearRouteEnds } from '@open-vfr/shared/voiceAlerts'
import { resolveAirspaceLevels } from '@open-vfr/shared/airspaceAlertLevel'
import { useSimContext }     from '../context/SimContext'
import { useNearbyFrequencies } from '../hooks/useNearbyFrequencies'
import { useLivePlog } from '../hooks/useLivePlog'
import { LivePlogPanel } from '../components/LivePlogPanel'
import { useFlightLog, recoverOrphanedLogs, closeResumableLog } from '../hooks/useFlightLog'
import { useFlightLogSync } from '../hooks/useFlightLogSync'
import { useAuthContext } from '../context/AuthContext'
import { useUserWaypointContext } from '../context/UserWaypointContext'
import { useMapFocus } from '../context/MapFocusContext'
import { useHomeAirfield }      from '../hooks/useHomeAirfield'
import { useSettingsContext } from '../context/SettingsContext'
import { MapPopover, type MapPopoverAction } from '../components/MapPopover'
import { RouteEditBanner } from '../components/RouteEditBanner'
import { CompassButton, COMPASS_BUTTON_SIZE } from '../components/CompassButton'
import { VoiceMuteButton, useVoiceMuted } from '../components/VoiceMuteButton'
import { setVoiceMuted } from '../utils/voicePlayer'
import { useGpsLostVoice } from '../hooks/useGpsLostVoice'
import { FollowCountdown } from '../components/FollowCountdown'
import type { MapOrientation } from '../utils/gpsTypes'
import { AutoFlyBanner } from '../components/AutoFlyBanner'
import { LogAircraftBanner } from '../components/LogAircraftBanner'
import { useAircraftSync } from '../hooks/useAircraftSync'
import type { FlightLogDocType } from '../types/db'
import { useAutoFlyDetect } from '../hooks/useAutoFlyDetect'
import { trackToGeoJson, liveTrailGeoJson } from '@open-vfr/shared/flightLogStats'
import { nextPathAhead, pathAheadLegOverrides, type PathAheadState } from '@open-vfr/shared/pathAhead'
import { parseParkTimeout } from '@open-vfr/shared/parkTimeout'
import { autoFlyThresholds, AUTO_FLY_DEFAULT } from '@open-vfr/shared/autoFlyDetect'
import { iasToTas } from '@open-vfr/shared/airspeed'
import { VerticalProfile } from '../components/VerticalProfile'
import { COLLAPSE_THRESHOLD } from '../utils/chartHeight'
import { bannerAlertInset, bannerPlacement } from '../utils/bannerPlacement'
import { profileHeightFor, reopenProfileHeight } from '../utils/profileHeight'
import { RulerHeaderStart, RulerHeaderEnd, RouteHeaderStart } from '../components/RulerHeaderStats'
import { ProfileViewToggle, ProfileModeLabel, ProfileNotepadButton } from '../components/ProfileViewToggle'
import { flightLogProfile, flownCoordinateAt, flownPointAt } from '@open-vfr/shared/flightLogProfile'
import { parseLogRoute, type FlightLogRoute } from '@open-vfr/shared/flightLogRoute'
import { AppIcon } from '../components/AppIcon'
import { useNavigation, useIsFocused } from '@react-navigation/native'
import IconClipboardList from '@tabler/icons-react-native/IconClipboardList'
import IconSettings from '@tabler/icons-react-native/IconSettings'
import IconSearch from '@tabler/icons-react-native/IconSearch'
import IconHome from '@tabler/icons-react-native/IconHome'
import IconRulerMeasure from '@tabler/icons-react-native/IconRulerMeasure'
import IconNavigation from '@tabler/icons-react-native/IconNavigation'
import IconMapPinPlus from '@tabler/icons-react-native/IconMapPinPlus'
import IconPlaneDeparture from '@tabler/icons-react-native/IconPlaneDeparture'
import IconPlaneArrival from '@tabler/icons-react-native/IconPlaneArrival'
import IconZoomScan from '@tabler/icons-react-native/IconZoomScan'
import IconVolume from '@tabler/icons-react-native/IconVolume'
import IconVolumeOff from '@tabler/icons-react-native/IconVolumeOff'
import IconListDetails from '@tabler/icons-react-native/IconListDetails'
import IconNotes from '@tabler/icons-react-native/IconNotes'
import { Notepad, useNotepadHasNotes } from '../components/Notepad'
import IconPlaneTilt from '@tabler/icons-react-native/IconPlaneTilt'
import { AttitudeIndicator } from '../components/AttitudeIndicator'
import { useFlightInstrument } from '../hooks/useFlightInstrument'
import { TurnIndicator } from '../components/TurnIndicator'
import { MapToolbar, type ToolGroupDef } from '../components/MapToolbar'
import { StatusScrim } from '../components/StatusScrim'
import { ReservedRegionsProvider, useReservedRegions } from 'react-native-reserved-regions'
import { occlusionBottomOver, statusBlockRegion } from '@open-vfr/shared/reservedRegions'
import { MAP_INFO_BAR_BOTTOM_MARGIN, MAP_INFO_BAR_H, MAP_INFO_BAR_GAP } from '../components/MapInfoBar'
import { Location } from 'expo-location/next'
import * as Crypto from 'expo-crypto'
import { cautiousGroundFt } from '@open-vfr/shared/mefGrid'
import { useMefGrids } from '../hooks/useMefGrids'
import { useGroundHere } from '../hooks/useGroundHere'
import { GaugesBar }         from '../components/GaugesBar'
import { distanceAlongRouteNm, routeLengthNm, coordinateAlongRouteNm, routeCrossTrackNm } from '@open-vfr/shared/virtualRadarCalc'
import { aircraft as aircraftDb, flightLogs as flightLogsDb, routes as routeDb } from '../db'
import { isRouteDirty } from '@open-vfr/shared/routeDirty'
import type { AircraftProfileDocType } from '../types/db'
import { useTerrainElevation } from '../hooks/useTerrainElevation'
import { observeGroundSample } from '@open-vfr/shared/gpsAltitudeReference'
import { useAutoCruiseLevel } from '../hooks/useAutoCruiseLevel'
import { useAltitudeSource } from '../hooks/useAltitudeSource'
import { useVarioContext } from '../context/VarioContext'
import { useFlightLogViewContext } from '../context/FlightLogViewContext'
import { useWind }           from '../hooks/useWind'
import { useSimFlight }      from '../hooks/useSimFlight'
import { FlightModeSheet, type FlightModeStatus } from '../components/FlightModeSheet'
import { SimControlPanel }   from '../components/SimControlPanel'
import { advancePosition, distanceNm, bearingDeg } from '../utils/routeCalc'
import { navigatingLeg, routeDirect, samePoint, directActionKind, DIRECT_ACTION_LABELS, presentPositionName, LEG_UNLOCK_MS, LEG_UNLOCK_S } from '@open-vfr/shared/routeNavigation'
import { useAlternate } from '../hooks/usePlanningSettings'
import { createValueStore } from '../utils/valueStore'
import type { RouteWaypoint, LegOverride } from '../types/db'
import { theme, useScaledTheme, useThemedStyles, type ScaledTheme } from '../styles/theme'
import { isLowMemoryDevice } from '../utils/deviceMemory'
import { NativeSheet } from '../components/NativeSheet'
import { BaroPromptModal } from '../components/BaroPromptModal'
import { summarizeObstructionAlerts, obstructionDistLabel } from '@open-vfr/shared/obstructionPoints'
import { alertCardBudget, GPS_STATE_TEXT, type MissingAlertData } from '@open-vfr/shared/alertStack'
import { aerodromeId } from '@open-vfr/shared/aerodromeId'
import { CIRCUIT_FOCUS_COLOR } from '@open-vfr/shared/featureColors'
import { formatNumber } from '@open-vfr/shared/formatNumber'
import { truePosition } from '@open-vfr/shared/symbolDeclutter'
/** How often the flown trail is rebuilt from the active log (ms). */
const TRAIL_REFRESH_MS = 5_000

function isAerodrome(p: Record<string, unknown>) {
  // `icao` alone isn't a safe discriminator -- a real minority of aerodromes
  // in the dataset (small private strips with no genuine ICAO code, e.g.
  // "ESTAGA", "ESBJAL") carry a longer-than-4-char pseudo-ICAO (see
  // fetchWx.ts's fetchWxNearest doc comment for the same data quirk on the
  // weather side). A former `p.icao.length === 4` check silently treated
  // every one of those as "not an aerodrome" -- tapping one fell through to
  // the generic point-feature branch below and added it to the route
  // instead of opening AerodromePopup, with no visible error. `runways` is
  // a property only the aerodromes source ever carries (navaids/waypoints
  // features have neither `icao` nor `runways` at all -- confirmed against
  // the actual tile schemas), so it's a safe discriminator regardless of
  // ICAO length.
  // An aerodrome with no ICAO code at all (a private strip from another source: ESMARS) is told by its `local_id`; without this its
  // tap fell through to the obstacle branch below (it has an elevation), showing an obstacle popup.
  return aerodromeId(p) !== '' && Array.isArray(p.runways)
}

function isAirspace(p: Record<string, unknown>) {
  return typeof p.class === 'string' && p.lower_ft !== undefined
}

// Same ring extraction as web's MapView.tsx notamGeometryRing -- circle-fill
// features are a synthesized Polygon already matching makeCirclePolygon's
// output, real-geometry polygon-fill features are the NOTAM's true shape;
// both need no separate re-derivation. Point-only markers (no area extent)
// return undefined so PolygonThumb falls back to its plain-square placeholder.
function notamGeometryRing(geom: Feature['geometry']): number[][] | undefined {
  if (geom.type === 'Polygon') return geom.coordinates[0]
  if (geom.type === 'MultiPolygon') return geom.coordinates[0]?.[0]
  return undefined
}

// Same ring extraction as web's MapView.tsx notamItemRing, but from a
// NotamItem's OWN stored geometry (real polygon, or synthesized from
// lat/lon/radiusNm) rather than a tapped map feature's queried geometry.
// Needed because MapLibre Native, like web, tiles GeoJSON sources internally
// even for a single feature spanning multiple internal tiles at the current
// zoom -- a tap-query on notamGeometryRing(feature.geometry) above returns
// that tile-local, boundary-clipped geometry (a partial wedge/arc instead of
// the whole circle/polygon), not the full source feature.
function notamItemRing(n: NotamItem): number[][] | undefined {
  if (n.polygon) {
    return n.polygon.type === 'Polygon' ? n.polygon.coordinates[0] : n.polygon.coordinates[0]?.[0]
  }
  if (n.lat !== null && n.lon !== null && n.radiusNm !== null && n.radiusNm > 0) {
    return makeCirclePolygon(n.lat, n.lon, n.radiusNm).geometry.coordinates[0]
  }
  return undefined
}


// Stable empty input for the ruler's useWeatherAlongRoute instance while the
// ruler profile is hidden -- a fresh [] per render would re-run its effect.
const NO_WAYPOINTS: RouteWaypoint[] = []
// Stable empty list for alert categories the pilot turned off (a fresh [] would re-render every time).
const NO_ALERTS: never[] = []
// A viewed flight log has no planned levels. Stable reference: the profile memoises on it.
const NO_LEG_OVERRIDES: never[] = []

/**
 * Per-country data (map sources, lookups, warnings) is loaded for the active
 * country (Settings). Wait until the stored selection is known, then key the
 * whole screen on the country so a change reloads every source and hook
 * cleanly. The picker is locked in flight (utils/flightActive), so this
 * never remounts mid-flight.
 */
export function MapScreen() {
  const { country, ready } = useHomeCountry()
  if (!ready) return null
  // One provider over the whole screen: its frames share the map screen's
  // coordinate space (status block, camera and fold on iPhone Duo).
  return (
    <ReservedRegionsProvider pointerEvents="box-none" style={{ flex: 1 }}>
      <MapScreenForCountry key={country} />
    </ReservedRegionsProvider>
  )
}

/** Width of the right-hand control column (an icon button) and how far down from the top
 *  a reserved region still counts as "in the way" of it, dp. */
const CONTROL_COLUMN_W = 48
const TOP_ZONE_H = 240
/** The strip left of the status block must hold about three buttons to take them. */
const STRIP_MIN_W = 150
const CONTROLS_IN_STRIP = false
const CONTROL_BTN = 40
/** Buttons always in the control column (tools menu, brief, layers, locate); the voice mute is the one more. */
const COLUMN_BUTTONS_BASE = 4

function MapScreenForCountry() {
  const scaledTheme = useScaledTheme()
  const styles = useThemedStyles(makeStyles)
  const insets                                = useContentInsets()
  const { width: windowWidth, height: windowHeight } = useWindowDimensions()
  const { simStatus, simPosition, simAttitude, startUdp, startWs, stopSim } = useSimContext()
  // Internal touch-controlled flight simulation (useSimFlight) — distinct
  // from useSimContext above, which is an EXTERNAL simulator connection
  // (X-Plane/MSFS via UDP or WebSocket, configured in Settings). Precedence:
  // external sim > internal touch sim > real GPS.
  //
  // A connected external simulator stands in for the GPS: connecting is not
  // flying. Its fixes show as the own position on the ground and feed the
  // takeoff/landing detection like GPS fixes; flying mode (started by hand or
  // automatically) then flies on them.
  const simFlight = useSimFlight()
  const extConnected = simPosition != null
  // Real fixes are not needed while a simulator drives the position.
  const { position, status, lost: gpsLost, start, stop, setFlying: setGpsFlying } = useGps({ paused: simPosition != null || simFlight.active })
  const activePosition = simPosition ?? simFlight.position ?? position
  const { waypoints, legOverrides, addWaypoint, insertWaypoint, updateWaypoint, removeWaypoint,
           replaceRoute, setWaypoints, setActiveRouteId, activeRouteId, routeFitNonce,
           editSessionActive, setEditSessionArmed, applyEditSession, cancelEditSession,
           undo: undoRoute, redo: redoRoute, canUndo, canRedo, setLegOverride } = useRouteContext()
  const { settings, update }                  = useSettingsContext()
  const { state: authState } = useAuthContext()
  const authenticated = authState.status === 'authenticated'

  const [aircraftProfile, setAircraftProfile] = useState<AircraftProfileDocType | undefined>(undefined)
  React.useEffect(() => {
    if (!settings.selectedAircraftId) { setAircraftProfile(undefined); return }
    aircraftDb.get(settings.selectedAircraftId).then(setAircraftProfile)
  }, [settings.selectedAircraftId])
  // Takeoff / landing speeds from the selected aircraft (category default when unset).
  const flyThresholds = useMemo(
    () => autoFlyThresholds(aircraftProfile?.takeoffSpeedKts, aircraftProfile?.category),
    [aircraftProfile?.takeoffSpeedKts, aircraftProfile?.category],
  )

  // Map Ruler — mirrors web's MapView.tsx ruler tool. Each tap while active
  // sets/rolls the two measurement points (A, then B, then each further tap
  // replaces A with the old B and sets a new B) — handled in AviationMap's
  // handleMapPress, this screen just owns the resulting state. Declared
  // before showRulerProfile below, which reads it.
  const [rulerMode, setRulerMode] = useState(false)
  const [rulerPoints, setRulerPoints] = useState<RouteWaypoint[]>([])

  const [flying, setFlying]           = useState(false)
  // Best accuracy at 1 Hz with a foreground service only while a GPS flight is on (see @open-vfr/shared/gpsPolicy).
  React.useEffect(() => { setGpsFlying(flying) }, [flying, setGpsFlying])
  const [followGps, setFollowGps]     = useState(false)
  // Kept in settings so the pilot's choice survives an app restart.
  const mapOrientation: MapOrientation = settings.mapOrientation ?? 'north'
  const setMapOrientation = (o: MapOrientation) => update({ mapOrientation: o })
  // Map-layer toggle visibility. Persisted to AsyncStorage under the same
  // 'ovfr:layerVisibility' key web's useLayerVisibility (src/db/useSettings.ts)
  // uses -- previously a plain useState(LAYER_DEFAULTS) with NO persistence
  // at all, so every toggle silently reverted to LAYER_DEFAULTS on next app
  // launch. Went unnoticed for toggles whose default is already `true`
  // (aerodromes, obstacles, etc.) and was only visibly reported for Wind
  // Arrows (default `false`) -- but the gap affects every single layer here
  // (hillshade, contours, traffic, satellite, activity/glider, terrainColor
  // included), not just wind (2026-09-13).
  const [layers, setLayers]           = useState<LayerState>(LAYER_DEFAULTS)
  const layersLoadedRef = React.useRef(false)
  useEffect(() => {
    settingsDb.get<Partial<LayerState>>('ovfr:layerVisibility').then((stored) => {
      layersLoadedRef.current = true
      if (stored) {
        // 'classC' was one toggle for CTR + TMA; it is now two. Carry the old
        // choice over so nobody's layers change on upgrade.
        const legacy = (stored as { classC?: boolean }).classC
        // 'activity' was one toggle for glider + model areas; it is now two.
        const legacyActivity = (stored as { activity?: boolean }).activity
        const { classC: _drop, activity: _drop2, ...rest } = stored as Partial<LayerState> & { classC?: boolean; activity?: boolean }
        void _drop; void _drop2
        setLayers(l => ({
          ...l,
          ...(legacy !== undefined ? { classCtr: legacy, classCtma: legacy } : {}),
          ...(legacyActivity !== undefined ? { glider: legacyActivity, model: legacyActivity } : {}),
          // 'waypoints' was one toggle for mandatory and VFR reporting points; the VFR ones are now their own: keep what the user saw.
          ...((stored as Partial<LayerState>).vfrWaypoints === undefined && (stored as Partial<LayerState>).waypoints !== undefined
            ? { vfrWaypoints: (stored as Partial<LayerState>).waypoints } : {}),
          ...rest,
        }))
      }
    }).catch(() => { layersLoadedRef.current = true })
  }, [])

  // Flying: refreshed as the aircraft moves (gauge, alerts). Not flying: only
  // sampled standing still, for the GPS altitude reference check.
  const agl  = useTerrainElevation(activePosition, flying || simFlight.active)
  // GPS HGT: never above a summit the smoothed elevation model reads low (mefGrid cautiousGroundFt).
  const heightGrids = useMefGrids()
  const gaugeGroundFt = agl != null && activePosition ? cautiousGroundFt(agl, heightGrids, activePosition.lat, activePosition.lng) : agl
  // Verify the GPS altitude reference (ellipsoid vs sea level) against the
  // terrain under real GPS fixes -- never simulator positions. The check
  // itself only takes stationary, accurate, spaced samples.
  useEffect(() => {
    if (simPosition || simFlight.position || !position || position.rawAltM == null || agl == null) return
    observeGroundSample({
      rawAltM: position.rawAltM, altAccuracyM: position.altAccuracyM ?? null,
      groundElevM: agl / 3.28084, lat: position.lat, lng: position.lng,
      speedKts: position.speedKts, t: Date.now(),
    })
  }, [position, agl, simPosition, simFlight.position])
  const altitudeSource = useAltitudeSource(activePosition)
  const vario = useVarioContext()
  const varioBatteryLow = vario.status === 'connected' && vario.state != null && vario.state.batteryPercent < 20
  // mapReady flips true once (AviationMap's onMapReady, fired the moment its
  // basemap style finishes its own initial load) -- gates the first-mount
  // network fetches below (traffic, regional NOTAMs, weather-along-route,
  // wind) so they don't stack on top of the basemap's PMTiles header fetches
  // in the same cold-start burst. See HANDOFF_oom_investigation.md next-
  // steps #1 and AviationMap.tsx's onMapReady prop doc comment. Deliberately
  // never reset to false afterwards -- this only ever delays the FIRST fetch
  // of each of these session, not gate them on every subsequent re-render.
  const [mapReady, setMapReady] = useState(false)
  const handleMapReady = useCallback(() => setMapReady(true), [])

  // Screen-only polling pauses while the app is in the background (a flight with the screen off).
  const appActive = useAppActive()
  const wind = useWind(activePosition, mapReady && appActive)

  // Airspace vertical-proximity warnings and traffic altitude comparisons
  // must use the best available altitude (BlueFly baro > internal baro >
  // GPS), never raw GPS altitude alone — GPS vertical accuracy is typically
  // far worse than barometric, which is why full airspace-ceiling warnings
  // are withheld without a real pressure sensor (see AGENTS.md's native.md
  // §8-10 reference). Falls back to GPS altitude
  // automatically when no barometric source is connected, via
  // pickBestAltitudeSource's own tier-3 fallback — no behavior change for
  // pilots without a vario/internal barometer enabled.
  // Memoized on primitive fields, not just re-spread every render: this feeds
  // useAirspaceWarnings()'s effect dependency array below. An unmemoized
  // `{ ...activePosition, altFt: ... }` literal here is a NEW object every
  // render, so that effect (which unconditionally setAlerts()s a freshly
  // built array) would fire on every render, changing its returned `alerts`
  // reference, forcing another MapScreen re-render — an infinite loop that
  // surfaced as React's "Maximum update depth exceeded" warning.
  // Touch-simulation (simFlight) has no relationship whatsoever to the
  // phone's physical barometric pressure or a connected vario — those
  // sensors read the phone's real, stationary altitude. Deferring to them
  // here silently overrode the simulated aircraft's altitude with the
  // phone's real (~constant) barometric reading, so airspace vertical
  // warnings and the VerticalProfile chart never reflected the ALT stepper
  // at all: a real repro showed a "floor 2000ft, INSIDE" alert stuck at
  // that state even after climbing the simulator to 4450ft, because the
  // hook was still evaluating the phone's real, unmoving barometric
  // altitude the whole time. Only defer to barometer/vario tiers for a
  // real GPS-tracked flight.
  const bestAltFt = simFlight.active ? (simFlight.position?.altFt ?? null) : altitudeSource.altFt
  const flyingActive = flying || simFlight.active
  // Spoken alerts only while flying (or simulating) with the setting on. Near the
  // departure or destination (circuit, approach: most radio calls) only red is spoken,
  // and airspace the planned route goes through is not spoken unless red.
  const voiceActive = settings.voiceAlerts && flyingActive
  const voiceQuiet = voiceActive && nearRouteEnds(activePosition, waypoints)
  const voiceOpts = useMemo<VoiceOptions>(() => ({
    active: voiceActive,
    advisories: settings.voiceAdvisories,
    voiceId: settings.voiceId,
    level: settings.voiceLevel,
    quiet: voiceQuiet,
  }), [voiceActive, settings.voiceAdvisories, settings.voiceId, settings.voiceLevel, voiceQuiet])
  // Planned level per leg (leg override, else the aircraft's cruise altitude, else 3500 ft): the one definition,
  // also behind plannedWindAltFt below.
  const plannedLegAltFt = useMemo(
    () => waypoints.slice(1).map((_, i) => legOverrides[i]?.altFt ?? (aircraftProfile?.cruiseAltFt || 3500)),
    [waypoints, legOverrides, aircraftProfile?.cruiseAltFt],
  )
  const routeAirspaceKeys = useRouteAirspaceKeys(waypoints, plannedLegAltFt, voiceActive)
  // Spoken "GPS signal lost" (native countdown, works in the background); a real GPS flight only.
  useGpsLostVoice(voiceActive && flying && !simFlight.active && !simPosition)
  // Lets Settings lock the country picker in flight (see MapScreen wrapper).
  useEffect(() => { setFlightActive(flyingActive) }, [flyingActive])
  // In flight the map shows only what is on the device unless the pilot allows online map detail in flight (setting):
  // a dropped connection then changes nothing on screen.
  const storedMapOnly = flyingActive && !settings.onlineMapInFlight
  useEffect(() => () => setFlightActive(false), [])

  // NM along the planned route where the aircraft currently is, and its
  // lateral deviation from that planned line — both mirror web's MapView.tsx
  // (aircraftDistNm / crossTrackNm), gated to flyingActive there too. Only
  // meaningful mid-flight: computing these from a stationary/planning-mode
  // GPS fix near the route (e.g. testing on the ground, nowhere near where
  // the route is drawn) previously badged VerticalProfile with a spurious
  // "Xnm off planned track" warning that had nothing to do with an actual
  // flight in progress.
  const alongHintRef = React.useRef<number | undefined>(undefined)
  const currentDistNm = flyingActive && waypoints.length >= 2 && activePosition
    ? distanceAlongRouteNm(waypoints, activePosition, alongHintRef.current)
    : undefined
  // Kept for the next fix: a route that runs over its own track must not make the marker jump to the other pass.
  alongHintRef.current = currentDistNm
  // Lateral deviation from the planned line — VerticalProfile's terrain/
  // airspace/MSA data is only ever sampled along the planned route (see
  // AGENTS.md discussion), so once this grows large the chart is no longer
  // showing what's actually ahead of the aircraft. Passed through so the
  // chart can badge itself rather than silently keep pretending alignment.
  const crossTrackNm = flyingActive && waypoints.length >= 2 && activePosition
    ? routeCrossTrackNm(waypoints, activePosition)
    : undefined

  const positionForAlerts = React.useMemo(() => (
    flyingActive && activePosition && bestAltFt != null
      ? {
          ...activePosition,
          altFt: bestAltFt,
          // A usable altitude (e.g. the barometer) stands in for a fix without one: no "no altitude" caveat then.
          noAlt: undefined,
          // Simulated flight: the simulator's altitude is a plain altitude with no
          // pressure/QNH behind it, so no pressure-altitude or QNH caveats apply.
          altStdFt:        simFlight.active ? null  : altitudeSource.stdAltFt,
          altQnhUncertain: simFlight.active ? false : !altitudeSource.qnhCalibrated,
          terrainFt:       agl,
        }
      : flyingActive ? activePosition : null
  ), [
    flyingActive, altitudeSource.stdAltFt, altitudeSource.qnhCalibrated, simFlight.active, agl,
    activePosition?.lat, activePosition?.lng, activePosition?.speedKts,
    activePosition?.trackDeg, activePosition?.accuracy, bestAltFt,
  ])

  // ── In-flight profile: the path ahead of the aircraft ─────────────────
  // In flight the profile shows what lies ahead (@open-vfr/shared/pathAhead):
  // the remaining planned route from the aircraft while on it (turns
  // included), else a straight line along the track. The whole route (A to
  // B, aircraft moving along it) is one tap away (showWholeRoute); it was the
  // default and kept the aircraft pinned to one end of a route it was not
  // flying. Rebuilt per nextPathAhead's thresholds (each rebuild refetches
  // the profile's terrain), not on every fix.
  const [aheadState, setAheadState] = useState<PathAheadState | null>(null)
  const [showWholeRoute, setShowWholeRoute] = useState(false)
  React.useEffect(() => {
    // Mirrors web's gating: only in flight (GPS or simulator), not as soon
    // as GPS produces a position on the ground.
    if ((!flying && !simFlight.active) || !activePosition) {
      setAheadState(null)
      if (!flying && !simFlight.active) setShowWholeRoute(false)
      return
    }
    setAheadState(prev => nextPathAhead(prev, waypoints, activePosition, Date.now()))
  }, [waypoints, activePosition, flying, simFlight.active])
  const aheadPath = aheadState?.path ?? null

  // Viewed flight log track (Logs segment "View" action on PlanScreen) —
  // takes priority over the live/lookahead profile: reviewing a past flight
  // is a distinct mode from planning/flying the current route.
  const { selectedLog, selectedTrack, clearView, jumpTs: logJumpTs } = useFlightLogViewContext()
  const screenFocused = useIsFocused()
  // Ruler cross-section takes priority over everything else (mirrors web's
  // MapView.tsx priority order: ruler -> past-log -> planned -> look-ahead)
  // -- an active ad-hoc measurement is a more deliberate, momentary action
  // than reviewing a log or the standing planned route.
  const showRulerProfile    = rulerMode && rulerPoints.length === 2
  // The viewed log as a profile path (simplified track) plus every recorded point on its distance axis.
  const selectedLogProfile = useMemo(() => flightLogProfile(selectedTrack), [selectedTrack])
  // Route planned for the viewed log (stored with it when it was recorded), for the planned-level line.
  const selectedLogRoute = useMemo(() => parseLogRoute(selectedLog?.routeJson), [selectedLog?.routeJson])
  const showLogProfile  = !showRulerProfile && !!selectedLog && selectedLogProfile != null
  const inFlightProfile      = !showRulerProfile && !showLogProfile && flyingActive
  const showPlannedProfile   = !showRulerProfile && !showLogProfile && waypoints.length >= 2 && (!flyingActive || showWholeRoute)
  const showLookaheadProfile = inFlightProfile && !showPlannedProfile && aheadPath != null
  const aheadWaypoints = aheadPath?.waypoints ?? NO_WAYPOINTS

  // Aircraft's live progress along the path ahead: the path is only rebuilt
  // per nextPathAhead's thresholds, so between rebuilds the marker moves
  // along it from just behind the left edge.
  const lookaheadDistNm = showLookaheadProfile && activePosition
    ? distanceAlongRouteNm(aheadWaypoints, activePosition)
    : 0

  // Planned levels per leg of the path ahead: the route leg's where it lies
  // on the route, the current altitude and speed elsewhere. Rounded to the
  // nearest 50 ft / 5 kt so this memo (and everything downstream that keys
  // off legOverrides -- VerticalProfile's profile/yMax/path useMemos) does not
  // recompute on every sub-unit GPS/sim jitter; a fresh array every render
  // once compounded into a render storm ("Maximum update depth exceeded").
  // A GPS fix without altitude carries altFt 0 (noAlt): that is no level, so the 1000 ft fallback applies, not 0 ft.
  const lookaheadAltFt   = Math.round((bestAltFt ?? (activePosition && !activePosition.noAlt ? activePosition.altFt : null) ?? 1000) / 50) * 50
  const lookaheadSpeedKts = Math.round((activePosition?.speedKts || 90) / 5) * 5
  const lookaheadLegOverrides = React.useMemo(
    // Empty entries (route legs without their own level) mean the default level,
    // like gaps in the route's own legOverrides (computeProfile: `?? {}`).
    () => (aheadPath ? pathAheadLegOverrides(aheadPath, legOverrides, { altFt: lookaheadAltFt, speedKts: lookaheadSpeedKts }) as LegOverride[] : []),
    [aheadPath, legOverrides, lookaheadAltFt, lookaheadSpeedKts],
  )
  // The path ends on the ground only where it reaches the planned destination.
  const aheadAirborneEnds = React.useMemo(() => ({
    start: true,
    end: !(aheadPath?.onRoute && aheadWaypoints[aheadWaypoints.length - 1] === waypoints[waypoints.length - 1]),
  }), [aheadPath, aheadWaypoints, waypoints])

  // The chart's height: the pilot's own per orientation, else a default for this window; the map above always keeps
  // its room (utils/profileHeight.ts). mapPlusChartH is measured where the map is laid out.
  const profileShown = showRulerProfile || showPlannedProfile || showLookaheadProfile || showLogProfile
  const profileOrientation = windowWidth > windowHeight ? 'landscape' : 'portrait'
  const [chosenProfileH, setChosenProfileH] = useState<{ portrait: number | null; landscape: number | null }>({ portrait: null, landscape: null })
  const [mapPlusChartH, setMapPlusChartH] = useState<number | null>(null)
  const profileHeight = profileHeightFor(chosenProfileH[profileOrientation], windowHeight, mapPlusChartH)
  const setProfileHeight = useCallback(
    (h: number) => setChosenProfileH((c) => ({ ...c, [profileOrientation]: h })), [profileOrientation])
  const reopenProfileH = reopenProfileHeight(windowHeight, mapPlusChartH)
  const laidOutChartHRef = useRef(0)
  useLayoutEffect(() => { laidOutChartHRef.current = profileShown ? profileHeight : 0 }, [profileShown, profileHeight])
  const [mapAreaH, setMapAreaH] = useState<number | null>(null)
  const [mapAreaW, setMapAreaW] = useState<number | null>(null)
  // Chart-scrub → map crosshair sync (VerticalProfile touch-drag)
  // Map-side marker for a chart scrub, as [lng, lat]. Kept in a store, not
  // state: it changes several times a second while a chart is dragged, and
  // as MapScreen state every change re-rendered the whole screen. Only
  // AviationMap's cursor layer subscribes.
  const profileCursorStore = useMemo(() => createValueStore<ProfileCursor | null>(null), [])
  // Map bearing for the compass button (a store: it changes on every frame of a
  // rotate gesture and only the button needs it) and a request counter that
  // sends the map back to north.
  const bearingStore = useMemo(() => createValueStore<number>(0), [])
  const [resetNorthNonce, setResetNorthNonce] = useState(0)
  const [showPlog, setShowPlog] = useState(false)
  const [showNotepad, setShowNotepad] = useState(false)
  const closeNotepad = useCallback(() => setShowNotepad(false), [])
  const openNotepad = useCallback(() => setShowNotepad(true), [])
  const hasNotes = useNotepadHasNotes()
  const profileNotepadBtn = useMemo(() => <ProfileNotepadButton onPress={openNotepad} />, [openNotepad])
  // Deadline of the pending return-to-follow (null = none); drives the countdown badge.
  const followReturnAtStore = useMemo(() => createValueStore<number | null>(null), [])
  // A manual zoom pauses auto-zoom until resumed from the tools menu.
  const [autoZoomPaused, setAutoZoomPaused] = useState(false)
  const [autoZoomResumeNonce, setAutoZoomResumeNonce] = useState(0)
  // Estimated combined height of the bottom stack (VerticalProfile header +
  // drag handle + chart, plus GaugesBar) — used to offset other floating
  // buttons that used to assume the screen bottom was empty.
  const GAUGES_BAR_H = 56
  const SIM_PANEL_H  = 110  // approx height of SimControlPanel when shown
  const PROFILE_CHROME_H = 22 + 34  // drag handle + header row
  // Nothing stacked under the map -> it also bleeds under the bottom inset.
  const bottomStackPresent = flying || simFlight.active || profileShown
  const bottomStackH = GAUGES_BAR_H
    + (simFlight.active ? SIM_PANEL_H : 0)
    + (profileShown ? PROFILE_CHROME_H + profileHeight : 0)
  // Right-side button column/row anchored from the TOP (below the status
  // bar / notch), stacking down in portrait or leftward in landscape from
  // that fixed upper-right point -- rather than bottom-anchored and growing
  // upward, which put the topmost (first) button at a height that shifted
  // whenever the bottom stack (profile/gauges) changed size.
  // Absolutely positioned overlays are placed from the container's edge, not
  // inside its safe-area padding, so add the side insets themselves (notches
  // in landscape). The top-right buttons sit in the clock's row, so they also
  // keep clear of the iPhone Duo cover's rail, which the map runs under
  // (useContentInsets).
  const edgeLeft  = insets.left + scaledTheme.space2
  const edgeRight = insets.right + insets.railRight + scaledTheme.space2
  // Where the controls start: below the status bar (top inset) and below any
  // reserved region in their way (iOS 27.1: the status block / Dynamic Island,
  // which grows with a Live Activity, and the camera cut-out).
  const reservedRegions = useReservedRegions()
  const controlsX1 = windowWidth - edgeRight
  // iPhone Duo cover: the clock is a vertical block in the rail on the right,
  // the strip left of it is free, so the controls start at the very top
  // instead of below a status-bar-sized inset.
  const topRightTopOffset = Math.max(
    insets.railRight > 0 ? 0 : insets.top,
    occlusionBottomOver(reservedRegions, controlsX1 - CONTROL_COLUMN_W, controlsX1, TOP_ZONE_H),
  ) + scaledTheme.space2
  // Portrait: cap how far the column can grow down so it never reaches the
  // profile/gauges stack at the true screen bottom; scrolls if it would.
  const topRightBottomOffset = bottomStackH + 8 + 24 + scaledTheme.space2
  // Prefer the measured height of the map area (flex:1, i.e. exactly the space
  // above the profile/gauges stack) over the constant-based estimate, which
  // over-reserved ~120dp and clipped Flight Mode / Locate off the column.
  // The info pill and, in flight, the compass sit bottom right, under this
  // column (on the iPhone Duo cover they move left of the rail, still under
  // it): end the column above them. When it no longer fits it becomes a row
  // along the top (controlsRow) instead of covering them.
  const cornerReserve = MAP_INFO_BAR_BOTTOM_MARGIN + MAP_INFO_BAR_H + (flyingActive ? MAP_INFO_BAR_GAP + COMPASS_BUTTON_SIZE : 0)
  const topRightMaxHeight = Math.max(
    120,
    mapAreaH != null
      ? mapAreaH - scaledTheme.space2 * 2 - cornerReserve
      : windowHeight - topRightTopOffset - topRightBottomOffset,
  )
  // Landscape has width to spare but not height -- lay the same controls
  // out as a row instead of a tall column that would need to scroll to stay
  // clear of the profile chart / off the top of the screen. Capped to the
  // screen width (minus margins) so it never runs off the left edge either.
  const isLandscape = windowWidth > windowHeight
  // A map too short for the button column (short screens with profile and
  // simulator open) lays the buttons out as a row along the top, like
  // landscape, instead of a clipped scrolling column. The column's height is
  // measured while it is a column; growing the map again switches back.
  const [columnContentH, setColumnContentH] = useState(0)
  // Width of the buttons while they are a row (0 = not measured): on a short map the flight instrument sits beside it.
  const [rowContentW, setRowContentW] = useState(0)
  // Measured only while it is a column, so forget it when the buttons change
  // (the stale height would keep a shrunk column in row mode). No decision
  // until the map's own height is known: the cap before that is an estimate.
  const columnHasPlog = flyingActive && waypoints.length >= 2
  useEffect(() => { setColumnContentH(0) }, [flyingActive, columnHasPlog])
  // iPhone Duo: the status bar is one compact block in a corner of the top
  // edge. The control buttons could live in the free strip beside it as a row,
  // but they stay a vertical column like on every other device
  // (CONTROLS_IN_STRIP off); the column starts below the block.
  const statusBlock = statusBlockRegion(reservedRegions, insets.top, windowWidth)
  const stripW = statusBlock ? statusBlock.x - edgeLeft - scaledTheme.space2 : 0
  const controlsInStrip = CONTROLS_IN_STRIP && statusBlock != null && stripW >= STRIP_MIN_W
  const controlsRow = controlsInStrip || isLandscape
    || (mapAreaH != null && columnContentH > 0 && columnContentH > topRightMaxHeight + 1)
  // Short map: the voice mute moves from the button column into the Map tools
  // menu so the column does not reach the compass / info pill. An estimate from
  // the button count (not the measured column) so the choice cannot flip-flop.
  // Not in row layout (landscape / column already too tall): the row sits along
  // the top and cannot reach them.
  const voiceInMenu = voiceActive && mapAreaH != null && !controlsRow
    && (COLUMN_BUTTONS_BASE + 1) * (CONTROL_BTN + scaledTheme.space2) > topRightMaxHeight
  // Short map: fewer full alert cards, the rest as one-line chips (red alerts always get a card).
  const alertMaxCards = alertCardBudget(mapAreaH)
  const topRightMaxWidth = Math.max(160, windowWidth - edgeLeft - edgeRight)
  // Banners across the top end before the buttons (menu, brief, layers, locate), column or row.
  const { right: bannerRight, top: bannerBelowRow } = bannerPlacement({
    windowW: windowWidth, edgeLeft, edgeRight, gap: scaledTheme.space2, row: controlsRow && !controlsInStrip,
    columnW: CONTROL_COLUMN_W, rowW: Math.min(rowContentW, topRightMaxWidth), rowH: CONTROL_BTN,
  })
  const stackGap = controlsRow ? { marginLeft: scaledTheme.space2 } : { marginBottom: scaledTheme.space2 }

  const nearbyFreqs   = useNearbyFrequencies(activePosition)
  const homeCoord     = useHomeAirfield(settings.homeAirfield)
  // Combined into one hook/effect/setState pass -- see usePositionAlerts.ts
  // doc comment for why (React "Maximum update depth exceeded" under two
  // simultaneous Class C transitions, 2026-09-20).
  const airspaceLevels = React.useMemo(() => resolveAirspaceLevels(settings.alertAirspaceLevels), [settings.alertAirspaceLevels])
  const {
    airspaceAlerts, dismissAirspace,
    obstructionAlerts, dismissObstruction,
    airfieldAlerts, dismissAirfield,
    airspaceNotifications, airspaceMissing, obstaclesMissing,
  } = usePositionAlerts(positionForAlerts, waypoints, settings.airspaceWarnLookaheadMin, settings.airspaceWarnVerticalFt, settings.alertSuppressOnCourse, airspaceLevels)

  // The notepad covers the alert stack: its first line says what red hazard is up, so a clearance being written down
  // does not hide it. Everything else waits in the stack.
  const notepadAlert = (() => {
    if (!flyingActive) return null
    if (gpsLost && !simFlight.active && !simPosition) return GPS_STATE_TEXT.lost.title
    const red = airspaceAlerts.find(a => a.severity === 'red')
    if (red) return `${red.inside ? 'INSIDE' : 'AHEAD'}: ${red.name}`
    const obst = settings.alertObstacles ? summarizeObstructionAlerts(obstructionAlerts) : null
    return obst ? `Obstacles ahead, nearest ${obstructionDistLabel(obst.nearestNm)} NM: climb above ${obst.clearFt} ft` : null
  })()
  const missingAlertData = useMemo<MissingAlertData[]>(
    () => (flyingActive ? [...(airspaceMissing ? ['airspace' as const] : []), ...(obstaclesMissing && settings.alertObstacles ? ['obstacles' as const] : [])] : []),
    [flyingActive, airspaceMissing, obstaclesMissing, settings.alertObstacles],
  )

  // Leg being flown, picked from position and track (shared
  // routeNavigation.navigatingLeg, same as web): follows corner cuts, wide
  // passes, shortcuts and edits without any state. The track only breaks
  // near-ties, and is ignored while (nearly) stopped.
  const activeLeg = useMemo(() => {
    if (!flyingActive || !activePosition || waypoints.length < 2) return -1
    const track = activePosition.speedKts >= 15 ? activePosition.trackDeg : null
    return navigatingLeg(waypoints, activePosition, track)
  }, [flyingActive, activePosition, waypoints])
  // Index of the waypoint the aircraft is heading for (the active leg's end).
  const activeWpIdx = activeLeg >= 0 ? activeLeg + 1 : 1
  // Direct To / shortcut / divert from the present position, applied to the
  // working route (flown legs kept; see routeDirect). One undo step; the
  // route-changed banner offers Revert.
  const [alternate, setAlternate] = useAlternate()
  // The position is read from a ref: flyDirect stays the same function across
  // GPS ticks (it only needs the position when pressed).
  const activePositionRef = React.useRef(activePosition)
  activePositionRef.current = activePosition
  const flyDirect = useCallback((target: RouteWaypoint, rejoin = false) => {
    const pos = activePositionRef.current
    if (!pos) return
    const r = routeDirect({
      waypoints, legOverrides, activeLeg, position: pos, target, rejoin,
      positionName: presentPositionName(new Date()),
    })
    replaceRoute(r.waypoints, r.legOverrides)
    // Diverting to the alternate makes it the destination.
    if (alternate && samePoint(alternate, target)) setAlternate(null)
  }, [waypoints, legOverrides, activeLeg, replaceRoute, alternate, setAlternate])
  // A point further along the route is a shortcut (the rest of the route
  // stays); labels per kind come from DIRECT_ACTION_LABELS.
  const directKind = (target: { lat: number; lng: number }) => directActionKind(waypoints, activeLeg, target)

  // Waypoint reminder — fire when activeWpIdx changes while flying, if the
  // new active-leg destination has a pilot-entered free-text note.
  // A new leg gets a terrain/obstacle-safe altitude; the notice shows in
  // the notification stack (auto-dismissed).
  const [planningNotice, setPlanningNotice] = useState<{ title: string; text: string } | null>(null)
  const dismissPlanningNotice = useCallback(() => setPlanningNotice(null), [])
  const autoLevelNotice = useCallback((text: string) => setPlanningNotice({ title: 'Leg altitude raised', text }), [])
  useAutoCruiseLevel({
    waypoints,
    legOverrides,
    setLegOverride,
    defaultAltFt: aircraftProfile?.cruiseAltFt || 3500,
    onNotice: autoLevelNotice,
    enabled: !flyingActive,
    msaMargins: settings.msaMargins,
  })
  // Each note fires once per flight: the active leg is position based, so
  // it can step back and forth near a turning point.
  const [reminderNote, setReminderNote] = useState<{ text: string; wpName: string } | null>(null)
  const remindedRef = React.useRef(new Set<string>())
  React.useEffect(() => { remindedRef.current = new Set() }, [flyingActive])
  React.useEffect(() => {
    if (!flyingActive || activeLeg < 0) return
    const wp = waypoints[activeWpIdx]
    if (!wp?.note) return
    const key = `${wp.lat.toFixed(5)},${wp.lng.toFixed(5)}:${wp.note}`
    if (remindedRef.current.has(key)) return
    remindedRef.current.add(key)
    setReminderNote({ text: wp.note, wpName: wp.name ?? `WP${activeWpIdx + 1}` })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeWpIdx, activeLeg])

  // Airspace ceiling auto-escalation: if within 500 ft of ceiling, raise by 2 000 ft.
  const [ceilingEscalatedMsg, setCeilingEscalatedMsg] = useState<string | null>(null)
  React.useEffect(() => {
    if (!ceilingEscalatedMsg) return
    const id = setTimeout(() => setCeilingEscalatedMsg(null), 5000)
    return () => clearTimeout(id)
  }, [ceilingEscalatedMsg])
  React.useEffect(() => {
    if (!flyingActive || !activePosition) return
    const ceilingFt = settings.airspaceCeilingFt
    const ceilingAltFt = bestAltFt ?? activePosition.altFt
    if (ceilingAltFt < ceilingFt - 500) return
    // Jump directly to a ceiling that clears the current altitude (+500 ft
    // margin) in ONE step, not a fixed +2000 per effect run. The old fixed
    // +2000 step re-triggered this same effect (its own dependency,
    // settings.airspaceCeilingFt, changes on every update() call) once per
    // render, and when the persisted ceiling was far below current altitude
    // (e.g. a stale low value from earlier manual slider testing), a single
    // climb could need a dozen+ consecutive +2000 escalations before
    // clearing -- all firing in a rapid synchronous chain that exceeded
    // React's re-render safety limit ("Maximum update depth exceeded",
    // reproduced 2026-09-13 during a Simulate-mode climb through a Class C
    // floor). Still raises by at least 2000 ft even when less would clear
    // the altitude, matching the original "round step" behaviour.
    const newCeiling = Math.min(
      Math.max(ceilingFt + 2000, Math.ceil((ceilingAltFt + 500) / 2000) * 2000),
      66000,
    )
    if (newCeiling === ceilingFt) return
    update({ airspaceCeilingFt: newCeiling })
    setCeilingEscalatedMsg(`Ceiling raised to ${formatNumber(newCeiling)} ft`)
  }, [activePosition, bestAltFt, settings.airspaceCeilingFt, flyingActive])

  // Regional (FIR-wide) NOTAMs -- restricted/danger areas, navaid outages,
  // military notices not tied to any single airport. Mirrors web's
  // MapView.tsx useRegionalNotams()/notam-circles source.
  // Fetched independent of the 'notamCircles' layer-visibility toggle --
  // that toggle only controls whether the on-map circles/polygons/points
  // *draw* (gated below, on the three FeatureCollection memos fed to
  // AviationMap's sources). The underlying data must keep flowing
  // regardless, since AirspacePopup's inline NOTAM match, useNotamWarnings,
  // and RegionalNotamsPanel/VicinityBriefSheet all depend on it -- none of
  // those are the map layer itself, and hiding the on-map circles to
  // declutter shouldn't also go blind to the same NOTAMs everywhere else.
  // Full list for the NOTAM lists (they apply their own relevance filtering
  // so they can say what they hid); map layers, tap lookups and alerts use
  // the VFR-filtered list per the shared "VFR only" preference.
  // Scope: selected region(s) + every region the route crosses + the region
  // of the current position -- never just the selected countries, or a
  // cross-border leg would silently lose the neighbour's NOTAMs. Position
  // rounded to 0.1 deg so a GPS tick doesn't recompute this every second.
  // Selected countries come from Settings (useCountries).
  const { selected: selectedCountries } = useCountries()
  // ── Map + active countries (multi-country model, no picker) ───────────────
  // The map draws every served country's basemap/landuse/relief/contours; the
  // aviation data of the countries in view (from z6), on the route, at the own
  // position + home is loaded (countriesInScope). The viewport arrives from
  // AviationMap after every camera change (not every frame); the shared
  // setActiveCountries only notifies when the SET changes.
  const servedCountries = useServedCountries()
  // The safety set's aviation files on the device, kept up to date (see the hook).
  useAviationAutoSave()
  // The terrain along the route, for route countries whose terrain is not downloaded.
  useRouteTerrainSave(waypoints)
  const viewportRef = React.useRef<{ bounds: readonly [number, number, number, number]; zoom: number } | null>(null)
  const waypointsRef = React.useRef(waypoints)
  waypointsRef.current = waypoints
  const scopePosLat = activePosition ? Math.round(activePosition.lat * 10) / 10 : null
  const scopePosLng = activePosition ? Math.round(activePosition.lng * 10) / 10 : null
  // Countries whose map sources are mounted (basemap, landuse, relief, contours, display tiles): those in scope or within
  // the prefetch ring of the view (mounted a little before they come into view), kept for a while after leaving (retainRecentCountries) -- each source holds its tile cache for good once used
  // (release build: ~100-200 MB per visited country, device test 2026-12-05).
  const [mountedCountries, setMountedCountries] = React.useState<string[]>(() => [homeCountry()])
  const mountedSeenRef = React.useRef<Record<string, number>>({})
  // Countries whose airspace tiles are drawn: besides the mounted ones every country in view, also zoomed out. Not capped by device
  // memory: these tiles are small and only what the screen shows is loaded.
  const [airspaceCountries, setAirspaceCountries] = React.useState<string[]>([])
  const airspaceSeenRef = React.useRef<Record<string, number>>({})
  const applyScope = React.useCallback(() => {
    const served = getServedCountries()
    const view = viewportRef.current?.bounds ?? null
    const zoom = viewportRef.current?.zoom
    const position = scopePosLat !== null && scopePosLng !== null ? { lat: scopePosLat, lng: scopePosLng } : null
    const { active: scope, safety } = scopeSets({ served, view, zoom, route: waypointsRef.current, position, home: homeCountry() })
    // Safety set (no view): their aviation files are kept on the device (useAviationAutoSave), so a dropped connection in
    // flight cannot take airspace and obstacles away. Set before the active set: the cache pruning reads both.
    setSafetyCountries(safety)
    setActiveCountries(scope)
    const r = retainRecentCountries(mountedSeenRef.current, [...new Set([...scope, ...countriesNearView(served, view, zoom)])], Date.now())
    mountedSeenRef.current = r.lastSeen
    // This list also decides the basemap, relief and contour sources (mounted by view): capped by device memory, the
    // safety countries always in, the others nearest to the view first.
    const mounted = capMapCountries(r.countries, safety, view, isLowMemoryDevice() ? 2 : 6)
    setMountedCountries(prev => (prev.join(',') === mounted.join(',') ? prev : mounted))
    const a = retainRecentCountries(airspaceSeenRef.current, airspaceCountriesInView(served, view, zoom), Date.now())
    airspaceSeenRef.current = a.lastSeen
    setAirspaceCountries(prev => (prev.join(',') === a.countries.join(',') ? prev : a.countries))
  }, [scopePosLat, scopePosLng])
  // drops countries left a while ago even when the camera does not move
  React.useEffect(() => {
    const t = setInterval(() => { applyScope(); applyTrafficCellsRef.current() }, 60_000)
    return () => clearInterval(t)
  }, [applyScope])
  React.useEffect(() => { applyScope() }, [applyScope, waypoints, servedCountries, selectedCountries])
  // Traffic by area: cells around the own position (rounded, so a GPS tick does not change the set) and the route; when
  // not flying also the visible map (from z8), so traffic elsewhere can be looked at. A cell that leaves the view stays
  // for 60 s (holdCells), and the state changes only with the cell SET, so most pans neither re-render nor re-fetch.
  const [trafficCellList, setTrafficCellList] = React.useState<string[]>([])
  const trafficHeldRef = React.useRef(new Map<string, number>())
  const trafficView = layers.traffic && !flying && !simFlight.active
  const applyTrafficCells = React.useCallback(() => {
    const v = trafficView ? viewportRef.current : null
    const wanted = trafficCells({
      position: scopePosLat !== null && scopePosLng !== null ? { lat: scopePosLat, lng: scopePosLng } : null,
      route: waypoints,
      view: v ? [v.bounds[0], v.bounds[1], v.bounds[2], v.bounds[3]] : null,
      zoom: v?.zoom,
    })
    const next = holdCells(wanted, trafficHeldRef.current, Date.now())
    setTrafficCellList(prev => (prev.join(',') === next.join(',') ? prev : next))
  }, [trafficView, scopePosLat, scopePosLng, waypoints])
  const applyTrafficCellsRef = React.useRef(applyTrafficCells)
  applyTrafficCellsRef.current = applyTrafficCells
  React.useEffect(() => { applyTrafficCells() }, [applyTrafficCells])
  const scopeTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const handleViewportChange = React.useCallback((bounds: readonly [number, number, number, number], zoom: number) => {
    viewportRef.current = { bounds, zoom }
    if (scopeTimerRef.current) clearTimeout(scopeTimerRef.current)
    scopeTimerRef.current = setTimeout(() => { applyScope(); applyTrafficCellsRef.current() }, 400)
  }, [applyScope])
  React.useEffect(() => () => { if (scopeTimerRef.current) clearTimeout(scopeTimerRef.current) }, [])
  // The position rounded to 0.1 deg (a GPS tick does not change these sets): the same as the country scope's.
  const notamRegions = React.useMemo(
    () => notamRegionsFor({
      selected: selectedCountries,
      route: waypoints,
      position: scopePosLat !== null && scopePosLng !== null ? { lat: scopePosLat, lng: scopePosLng } : null,
    }),
    [selectedCountries, waypoints, scopePosLat, scopePosLng],
  )
  const trafficStore = useTraffic({
    enabled:  layers.traffic && mapReady && appActive,
    ownAltFt: positionForAlerts && !positionForAlerts.noAlt ? positionForAlerts.altFt : null,
    own:      aircraftProfile ?? null,
    vertFilterFt: settings.trafficVertFilterFt,
    ownLat:   activePosition?.lat   ?? null,
    ownLon:   activePosition?.lng   ?? null,
    regions:  notamRegions,
    cells:    trafficCellList,
  })

  // What is shown (map, lists) follows the planned flight while its takeoff is ahead; in flight always now.
  usePlannedNotamPeriod(waypoints, legOverrides, aircraftProfile, flying || simFlight.active)
  const { shown: regionalNotamsState, period: notamPeriod } = useShownRegionalNotams(authenticated && mapReady && appActive, notamRegions)
  const regionalNotamsAll = regionalNotamsState.notams
  const { vfrOnly: notamVfrOnly } = useNotamPrefs()
  const regionalNotams = React.useMemo(
    () => (notamVfrOnly ? regionalNotamsAll.filter(n => !isIfrOnly(n)) : regionalNotamsAll),
    [regionalNotamsAll, notamVfrOnly],
  )
  const routeWeatherStations = useWeatherAlongRoute(waypoints, mapReady)
  // Separate lookup along the Map Ruler line -- the planned route's stations
  // would otherwise be projected onto an unrelated line. Only enabled while
  // the ruler profile is showing; the aerodrome list itself is shared with
  // the instance above (module-level cache in the hook).
  const rulerWeatherStations = useWeatherAlongRoute(
    showRulerProfile ? rulerPoints : NO_WAYPOINTS,
    mapReady && showRulerProfile,
  )
  const routeTotalNm = routeLengthNm(waypoints)
  // Wind arrows altitude: live while flying, else the planned route level
  // (highest leg, defaulting to the aircraft's cruise altitude), else surface.
  const plannedWindAltFt = plannedLegAltFt.length > 0 ? Math.max(...plannedLegAltFt) : null
  // Planned IAS per leg for the on-map leg labels (leg override, else the
  // aircraft's cruise IAS).
  const legIasKts = useMemo(
    () => waypoints.slice(1).map((_, i) => legOverrides[i]?.speedKts ?? aircraftProfile?.cruiseIas),
    [waypoints, legOverrides, aircraftProfile?.cruiseIas],
  )
  const [windSurface, setWindSurface] = useState(false)
  const windOverlay = windOverlayAltitude(
    (flying || simFlight.active) ? (activePosition?.altFt ?? null) : null,
    plannedWindAltFt,
    windSurface,
  )
  // Regional NOTAMs -> circle / polygon / point / matched-airspace layers.
  // What is drawn, and which circles a charted area replaces (a NOTAM naming
  // "ESD873" shows the charted polygon highlighted instead of its Q-line
  // envelope), is decided in @open-vfr/shared/notamMapLayers -- the same code
  // web's MapView.tsx runs. Map-drawing gate (layers.notamCircles) only; see
  // regionalNotams' own comment above.
  // Schedule-aware: NOTAMs whose own schedule (D / leading E text) is off for
  // the whole look-ahead window aren't drawn or matched. Re-evaluated every
  // 5 min; unparseable schedules count as in force.
  const [notamClock, setNotamClock] = React.useState(() => Math.floor(Date.now() / 300_000))
  React.useEffect(() => {
    const t = setInterval(() => setNotamClock(Math.floor(Date.now() / 300_000)), 60_000)
    return () => clearInterval(t)
  }, [])
  const mapNotams = React.useMemo(
    () => (notamPeriod
      ? notamsInWindow(regionalNotams, notamPeriod.window.fromMs, notamPeriod.window.toMs)
      : notamsInWindow(regionalNotams, notamClock * 300_000, notamClock * 300_000 + NOTAM_MAP_HORIZON_MS)),
    [regionalNotams, notamClock, notamPeriod],
  )
  // No label without a list being asked for (signed out): it would say "loading" for ever.
  const notamPillStatus = authenticated && mapReady && layers.notamCircles ? notamListStatus(regionalNotamsState) : undefined
  const { matches: notamAirspaceMatches, matchedNotamIds } = useNotamAirspaceMatch(mapNotams)
  const notamAirspaceMatchesRef = React.useRef(notamAirspaceMatches)
  useEffect(() => { notamAirspaceMatchesRef.current = notamAirspaceMatches }, [notamAirspaceMatches])
  const notamFeatures = useMemo(
    () => notamMapFeatures(mapNotams, matchedNotamIds, undefined, { ceilingFt: settings.airspaceCeilingFt }),
    [mapNotams, matchedNotamIds, settings.airspaceCeilingFt],
  )
  const emptyFC = { type: 'FeatureCollection' as const, features: [] }
  const notamCirclesFC = useMemo(
    () => (layers.notamCircles ? { type: 'FeatureCollection' as const, features: notamFeatures.circles } : emptyFC),
    [notamFeatures, layers.notamCircles])
  const notamPointsFC = useMemo(
    () => (layers.notamCircles ? { type: 'FeatureCollection' as const, features: notamFeatures.points } : emptyFC),
    [notamFeatures, layers.notamCircles])
  const notamObstaclesFC = useMemo(
    () => (layers.notamCircles ? { type: 'FeatureCollection' as const, features: notamFeatures.obstacles } : emptyFC),
    [notamFeatures, layers.notamCircles])
  const notamPolygonsFC = useMemo(
    () => (layers.notamCircles ? { type: 'FeatureCollection' as const, features: notamFeatures.polygons } : emptyFC),
    [notamFeatures, layers.notamCircles])
  const notamMatchedAirspaceFC = useMemo(
    () => (layers.notamCircles
      ? { type: 'FeatureCollection' as const, features: matchedAirspaceFeatures(notamAirspaceMatches) }
      : emptyFC),
    [notamAirspaceMatches, layers.notamCircles])
  // Restricted/danger areas the Daily Use Plan has active now (planned activity), see useDailyUsePlanAreas.ts.
  const dupActiveAreas = useDailyUsePlanAreas(layers.restricted)
  const dupActiveAirspaceFC = useMemo(
    () => (layers.restricted ? { type: 'FeatureCollection' as const, features: dupActiveAreas } : emptyFC),
    [dupActiveAreas, layers.restricted])

  const [aerodromeFeature, setAerodromeFeature] = useState<AerodromeFeatureProps | null>(null)

  // Wind-derived favored/severity state for whichever aerodrome's popup is
  // currently open, reported up by AerodromePopup (onRunwayWind) so
  // AviationMap's own 'runway-threshold-label' layer can highlight the same
  // favored runway end, not just inside the modal panel. Mirrors web's
  // MapView.runwayWindHighlight.
  const [runwayWindHighlight, setRunwayWindHighlight] =
    useState<{ icao: string; ends: RunwayWindEnd[] } | null>(null)
  const handleRunwayWind = useCallback((icao: string, ends: RunwayWindEnd[]) => {
    setRunwayWindHighlight(ends.length > 0 ? { icao, ends } : null)
  }, [])
  const [airspaceFeatures,  setAirspaceFeatures]  = useState<AirspaceFeatureProps[]>([])
  // Ad-hoc regional NOTAM circles/polygons/points merged into the same
  // AirspacePopup as airspaceFeatures above -- see handleFeatureTap's
  // notamHits collection. Cleared together, same popup close action.
  const [regionalNotamHits, setRegionalNotamHits]  = useState<RegionalNotamHit[]>([])
  const [featureInfo,       setFeatureInfo]        = useState<FeatureInfo | null>(null)
  const [airspaceSubject,   setAirspaceSubject]    = useState<AirspaceSubject | null>(null)
  // The tapped point of a plain airspace lookup (an object's sheet has the object's own elevation).
  const [airspaceAt,        setAirspaceAt]         = useState<{ lat: number; lng: number } | null>(null)

  // GPS itself is auto-started on mount (see effect below) — position
  // tracking starts automatically as soon as permission is granted, with
  // no separate "start" gesture.
  // FlightModeSheet's "Fly" option now only toggles the flight-specific
  // extras: keep-awake, auto-follow camera, and the recenter/orientation
  // buttons. It no longer starts/stops the location watcher — GaugesBar and
  // the look-ahead Vertical Radar work regardless of whether this is on.
  const flightModeStatus: FlightModeStatus = simFlight.active ? 'sim' : flying ? 'gps' : 'off'
  const plogData = useLivePlog(activePosition, flightModeStatus, waypoints, activeWpIdx)

  // Flight log recording — auto takeoff/landing detection, mirrors web's
  // useFlightLog wiring in MapView.tsx exactly (gate position on flying mode,
  // pass nearest aerodrome ICAO for departure/arrival tagging).
  const { syncState: logSyncState, pushLog, logs: storedLogs } = useFlightLogSync()
  // Set just before an AUTO stop so useFlightLog leaves a parked log to its park timer.
  const deferLogCloseRef = React.useRef(false)
  // The route being flown, kept with a new flight log (a closed route is gone, so any route counts).
  const plannedRouteRef = React.useRef<FlightLogRoute | null>(null)
  plannedRouteRef.current = waypoints.length >= 2
    ? { waypoints, legOverrides, aircraftId: settings.selectedAircraftId ?? undefined }
    : null
  const { activeLogId, liveTrack } = useFlightLog(
    flightModeStatus !== 'off' ? activePosition : null,
    flightModeStatus,
    settings.selectedAircraftId ?? '',
    aircraftProfile?.registration ?? '',
    parseParkTimeout(settings.parkTimeoutSec) * 1000,
    flyThresholds,
    deferLogCloseRef,
    // Simulate mode or X-Plane / UDP / WebSocket input (activePosition is not the GPS fix).
    { simulated: simPosition != null || simFlight.position != null, record: settings.recordSimulatedFlights },
    plannedRouteRef,
    // The live fix whatever the mode (device GPS, or the external simulator
    // standing in for it): feeds the takeoff-roll buffer before flying mode
    // starts. Not while the internal touch simulator drives the position.
    simFlight.active ? null : activePosition,
  )
  // Flown trail behind the aircraft: the active log's track, rebuilt every
  // TRAIL_REFRESH_MS (this screen re-renders on every fix while flying; the
  // map source is only replaced when the bucket changes). Thinned with gaps
  // drawn dashed, like a viewed log (liveTrailGeoJson).
  const trailBucket = flightModeStatus !== 'off' && (settings.showFlownTrail ?? true)
    ? Math.floor(Date.now() / TRAIL_REFRESH_MS) : -1
  const liveTrailFC = useMemo(() => {
    if (trailBucket < 0) return null
    const t = liveTrack()
    return t && t.length > 1 ? liveTrailGeoJson(t) as FeatureCollection : null
  // activeLogId: a new log replaces the trail at once, not at the next bucket.
  }, [trailBucket, activeLogId, liveTrack])
  // Finish + upload logs a previous session left unfinished (otherwise they
  // would stay "Recording…" forever, unviewable and not synced). Also fills missing departure / arrival aerodromes from the track. The
  // latest unfinished log may still be carried on by a takeoff close by
  // (until resumeUntil); closeResumableLog() finishes it after that.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    let live = true
    recoverOrphanedLogs(flyThresholds.landedKts, parseParkTimeout(settings.parkTimeoutSec) * 1000).then(({ changed, resumeUntil }) => {
      changed.forEach(d => { void pushLog(d) })
      if (live && resumeUntil !== null) {
        timer = setTimeout(() => { void closeResumableLog() }, Math.max(0, resumeUntil - Date.now()))
      }
    })
    return () => { live = false; if (timer) clearTimeout(timer) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Aircraft profiles, for asking which one flew a log recorded without one.
  const { profiles: aircraftProfiles, refresh: refreshAircraft } = useAircraftSync()
  // Profiles added or renamed in Plan show here when the map is back in view.
  useEffect(() => { if (screenFocused) void refreshAircraft() }, [screenFocused, refreshAircraft])
  const aircraftChoices = useMemo(
    () => aircraftProfiles.map(p => ({ id: p.id, label: p.registration || p.name })),
    [aircraftProfiles],
  )
  // The finished log to ask about. Its label is read from the stored logs, so
  // an arrival filled in after closing shows up.
  const [untaggedLog, setUntaggedLog] = useState<FlightLogDocType | null>(null)
  const logRouteLabel = (l: FlightLogDocType) => `${l.departureIcao || '?'} \u2192 ${l.arrivalIcao || '?'}`
  const prevLogIdRef = React.useRef<string | null>(null)
  useEffect(() => {
    if (prevLogIdRef.current && !activeLogId) {
      const finishedId = prevLogIdRef.current
      flightLogsDb.get(finishedId).then(doc => {
        if (!doc || doc.endedAt === 0) return
        pushLog(doc)
        if (!doc.aircraftId && !doc.simulated) setUntaggedLog(doc)
      })
    }
    prevLogIdRef.current = activeLogId
  }, [activeLogId, pushLog])
  /** Set the aircraft on the just-finished log, and select it for the next flights. */
  const handleTagLogAircraft = useCallback(async (aircraftId: string) => {
    const log = untaggedLog
    setUntaggedLog(null)
    const ac = aircraftProfiles.find(p => p.id === aircraftId)
    if (!log || !ac) return
    void update({ selectedAircraftId: ac.id })
    try {
      // Re-read: the arrival may have been filled in since.
      const current = await flightLogsDb.get(log.id)
      if (!current) return
      const patch = { aircraftId: ac.id, registration: ac.registration ?? '', updatedAt: Math.max(Date.now(), current.updatedAt + 1) }
      await flightLogsDb.patch(log.id, patch)
      await pushLog({ ...current, ...patch })
    } catch { /* the aircraft can still be set from the log list */ }
  }, [untaggedLog, aircraftProfiles, update, pushLog])

  const handleStartGpsFly = useCallback(() => {
    if (simFlight.active) simFlight.stop()
    setFlying(true); setFollowGps(true)
    KeepAwake.activateKeepAwakeAsync().catch(() => {})
  }, [simFlight])

  // Internal touch-controlled simulation — no GPS or external simulator
  // needed. Starts at the home airfield if set, else the current real GPS
  // fix, else central Sweden. Initial heading points at the first route
  // waypoint if a route is planned, else north. Initial speed comes from
  // the selected aircraft profile's cruise IAS, else 90 kts.
  const handleStartSim = useCallback(() => {
    if (flying) { setFlying(false); setFollowGps(false); KeepAwake.deactivateKeepAwake().catch(() => {}) }
    // With a planned route, start at its departure and head along the first
    // leg (starting anywhere else would begin off-route, and at the departure
    // itself the bearing to waypoint 0 is undefined). Without one, fall back
    // to the home airfield, then the GPS fix.
    // homeCoord is a [lng, lat] tuple (see useHomeAirfield.ts), not {lat,lng}
    const hasRoute = waypoints.length >= 2
    const startPos = hasRoute
      ? { lat: waypoints[0].lat, lng: waypoints[0].lng }
      : homeCoord
        ? { lng: homeCoord[0], lat: homeCoord[1] }
        : position ? { lat: position.lat, lng: position.lng } : { lat: 59.33, lng: 18.07 }
    const startTrack = hasRoute
      ? bearingDeg(startPos, waypoints[1])
      : waypoints.length >= 1 ? bearingDeg(startPos, waypoints[0]) : 0
    // The simulator moves at ground speed: start at the cruise TAS, not the IAS.
    const startSpeed = aircraftProfile?.cruiseIas ? iasToTas(aircraftProfile.cruiseIas, aircraftProfile.cruiseAltFt || 3500) : 90
    simFlight.start(startPos, startSpeed, startTrack, 1000)
    setFollowGps(true)
    KeepAwake.activateKeepAwakeAsync().catch(() => {})
  }, [flying, homeCoord, position, waypoints, aircraftProfile, simFlight])

  const simAdvanceNm = simFlight.advanceNm
  const handleSimAdvance = useCallback(() => simAdvanceNm(1), [simAdvanceNm])
  const handleStopFlight = useCallback(() => {
    if (simFlight.active) simFlight.stop()
    setFlying(false); setFollowGps(false)
    KeepAwake.deactivateKeepAwake().catch(() => {})
  }, [simFlight])

  // Takeoff / landing detection from the live fix: the always-on GPS, or a
  // connected external simulator in its place. The internal touch simulator
  // never auto starts or stops (fix is null while it drives).
  const autoFly = useAutoFlyDetect(
    settings.autoFlyMode ?? AUTO_FLY_DEFAULT,
    simFlight.active ? null : activePosition,
    flying && !simFlight.active,
    { start: handleStartGpsFly, stop: () => { deferLogCloseRef.current = true; handleStopFlight() } },
    flyThresholds,
    extConnected ? 'ext' : 'gps',
  )

  // A flight flown on the external simulator ends when it disconnects:
  // carrying on with the device GPS would put a jump to the real position in
  // the flight log.
  const flewOnExtRef = React.useRef(false)
  useEffect(() => {
    if (!flying) flewOnExtRef.current = false
    else if (extConnected) flewOnExtRef.current = true
  }, [flying, extConnected])
  const prevExtRef = React.useRef(extConnected)
  useEffect(() => {
    const was = prevExtRef.current
    prevExtRef.current = extConnected
    if (was && !extConnected && flying && flewOnExtRef.current) handleStopFlight()
  }, [extConnected, flying, handleStopFlight])

  // Auto-start GPS on mount — request permission once, then watch position
  // continuously for as long as this screen is mounted.
  React.useEffect(() => {
    start()
    return () => {
      stop()
      // Flying state lives in this screen: when it unmounts (sign-out, country switch) the flight is over, and
      // the screen must be allowed to sleep again.
      KeepAwake.deactivateKeepAwake().catch(() => {})
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  React.useEffect(() => {
    if (status === 'denied') {
      // Shown at every start while denied (the app needs location), with a direct way to fix it: once the system prompt was
      // refused, Android does not show it again, so the app's settings page is the only place to allow it.
      Alert.alert('Location Permission', 'Enable location access in Settings to see your position on the map.', [
        { text: 'Not now', style: 'cancel' },
        { text: 'Open settings', onPress: () => { void Linking.openSettings().catch(() => {}) } },
      ])
    }
  }, [status])

  // Map long-press bubble at the pressed spot (x/y in the overlay's
  // coordinates): Save place / Add to route / Direct to here. After Save it
  // says what was saved, with Rename. Declared here: the tap handlers below
  // close it.
  const [longPressMenu, setLongPressMenu] = useState<{ lat: number; lng: number; x: number; y: number; saved?: { id: string; name: string }; saveFailed?: boolean } | null>(null)
  const spotGround = useGroundHere(longPressMenu && !longPressMenu.saved ? longPressMenu : null, settings.units)
  // An obstacle or landmark opens together with the airspace around and above it (one sheet: the object on top, the layers
  // below, each marked against the obstacle's top when that is known). With no airspace there it is the plain feature sheet.
  // The newest tap: a slower lookup of an earlier tap must not replace the sheet of a later one.
  const tapSeqRef = React.useRef(0)
  const showPointWithAirspace = useCallback(async (seq: number, info: FeatureInfo, notamHits: RegionalNotamHit[]) => {
    const [lng, lat] = info.lngLat ?? [0, 0]
    let airspaces: AirspaceFeatureProps[] = []
    try {
      // Not waited on for long: the first lookup loads the whole airspace file, and a tap must not seem dead on a slow link.
      airspaces = await withTimeout(airspaceAtTap(lng, lat), AIRSPACE_LOOKUP_TIMEOUT_MS, [])
    } catch { /* the feature sheet alone is still right */ }
    if (seq !== tapSeqRef.current) return
    if (airspaces.length === 0 && notamHits.length === 0) { setFeatureInfo(info); return }
    setAirspaceSubject({
      icon: info.icon ?? (info.kind === 'obstacle' ? '⚠️' : '📌'),
      title: info.name || info.subtitle || '',
      subtitle: info.name && info.subtitle && info.name.toLowerCase() !== info.subtitle.toLowerCase() ? info.subtitle : undefined,
      figures: info.figures,
      rows: info.rows,
      routeWp: info.canAddToRoute && info.lngLat ? { lng: info.lngLat[0], lat: info.lngLat[1], name: info.routeName ?? info.name } : undefined,
    })
    setAirspaceAt(null)
    setAirspaceFeatures(airspaces)
    setRegionalNotamHits(notamHits)
  }, [])
  const handleFeatureTap = useCallback(async (features: Feature[], tapLngLat: [number, number]) => {
    const seq = ++tapSeqRef.current
    setLongPressMenu(null)
    // First non-airspace, non-route feature — checked BEFORE the airspace
    // point-in-polygon query below. Aerodromes/navaids/waypoints/obstacles
    // very often sit physically inside their own ATZ/CTR polygon, so querying
    // airspace first and returning early on any hit meant tapping an airport
    // almost always opened the airspace popup instead of the aerodrome one —
    // airport radio/fuel/runway info was unreachable. Point features rendered
    // directly under the tap take priority; airspace is only the fallback.
    //
    // The route's own synthetic hit features (`route-pts-circle` /
    // `route-legs-hit`, tagged `featureType: 'wp'`/`'leg'` by
    // AviationMap.tsx's routePointsGeoJSON/routeLegsGeoJSON) render on top of
    // whatever real feature they were snapped to. When a route waypoint sits
    // on an aerodrome/navaid/waypoint, that synthetic feature was always
    // first in the tap's feature array — `isAerodrome`/etc. all fail on it
    // (no `icao`/`runways`/etc.), so it fell into the generic "unknown point"
    // branch below (Add to Route) and the real aerodrome underneath was never
    // reached. AviationMap.tsx's handleMapPress already special-cases 'wp'
    // for double-tap-remove before forwarding here, so it's safe to skip past
    // it here too and let the real feature underneath open its popup.
    // Ad-hoc regional NOTAM circles/polygons/points geometrically covering
    // the tapped point -- collected up front (not treated as "the" feature
    // for priority purposes) so they can be MERGED into the same airspace
    // popup as sibling entries below, instead of shadowing/blocking a tap on
    // charted airspace or another point feature underneath them (mirrors
    // web's MapView.tsx fix, commit e1abca0 -- a large ad-hoc NOTAM area,
    // routinely tens of nm across, previously intercepted every tap within
    // its extent via an early-return here). Deduped by nmsId (NOT the
    // display id -- different issuing authorities reuse the same published
    // NOTAM number) at AirspacePopup's own render step, not here.
    const notamHits: RegionalNotamHit[] = features
      .filter(f => (f.properties ?? {}).notamId)
      .map(f => {
        const p = f.properties ?? {}
        const nmsId = String(p.nmsId ?? p.notamId ?? '')
        // Prefer the FULL, un-clipped NotamItem already held in
        // `regionalNotams` (same list useRegionalNotams() polls) over the
        // tapped feature's own queried geometry -- see notamItemRing's doc
        // comment above for why the queried geometry can be a partial
        // tile-clipped wedge/arc instead of the whole shape. Only fall back
        // to the queried geometry if this NOTAM isn't in the currently-
        // loaded regional list for some reason.
        const fullItem = regionalNotams.find(n => n.nmsId === nmsId)
        return {
          notams: [fullItem ?? {
            id:             String(p.notamId ?? ''),
            nmsId,
            text:           String(p.text ?? ''),
            effective:      (p.effective as string | null | undefined) ?? null,
            expires:        (p.expires as string | null | undefined) ?? null,
            classification: (p.classification as string | null | undefined) ?? null,
            icaoLocation:   (p.icaoLocation as string | null | undefined) ?? null,
            qCode:          (p.qCode as string | null | undefined) ?? null,
            polygon:        null,
            lat:            null,
            lon:            null,
            radiusNm:       (p.radiusNm as number | null | undefined) ?? null,
          }],
          coords: fullItem ? notamItemRing(fullItem) : notamGeometryRing(f.geometry),
        }
      })

    const feature = features.find(f => {
      const p = f.properties ?? {}
      return !isAirspace(p) && !p.notamId && p.featureType !== 'wp' && p.featureType !== 'leg'
    })
    const [tapLng, tapLat] = tapLngLat

    if (feature) {
      const p = feature.properties ?? {}

      // Traffic symbol: drawn above everything else, so it wins over an
      // aerodrome or point it happens to be flying over.
      if (isTrafficFeature(p) && feature.geometry.type === 'Point') {
        const [lng, lat] = truePosition(feature)
        setFeatureInfo(trafficFeatureInfo(p, [lng, lat]))
        return
      }

      // A local area of an aerodrome (noise-sensitive area, club circuit): its own sheet, the airspace over the point below it.
      const area = localAreaInfo(p as Record<string, unknown>)
      if (area) {
        await showPointWithAirspace(seq, {
          // the source's own "Noise-sensitive area Djurgården" is just "Djurgården" under the kind
          kind: null, name: (area.name ?? '').replace(/^(noise[- ]sensitive( area)?|bullerk[aä]nsligt( omr[aå]de| omr)?)\s*[:\-–]?\s*/i, '').trim() || area.kindLabel,
          subtitle: area.kindLabel, lngLat: [tapLng, tapLat],
          rows: [
            area.note ? { label: 'Note', value: area.note, plain: true } : null,
            area.limits && !area.below ? { label: 'Limits', value: area.limits, plain: true } : null,
            area.aerodrome ? { label: 'Aerodrome', value: area.aerodrome, plain: true } : null,
            area.approximate ? { label: 'Outline', value: `Approximate${area.accuracyM ? `, about ±${area.accuracyM} m` : ''}: drawn from a map, not surveyed`, plain: true } : null,
            area.pending ? { label: 'Status', value: 'Unreviewed', plain: true } : null,
            area.source ? { label: 'Source', value: area.source, plain: true } : null,
          ].filter(Boolean) as { label: string; value: string }[],
        }, notamHits)
        return
      }

      if (isAerodrome(p)) {
        const aeroCoords = feature.geometry.type === 'Point'
          ? (feature.geometry as Point).coordinates as [number, number]
          : null
        setAerodromeFeature(aerodromePropsFromFeature(p, aeroCoords))
        return
      }
      if (feature.geometry.type === 'Point') {
        const [lng, lat] = truePosition(feature)

        // Navaid (VOR / NDB)
        if (p.kind === 'VOR' || p.kind === 'NDB' || p.navaid_type) {
          await showPointWithAirspace(seq, {
            kind: 'navaid', icon: navaidIcon(p.navaid_type ?? p.kind), name: String(p.name || p.id || ''), routeName: String(p.id ?? p.name ?? ''), lngLat: [lng, lat],
            subtitle: navaidSubtitle({ navaid_type: p.navaid_type as string | undefined, kind: p.kind as string | undefined, has_dme: Boolean(p.has_dme), id: p.id as string | undefined }),
            rows: navaidBaseRows({ freq_str: p.freq_str as string | undefined }),
            figures: { elevationFt: p.elevation_ft != null ? Number(p.elevation_ft) : null },
            canAddToRoute: true,
          }, notamHits)
          return
        }

        // OSM landmark (church / mast / windmill / water tower / chimney):
        // no elevation, so tell apart from OpenAIP obstacles of the same kind.
        if (p.elevation_ft == null && typeof p.kind === 'string' && LANDMARK_LABELS[p.kind]) {
          await showPointWithAirspace(seq, {
            kind: 'obstacle', icon: landmarkIcon(landmarkKind(p)), name: String(p.name || LANDMARK_LABELS[landmarkKind(p)]), lngLat: [lng, lat],
            subtitle: LANDMARK_LABELS[landmarkKind(p)],
            rows: groupRows((p[GROUP_INFO_KEY] as GroupInfo | undefined)?.count, 'landmark'),
            figures: landmarkFigures(Number(p.height_m)),
            canAddToRoute: true,
          }, notamHits)
          return
        }

        // Obstacle
        if (p.kind === 'wind_turbine' || p.kind === 'tower' || p.kind === 'chimney' ||
            p.elevation_ft != null && !p.icao) {
          await showPointWithAirspace(seq, {
            // OSM-derived obstacles often carry name: '' -- then the kind ("Wind turbine") is the title.
            kind: 'obstacle', icon: String(p.kind) === 'water_tower' ? landmarkIcon('water_tower') : obstacleIcon(p.kind), lngLat: [lng, lat],
            ...(() => {
              const kindLabel = String(p.kind || 'obstacle').replace(/_/g, ' ')
              const cap = kindLabel.charAt(0).toUpperCase() + kindLabel.slice(1)
              return p.name ? { name: String(p.name), subtitle: cap } : { name: cap, subtitle: 'Obstacle' }
            })(),
            rows: groupRows((p[GROUP_INFO_KEY] as GroupInfo | undefined)?.count, 'obstacle'),
            // Top = ground elevation + height; an unknown height is the estimate the MSA and the alerts use, marked "~" (never "0 ft AGL").
            figures: { ...obstacleFigures(String(p.kind ?? ''), Number(p.height_m ?? 0), Number(p.height_est_m ?? 0), p.elevation_ft != null ? Number(p.elevation_ft) : null), groupTop: (p[GROUP_INFO_KEY] as GroupInfo | undefined)?.top },
            canAddToRoute: true,
          }, notamHits)
          return
        }

        // Saved place (user waypoint): `id` is a UUID, so show its name.
        if (p.folder !== undefined && p.name) {
          await showPointWithAirspace(seq, {
            kind: 'waypoint', icon: PLACE_ICON, name: String(p.name), lngLat: [lng, lat],
            subtitle: p.folder ? `Saved place · ${String(p.folder)}` : 'Saved place',
            rows: [],
            canAddToRoute: true,
          }, notamHits)
          return
        }

        // Waypoint (MRP / RP)
        if (p.wp_type || p.id) {
          await showPointWithAirspace(seq, {
            kind: 'waypoint', icon: waypointIcon(p.wp_type), name: String(p.id ?? p.name ?? ''), lngLat: [lng, lat],
            subtitle: waypointTypeLabel(p.wp_type as string | undefined),
            rows: [
              p.aerodrome ? { label: 'Aerodrome', value: String(p.aerodrome) } : null,
            ].filter(Boolean) as { label: string; value: string }[],
            canAddToRoute: true,
          }, notamHits)
          return
        }

        // Unknown point
        // A tap never changes the route by itself: taps add points only
        // while extending (handled in AviationMap), so nothing to do here.
        return
      }
    }

    // No point feature under the tap — fall back to airspace lookup, merged
    // with any ad-hoc regional NOTAM hits collected above (mirrors web's
    // MapView.tsx step 2 exactly -- neither is an independent click-priority
    // layer over the other, both render as sibling cards in the same popup).
    // Independent of the altitude-ceiling filter and per-class layer toggles —
    // those only control what's drawn on the map, not what's reported here.
    // Always query the full dataset directly.
    // Through the shared tile data (geoJsonCache): the same parsed copy the alerts use, and the stored file when offline
    // (a plain fetch here found nothing in flight without mobile data).
    const airspaces = await airspaceAtTap(tapLng, tapLat)
    if (seq !== tapSeqRef.current) return
    // NOTAMs naming a tapped charted area by designator (their circle is
    // hidden, see notamAirspaceMatches) -- attached as sibling cards, same as
    // web's AirspacePopup shows them inline on the airspace.
    const matchedHits: RegionalNotamHit[] = []
    for (const a of airspaces) {
      const m = notamAirspaceMatchesRef.current.find(x => x.airspaceName === a.name)
      if (m) matchedHits.push({ notams: m.notams, coords: a.coords })
    }
    const allNotamHits = [...notamHits, ...matchedHits]
    if (airspaces.length > 0 || allNotamHits.length > 0) {
      setAirspaceSubject(null)
      setAirspaceAt({ lat: tapLat, lng: tapLng })
      setAirspaceFeatures(airspaces)
      setRegionalNotamHits(allNotamHits)
    }
  }, [addWaypoint, regionalNotams, showPointWithAirspace])

  const handleLegTap = useCallback((afterIndex: number, pos: { lat: number; lng: number }) => {
    insertWaypoint(afterIndex, { lat: pos.lat, lng: pos.lng })
  }, [insertWaypoint])

  // ── Route planning mode — button-activated, mirrors web's "Plan route"
  // toggle. While active, every map tap adds a waypoint instead of opening
  // feature popups; ambiguous taps show a SnapPicker. ────────────────────
  // Find-a-Destination row tap "fly to" request -- AviationMap consumes
  // this via flyToTarget; nonce forces the effect even on a repeat tap of
  // the same aerodrome (identical lat/lng wouldn't otherwise re-trigger it).
  const [findDestFlyTarget, setFindDestFlyTarget] = useState<{ lat: number; lng: number; zoom?: number; nonce: number } | null>(null)
  // A camera move by code (a map link, a search result, the locate button) did not report the viewport on device: the
  // active countries stayed those of the old view until the pilot panned (seen with openvfr://map?c=55.62,12.65 from
  // Sweden: no Danish data until a pan). Feed the scope the target's approximate view at once; the real camera event,
  // when it comes, replaces it.
  React.useEffect(() => {
    if (!findDestFlyTarget) return
    const zoom = findDestFlyTarget.zoom ?? viewportRef.current?.zoom ?? 10
    handleViewportChange(approxViewBounds({ lat: findDestFlyTarget.lat, lng: findDestFlyTarget.lng }, zoom, windowWidth, windowHeight), zoom)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findDestFlyTarget?.nonce])
  // Fallback centre when no GPS/sim fix yet: home airfield, else Stockholm
  // -- mirrors web's FindDestPanel wiring in MapView.tsx.
  const mapCentreForFindDest = homeCoord
    ? { lat: homeCoord[1], lng: homeCoord[0] }
    : { lat: 59.33, lng: 18.07 }
  // Extending the route: its last point is selected (ringed) and taps on
  // map features (aerodromes, navaids, reporting points...) append them.
  // Started by tapping the route's last point or Add to route (aerodrome
  // pill, feature sheet, Find a Destination, long-press menu), as on web
  // (no tools-menu entry); ended by Done, tapping the end again, the ruler,
  // or a flight starting. Ground
  // only. Moving points and legs needs no mode on the ground (undo and the
  // edit banner are the safety net); in flight a leg is tapped first (see
  // unlockedLeg).
  const [extending, setExtending] = useState(false)
  // The route action of a tapped point, one shape for every sheet (aerodrome card, feature sheets, airspace sheet): on the ground add to /
  // start the route and keep extending, in flight Direct to / Shortcut (`rejoin`: an en-route fix, rejoin after it).
  const routeActionFor = (wp: RouteWaypoint, rejoin: boolean): RouteActionData | undefined => {
    if (flyingActive) {
      if (!activePosition) return undefined
      const labels = DIRECT_ACTION_LABELS[directKind(wp)]
      return { short: labels.short, label: labels.long, icon: 'planeFilled', onPress: () => flyDirect(wp, rejoin) }
    }
    return waypoints.length
      ? { short: 'Route', label: 'Add to the end of the route', icon: 'add', onPress: () => { addWaypoint(wp); setExtending(true) } }
      : { short: 'Route', label: 'Start a route here', icon: 'add', onPress: () => { addWaypoint(wp); setExtending(true) } }
  }
  // Short on-map hint; auto-hides.
  const [routeHint, setRouteHint] = useState<string | null>(null)
  useEffect(() => {
    if (!routeHint) return
    const t = setTimeout(() => setRouteHint(null), 3500)
    return () => clearTimeout(t)
  }, [routeHint])
  // Focus requests from other screens (e.g. "Show on map" for a saved place).
  const { request: mapFocusRequest } = useMapFocus()
  useEffect(() => {
    if (mapFocusRequest) setFindDestFlyTarget({ ...mapFocusRequest, zoom: mapFocusRequest.zoom ?? 13 })
  }, [mapFocusRequest])

  // ── Shareable links: openvfr://map?ad=ESSB or ?c=<coordinate> (same
  // params as web, parsed by @open-vfr/shared/deepLink). Handles both the
  // launch URL and links opened while the app is running. Ignored while
  // flying -- follow mode owns the camera then.
  const flyingRef = React.useRef(false)
  // For ?route=<id>, which resolves after an await: the route on the map then.
  const routeNowRef = React.useRef({ waypoints, legOverrides, aircraftId: settings.selectedAircraftId ?? '', activeRouteId })
  routeNowRef.current = { waypoints, legOverrides, aircraftId: settings.selectedAircraftId ?? '', activeRouteId }
  // The link handler lives in a mount-only effect: it needs the latest settings updater, not the first.
  const updateRef = React.useRef(update)
  updateRef.current = update
  useEffect(() => { flyingRef.current = flightModeStatus !== 'off' }, [flightModeStatus])
  useEffect(() => {
    let unmounted = false
    const handle = (url: string | null | undefined) => {
      if (!url || flyingRef.current) return
      if (isCrashCheckRouteLink(url)) { setWaypoints(CRASH_CHECK_ROUTE, []); return }
      const q = url.indexOf('?')
      const link = parseMapLink(q >= 0 ? url.slice(q) : '')
      if (!hasMapLink(link)) return
      // ?route=<id>: one of the saved routes (e.g. made by the pilot's AI
      // assistant). It may still be on its way by sync: look for 20 s.
      if (link.route) {
        const id = link.route
        void (async () => {
          let doc = await routeDb.get(id)
          for (let i = 0; !doc && i < 20 && !unmounted; i++) { await new Promise(r => setTimeout(r, 1000)); doc = await routeDb.get(id) }
          // Up to 20 s have passed: a flight started meanwhile keeps its route.
          if (unmounted || flyingRef.current) return
          if (!doc) {
            Alert.alert('Route not found', 'That route is not in your saved routes on this device. Sign in with the account it was saved to, or wait for sync and open the link again.')
            return
          }
          const route = doc
          const open = () => {
            if (flyingRef.current) return
            setWaypoints(route.waypoints, route.legOverrides ?? [])
            setActiveRouteId(route.id)
            if (route.aircraftId) void updateRef.current({ selectedAircraftId: route.aircraftId })
            navigation.navigate('Plan' as never)
          }
          const cur = routeNowRef.current
          if (cur.activeRouteId === id) { navigation.navigate('Plan' as never); return }
          const linked = cur.activeRouteId ? await routeDb.get(cur.activeRouteId) : undefined
          const dirty = cur.waypoints.length > 0 && isRouteDirty(
            { waypoints: cur.waypoints, legOverrides: cur.legOverrides, aircraftId: cur.aircraftId },
            linked ? { waypoints: linked.waypoints, legOverrides: linked.legOverrides ?? [], aircraftId: linked.aircraftId ?? '' } : undefined,
          )
          if (!dirty) { open(); return }
          Alert.alert(`Open "${route.name}"?`, 'The route on the map has unsaved changes and will be replaced.', [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Open', style: 'destructive', onPress: open },
          ])
        })().catch((err) => console.warn('[route link] could not open the saved route:', err))
      }
      if (link.center) setFindDestFlyTarget({ lat: link.center.lat, lng: link.center.lng, zoom: link.zoom, nonce: Date.now() })
      if (link.ad) {
        const icao = link.ad
        // Any served country's aerodrome (no country picker: EKCH must be found while the home country is SE). The search
        // index names its country, so only that file is loaded; without an index (older deployment), the home country
        // first, then the other served countries one by one until the ICAO is found. Through the shared cache: a stored
        // copy is read first, so the link also works offline for a country on the device.
        ;(async () => {
          const indexed = searchIndexPublished()
            ? aerodromeCountry((await loadSearchIndex(await tileFileUrlReady(SEARCH_INDEX_FILE))) ?? [], icao)
            : null
          const order = indexed ? [indexed] : [homeCountry(), ...getServedCountries().filter(cc => cc !== homeCountry())]
          for (const cc of order) {
            const fc = await loadCountryGeoJson(cc, 'aerodromes').catch(() => null)
            const hit = fc?.features.find(x => String((x.properties ?? {}).icao ?? '').toUpperCase() === icao)
            if (hit) return hit
          }
          return null
        })()
          .then((f) => {
            if (!f || f.geometry.type !== 'Point') return
            const [lng, lat] = (f.geometry as Point).coordinates
            setFindDestFlyTarget({ lat, lng, zoom: link.zoom, nonce: Date.now() })
            setAerodromeFeature(aerodromePropsFromFeature((f.properties ?? {}) as Record<string, unknown>, [lng, lat]))
          })
          .catch(() => { /* offline / missing data: link does nothing */ })
      }
    }
    Linking.getInitialURL().then(handle).catch(() => {})
    const sub = Linking.addEventListener('url', (e) => handle(e.url))
    return () => { unmounted = true; sub.remove() }
  }, [])

  // Outdated-AIRAC warning (re-checked on app foreground). Session-only
  // dismissal keyed on the exact outdated set so a newly superseded cycle
  // re-shows it.
  const { outdatedAirac: publishedOutdated, expiredOnDevice, lastCheck: manifestLastCheck, currentAirac, checking: airacChecking, recheck: recheckAirac } = useDataFreshness()
  // One notice for both: data published from an old cycle, and stored copies (used offline) whose cycle has ended.
  const outdatedAirac = React.useMemo(() => [...publishedOutdated, ...expiredOnDevice], [publishedOutdated, expiredOnDevice])
  const outdatedAiracKey = outdatedAirac.map(o => `${o.country}:${o.cycle}`).join(',')
  const airacNotice = React.useMemo(() => airacNoticeText(publishedOutdated, expiredOnDevice, currentAirac, manifestLastCheck),
    [publishedOutdated, expiredOnDevice, currentAirac, manifestLastCheck])
  const [dismissedAiracKey, setDismissedAiracKey] = useState<string | null>(null)
  const circuitFocus = useCircuitFocus()
  const [snapPicker, setSnapPicker] = useState<{ candidates: SnapCandidate[]; onPick: (wp: RouteWaypoint) => void } | null>(null)

  // ── Route-edit lock ─────────────────────────────────────────────────────
  // Drag handles only exist on what was tapped first. On Android the map
  // library hands a touch to a draggable handle the moment it starts on it
  // (no hold), so always-present handles turned ordinary pans near the route
  // into drags. Hence, unlike web (mouse), on touch:
  //  - ground: tapping a leg selects it (glow; its middle and two end
  //    points draggable) until the route changes or the map is tapped
  //    elsewhere; a point is draggable while its menu is open, and the
  //    route end while extending. Once the edit banner is up (and not
  //    while adding points) every handle is live: the user is editing and
  //    undo is one tap away;
  //  - flight: tapping a leg unlocks it the same way for LEG_UNLOCK_MS.
  // Any route change or flight start/stop clears it. Explicit actions (route
  // point menu, Direct To) need no unlock.
  const [selectedLeg, setSelectedLeg] = useState<number | null>(null)
  // Route point selected by a tap (ground): draggable and ringed, like a
  // selected leg's ends.
  const [selectedPoint, setSelectedPoint] = useState<number | null>(null)
  useEffect(() => { setSelectedLeg(null); setSelectedPoint(null) }, [waypoints, flyingActive])
  // Small bubble anchored above the tapped route point (its quick actions)
  // or leg (what to do next), instead of a sheet over the map (a long-press
  // on a point shows the same bubble).
  // How far the map extends above the overlay container (under the status
  // bar): map press points are offset by it (AviationMap bleedTop).
  const mapBleedTopRef = React.useRef(insets.top)
  mapBleedTopRef.current = insets.top
  const [routePopover, setRoutePopover] = useState<
    | { kind: 'point'; wpIdx: number; x: number; y: number; info?: { features: Feature[]; lngLat: [number, number] } }
    | { kind: 'leg'; leg: number; x: number; y: number; text: string }
    | null>(null)
  useEffect(() => { setRoutePopover(null) }, [waypoints, flyingActive])
  const [unlockedLeg, setUnlockedLeg] = useState<number | null>(null)
  useEffect(() => {
    if (unlockedLeg == null) return
    const t = setTimeout(() => setUnlockedLeg(null), LEG_UNLOCK_MS)
    return () => clearTimeout(t)
  }, [unlockedLeg])
  useEffect(() => { setUnlockedLeg(null) }, [waypoints, flyingActive])
  // In flight a tapped route point unlocks the same way, for LEG_UNLOCK_MS.
  useEffect(() => {
    if (!flyingActive || selectedPoint == null) return
    const t = setTimeout(() => setSelectedPoint(null), LEG_UNLOCK_MS)
    return () => clearTimeout(t)
  }, [flyingActive, selectedPoint])
  // A leg or point is unlocked for dragging in flight (pauses follow).
  const flightUnlock = flyingActive && (unlockedLeg != null || selectedPoint != null)
  // Extending is a ground-only mode.
  useEffect(() => { if (flyingActive) setExtending(false) }, [flyingActive])
  const handleLegPress = useCallback((leg: number, screenPoint?: [number, number]) => {
    const text = flyingActive
      ? `Unlocked for ${LEG_UNLOCK_S} s: drag its middle, ends or level`
      : 'Drag its middle to add a point, or its ends'
    if (flyingActive) setUnlockedLeg(leg)
    else setSelectedLeg(leg)
    setSelectedPoint(null)
    // A bubble at the tapped spot; a tap on the profile has no map spot, so
    // the hint pill says it there.
    // Map coordinates start under the status bar (the map bleeds under it),
    // the overlay container below it.
    if (screenPoint) { setRoutePopover({ kind: 'leg', leg, x: screenPoint[0], y: screenPoint[1] - mapBleedTopRef.current, text }); setRouteHint(null) }
    else { setRoutePopover(null); setRouteHint(flyingActive ? `Leg unlocked for ${LEG_UNLOCK_S} s: drag its level, middle or ends` : text) }
  }, [flyingActive])
  const handleRouteMiss = useCallback(() => { setSelectedLeg(null); setSelectedPoint(null); setRoutePopover(null); setLongPressMenu(null) }, [])
  // The leg bubble is a hint: it goes after a few seconds (the selection stays).
  useEffect(() => {
    if (routePopover?.kind !== 'leg') return
    const t = setTimeout(() => setRoutePopover(p => (p?.kind === 'leg' ? null : p)), 4000)
    return () => clearTimeout(t)
  }, [routePopover])

  // ── Location button: 'off' | 'passive' outside flight (Follow is the
  // flight-mode followGps state). Passive draws the own-position dot via
  // AviationMap's showOwnPosition; the camera only moves on an explicit
  // tap. Never starts logging, alerts or keep-awake (flight-only).
  const [locMode, setLocMode] = useState<'off' | 'passive'>('off')
  // Map is locked on the passive position dot (set by Locate, cleared by a user pan).
  // Drives the Locate button's yellow highlight, like the web app.
  const [locCentred, setLocCentred] = useState(false)
  useEffect(() => {
    // Permission already granted -> show the dot at startup (no prompt,
    // camera untouched). Otherwise nothing until the user taps.
    Location.getForegroundPermissions()
      .then(p => { if (p.status === 'granted') setLocMode(m => (m === 'off' ? 'passive' : m)) })
      .catch(() => {})
  }, [])
  const handleLocate = useCallback(async () => {
    if (flightModeStatus !== 'off') { setFollowGps(true); return }
    let perm = await Location.getForegroundPermissions()
    if (perm.status !== 'granted' && perm.canAskAgain) perm = await Location.requestForegroundPermissions()
    if (perm.status !== 'granted') {
      setLocMode('off')
      Alert.alert('Location unavailable', 'Allow location access for OpenVFR in system settings to show your position.')
      return
    }
    setLocMode('passive')
    try {
      // A fix younger than a minute, else wait up to 15 s for a new one.
      const pos = await Location.getPosition({ maxCachedAge: 60, timeout: 15 })
      if (pos) { setFindDestFlyTarget({ lat: pos.coordinates.latitude, lng: pos.coordinates.longitude, nonce: Date.now() }); setLocCentred(true) }
    } catch { /* no fix yet -- the dot appears once one arrives */ }
  }, [flightModeStatus])

  // In flight: return to following the aircraft once the map has been left
  // alone for FOLLOW_RETURN_MS after a pan -- a forgotten Re-center
  // otherwise leaves the map parked away from the aircraft. Not while
  // deliberately adjusting the route.
  //
  // Timer lives in a ref, re-armed straight from onUserPan: AviationMap
  // calls onUserPan on EVERY onRegionIsChanging frame of a drag, so a
  // per-pan state bump (the obvious "nonce" approach) commits dozens of
  // times per gesture in one macrotask and trips React's "Maximum update
  // depth exceeded". setFollowGps(false) is a no-op once already false.
  const followReturnTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const followReturnArmableRef = React.useRef(false)
  followReturnArmableRef.current = flightModeStatus !== 'off' && !flightUnlock
  const clearFollowReturn = useCallback(() => {
    if (followReturnTimerRef.current) { clearTimeout(followReturnTimerRef.current); followReturnTimerRef.current = null }
    followReturnAtStore.set(null)
  }, [followReturnAtStore])
  const handleUserPan = useCallback(() => {
    setRoutePopover(null)
    setLongPressMenu(null)
    setFollowGps(false)
    setLocCentred(false)
    clearFollowReturn()
    if (!followReturnArmableRef.current) return
    // onUserPan fires on every frame of a drag: only move the shown deadline
    // when it has changed by a visible amount.
    const at = Date.now() + FOLLOW_RETURN_MS
    const shown = followReturnAtStore.get()
    if (shown == null || at - shown > 250) followReturnAtStore.set(at)
    followReturnTimerRef.current = setTimeout(() => {
      followReturnTimerRef.current = null
      followReturnAtStore.set(null)
      if (followReturnArmableRef.current) setFollowGps(true)
    }, FOLLOW_RETURN_MS)
  }, [clearFollowReturn, followReturnAtStore])
  // Cancel a pending return when following resumes some other way, the
  // flight ends, a leg is unlocked for editing, or the screen unmounts.
  useEffect(() => {
    if (followGps || flightModeStatus === 'off' || flightUnlock) clearFollowReturn()
  }, [followGps, flightModeStatus, flightUnlock, clearFollowReturn])
  useEffect(() => clearFollowReturn, [clearFollowReturn])
  // An unlocked leg stops the map following the aircraft (it would slide
  // away under the finger); once the leg locks again the usual return to
  // follow is armed.
  const hadUnlockedLegRef = React.useRef(false)
  useEffect(() => {
    if (flightUnlock) { hadUnlockedLegRef.current = true; setFollowGps(false); return }
    if (hadUnlockedLegRef.current && flightModeStatus !== 'off') handleUserPan()
    hadUnlockedLegRef.current = false
  }, [flightUnlock, flightModeStatus, handleUserPan])

  // Leg level dragged in the vertical profile: null clears the leg's override
  // so it falls back to the route level.
  const handleLegLevelChange = useCallback((idx: number, altFt: number | null) => {
    const next = { ...(legOverrides[idx] ?? {}) }
    if (altFt == null) delete next.altFt
    else next.altFt = altFt
    setLegOverride(idx, next)
  }, [legOverrides, setLegOverride])

  // ── Map tools menu (single dot-grid button; see MapToolbar.tsx) ───────────
  // Find destination / brief / flight-mode sheets are controlled from here.
  const [showFindDest, setShowFindDest] = useState(false)
  const [showModePicker, setShowModePicker] = useState(false)
  const toolFlying = flightModeStatus !== 'off'
  // Ruler and extending the route are mutually exclusive: starting to
  // extend (from anywhere) switches the ruler off and clears it.
  useEffect(() => {
    if (extending) { setRulerMode(false); setRulerPoints([]) }
  }, [extending])
  // Stop extending; a lone start point is not a route, so it goes too.
  const finishExtending = useCallback(() => {
    setExtending(false)
    setSnapPicker(null)
    if (waypoints.length === 1) removeWaypoint(0)
    // Done also closes the edit session (the banner's tick): leaving it open
    // with extending off made taps on the map open info popups while the
    // "Editing" banner still looked active.
    if (editSessionActive) applyEditSession()
  }, [waypoints.length, removeWaypoint, editSessionActive, applyEditSession])
  // Banner Apply / Cancel also leave extend mode, so no stale hint pill stays.
  const cancelEditAndStopExtending = useCallback(() => { setExtending(false); setSnapPicker(null); cancelEditSession() }, [cancelEditSession])
  // One banner for the whole edit: it shows during an edit session and while
  // adding points (extending), so there is no separate hint pill with its own
  // Done. Its tick ends add mode and keeps the changes; its cross discards.
  const editBannerShown = editSessionActive || extending
  // A flight is on but the receiver has gone quiet, or gives no altitude (and no barometer stands in): what is
  // drawn is the last known fix / alerts judge position only.
  const gpsDegraded = flying && !simFlight.active && !simPosition && (gpsLost || (position?.noAlt === true && bestAltFt == null))
  const bannerTopAt = (row: number) => scaledTheme.space2 + bannerBelowRow + (editBannerShown ? EDIT_BANNER_H : 0) + row * BANNER_ROW_H
  const firstBannerRow = selectedLog ? 1 : 0
  const [offlineBannerH, setOfflineBannerH] = useState(0)
  const airacBannerShown = outdatedAirac.length > 0 && dismissedAiracKey !== outdatedAiracKey
  // Measured: its text takes one line or two.
  const [airacBannerH, setAiracBannerH] = useState(0)
  const airacBannerSpace = airacBannerShown ? Math.max(BANNER_ROW_H, airacBannerH + scaledTheme.space2) : 0
  const offlineBannerTop = bannerTopAt(firstBannerRow) + airacBannerSpace
  const bannerStackH = firstBannerRow * BANNER_ROW_H + airacBannerSpace + (offlineBannerH > 0 ? offlineBannerH + scaledTheme.space2 : 0)
  const bannerApply = useCallback(() => { if (extending) finishExtending(); else applyEditSession() }, [extending, finishExtending, applyEditSession])
  const bannerCancel = useCallback(() => { if (editSessionActive) cancelEditAndStopExtending(); else finishExtending() }, [editSessionActive, cancelEditAndStopExtending, finishExtending])

  // Props of the big memoized children (map, vertical profile) that were new objects or
  // functions on every MapScreen render, so a GPS tick or a traffic poll re-rendered them
  // whole. Same behaviour, stable identity.
  const toggleWindSurface = useCallback(() => setWindSurface((v) => !v), [])
  const closeRoutePopover = useCallback(() => setRoutePopover(null), [])
  const onRouteEndTap = useMemo(
    () => (flyingActive ? undefined : () => { if (extending) finishExtending(); else setExtending(true) }),
    [flyingActive, extending, finishExtending],
  )
  const mapCornerSlot = useMemo(() => (
    <CompassButton
      bearingStore={bearingStore}
      orientation={mapOrientation}
      canToggle={flyingActive}
      // Off flying mode this only turns the map back to north: the saved
      // flying orientation stays as it is.
      onResetNorth={() => { if (flyingActive) setMapOrientation('north'); setResetNorthNonce((n) => n + 1) }}
      onNextOrientation={() => {
        if (mapOrientation === 'north') setMapOrientation('track')
        else if (mapOrientation === 'track' && waypoints.length >= 2) setMapOrientation('course')
        else { setMapOrientation('north'); setResetNorthNonce((n) => n + 1) }
      }}
    />
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ), [bearingStore, mapOrientation, flyingActive, waypoints.length])
  const routeHeaderStart = useMemo(
    () => <RouteHeaderStart waypoints={waypoints} legOverrides={legOverrides} units={settings.units} cruiseKts={aircraftProfile?.cruiseIas} cruiseAltFt={aircraftProfile?.cruiseAltFt} />,
    [waypoints, legOverrides, settings.units, aircraftProfile?.cruiseIas, aircraftProfile?.cruiseAltFt],
  )
  // Ruler profile header and close: stable props for the memoized VerticalProfile.
  const rulerHeaderStart = useMemo(
    () => (rulerPoints.length === 2 ? <RulerHeaderStart from={rulerPoints[0]} to={rulerPoints[1]} units={settings.units} /> : null),
    [rulerPoints, settings.units],
  )
  const rulerHeaderEnd = useMemo(
    () => (rulerPoints.length === 2 ? <RulerHeaderEnd from={rulerPoints[0]} to={rulerPoints[1]} aircraftProfile={aircraftProfile} /> : null),
    [rulerPoints, aircraftProfile],
  )
  const clearRuler = useCallback(() => { setRulerPoints([]); setRulerMode(false) }, [])
  const toolIcon = (Icon: import("@tabler/icons-react-native").Icon) => (color: string) => <Icon size={22} strokeWidth={2} color={color} />
  const navigation = useNavigation()
  const voiceMute = useVoiceMuted()
  const instrument = useFlightInstrument({
    settings, update, flying: flightModeStatus !== 'off', extConnected,
    windowW: windowWidth, windowH: windowHeight, mapW: mapAreaW, mapH: mapAreaH, insets,
    gap: scaledTheme.space2, alertMargin: scaledTheme.space4, alertMaxW: ALERT_CARD_MAX_W,
    bottomClearance: INSTRUMENT_BOTTOM_CLEARANCE,
    controls: {
      columnW: CONTROL_COLUMN_W, row: controlsRow, rowBottom: topRightTopOffset - insets.top + CONTROL_BTN,
      rowContentW, rowMaxW: topRightMaxWidth,
    },
  })
  // Aiding comes from the real GPS only: a simulator's position says nothing about how this device moves.
  const gpsFlightActive = flying && !simFlight.active && !simPosition
  const aidPosition = gpsFlightActive ? position : null
  // Stable between fixes: MovableInstrument is memoized, so other changes of this screen do not touch it.
  const renderInstrument = useCallback((unlock: () => void) => (instrument.kind === 'attitude' ? (
    <AttitudeIndicator
      size={instrument.size}
      simAttitude={extConnected ? simAttitude : null}
      mount={settings.attitudeMount}
      onMountChange={instrument.setMount}
      aidPosition={aidPosition}
      gpsFlight={gpsFlightActive}
      turnPosition={activePosition}
      onHide={instrument.hide}
      onMove={unlock}
      onResetPlace={instrument.resetPlace}
      onUseTurn={instrument.chooseTurn}
    />
  ) : (
    <TurnIndicator
      size={instrument.size}
      position={activePosition}
      sourceLabel={gpsFlightActive ? 'GPS' : 'SIM'}
      onUseAttitude={instrument.attitudePossible ? instrument.chooseAttitude : undefined}
      ball={instrument.ball}
      onBallChange={instrument.setBall}
      onHide={instrument.hide}
      onMove={unlock}
      onResetPlace={instrument.resetPlace}
    />
  )), [instrument.kind, instrument.size, instrument.setMount, instrument.hide, instrument.resetPlace, instrument.chooseTurn,
    instrument.attitudePossible, instrument.chooseAttitude, instrument.ball, instrument.setBall,
    extConnected, simAttitude, settings.attitudeMount, aidPosition, gpsFlightActive, activePosition])
  const toolGroups: ToolGroupDef[] = [
    { id: 'fly', label: 'Flying', items: [toolFlying
      ? { id: 'stop', label: 'Stop flying', description: 'End flying mode and close the flight log', icon: toolIcon(IconPlaneArrival),
          onSelect: handleStopFlight }
      : { id: 'go', label: 'Go flying', description: 'Start flying mode with GPS or the touch simulator', icon: toolIcon(IconPlaneDeparture),
          onSelect: () => setShowModePicker(true) },
      ...(toolFlying ? [{ id: 'autozoom', label: settings.autoZoom && autoZoomPaused ? 'Resume' : 'Auto zoom',
        description: settings.autoZoom && autoZoomPaused
          ? 'Your own zoom paused auto zoom until the next takeoff or landing. Tap to resume it.'
          : settings.autoZoom
            ? 'Cruises at your cruise map scale (Settings) and zooms in as far as it can while you and your departure or destination both stay on screen. Zooming yourself pauses it. Tap to turn off.'
            : 'The map keeps your zoom level while following you. Tap to zoom automatically, keeping your departure or destination in view.',
        icon: toolIcon(IconZoomScan), active: settings.autoZoom && !autoZoomPaused, keepOpen: true,
        onSelect: () => { if (settings.autoZoom && autoZoomPaused) setAutoZoomResumeNonce((n) => n + 1); else update({ autoZoom: !settings.autoZoom }) } }] : []),
      ...(toolFlying && settings.instrumentEnabled ? [{ id: 'attitude', label: instrument.kind === 'turn' ? 'Turn' : 'Attitude',
        description: instrument.kind === 'turn'
          ? (settings.instrumentShown ? 'Hide the GPS turn indicator.' : 'Show the GPS turn indicator. Supplementary only, not for flight in cloud.')
          : (settings.instrumentShown ? 'Hide the attitude indicator (experimental).' : 'Show the attitude indicator (experimental). Supplementary only, not for flight in cloud.'),
        icon: toolIcon(IconPlaneTilt), active: settings.instrumentShown, keepOpen: true,
        onSelect: instrument.toggle }] : []),
      ...(toolFlying ? [{ id: 'direct', label: 'Direct to',
        description: 'Fly direct to an aerodrome, place or coordinate from your present position. Legs already flown are kept; a point further along the route is a shortcut.',
        icon: toolIcon(IconNavigation),
        onSelect: () => setShowFindDest(true) }] : []),
      ...(toolFlying && waypoints.length >= 2 ? [{ id: 'plog', label: 'Pilot log',
        description: 'Route table with live ETA and ATA, comms ahead and nearby nav aids.',
        icon: toolIcon(IconListDetails),
        onSelect: () => setShowPlog(true) }] : []),
      ...(voiceInMenu ? [{ id: 'voice', label: voiceMute.muted ? 'Unmute' : 'Mute voice',
        description: voiceMute.muted
          ? 'Voice alerts are muted for a while. Tap to unmute them.'
          : 'Mute voice alerts for 10 minutes, e.g. during a radio exchange.',
        icon: voiceMute.muted ? toolIcon(IconVolumeOff) : toolIcon(IconVolume), active: voiceMute.muted, keepOpen: true,
        onSelect: () => setVoiceMuted(!voiceMute.muted) }] : []),
    ] },
    { id: 'find', label: 'Find & look up', items: [
      { id: 'dest', label: 'Find dest.', description: 'Search aerodromes by name, fuel, surface and runway length, sorted by distance from you or the map centre',
        icon: toolIcon(IconSearch), onSelect: () => setShowFindDest(true) },
      { id: 'home', label: settings.homeAirfield || 'Home',
        description: settings.homeAirfield ? `Centre the map on your home airfield, ${settings.homeAirfield}` : 'No home airfield set yet. Open an aerodrome and tap its home button.',
        icon: toolIcon(IconHome), dim: !homeCoord,
        onSelect: () => { if (homeCoord) setFindDestFlyTarget({ lat: homeCoord[1], lng: homeCoord[0], zoom: 13, nonce: Date.now() }) } },
    ] },
    { id: 'tools', label: 'Map tools', items: [
      { id: 'notepad', label: 'Notepad', description: 'Scribble clearances, ATIS, QNH or frequencies with your finger. Kept on this device until you clear it.',
        icon: toolIcon(IconNotes), badge: hasNotes, onSelect: openNotepad },
      { id: 'ruler', label: 'Ruler', description: 'Measure distance and bearing: tap two points on the map. Tap again to switch off and clear.',
        icon: toolIcon(IconRulerMeasure), active: rulerMode, onSelect: () => { if (!rulerMode) finishExtending(); setRulerMode(!rulerMode); setRulerPoints([]) } },
      ...(toolFlying ? [{ id: 'drop', label: 'Drop point', description: 'Save your current position as a place in the "Dropped in Flight" folder',
        icon: toolIcon(IconMapPinPlus),
        onSelect: () => {
          if (!activePosition) return
          saveWaypoint({ id: Crypto.randomUUID(), name: `Drop ${new Date().toUTCString().slice(17, 22)}z`, lat: activePosition.lat, lng: activePosition.lng, folder: 'Dropped in Flight', updatedAt: Date.now() })
        } }] : []),
    ] },
    { id: 'app', label: 'Go to', items: [
      { id: 'plan', label: 'Flight plan', description: 'Open the flight plan: route, legs, fuel, aircraft and flight logs',
        icon: toolIcon(IconClipboardList), onSelect: () => navigation.navigate('Plan' as never) },
      { id: 'settings', label: 'Settings', description: 'Open settings: units, map display, sensors and account',
        icon: toolIcon(IconSettings), onSelect: () => navigation.navigate('Settings' as never) },
    ] },
  ]

  // Every route change opens an edit session (ground and flight), so the
  // banner offers Undo / Redo and a one-tap revert to the route as it was
  // before the first change, until Apply / Keep. Starting or ending a
  // flight closes the session, so a revert never crosses that boundary.
  // Only while the map is the focused screen: edits made in the flight plan
  // (Plan screen stacks above the map) must not open a session, or the banner
  // would be up on return. Leaving the map keeps its open edits (Apply).
  useEffect(() => {
    setEditSessionArmed(screenFocused)
    if (!screenFocused) applyEditSession()
  }, [screenFocused, setEditSessionArmed, applyEditSession])
  useEffect(() => { applyEditSession() }, [flyingActive, applyEditSession])

  const handlePlanTap = useCallback((wp: RouteWaypoint) => {
    addWaypoint(wp)
  }, [addWaypoint])

  // Extending, tap with nothing to snap to: a missed tap must not end the
  // mode or drop a stray point, so it only explains how to add a free point.
  const handlePlanEmptyTap = useCallback(() => {
    setRouteHint('Nothing to add here. Long-press for this exact point, or tap Done.')
  }, [])

  const handlePlanCandidates = useCallback((candidates: SnapCandidate[]) => {
    setSnapPicker({ candidates, onPick: handlePlanTap })
  }, [handlePlanTap])

  const handleWaypointMove = useCallback((index: number, pos: { lat: number; lng: number }) => {
    updateWaypoint(index, pos)
  }, [updateWaypoint])

  // Existing waypoint drag released near 2+ snap targets — ambiguous, show
  // picker; picking replaces the waypoint's position (mirrors web's
  // commitDrag "replaceMode" snapPicker branch).
  const handleWaypointMoveCandidates = useCallback((index: number, candidates: SnapCandidate[]) => {
    setSnapPicker({ candidates, onPick: (wp) => updateWaypoint(index, wp) })
  }, [updateWaypoint])

  // Leg-midpoint drag-insert resolved unambiguously (raw point or single
  // snap target) — insert directly, same as a leg tap.
  const handleLegInsert = useCallback((afterIndex: number, wp: RouteWaypoint) => {
    insertWaypoint(afterIndex, wp)
  }, [insertWaypoint])

  // Leg-midpoint drag-insert near 2+ snap targets — show picker; picking
  // inserts the chosen candidate.
  const handleLegInsertCandidates = useCallback((afterIndex: number, candidates: SnapCandidate[]) => {
    setSnapPicker({ candidates, onPick: (wp) => insertWaypoint(afterIndex, wp) })
  }, [insertWaypoint])

  // Tap or long-press on a route point: its bubble (routePopover). There is
  // no separate bigger menu: the bubble holds every point action.
  const handleWaypointPress = useCallback((index: number, features: Feature[], lngLat: [number, number], screenPoint: [number, number]) => {
    const under = features.filter(f => {
      const p = f.properties ?? {}
      return f.geometry?.type === 'Point' && p.featureType !== 'wp' && p.featureType !== 'leg' && !p.notamId && !p.cluster_id
    })
    // The tapped point is ringed and can be dragged: on the ground until the
    // route changes or a tap misses the route, in flight for LEG_UNLOCK_MS.
    // Its quick actions sit in a small bubble above it.
    setSelectedPoint(index)
    setSelectedLeg(null)
    setRouteHint(null)
    setLongPressMenu(null)
    if (flyingActive) setUnlockedLeg(null)
    setRoutePopover({ kind: 'point', wpIdx: index, x: screenPoint[0], y: screenPoint[1] - mapBleedTopRef.current, info: under.length ? { features: under, lngLat } : undefined })
  }, [flyingActive])
  // The point bubble goes with the selection (flight unlock expiring, a tap
  // elsewhere, another leg tapped).
  useEffect(() => {
    if (routePopover?.kind === 'point' && selectedPoint !== routePopover.wpIdx) setRoutePopover(null)
  }, [selectedPoint, routePopover])

  const { waypoints: userWaypoints, saveWaypoint } = useUserWaypointContext()
  const userWaypointsFC = useMemo<FeatureCollection>(() => ({
    type: 'FeatureCollection',
    features: userWaypoints.map(w => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [w.lng, w.lat] },
      properties: { name: w.name, id: w.id, folder: w.folder },
    })),
  }), [userWaypoints])

  // Map-line coords for the viewed flight log (selectedLog/selectedTrack
  // sourced above near showLogProfile)
  const pastTrack = useMemo<[number, number][]>(
    () => selectedTrack.map(p => [p.lng, p.lat] as [number, number]),
    [selectedTrack],
  )
  const pastTrackGeoJson = useMemo(() => trackToGeoJson(selectedTrack) as FeatureCollection, [selectedTrack])

  // Chart scrub distance (NM) -> map marker, along whichever line the visible
  // chart shows: ruler, viewed past log (mirrors showLogProfile's own
  // priority), look-ahead, then the planned route.
  const profileCursorFor = useCallback((nm: number): ProfileCursor | null => {
    if (showRulerProfile) {
      const c = coordinateAlongRouteNm(rulerPoints, nm)
      return { lngLat: [c.lng, c.lat] }
    }
    if (showLogProfile && selectedLogProfile) {
      // Flight log: the aircraft at the inspected point, pointing along the recorded track.
      const c = flownCoordinateAt(selectedLogProfile.points, nm)
      const p = flownPointAt(selectedLogProfile.points, nm)
      return c ? { lngLat: [c.lng, c.lat], trackDeg: p?.trkDeg ?? 0 } : null
    }
    if (showLookaheadProfile && aheadWaypoints.length >= 2) {
      const c = coordinateAlongRouteNm(aheadWaypoints, nm)
      return { lngLat: [c.lng, c.lat] }
    }
    if (showPlannedProfile && waypoints.length >= 2) {
      const c = coordinateAlongRouteNm(waypoints, nm)
      return { lngLat: [c.lng, c.lat] }
    }
    return null
  }, [showRulerProfile, rulerPoints, showLogProfile, selectedLogProfile, showLookaheadProfile, aheadWaypoints, showPlannedProfile, waypoints])
  const handleProfileHover = useCallback((nm: number | null) => {
    profileCursorStore.set(nm == null ? null : profileCursorFor(nm))
  }, [profileCursorStore, profileCursorFor])
  // A marker left over from a chart that's no longer shown would sit on the
  // wrong line: clear it whenever the source line changes.
  useEffect(() => { profileCursorStore.set(null) }, [profileCursorFor, profileCursorStore])

  // Long-press menu — offers "Save Waypoint" for any long-pressed map point
  // (a long-press on a route point shows that point's bubble instead, see
  // handleWaypointPress). It also offers this exact point for the route:
  // on the ground "Add to route (this point)" / "Start route here" (taps
  // while extending snap to map features, so this is how a free point is
  // added), in flight "Direct to here".
  useEffect(() => { setLongPressMenu(null) }, [flyingActive])
  // Name prompt for a place: a new one, or renaming `id` (just saved from the bubble).
  const [savingWpAt,    setSavingWpAt]    = useState<{ lat: number; lng: number; id?: string } | null>(null)
  const [wpSaveName,    setWpSaveName]    = useState('')

  const handleLongPress = useCallback((feature: Feature, screenPoint?: [number, number]) => {
    if (feature.geometry.type === 'Point') {
      const [lng, lat] = (feature.geometry as Point).coordinates
      setRoutePopover(null)
      setLongPressMenu({ lat, lng, x: screenPoint?.[0] ?? 200, y: (screenPoint?.[1] ?? 300) - mapBleedTopRef.current })
    }
  }, [])
  // Save the long-pressed spot as a place straight away (auto name, no
  // typing, e.g. in flight); the bubble then offers Rename.
  const handleQuickSavePlace = useCallback(() => {
    const m = longPressMenu
    if (!m) return
    const id = Crypto.randomUUID()
    const name = nextPlaceName(userWaypoints.map(w => w.name))
    // Confirm only once it is stored: a failed write must not read as saved.
    saveWaypoint({ id, name, lat: m.lat, lng: m.lng, folder: '', updatedAt: Date.now() }).then(
      () => setLongPressMenu(p => (p && p.lat === m.lat && p.lng === m.lng ? { ...m, saved: { id, name } } : p)),
      (err) => {
        console.warn('[place] save failed', err)
        setLongPressMenu(p => (p && p.lat === m.lat && p.lng === m.lng ? { ...m, saveFailed: true } : p))
      },
    )
  }, [longPressMenu, userWaypoints, saveWaypoint])
  // The saved-confirmation bubble goes after a few seconds.
  useEffect(() => {
    if (!longPressMenu?.saved) return
    const t = setTimeout(() => setLongPressMenu(p => (p?.saved ? null : p)), 5000)
    return () => clearTimeout(t)
  }, [longPressMenu])

  const handleConfirmSaveWaypoint = useCallback(() => {
    if (!savingWpAt) return
    // Blank name -> auto "Place N" so saving needs no typing (e.g. in flight).
    const name = wpSaveName.trim() || nextPlaceName(userWaypoints.map(w => w.name))
    saveWaypoint({
      // Renaming the place just saved from the bubble keeps its id.
      id:        savingWpAt.id ?? Crypto.randomUUID(),
      name,
      lat:       savingWpAt.lat,
      lng:       savingWpAt.lng,
      folder:    '',
      updatedAt: Date.now(),
    })
    setSavingWpAt(null); setWpSaveName('')
  }, [savingWpAt, wpSaveName, saveWaypoint, userWaypoints])

  const handleLayerChange = useCallback((key: keyof LayerState, on: boolean) => {
    setLayers(l => {
      const next = { ...l, [key]: on }
      // Fire-and-forget persist -- mirrors useSettings.ts's update() pattern.
      // Only meaningful once the initial load above has resolved (or failed);
      // writing before that could race the load and get clobbered the same
      // way web's useLayerVisibility guards against (see its hasUserEditedRef
      // comment) -- not adding that same guard here since the load above sets
      // layersLoadedRef synchronously in the .then/.catch before any UI could
      // plausibly fire a toggle, but kept as an explicit signal for future
      // readers rather than a silent assumption.
      settingsDb.set('ovfr:layerVisibility', next).catch(() => {})
      return next
    })
  }, [])
  // Satellite imagery is a planning-only basemap: its provider's terms class
  // aircraft navigation as a "High Risk Activity" the imagery is not intended
  // for, and it's the wrong basemap for reading airspace in flight anyway.
  // Entering any flight mode (real GPS or Simulate) forces vector; the
  // Satellite option in MapDisplaySheet is disabled until the flight ends.
  // handleLayerChange persists the change, so the app also comes back up in
  // vector mode after a mid-flight restart. Mirrors web's MapView.
  useEffect(() => {
    if (flyingActive && layers.satellite) handleLayerChange('satellite', false)
  }, [flyingActive, layers.satellite, handleLayerChange])

  // Terrain-layer memory lock: hillshade (~231MB) + contours (~117MB) PMTiles
  // sources are sticky-mounted in AviationMap (MapLibre Native throws "id
  // cannot be changed" if unmounted/re-added) and their visibility persists
  // to AsyncStorage, so a pilot who ever enables them gets them back on at
  // the very next cold restart -- the highest memory-pressure moment, when
  // auth/session restore and initial data sync are also competing for RAM.
  // A real OutOfMemoryError from this exact combination was already caught
  // on-device (see AviationMap.tsx's readyStage doc comment and
  // apps/native/.scratch/oom-investigation.md) even with staggered mount
  // timing. Locking them off by device RAM tier (see deviceMemory.ts) is the
  // same adaptive-feature-gating technique as the satellite lock above,
  // applied to the heaviest optional map layers instead of a flight-mode
  // gate. landuse (~87MB, default-on) is excluded from this lock -- much
  // lighter, and locking a default-on layer would be a bigger UX regression
  // for comparatively little memory saved.
  const terrainMemoryLocked = useMemo(() => isLowMemoryDevice(), [])
  useEffect(() => {
    if (!terrainMemoryLocked) return
    if (layers.hillshade) handleLayerChange('hillshade', false)
    if (layers.contours) handleLayerChange('contours', false)
    if (layers.terrainColor) handleLayerChange('terrainColor', false)
  }, [terrainMemoryLocked, layers.hillshade, layers.contours, layers.terrainColor, handleLayerChange])

  return (
    <View style={[styles.container, { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]}>
      {/* Map renders edge to edge, under the status bar; this faint band keeps
          the status icons legible on a light map. */}
      <StatusScrim height={insets.top} />
      <BaroPromptModal />
      <View style={styles.mapContainer} onLayout={(e) => {
        const h = Math.round(e.nativeEvent.layout.height)
        setMapAreaH(h)
        // Rounding must not start a back and forth between the two heights.
        const sum = h + Math.round(laidOutChartHRef.current)
        setMapPlusChartH((old) => old != null && Math.abs(old - sum) < 2 ? old : sum)
        setMapAreaW(Math.round(e.nativeEvent.layout.width))
      }}>
        <AviationMap
          gpsPosition={activePosition}
          simActive={simPosition != null}
          waypoints={waypoints}
          activeRouteId={activeRouteId}
          routeFitNonce={routeFitNonce}
          airspaceCeilingFt={settings.airspaceCeilingFt}
          distanceUnit={settings.units.distance}
          showClassCtr={layers.classCtr}
          showClassCtma={layers.classCtma}
          showClassG={layers.classG}
          showRestricted={layers.restricted}
          showGlider={layers.glider}
          showModel={layers.model}
          showPara={layers.para}
          showNra={layers.nra}
          showLfa={layers.lfa}
          showAerodromes={layers.aerodromes}
          showNavaids={layers.navaids}
          showWaypoints={layers.waypoints}
          showVfrWaypoints={layers.vfrWaypoints}
          showHoldings={layers.holdings}
          showCircuits={layers.circuits}
          showObstacles={layers.obstacles}
          showRunways={layers.runways}
          runwayWindHighlight={runwayWindHighlight}
          showLandmarks={layers.landmarks}
          showSummits={layers.summits}
          metricHeights={settings.units.distance === 'km'}
          // Terrain layers are never drawn over satellite imagery (see
          // MapDisplaySheet's Terrain section).
          showLanduse={layers.landuse && !layers.satellite}
          showPower={layers.power}
          showAerialways={layers.aerialways}
          showHillshade={layers.hillshade && !layers.satellite}
          showTerrainColor={layers.terrainColor && !layers.satellite}
          terrainColorRefAltFt={settings.terrainColorRefAltFt}
          showContours={layers.contours && !layers.satellite}
          showWind={layers.wind}
          windAltFt={windOverlay.altFt}
          windLabel={windOverlay.label}
          windSurface={windSurface}
          onToggleWindSurface={toggleWindSurface}
          notamStatus={notamPillStatus}
          trafficStore={trafficStore}
          notamCirclesFC={notamCirclesFC}
          notamPointsFC={notamPointsFC}
          notamObstaclesFC={notamObstaclesFC}
          notamPolygonsFC={notamPolygonsFC}
          notamMatchedAirspaceFC={notamMatchedAirspaceFC}
          dupActiveAirspaceFC={dupActiveAirspaceFC}
          userWaypointsFC={userWaypointsFC}
          basemapMode={layers.satellite ? 'satellite' : 'vector'}
          flyToTarget={findDestFlyTarget}
          initialCenter={homeCoord ?? undefined}
          initialZoom={homeCoord ? 11 : undefined}
          autoZoom={settings.autoZoom}
          autoZoomResumeNonce={autoZoomResumeNonce}
          cruiseMapScale={settings.cruiseMapScale}
          flyingActive={flyingActive}
          onAutoZoomPausedChange={setAutoZoomPaused}
          trajectoryNm={settings.trajectoryNm}
          trajectoryMode={settings.trajectoryMode ?? 'time'}
          trajectoryThresholds={flyThresholds}
          terrainFt={agl}
          followGps={followGps}
          onUserPan={handleUserPan}
          // A connected external simulator always shows its position (it was
          // connected to be seen), like the Passive dot.
          showOwnPosition={(locMode === 'passive' || extConnected) && !flyingActive}
          // Aircraft icon only in flight (GPS, touch simulator, or on the
          // external feed); on the ground the own-position dot is the one
          // position marker, and Off shows none.
          showAircraft={flyingActive}
          mapOrientation={mapOrientation}
          activeWpIdx={activeWpIdx}
          bearingStore={bearingStore}
          resetNorthNonce={resetNorthNonce}
          // Compass sits bottom right, just above the scale pill (inside the map
          // area, so it follows the profile panel up and down).
          mapCornerSlot={mapCornerSlot}
          onFeatureTap={handleFeatureTap as (features: Feature[], lngLat: [number,number]) => void}
          onLongPress={handleLongPress}
          onWaypointMove={handleWaypointMove}
          onWaypointMoveCandidates={handleWaypointMoveCandidates}
          // A dragged point dropped onto its neighbour is removed. A tap on a
          // point opens its menu (Details / Direct to / Remove).
          onWaypointRemove={removeWaypoint}
          onWaypointPress={handleWaypointPress}
          onRouteDragStart={closeRoutePopover}
          // Tap the route's last point on the ground: start (or stop) extending it.
          onRouteEndTap={onRouteEndTap}
          // A tapped leg becomes draggable (ground: selected; flight: unlocked
          // for LEG_UNLOCK_MS). A tap off the route clears the selection.
          onLegPress={handleLegPress}
          onRouteMiss={handleRouteMiss}
          onLegTap={handleLegTap}
          onLegInsert={handleLegInsert}
          onLegInsertCandidates={handleLegInsertCandidates}
          // Ground, once the edit banner is up (an edit is open, undo is one
          // tap away): every handle is live and shown, so further changes need
          // no tap first. Not while adding points, where the map is panned a
          // lot to find the next one. Flight: only the unlocked leg.
          editLocked={flyingActive || !editSessionActive || extending}
          unlockedLeg={flyingActive ? unlockedLeg : selectedLeg}
          unlockedPoint={flyingActive ? selectedPoint
            : selectedPoint != null ? selectedPoint
            : extending && waypoints.length > 0 ? waypoints.length - 1 : null}
          selectedPoint={selectedPoint}
          planningMode={extending}
          extendingEnd={extending && waypoints.length > 0}
          onPlanTap={handlePlanTap}
          onPlanCandidates={handlePlanCandidates}
          onPlanEmptyTap={handlePlanEmptyTap}
          // Labels hide while extending or with a leg unlocked, so the
          // route under the finger stays clear.
          // Only the selected leg's own label goes (it would cover its
          // handle); the others stay readable while editing.
          showLegLabels={!extending}
          legLabelHiddenLeg={unlockedLeg ?? selectedLeg}
          legIasKts={legIasKts}
          pastTrack={pastTrack}
          screenFocused={screenFocused}
          pastTrackGeoJson={pastTrackGeoJson}
          liveTrailFC={liveTrailFC}
          profileCursorStore={profileCursorStore}
          rulerMode={rulerMode}
          rulerPoints={rulerPoints}
          onRulerTap={setRulerPoints}
          onMapReady={handleMapReady}
          mapCountries={servedCountries}
          mountedCountries={mountedCountries}
          airspaceCountries={airspaceCountries}
          storedMapOnly={storedMapOnly}
          onViewportChange={handleViewportChange}
          bleedTop={insets.top}
          bleedBottom={bottomStackPresent ? 0 : insets.bottom}
          followAvoid={instrument.box}
          overlayRight={insets.railRight}
        />

        {snapPicker && (
          <SnapPicker
            candidates={snapPicker.candidates}
            onPick={snapPicker.onPick}
            onClose={() => setSnapPicker(null)}
          />
        )}

        {/* Long-press action menu — bare-point long-press offers a choice
            instead of silently adding to route (matches web's right-click
            context-menu pattern, adapted to touch). */}
        {longPressMenu && (longPressMenu.saved ? (
          <MapPopover
            x={longPressMenu.x} y={longPressMenu.y}
            text={`Saved as ${longPressMenu.saved.name}`}
            actions={[{ key: 'rename', icon: 'edit', label: 'Rename', accessibilityLabel: 'Rename the saved place',
              onPress: () => { const m = longPressMenu; setLongPressMenu(null); setWpSaveName(m.saved!.name); setSavingWpAt({ lat: m.lat, lng: m.lng, id: m.saved!.id }) } }]}
            testID="map-spot-popover"
          />
        ) : (
          <MapPopover
            x={longPressMenu.x} y={longPressMenu.y}
            text={longPressMenu.saveFailed ? 'Could not save. Try again.' : [spotGround.ground ?? (spotGround.loading ? 'Ground …' : null), spotGround.around].filter(Boolean).join('\n') || undefined}
            actions={[
              { key: 'save', icon: 'bookmark', label: 'Save', accessibilityLabel: 'Save this spot as a place', onPress: handleQuickSavePlace },
              // Ground: this exact point goes on the end of the route (taps
              // while extending snap to map features, so this is how a free
              // point is added). Flight: fly direct to it, rejoining the
              // route if it lies near a leg ahead.
              ...(flyingActive
                ? (activePosition ? [{ key: 'direct', icon: 'plane' as const, label: 'Direct', accessibilityLabel: 'Direct to here',
                    onPress: () => { const m = longPressMenu; setLongPressMenu(null); flyDirect({ lat: m.lat, lng: m.lng }, true) } }] : [])
                : [{ key: 'route', icon: 'addCircle' as const, label: waypoints.length ? 'Add to route' : 'Start route',
                    accessibilityLabel: waypoints.length ? 'Add this exact point to the end of the route' : 'Start a route here',
                    onPress: () => { const m = longPressMenu; setLongPressMenu(null); addWaypoint({ lat: m.lat, lng: m.lng }); setExtending(true) } }]),
            ]}
            testID="map-spot-popover"
          />
        ))}

        {/* Quick bubble above a tapped route point / leg (see routePopover). */}
        {routePopover?.kind === 'leg' && (
          <MapPopover x={routePopover.x} y={routePopover.y} text={routePopover.text} testID="route-leg-popover" />
        )}
        {routePopover?.kind === 'point' && waypoints[routePopover.wpIdx] && (() => {
          const idx = routePopover.wpIdx
          const wp = waypoints[idx]
          const info = routePopover.info
          const actions: MapPopoverAction[] = []
          if (info) actions.push({ key: 'details', icon: 'info', accessibilityLabel: 'Details',
            onPress: () => { setRoutePopover(null); void handleFeatureTap(info.features, info.lngLat) } })
          if (flyingActive && activePosition && idx >= activeWpIdx) {
            const labels = DIRECT_ACTION_LABELS[directKind(wp)]
            actions.push({ key: 'direct', icon: 'plane', label: labels.short, accessibilityLabel: labels.long,
              onPress: () => { setRoutePopover(null); flyDirect(wp) } })
          }
          actions.push({ key: 'minus', icon: 'trash', accessibilityLabel: 'Remove from route', danger: true,
            onPress: () => { setRoutePopover(null); removeWaypoint(idx) } })
          return (
            <MapPopover
              x={routePopover.x} y={routePopover.y}
              title={wp.name ?? `WP${idx + 1}`}
              // In flight the point is draggable for LEG_UNLOCK_MS only: say so.
              text={flyingActive ? `unlocked ${LEG_UNLOCK_S} s` : undefined}
              actions={actions}
              testID="route-point-popover"
            />
          )
        })()}

        {/* Save-waypoint name prompt — rendered as a proper Modal (not an
            absolute overlay on top of the MapLibre surface) so Android's
            adjustResize keyboard handling actually applies — matches
            RouteLibrarySheet/UserWaypointLibrarySheet's Modal pattern. */}
        <NativeSheet
          isPresented={!!savingWpAt}
          onDismiss={() => { setSavingWpAt(null); setWpSaveName('') }}
          title="Save place"
          testID="save-waypoint-sheet"
        >
          <View style={{ paddingHorizontal: scaledTheme.space4, paddingTop: scaledTheme.space3, gap: scaledTheme.space2 }}>
          <Text style={styles.savePromptCoord}>
            Save place at {savingWpAt?.lat.toFixed(5)}, {savingWpAt?.lng.toFixed(5)}
          </Text>
          <TextInput
            style={styles.wpNameInput}
            value={wpSaveName}
            onChangeText={setWpSaveName}
            placeholder={nextPlaceName(userWaypoints.map(w => w.name))}
            placeholderTextColor={theme.textFaint}
            autoFocus
            returnKeyType="done"
            onSubmitEditing={handleConfirmSaveWaypoint}
          />
          <View style={{ flexDirection: 'row', gap: scaledTheme.space2 }}>
            <TouchableOpacity style={styles.savePromptBtn} onPress={handleConfirmSaveWaypoint}>
              <Text style={styles.savePromptBtnTxt}>Save</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.savePromptCancel} onPress={() => { setSavingWpAt(null); setWpSaveName('') }}>
              <Text style={styles.savePromptCancelTxt}>Cancel</Text>
            </TouchableOpacity>
          </View>
          </View>
        </NativeSheet>

        {/* Consolidated notification stack — top-centre, severity-ordered */}
        {/* Keyed by flying: the "recent" alert history belongs to one flight and is dropped when it ends. */}
        <NotificationCenter
          key={flyingActive ? 'flying' : 'ground'}
          airspaceAlerts={airspaceAlerts}
          onDismissAirspace={dismissAirspace}
          obstructionAlerts={settings.alertObstacles ? obstructionAlerts : NO_ALERTS}
          onDismissObstruction={dismissObstruction}
          airfieldAlerts={settings.alertAerodromes ? airfieldAlerts : NO_ALERTS}
          onDismissAirfield={dismissAirfield}
          airspaceNotifications={settings.alertAirspaceEvents ? airspaceNotifications : NO_ALERTS}
          ceilingMsg={ceilingEscalatedMsg}
          reminderNote={reminderNote}
          onDismissReminder={() => setReminderNote(null)}
          planningNotice={planningNotice}
          onDismissPlanning={dismissPlanningNotice}
          // Below the route edit banner and the route hint pill (top left).
          topInset={(editBannerShown ? EDIT_BANNER_H : 0) + (routeHint ? ROUTE_HINT_H : 0)
            // below the banners (they are drawn over the same corner, and would hide a warning)
            + bannerAlertInset(bannerStackH, controlsRow && !controlsInStrip, bannerBelowRow > 0, ALERTS_BELOW_ROW, scaledTheme.space2)}
          rightInset={insets.railRight}
          controls={controlsInStrip ? 'none' : controlsRow ? 'row' : 'column'}
          maxCards={alertMaxCards}
          missingData={missingAlertData}
          gpsState={gpsDegraded ? (gpsLost ? 'lost' : 'noAlt') : null}
          voice={voiceOpts}
          routeAirspaceKeys={routeAirspaceKeys}
          ownAltFt={positionForAlerts && !positionForAlerts.noAlt ? positionForAlerts.altFt : null}
        />

        {/* Viewed flight log banner — Logs segment "View" action on PlanScreen */}
        {selectedLog && (
          <View style={[styles.pastTrackBanner, { right: bannerRight, top: bannerTopAt(0) }]}>
            <AppIcon name="navigate" size={13} color="#c4b5fd" />
            <Text style={styles.pastTrackBannerTxt} numberOfLines={1}>
              {selectedLog.departureIcao || '?'} → {selectedLog.arrivalIcao || '?'} · {selectedLog.distanceNm.toFixed(0)} NM
            </Text>
            <TouchableOpacity onPress={clearView} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <AppIcon name="close" size={15} color={theme.textMuted} />
            </TouchableOpacity>
          </View>
        )}

        {/* Outdated-AIRAC warning -- non-blocking, stacked under the log banner */}
        {airacBannerShown && (
          <View
            style={[styles.pastTrackBanner, styles.airacBanner, { right: bannerRight, top: bannerTopAt(firstBannerRow) }]}
            onLayout={(e) => setAiracBannerH(Math.round(e.nativeEvent.layout.height))}
          >
            <AppIcon name="warning" size={13} color={theme.statusWarn} />
            <Text style={styles.pastTrackBannerTxt} numberOfLines={2}>
              {airacNotice}
            </Text>
            <TouchableOpacity onPress={recheckAirac} disabled={airacChecking} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <AppIcon name="refresh" size={15} color={airacChecking ? theme.textFaint : theme.textMuted} />
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setDismissedAiracKey(outdatedAiracKey)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <AppIcon name="close" size={15} color={theme.textMuted} />
            </TouchableOpacity>
          </View>
        )}

        {/* Offline status of the flight: what is not on the device (online, with a route or in flight), or that the
            connection is gone and what is missing then. Stacked under the AIRAC notice. */}
        <OfflineStatusBanner
          waypoints={waypoints}
          position={scopePosLat !== null && scopePosLng !== null ? { lat: scopePosLat, lng: scopePosLng } : null}
          flying={flyingActive}
          storedMapInFlight={!settings.onlineMapInFlight}
          style={[styles.pastTrackBanner, { right: bannerRight, top: offlineBannerTop }]}
          textStyle={styles.pastTrackBannerTxt}
          onOpenOfflineData={(countries) => (navigation as unknown as { navigate: (n: string, p: object) => void }).navigate('OfflineData', { add: countries })}
          onHeight={setOfflineBannerH}
        />

        {/* Runway focus (experimental aerodrome details): the sheet covers the map, so the focus outlives it and
            is ended here (or by opening another aerodrome). */}
        {circuitFocus && (
          <View style={[styles.pastTrackBanner, styles.circuitFocusBanner, { right: bannerRight, top: bannerTopAt(0) + bannerStackH }]}>
            <Text style={styles.pastTrackBannerTxt} numberOfLines={2}>
              {circuitFocus.aerodrome}: only RWY {circuitFocus.runway} circuits shown
            </Text>
            <TouchableOpacity onPress={() => setCircuitFocus(null)} accessibilityLabel="Show all circuits"
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <AppIcon name="close" size={15} color={theme.textMuted} />
            </TouchableOpacity>
          </View>
        )}

        {/* Flight instrument (opt-in, flying modes): bottom left of the map or where the pilot put it, always clear
            of the button column, the compass and the bottom pills (instrumentArea). Alerts and banners draw above
            it (their zIndex). Outside the MapLibre view, so map gestures never reach it. */}
        {instrument.visible && (
          <MovableInstrument layout={instrument.layoutKey} size={instrument.size} area={instrument.area} place={instrument.place} onPlaceChange={instrument.setPlace}>
            {renderInstrument}
          </MovableInstrument>
        )}
      </View>

      {/* Map controls — lower right, outside MapLibre GL surface. Offset above
          the VerticalProfile + GaugesBar stack (position:absolute buttons don't
          reflow with the flex layout below). VicinityBriefSheet trigger stacked
          above the layers button — replaces the former separate Frequency /
          Regional NOTAMs / Weather Along Route buttons (three stacked icons
          eating vertical space and, on small screens, pushing the column off
          the top of the screen) with one consolidated Freq/Wx/NOTAM sheet. */}
      <View
        style={[
          styles.topRight,
          controlsInStrip && statusBlock
            ? {
                top: Math.max(scaledTheme.space2, (statusBlock.height - CONTROL_BTN) / 2),
                right: windowWidth - statusBlock.x + scaledTheme.space2,
                maxWidth: stripW,
              }
            : controlsRow
              ? { top: topRightTopOffset, right: edgeRight, maxWidth: topRightMaxWidth }
              : { top: topRightTopOffset, right: edgeRight, maxHeight: topRightMaxHeight },
        ]}
        pointerEvents="box-none"
      >
      <ScrollView
        horizontal={controlsRow}
        style={controlsRow ? { maxWidth: topRightMaxWidth } : { maxHeight: topRightMaxHeight }}
        contentContainerStyle={{
          flexDirection: controlsRow ? 'row-reverse' : 'column',
          alignItems: controlsRow ? 'center' : 'flex-end',
        }}
        onContentSizeChange={(w, h) => { if (controlsRow) setRowContentW(Math.ceil(w)); else setColumnContentH(h) }}
        showsVerticalScrollIndicator={false}
        showsHorizontalScrollIndicator={false}
        pointerEvents="box-none"
      >
        {/* Stack order, top to bottom: Map tools menu (flying, find & look up,
            ruler, route lock), layers, orientation (flying only), live plog
            (flying only), Locate, and the voice-alert mute (flying with voice
            alerts on) at the very bottom. */}
        <View style={stackGap}>
          <MapToolbar groups={toolGroups} />
        </View>
        <View style={stackGap}>
          <VicinityBriefSheet
            nearby={nearbyFreqs}
            regionalNotams={regionalNotamsAll}
            regionalStatus={regionalNotamsState}
            waypoints={waypoints}
            position={activePosition}
            homeIcao={settings.homeAirfield || undefined}
          />
        </View>
        <FindDestinationSheet
          center={activePosition ? { lat: activePosition.lat, lng: activePosition.lng, altFt: activePosition.altFt } : mapCentreForFindDest}
          homeIcao={settings.homeAirfield || null}
          aircraftProfile={aircraftProfile}
          onFlyTo={(lat, lng, zoom) => setFindDestFlyTarget({ lat, lng, zoom, nonce: Date.now() })}
          // In flight each row is Direct To (rejoining the route when the
          // point lies near a leg ahead); on the ground + starts or extends
          // the route.
          directTo={flyingActive}
          onAddToRoute={(wp, isAerodrome) => {
            // An aerodrome ends the route; a place or coordinate is an
            // en-route fix the route can rejoin after.
            if (flyingActive) { flyDirect(wp, !isAerodrome); setShowFindDest(false); return }
            addWaypoint(wp); setExtending(true)
          }}
          routePoints={waypoints}
          onInsertInRoute={flyingActive ? undefined : (wp, afterIdx) => { insertWaypoint(afterIdx, wp) }}
          places={userWaypoints}
          onSavePlace={(lat, lng) => saveWaypoint({
            id: Crypto.randomUUID(), name: nextPlaceName(userWaypoints.map(w => w.name)),
            lat, lng, folder: '', updatedAt: Date.now(),
          })}
          open={showFindDest}
          onOpenChange={setShowFindDest}
        />
        <View style={stackGap}>
          <MapDisplaySheet
            layers={layers}
            ceilingFt={settings.airspaceCeilingFt}
            onLayerChange={handleLayerChange}
            onCeilingChange={(ft) => update({ airspaceCeilingFt: ft })}
            trafficVertFilterFt={settings.trafficVertFilterFt}
            onTrafficVertFilterChange={(ft) => update({ trafficVertFilterFt: ft })}
            flyingActive={flyingActive}
            terrainColorRefAltFt={settings.terrainColorRefAltFt}
            onTerrainColorRefAltFtChange={(ft) => update({ terrainColorRefAltFt: ft })}
            // The terrain colour follows the live altitude only while flying (AviationMap): the
            // reference altitude field is shown on the ground, also with a position known.
            inFlight={flyingActive}
            satelliteLocked={flyingActive}
            terrainMemoryLocked={terrainMemoryLocked}
          />
        </View>
        {flightModeStatus !== 'off' && waypoints.length >= 2 && (
          <LivePlogPanel
            waypoints={waypoints} activeWpIdx={activeWpIdx} plogData={plogData}
            open={showPlog} onOpenChange={setShowPlog}
          />
        )}
        <FlightModeSheet
          status={flightModeStatus}
          onStartGps={handleStartGpsFly}
          onStartSim={handleStartSim}
          onStop={handleStopFlight}
          open={showModePicker}
          onOpenChange={setShowModePicker}
          aircraftChoices={aircraftChoices}
          selectedAircraftId={settings.selectedAircraftId || ''}
          onSelectAircraft={(id) => void update({ selectedAircraftId: id })}
          onAddAircraft={() => { setShowModePicker(false); navigation.navigate('Plan' as never) }}
          externalFeed={extConnected}
        />
        <View style={stackGap}>
          <TouchableOpacity
            style={[styles.iconBtn, (flightModeStatus !== 'off' ? followGps : locMode === 'passive' && locCentred) && styles.iconBtnActive]}
            activeOpacity={0.85}
            onPress={handleLocate}
            onLongPress={() => { if (flightModeStatus === 'off') setLocMode('off') }}
            accessibilityLabel={flightModeStatus !== 'off' ? (followGps ? 'Following aircraft' : 'Map not following. Tap to re-centre on aircraft') : locMode === 'passive' ? 'Centre on my position. Long-press to turn location off.' : 'Show my position'}
          >
            <AppIcon
              name={(flightModeStatus !== 'off' ? followGps : locMode === 'passive') ? 'locateFilled' : 'locate'}
              size={18}
              color={(flightModeStatus !== 'off' ? followGps : locMode === 'passive' && locCentred) ? theme.accentBlue : theme.textPrimary}
            />
            <FollowCountdown returnAtStore={followReturnAtStore} />
          </TouchableOpacity>
        </View>
        {voiceActive && !voiceInMenu && (
          <View style={stackGap}>
            <VoiceMuteButton style={styles.iconBtn} activeStyle={styles.iconBtnActive} />
          </View>
        )}
      </ScrollView>
      </View>

      {autoFly.suggestion && (
        <AutoFlyBanner
          kind={autoFly.suggestion}
          top={scaledTheme.space3}
          onAccept={autoFly.accept}
          onDismiss={autoFly.dismiss}
        />
      )}
      {!autoFly.suggestion && untaggedLog && aircraftChoices.length > 0 && flightModeStatus !== 'sim' && (
        <LogAircraftBanner
          route={logRouteLabel(storedLogs.find(l => l.id === untaggedLog.id) ?? untaggedLog)}
          choices={aircraftChoices}
          top={scaledTheme.space3}
          onPick={handleTagLogAircraft}
          onDismiss={() => setUntaggedLog(null)}
        />
      )}

      {/* Route edit session: opens on the first edit in planning mode, stays
          for every change, then Apply keeps them (unsaved) or Cancel restores. */}
      {editBannerShown && (
        <RouteEditBanner
          // Same top offset and height as the toolbar buttons on the right, and
          // below the status bar (only the map may bleed under it).
          top={topRightTopOffset}
          left={edgeLeft}
          label={flyingActive ? 'Route changed' : extending ? 'Add points' : 'Editing'}
          cancelLabel={flyingActive ? 'Revert: restore the route as it was before these changes' : 'Cancel changes'}
          applyLabel={flyingActive ? 'Keep the changes' : 'Apply changes'}
          canUndo={canUndo} canRedo={canRedo}
          onUndo={undoRoute} onRedo={redoRoute}
          onCancel={bannerCancel} onApply={bannerApply}
        />
      )}

      {/* Short hint (leg unlocked, missed tap, empty route) under the edit banner. */}
      {(routeHint || (extending && !waypoints.length)) && (
        <View
          style={[styles.routeHintPill, { top: topRightTopOffset + (editBannerShown ? EDIT_BANNER_H : 0), left: edgeLeft }]}
          testID="route-hint"
        >
          <Text style={styles.routeHintTxt} numberOfLines={2}>
            {routeHint ?? 'Tap an aerodrome or point to start the route'}
          </Text>
        </View>
      )}

      {/* FLY button replaced by FlightModeSheet, stacked in topRight with the
          layers/frequency buttons instead of its own large pill — was taking
          up too much dedicated screen space for a single toggle. */}

      {showRulerProfile && (
        <>
          <VerticalProfile
            corridorBand={false}
            waypoints={rulerPoints}
            // Stable empty list: a fresh [] rebuilt the whole profile (airspace crossings, labels) on every render.
            legOverrides={NO_LEG_OVERRIDES}
            units={settings.units}
            airspaceCeilingFt={settings.airspaceCeilingFt}
            msaMargins={settings.msaMargins}
            aircraftProfile={aircraftProfile}
            weatherStations={rulerWeatherStations}
            headerStart={rulerHeaderStart}
            headerEnd={rulerHeaderEnd}
            onClose={clearRuler}
            closeLabel="Clear ruler"
            height={profileHeight}
            onHeightChange={setProfileHeight}
            onHoverDistNm={handleProfileHover}
          />
        </>
      )}

      {showPlannedProfile && (
        <VerticalProfile
          waypoints={waypoints}
          legOverrides={legOverrides}
          // Leg levels: on the ground every leg can be dragged; in flight only
          // the unlocked leg (tapped on the map or here) for LEG_UNLOCK_MS.
          onLegLevelChange={handleLegLevelChange}
          levelEditLeg={flyingActive ? unlockedLeg : undefined}
          onLegTap={flyingActive ? handleLegPress : undefined}
          units={settings.units}
          airspaceCeilingFt={settings.airspaceCeilingFt}
          msaMargins={settings.msaMargins}
          aircraftProfile={aircraftProfile}
          headerStart={routeHeaderStart}
          headerEnd={flyingActive ? (
            <>
              {profileNotepadBtn}
              <ProfileViewToggle label="Ahead" accessibilityLabel="Show the path ahead of the aircraft" onPress={() => setShowWholeRoute(false)} />
            </>
          ) : undefined}
          currentDistNm={currentDistNm}
          currentAltFt={bestAltFt ?? undefined}
          currentSpeedKts={activePosition?.speedKts}
          currentVSpeedFpm={altitudeSource.vsFtMin ?? undefined}
          crossTrackNm={crossTrackNm}
          weatherStations={routeWeatherStations}
          trafficStore={layers.traffic ? trafficStore : undefined}
          trajectoryMode={settings.trajectoryMode ?? 'time'}
          trajectoryNm={settings.trajectoryNm}
          height={profileHeight}
          onHeightChange={setProfileHeight}
          onHoverDistNm={handleProfileHover}
        />
      )}

      {showLookaheadProfile && aheadPath && (
        <VerticalProfile
          title={aheadPath.onRoute
            ? `ROUTE AHEAD · TRK ${Math.round(aheadPath.trackDeg)}°`
            : `${waypoints.length >= 2 ? 'OFF ROUTE · ' : ''}TRK ${Math.round(aheadPath.trackDeg)}°`}
          followAircraft={!aheadPath.onRoute}
          corridorBand={aheadPath.onRoute}
          airborneEnds={aheadAirborneEnds}
          headerStart={<ProfileModeLabel
            text={aheadPath.onRoute ? 'ROUTE AHEAD'
              : `${waypoints.length >= 2 ? 'OFF ROUTE · ' : ''}TRK ${String(Math.round(aheadPath.trackDeg)).padStart(3, '0')}°`}
            warn={!aheadPath.onRoute && waypoints.length >= 2} />}
          headerEnd={waypoints.length >= 2 ? (
            <>
              {profileNotepadBtn}
              <ProfileViewToggle label="Whole route" accessibilityLabel="Show the whole planned route" onPress={() => setShowWholeRoute(true)} />
            </>
          ) : profileNotepadBtn}
          waypoints={aheadWaypoints}
          legOverrides={lookaheadLegOverrides}
          units={settings.units}
          airspaceCeilingFt={settings.airspaceCeilingFt}
          msaMargins={settings.msaMargins}
          aircraftProfile={aircraftProfile}
          currentDistNm={lookaheadDistNm}
          currentAltFt={bestAltFt ?? undefined}
          currentSpeedKts={activePosition?.speedKts}
          currentVSpeedFpm={altitudeSource.vsFtMin ?? undefined}
          weatherStations={routeWeatherStations}
          trafficStore={layers.traffic ? trafficStore : undefined}
          trajectoryMode={settings.trajectoryMode ?? 'time'}
          trajectoryNm={settings.trajectoryNm}
          height={profileHeight}
          onHeightChange={setProfileHeight}
          onHoverDistNm={handleProfileHover}
        />
      )}

      {showLogProfile && selectedLogProfile && (
        <VerticalProfile
          corridorBand={false}
          waypoints={selectedLogProfile.path}
          legOverrides={NO_LEG_OVERRIDES}
          flown={selectedLogProfile.points}
          units={settings.units}
          airspaceCeilingFt={settings.airspaceCeilingFt}
          msaMargins={settings.msaMargins}
          aircraftProfile={aircraftProfile}
          onClose={clearView}
          closeLabel="Close the flight log"
          jumpToTs={logJumpTs}
          plannedRoute={selectedLogRoute}
          height={profileHeight}
          onHeightChange={setProfileHeight}
          onHoverDistNm={handleProfileHover}
        />
      )}

      {/* Convenience "show profile" arrow — only visible when the panel is
          collapsed, since dragging back up from a fully-collapsed 0px handle
          can be fiddly to grab precisely. */}
      {profileShown && profileHeight <= COLLAPSE_THRESHOLD && reopenProfileH != null && (
        <TouchableOpacity
          style={[styles.showProfileBtn, { bottom: GAUGES_BAR_H + (simFlight.active ? SIM_PANEL_H : 0) + scaledTheme.space1 }]}
          onPress={() => setProfileHeight(reopenProfileH)}
        >
          <AppIcon name="chevronUp" size={18} color={theme.textPrimary} />
        </TouchableOpacity>
      )}

      {simFlight.active && (
        <SimControlPanel
          // Rounded like the panel shows them, so the memoized panel skips ticks that change nothing visible.
          speedKts={Math.round(simFlight.position?.speedKts ?? 0)}
          altFt={Math.round(simFlight.position?.altFt ?? 0)}
          trackDeg={Math.round(simFlight.position?.trackDeg ?? 0)}
          onAdjustHeading={simFlight.adjustHeading}
          onAdjustSpeed={simFlight.adjustSpeed}
          onAdjustAlt={simFlight.adjustAlt}
          onAdvance={handleSimAdvance}
          onStop={handleStopFlight}
        />
      )}

      {flightModeStatus !== 'off' && (
        <GaugesBar
          position={activePosition}
          agl={gaugeGroundFt}
          wind={wind}
          showAgl={settings.showAltitudeAgl}
          onToggleAgl={() => update({ showAltitudeAgl: !settings.showAltitudeAgl })}
          altitudeSource={altitudeSource}
          showQnh={settings.showQnhOnPaltGauge}
          onToggleQnh={() => update({ showQnhOnPaltGauge: !settings.showQnhOnPaltGauge })}
          showLocalTime={settings.showLocalTime}
          onToggleLocalTime={() => update({ showLocalTime: !settings.showLocalTime })}
          varioBatteryLow={varioBatteryLow}
          baroExpected={settings.useInternalBarometer || vario.status === 'connected' || vario.status === 'connecting'}
        />
      )}

      <AerodromePopup
        feature={aerodromeFeature}
        maxCrosswindKts={aircraftProfile?.maxCrosswindKts}
        onClose={() => setAerodromeFeature(null)}
        onRunwayWind={handleRunwayWind}
        regionalNotams={regionalNotamsAll}
        regionalStatus={regionalNotamsState}
        routeWaypoints={waypoints}
        routeAction={aerodromeFeature?.lat == null || aerodromeFeature.lng == null ? undefined
          : routeActionFor({ lat: aerodromeFeature.lat, lng: aerodromeFeature.lng, name: aerodromeFeature.icao || aerodromeFeature.name }, false)}
      />
      <ChartOverlayBar />
      <ChartViewer />
      <Notepad open={showNotepad} onClose={closeNotepad} alert={showNotepad ? notepadAlert : null} />
      <AirspacePopup
        features={airspaceFeatures}
        regionalNotams={regionalNotamHits}
        subject={airspaceSubject}
        at={airspaceAt}
        routeAction={airspaceSubject?.routeWp ? routeActionFor(airspaceSubject.routeWp, true) : undefined}
        onClose={() => { setAirspaceFeatures([]); setRegionalNotamHits([]); setAirspaceSubject(null); setAirspaceAt(null) }}
      />
      <FeaturePopup
        feature={featureInfo}
        onClose={() => setFeatureInfo(null)}
        // Ground: append and keep extending from it. Flight: Direct To (a navaid / reporting point / place / obstacle is an en-route
        // fix: rejoin after it).
        routeAction={featureInfo?.canAddToRoute && featureInfo.lngLat
          ? routeActionFor({ lng: featureInfo.lngLat[0], lat: featureInfo.lngLat[1], name: featureInfo.routeName ?? featureInfo.name }, true)
          : undefined}
      />
    </View>
  )
}

function makeStyles(theme: ScaledTheme) {
 return {
  container:    { flex: 1, backgroundColor: theme.surfaceBase },
  mapContainer: { flex: 1 },
  savePromptCoord: { color: theme.textMuted, fontSize: theme.textXs, marginBottom: theme.space1 },
  savePromptBtn: {
    flexDirection: 'row', alignItems: 'center', gap: theme.space2,
    paddingVertical: theme.space2, paddingHorizontal: theme.space2,
  },
  savePromptBtnTxt:    { color: theme.textPrimary, fontSize: theme.textSm, fontWeight: '600' },
  savePromptCancel:    { paddingVertical: theme.space2, paddingHorizontal: theme.space2, alignItems: 'center' },
  savePromptCancelTxt: { color: theme.textMuted, fontSize: theme.textSm },
  modalRoot: { flex: 1, justifyContent: 'flex-end' },
  modalBackdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.45)' },
  modalSheet: {
    backgroundColor: theme.surfaceSheet,
    borderTopLeftRadius: 20, borderTopRightRadius: 20,
    borderBottomLeftRadius: 0, borderBottomRightRadius: 0,
    borderTopWidth: 1, borderColor: theme.borderDefault,
    padding: theme.space3, gap: theme.space2,
    overflow: 'hidden',
  },
  handle: {
    width: 40, height: 4, borderRadius: 2,
    backgroundColor: theme.borderDefault,
    alignSelf: 'center', marginBottom: theme.space1,
  },
  wpNameInput: {
    backgroundColor: theme.surfaceBase, borderRadius: theme.radiusSm,
    borderWidth: 1, borderColor: theme.borderSubtle,
    color: theme.textPrimary, fontSize: theme.textSm,
    paddingHorizontal: theme.space2, paddingVertical: theme.space2,
  },
  topRight: {
    position: 'absolute',
    right:    theme.space2,
    zIndex:   50,   // above MapLibre GL surface
    alignItems: 'flex-end',
  },
  pastTrackBanner: {
    position: 'absolute', left: theme.space2, right: theme.space2,
    zIndex: 45,
    flexDirection: 'row', alignItems: 'center', gap: theme.space2,
    backgroundColor: theme.surfaceSheet, borderRadius: theme.radiusMd,
    borderWidth: 1, borderColor: '#a78bfa',
    paddingHorizontal: theme.space3, paddingVertical: theme.space2,
  },
  airacBanner: { borderColor: theme.statusWarn },
  circuitFocusBanner: { borderColor: CIRCUIT_FOCUS_COLOR },
  routeHintPill: {
    position: 'absolute', left: theme.space2, maxWidth: '72%',
    zIndex: 46,
    flexDirection: 'row', alignItems: 'center', gap: theme.space2,
    backgroundColor: 'rgba(19,24,36,0.94)', borderRadius: theme.radiusMd,
    borderWidth: 1, borderColor: '#22d3ee',
    paddingLeft: theme.space3, paddingRight: theme.space2, paddingVertical: theme.space2,
  },
  routeHintTxt: { flexShrink: 1, color: '#e5e7eb', fontSize: theme.textXs, fontWeight: '600' },
  routeHintDone: {
    paddingHorizontal: theme.space3, paddingVertical: theme.space1,
    borderRadius: theme.radiusFull, backgroundColor: '#22d3ee',
  },
  routeHintDoneTxt: { color: '#0b1220', fontSize: theme.textXs, fontWeight: '700' },
  pastTrackBannerTxt: { flex: 1, color: theme.textPrimary, fontSize: theme.textXs, fontWeight: '600' },
  iconBtn: {
    width:           40,
    height:          40,
    borderRadius:    theme.radiusMd,
    backgroundColor: theme.surfaceSheet,
    borderWidth:     1,
    borderColor:     theme.borderDefault,
    alignItems:      'center',
    justifyContent:  'center',
  },
  // Active = blue outline + blue icon on the normal dark fill, matching the
  // flight-mode and layers buttons (a solid blue fill looked out of place).
  iconBtnActive: {
    borderColor: theme.accentBlue,
  },
  showProfileBtn: {
    position:        'absolute',
    alignSelf:       'center',
    width:           36,
    height:          20,
    borderRadius:    theme.radiusMd,
    backgroundColor: theme.surfaceSheet,
    borderWidth:     1,
    borderColor:     theme.borderDefault,
    alignItems:      'center',
    justifyContent:  'center',
    zIndex:          40,
  },
} as const
}
