/**
 * AviationMap — full-screen MapLibre GL Native map with aviation overlay layers.
 * Uses @maplibre/maplibre-react-native v11 API (named exports, Layer component).
 */

import type { NotamListStatus } from '@open-vfr/shared/notamView'
import { demRealAbroad } from '@open-vfr/shared/terrainDem'
import {
  BASEMAP_TOGGLE_LAYERS, HILLSHADE_MAXZOOM, PYLON_IMAGE, aboveLevelStack, basemapAboveSourceId, basemapSourceId, basemapStack, stackBaseId, stackSlotId, type AnyLayer,
} from '@open-vfr/shared/basemapStack'
import { showTrajectoryLine, DEFAULT_AUTO_FLY_THRESHOLDS, type AutoFlyThresholds } from '@open-vfr/shared/autoFlyDetect'
import { nativeLayers, type LayerProps, type NativeLayer } from '../utils/nativeLayers'
import { CRASH_CHECK, CRASH_CHECK_HAZARD } from '../utils/crashCheck'
import { reportMapMounting, reportMapStyleLoaded } from '../utils/bootGuard'
import { Layer } from './SafeLayer'
import React, { useRef, useCallback, useMemo, useEffect, useState } from 'react'
import { NOTAM_OBSTACLE_MIN_ZOOM } from '@open-vfr/shared/notamMapLayers'
import { AERODROME_LETTER_LAYER, PARA_ZONE_SYMBOL_LAYER, AERODROME_ACTIVITY_LAYERS, AERODROME_ACTIVITY_SOURCE, aerodromeActivityPoints, MODEL_FLYING_IMAGE, PARACHUTING_IMAGE, OSM_HELIPAD_IMAGE, OSM_HELIPAD_LAYER, OSM_MODEL_FIELD_IMAGE, OSM_MODEL_FIELD_LAYER, OSM_STRIP_IMAGE, WINDSOCK_IMAGE, WINDSOCK_LAYER, forFullSizeImages, aerodromeIconImage, aerodromeIconRotate, aerodromeIconSize } from '@open-vfr/shared/aerodromeSymbol'
import { StyleSheet, View, Text, TouchableOpacity, ScrollView, Linking, useWindowDimensions, AppState } from 'react-native'
import {
  Map,
  Camera,
  GeoJSONSource,
  VectorSource,
  RasterDEMSource,
  Images,
  ViewAnnotation,
  type CameraRef,
  type MapRef,
  type ViewAnnotationEvent,
  type ViewAnnotationRef,
  type GeoJSONSourceRef,
} from '@maplibre/maplibre-react-native'
import type { NativeSyntheticEvent } from 'react-native'
import type { PressEvent, PressEventWithFeatures } from '@maplibre/maplibre-react-native'
import type { ExpressionSpecification } from '@maplibre/maplibre-gl-style-spec'
import type { Feature, FeatureCollection, Point } from 'geojson'
import { rankTapCandidates, tapSlopPx } from '@open-vfr/shared/tapPick'
import type { ViewStateChangeEvent } from '@maplibre/maplibre-react-native'
import { OBSTACLE_COLORS, WAYPOINT_COLORS, RUNWAY_COLORS, AERODROME_COLORS, LANDMARK_COLORS, LANDMARK_DEFAULT_COLOR } from '@open-vfr/shared/featureColors'
import { computeAtcStatus, isNotamAtcRelated, isNotamHoursChangeRelated, type HoursEntry as AtcHoursEntry } from '@open-vfr/shared/atcStatus'
import { sunriseSunset } from '@open-vfr/shared/sunCalc'
import { ATTRIBUTION_SOURCES, COPERNICUS_GLO30_NOTICE, FULL_CREDITS_LINK } from '@open-vfr/shared/attributionSources'
import { MapInfoBar, type MapInfoBarHandle } from './MapInfoBar'
import { fetchAerodromeNotamTexts } from '@open-vfr/shared/fetchNotam'
import { regionsForIcaos } from '@open-vfr/shared/notamRegionScope'
import { API_BASE, TILE_BASE } from '../config'
import { LIGHT } from '@protomaps/basemaps'
import { NativeSheet } from './NativeSheet'
import { archiveMaxzoom, waitForTileManifest, getCachedTileManifest, manifestFetchedThisSession } from '@open-vfr/shared/tileManifest'
import { authHeaders } from '../utils/authClient'
import {
  buildRunwayWindHighlight,
  type RunwayWindHighlightEnd,
} from '@open-vfr/shared/runwayWind'
import { ACTIVE_AREA_FILL_OPACITY, AIRSPACE_COLORS as AC, CONTROLLED_CLASSES, DAILY_USE_PLAN_COLOR, NOTAM_COLOR, RESTRICTED_INSET, ZONE_TYPES, controlledStyle, controlledStyleUnknown } from '@open-vfr/shared/airspaceColors'
import {
  AIRSPACE_LABEL_TEXT_FIELD as SHARED_AIRSPACE_LABEL_TEXT_FIELD, AIRSPACE_RESTRICTED_LABEL_TEXT_FIELD as SHARED_RESTRICTED_LABEL_TEXT_FIELD,
  CLASSLESS_CONTROLLED_FILTER, DANGER_FILTER, RESTRICTED_FILTER, controlledKindFilter,
} from '@open-vfr/shared/airspaceMapExpressions'
import { aerodromeId } from '@open-vfr/shared/aerodromeId'
import { formatObstacleName, formatLandmarkName, obstacleWaypointName, isObstacleFeature, snapIconName, CURRENT_POSITION_LABEL, landmarkKind, LANDMARK_ICON_IMAGE } from '@open-vfr/shared/snapLabels'
import { chooseSnapTarget, sortSnapCandidates, snapHintText, neighbourAtDrop } from '@open-vfr/shared/snapChoice'

import {
  SATELLITE_STYLE,
  createProtomapsStyle,
  BASEMAP_ATTRIBUTION,
  homeCountry,
  countryArchivePmtilesUrl,
} from '../config'
import type { GpsPosition } from '../utils/gpsTypes'
import type { MapOrientation } from '../utils/gpsTypes'
import {
  recenterNeeded, chooseAutoZoom, createFocusTracker, distNm, ownshipUpdateNeeded,
  followOffset, zoomForScale, AIRBORNE_KTS, CRUISE_SCALE_DEFAULT,
  createStopTracker, nearAnyPoint, AT_AERODROME_NM, AUTO_ZOOM_CLOSEST_SCALE, TAXI_SCALE, STOPPED_KTS,
  type FollowSnapshot,
} from '@open-vfr/shared/followZoom'
import type { RouteWaypoint } from '../utils/routeCalc'
import { legHandleMounted, pointHandleMounted, type RouteHandle } from '../utils/routeHandles'
import { advancePosition, bearingDeg, distanceNm, magneticBearingDeg } from '../utils/routeCalc'
import { legLabelVariants } from '@open-vfr/shared/legLabels'
import { theme, useScaledTheme, useThemedStyles, type ScaledTheme } from '../styles/theme'
import { OFFLINE_ASSETS, resolveUri, resolveFileUri, localMaxzoom, isStored } from '../utils/offlineCache'
import { countryArchiveFile, countryDisplayTilesFile, countryTerrainFile, getServedCountries, type CountryDisplayTiles, type CountryArchive } from '@open-vfr/shared/countryData'
import { airspaceDedupeFilters } from '@open-vfr/shared/airspaceTileDedupe'
import { useSafetyCountries } from '../hooks/useCountries'
import { groundSourcesWanted, countriesForPoint } from '@open-vfr/shared/countryScope'
import { EUROPEAN_REGIONS } from '@open-vfr/shared/regions'

import { buildTerrainColorExpr } from '@open-vfr/shared/terrainColor'
import { terrainColorLiveAltFt } from '../utils/terrainColorAlt'
import { useWindGrid } from '../hooks/useWindGrid'
import { useSafetyPoints, useTileData, useMapData } from '../hooks/useTileData'
import { eachPlaceIn, type PointSource } from '@open-vfr/shared/pointTable'
import { useTileDataTick, createTileDerived, useTileDerived } from '../utils/tileDerived'
import { parseAerodromeDetails, localAreaInfo, AREA_KINDS } from '@open-vfr/shared/aerodromeDetails'
import { ChartOverlayLayer } from './ChartOverlay'
import { overlayGeometry } from '@open-vfr/shared/chartsIndex'
import { cornersBounds } from '@open-vfr/shared/chartDocument'
import { getChartUiState, useChartFitToken } from '../utils/charts'
import { pointInRing } from '../utils/pointInPolygon'
import { OBSTACLE_ICON_IMAGE } from '../utils/obstacleIconImage'
import { badgeLayers, GROUP_BADGE_FILTER, groupCount, groupSplitZoom, groupTop, hazardFilter, hazardIconImage, hazardLevel, type HazardLevel, GROUP_INFO_KEY, type GroupInfo, LANDMARK_NAME_FILTER, LANDMARK_SORT_KEY, LANDMARK_SYMBOL_FILTER, OBSTACLE_LABEL_MINZOOM, OBSTACLE_LABEL_SORT_KEY, OBSTACLE_SYMBOL_FILTER, obstacleMapLabel } from '@open-vfr/shared/pointSymbolStyle'
import { DETAILS_MIN_ZOOM, DETAIL_TAP_EDGE_LAYERS, DETAIL_TAP_FILL_LAYERS, NSA_HATCH_IMAGE, buildDetailsMapData, staticColorLayers, layerFilter, focusWithCircuits, isDrawnClubPoint, LABEL_ANCHORS, landmarkLabelFilter, landmarkNamesTakenByPoints, replacedRunwayKeys, withoutRunways } from '@open-vfr/shared/aerodromeDetailsStyle'
import { getCircuitFocus, setCircuitFocus, useCircuitFocus } from '../utils/circuitFocus'
import { useRelevantAerodromes } from '../utils/relevantAerodrome'
import { setCameraView, useCameraView } from '../utils/cameraView'
import { displaceReportingPoints, displaceWaypoints, NATIVE_RADII, sameDisplacement, waypointBlockers, type Blocker } from '@open-vfr/shared/symbolDeclutter'
import { setDisplacedWaypoints, useDisplacedWaypoints } from '../utils/displacedWaypoints'
import { LogManager } from '@maplibre/maplibre-react-native'
import { createValueStore, useStoreValue, type ValueStore } from '../utils/valueStore'
import { getNotamCoordinateFocus, subscribeNotamCoordinateFocus, clearNotamCoordinateFocus, type NotamCoordinateFocus } from '@open-vfr/shared/notamCoordinateFocus'
import { CONTOUR_LABEL_FILTER, CONTOUR_LABEL_TEXT, CONTOUR_LINE_OPACITY, CONTOUR_LINE_WIDTH } from '@open-vfr/shared/contourStyle'
import { summitLayers } from '@open-vfr/shared/summitLayers'
import { FLOWN_COLOR, FLOWN_GAP_COLOR } from '@open-vfr/shared/radarStyle'

const DISPLAY_TILE_KINDS: readonly CountryDisplayTiles[] = ['obstacles', 'landmarks', 'aeroways', 'airspace', 'summits']

/**
 * A country's display tiles of a dataset can be drawn now: stored on the device, or published and the tile host reached
 * this session. Offline with tiles published but not stored, the country's GeoJSON is drawn instead (else its airspace
 * was missing from the map although its files were on the device).
 */
/**
 * Relief strength per archive, chosen on a device (Alps and flat country). MapLibre Native reads the
 * height encoding of a PMTiles source from the archive's own metadata, not from the source's `encoding`. The older
 * `<cc>-hillshade` archives do not name it, so their Terrarium heights are read as Mapbox ones, 25.6 times too steep:
 * they need a far smaller value, and still look flatter. (Their terrain colour is wrong for the same reason.) `<cc>-terrain` archives name it.
 */
const reliefStrength = (url: string): number => (demRealAbroad(url) ? 0.2 : 0.02)

function hasDisplayTiles(cc: string, kind: CountryDisplayTiles): boolean {
  const f = countryDisplayTilesFile(cc, kind)
  if (isStored(f)) return true
  return !!getCachedTileManifest()?.files?.[f] && manifestFetchedThisSession()
}

// Suppress the PMTiles header-race transient error at cold start -- same
// benign race web's MapView.tsx suppresses in its map.on('error', ...)
// handler: the pmtiles archive header read races the initial response
// (dev-server/CDN warm-up, connection still establishing); the library
// retries internally and the map loads fine right after (confirmed via
// on-device logcat + screenshot -- map renders correctly a moment later).
// Native's own logger reports it as an 'error'-level 'Style' log before
// that retry resolves it, with different wording ('...magic number
// exception' vs web's 'Wrong magic number') but the same underlying race.
// MapLibre Native's MapView already calls LogManager.start()/stop() itself
// on mount/unmount, so registering the filter here at module scope (not
// per-mount) is enough -- onLog only ever holds one handler, so this must
// not be duplicated elsewhere.
LogManager.onLog(({ level, message }) => {
  if (level === 'error' && message.includes('magic number exception')) return true
  return false
})

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------
export type AviationMapProps = {
  gpsPosition?: GpsPosition | null
  /** True once a simulator/external position feed is supplying gpsPosition
   *  instead of the device's own GPS. Used to re-center the camera the
   *  moment the position source switches, without requiring the user to
   *  tap a manual recenter/follow button. */
  simActive?: boolean
  /** Flying mode is on: a new flying session restarts the taxi-zoom situation tracking. */
  flyingActive?: boolean
  waypoints?: RouteWaypoint[]
  airspaceCeilingFt?: number
  /** Distance unit for the scale bar. Defaults to nautical miles. */
  distanceUnit?: 'nm' | 'km'
  showClassCtr?:   boolean
  showClassCtma?:  boolean
  showClassG?:     boolean
  showRestricted?: boolean
  showGlider?:     boolean
  showModel?:      boolean
  showPara?:       boolean
  /** Nature reserves (class NRA) */
  showNra?:        boolean
  /** Military low-flying areas (class LFA) */
  showLfa?:        boolean
  showAerodromes?: boolean
  showNavaids?:    boolean
  /** Mandatory reporting points (web's 'Mandatory reporting points'). */
  showWaypoints?:  boolean
  /** VFR reporting points (web's 'VFR reporting points'), also the club-map reporting points of the aerodrome details. */
  showVfrWaypoints?: boolean
  /** VFR holding points (waypoints named "HOLDING ..."), own toggle like web's 'Holding points'. */
  showHoldings?:   boolean
  /** Traffic circuits of the experimental aerodrome details (web's 'Traffic circuits'). */
  showCircuits?:   boolean
  showObstacles?:  boolean
  showRunways?:    boolean
  /** Wind-favored runway end for whichever aerodrome's popup is currently
   * open (reported by AerodromePopup's onRunwayWind → MapScreen state) --
   * mirrors web's MapView.runwayWindHighlight. Null/undefined = no highlight,
   * i.e. plain default runway-threshold-label styling everywhere. */
  runwayWindHighlight?: { icao: string; ends: RunwayWindHighlightEnd[] } | null
  showLandmarks?:  boolean
  /** Summits and mountain passes with their height. */
  showSummits?:    boolean
  /** Heights on the map in metres (the metric units). */
  metricHeights?:  boolean
  showLanduse?:    boolean
  /** Basemap chart layers (BASEMAP_TOGGLE_LAYERS): overhead power lines, aerial cableways and lifts. Default on. */
  showPower?:      boolean
  showAerialways?: boolean
  showHillshade?:  boolean
  showContours?:   boolean
  /** EXPERIMENTAL — color-relief has a known GPU/Adreno rendering bug on
   *  some Android devices (RGBA32F texture format not mandatory in the
   *  Vulkan spec). Off by default; exists so this can be verified on real
   *  hardware before treating it as a shippable feature. See AGENTS.md. */
  showTerrainColor?:      boolean
  /** Reference altitude (ft) for the terrain colour-relief bands. Ignored
   *  in favour of live gpsPosition.altFt when flying, same as web. */
  terrainColorRefAltFt?:  number
  /** Ambient wind-barb overlay (grid-sampled Open-Meteo wind) -- fed by
   *  this component's own camera-state-derived useWindGrid call (no
   *  map.getBounds() escape hatch on native the way web's maplibre-gl JS
   *  Map has -- see hooks/useWindGrid.ts). Matches web's 'wind-grid'
   *  source/'wind-arrows-icon' layer exactly (same bucketed icon-id
   *  expression, dirDeg rotation, bottom anchor). */
  showWind?: boolean
  /** Altitude (ft) the wind arrows are sampled at: live altitude while flying, else the planned route altitude; null = surface. */
  windAltFt?: number | null
  /** Label for the map info pill, e.g. "WIND 4,500 ft PLAN". */
  windLabel?: string
  /** Pilot forced ground wind on the wind-arrows pill. */
  windSurface?: boolean
  onToggleWindSurface?: () => void
  /** State of the NOTAM list drawn, for the period pill; omit when the layer is off. */
  notamStatus?: NotamListStatus
  followGps?: boolean
  /** Called when the pilot manually pans/zooms/rotates the map while
   *  followGps is on -- lets the parent drop out of follow mode instead of
   *  fighting the gesture (see onRegionIsChanging's userInteraction check
   *  below). Without this, followGps's own recenter effect re-issues an
   *  easeTo back to the GPS position on every position tick, which both
   *  visibly snaps the map back mid-drag and, in a burst, can retrigger
   *  React's synchronous update-depth guard (see camForWind throttle
   *  below for the other half of that same race). */
  onUserPan?: () => void
  /** Passive location mode: draw the device's own position (dot, accuracy
   *  circle, heading arrow) without moving the camera. Location permission
   *  must already be granted by the parent. */
  showOwnPosition?: boolean
  /** Draw the aircraft (ownship) icon at gpsPosition. False while on the
   *  ground with location Off -- GPS may still be running for proximity
   *  features, but the map shouldn't show a position the pilot turned off.
   *  gpsPosition still drives camera follow either way. */
  showAircraft?: boolean
  mapOrientation?: MapOrientation
  /** Index of the waypoint being flown to (Course Up turns the map to the leg ending there). */
  activeWpIdx?: number
  /** Receives the map bearing on every camera change (for the compass button). */
  bearingStore?: ValueStore<number>
  /** Rendered just above the scale pill, bottom right (the compass button). */
  mapCornerSlot?: React.ReactNode
  /** Bump to send the map back to north (compass button). */
  resetNorthNonce?: number
  autoZoom?: boolean
  /** Cruise map scale 1:N: the widest view auto-zoom uses (setting). */
  cruiseMapScale?: number
  /** Bump to resume auto-zoom after a manual zoom paused it. */
  autoZoomResumeNonce?: number
  /** Reports whether a manual zoom has paused auto-zoom (for the toolbar). */
  onAutoZoomPausedChange?: (paused: boolean) => void
  /** Optional initial center — fly to this on first load (home airfield) */
  initialCenter?: [number, number]
  initialZoom?:   number
  basemapMode?:   'vector' | 'satellite'
  /** NM to project trajectory ahead (default 5). In time mode: minutes × speed. */
  trajectoryNm?: number
  /** Completed flight log track being viewed (Logs segment "View" action) —
   *  rendered as a violet line, camera auto-fits to its bounds when it
   *  changes from null → a track (or to a different track). Pass null/empty
   *  to hide and stop fitting. */
  pastTrack?: [number, number][]
  /** Drawn geometry for the viewed log: solid `track` lines plus dashed `gap` bridges (shared trackToGeoJson). */
  pastTrackGeoJson?: FeatureCollection
  /** The map's screen is the one in front. Camera moves made while another screen covers it
   *  (a log picked on the Flight Plan screen) are lost, so the log fit is repeated on return. */
  screenFocused?: boolean
  /** Id of the saved-route row the working route is currently linked to
   *  ('' = untitled/unlinked) -- RouteContext's activeRouteId, changed by
   *  RouteLibrarySheet's handleLoad/Save As, GPX import, and New Route.
   *  Used purely as a change-signal to fit the camera to the route's
   *  bounds right after a *load* (or Save As / GPX import), without
   *  re-fitting on every incremental tap-to-add-a-waypoint edit during
   *  planning (which wouldn't touch this id) or on the initial mount's
   *  cold-start restore of the last session's route (guarded separately,
   *  see the effect below -- that already gets its own flyTo via
   *  initialCenter/home-airfield centering, and fighting it with a second
   *  competing camera move on the very first render would be jarring). */
  activeRouteId?: string
  /** Changes whenever a whole route is loaded or re-shown: fit the camera to it. */
  routeFitNonce?: number
  /** Map-side marker driven by a chart scrub (VerticalProfile touch-drag); see
   *  ProfileCursor. null hides it. A store so
   *  scrub updates re-render only the marker layer, not the whole map. */
  profileCursorStore?: ValueStore<ProfileCursor | null>
  /** 'time' = marks at 1/3/5 min ahead; 'nm' = marks at 1/3/5 NM ahead */
  trajectoryMode?: 'time' | 'nm'
  /** The aircraft's takeoff / airborne speeds: with the terrain under it they decide when the trajectory line is drawn (not while taxiing). */
  trajectoryThresholds?: AutoFlyThresholds
  /** Terrain elevation under the aircraft (ft), when known. */
  terrainFt?: number | null
  onFeatureTap?:  (features: Feature[], lngLat: [number, number]) => void
  /** Long-press on the map (not on the route): the spot, and its screen
   *  point in map coordinates (for a bubble there). */
  onLongPress?:   (feature: Feature, screenPoint?: [number, number]) => void
  /** Called when a route waypoint is dragged to a new position */
  onWaypointMove?: (index: number, pos: { lat: number; lng: number }) => void
  /** Called when a route leg is tapped — insert waypoint after legIndex */
  onLegTap?:       (afterIndex: number, pos: { lat: number; lng: number }) => void
  /** Fired when an existing waypoint is drag-released near 2+ snap targets —
   *  caller should show a disambiguation picker; picking calls onWaypointMove. */
  onWaypointMoveCandidates?: (index: number, candidates: SnapCandidate[]) => void
  /** Remove a route point: used when a dragged point is dropped onto its
   *  neighbour (a zero-length leg otherwise). */
  onWaypointRemove?: (index: number) => void
  /** Fired on a tap on the route's last point outside planning mode —
   *  the caller starts extending the route (same as the Plan toggle). */
  onRouteEndTap?: () => void
  /** Fired on a tap on a route point outside planning mode (other than the
   *  route end while onRouteEndTap is set): open the point's menu. Gets the
   *  tapped map features too, so the menu can show the feature under the
   *  point (aerodrome, navaid...). `lngLat`: the route point's position. */
  onWaypointPress?: (index: number, features: Feature[], lngLat: [number, number], screenPoint: [number, number]) => void
  /** Fired on a tap on a route leg outside planning mode (used in flight to
   *  unlock that leg). Without it a leg tap falls through to the features
   *  underneath; outside planning mode a tap never inserts a point. */
  onLegPress?: (legIndex: number, screenPoint: [number, number]) => void
  /** A route point or leg handle drag started (hide any popover on it). */
  onRouteDragStart?: () => void
  /** Fired when a planning-mode tap has nothing to snap to. Without it the
   *  exact tapped position is added. */
  onPlanEmptyTap?: (wp: RouteWaypoint) => void
  /** Fired when a leg-midpoint drag-insert resolves to exactly one waypoint
   *  (raw coordinate or a single unambiguous snap target). */
  onLegInsert?: (afterIndex: number, wp: RouteWaypoint) => void
  /** Fired when a leg-midpoint drag-insert is near 2+ candidate snap targets
   *  — caller should show a disambiguation picker; picking calls onLegInsert. */
  onLegInsertCandidates?: (afterIndex: number, candidates: SnapCandidate[]) => void
  /** Live traffic, in a store so its 2 s updates re-render only the traffic layer (see useTraffic). */
  trafficStore?:  ValueStore<FeatureCollection>
  /** Flown trail behind the aircraft (active log, liveTrailGeoJson); null = none. */
  liveTrailFC?:   FeatureCollection | null
  /** User-saved waypoints (from UserWaypointContext) — shown as bookmark pins,
   *  independent of the planned route. */
  userWaypointsFC?: FeatureCollection
  /** Ad-hoc circles for FIR-wide NOTAMs (restricted/danger areas, navaid
   *  outages, military notices) built from each NOTAM's own coordinates+
   *  radius -- see apps/native/src/hooks/useRegionalNotams.ts. Mirrors web's
   *  MapView.tsx 'notam-circles' source. */
  notamCirclesFC?: FeatureCollection
  /** Point-only regional NOTAMs (coordinates present, no usable radius --
   *  obstacle lights, single-point navaid faults). Rendered as clustered
   *  pins, mirroring web's MapView.tsx 'notam-points' source -- see that
   *  source's own comment for why clustering needs Point geometry and thus
   *  a separate source from notamCirclesFC's Polygon geometry. */
  notamPointsFC?: FeatureCollection
  /** Obstacle NOTAMs (lights out of service, new obstacles) -- unclustered,
   *  only drawn from NOTAM_OBSTACLE_MIN_ZOOM; see @open-vfr/shared/notamMapLayers. */
  notamObstaclesFC?: FeatureCollection
  /** Real multi-vertex area geometry for regional NOTAMs, straight from
   *  NMS-API's own GeoJSON feature.geometry -- see apps/api/src/notam.ts's
   *  extractNotamPolygon(). Distinct from notamCirclesFC above: takes
   *  priority over the synthesized circle when a NOTAM has both. Mirrors
   *  web's MapView.tsx 'notam-polygons' source. */
  notamPolygonsFC?: FeatureCollection
  /** Charted restricted/danger areas that have an active NOTAM naming them
   *  by designator -- highlight over the plain airspace layers, mirrors web's
   *  'notam-matched-airspace' source (see @open-vfr/shared/notamMapLayers). */
  notamMatchedAirspaceFC?: FeatureCollection
  /** Restricted/danger areas the country's Daily Use Plan has active now (planned activity): amber highlight, mirrors web's
   *  'dup-active-airspace' source (see hooks/useDailyUsePlanAreas.ts). */
  dupActiveAirspaceFC?: FeatureCollection
  /** Route planning mode — mirrors web's "Plan route" button. While true,
   *  every map tap adds a waypoint (snapped to a nearby feature within a
   *  screen-pixel radius when unambiguous) instead of opening feature popups. */
  planningMode?: boolean
  /** Disables waypoint/leg-midpoint drag regardless of
   *  onWaypointMove/onLegInsert being set, so a touch while panning can never
   *  move the route. MapScreen sets it in flight, on the ground until an edit
   *  is open (a leg or point was tapped first), and while extending; the
   *  exceptions are unlockedLeg / unlockedPoint below. */
  editLocked?: boolean
  /** While editLocked, this one leg (and its two end points) can still be
   *  dragged: the in-flight per-leg unlock. Highlighted on the map. */
  unlockedLeg?: number | null
  /** While editLocked, this route point can still be dragged (ground: the
   *  point whose menu is open, or the route end while extending). */
  unlockedPoint?: number | null
  /** A tap outside planning mode that hit neither a route point nor a leg
   *  (clears a selected leg). */
  onRouteMiss?: () => void
  /** Ring the route's last point: the route is being extended from it. */
  extendingEnd?: boolean
  /** Ring this route point: selected for editing (tap on the ground). */
  selectedPoint?: number | null
  /** Fired when a plan-mode tap resolves to exactly one waypoint (raw
   *  coordinate or a single unambiguous snap target). */
  onPlanTap?: (wp: RouteWaypoint) => void
  /** Fired when a plan-mode tap is near 2+ candidate snap targets — caller
   *  should show a disambiguation picker anchored at screenPoint. */
  onPlanCandidates?: (candidates: SnapCandidate[], screenPoint: [number, number]) => void
  /** Per-leg label (magnetic heading + IAS) drawn along each leg, mirrors
   *  web's route-leg-labels layer. */
  showLegLabels?: boolean
  /** Leg whose label is left out (the selected / unlocked leg: its label
   *  would sit on its own drag handle and hint bubble). */
  legLabelHiddenLeg?: number | null
  /** Planned IAS per leg (kt), index = leg; undefined entries show the
   *  heading only. */
  legIasKts?: (number | undefined)[]
  /** Map Ruler mode — mirrors web's MapView.tsx ruler tool. While true,
   *  every map tap sets/rolls the two measurement points (A, then B, then
   *  each further tap replaces A with the old B and sets a new B) instead
   *  of opening feature popups or adding a route waypoint. */
  rulerMode?: boolean
  /** Current ruler points (0-2), used to draw the measurement line + point
   *  markers. Owned by the caller (MapScreen), not this component. */
  rulerPoints?: RouteWaypoint[]
  /** Fired with the new rulerPoints array after a ruler-mode tap. */
  onRulerTap?: (points: RouteWaypoint[]) => void
  /** Fired once, the moment the basemap style finishes its own initial load
   *  (mirrors the internal styleLoaded/onDidFinishLoadingStyle gate this
   *  component already uses to stagger landuse/hillshade/contours mounting
   *  -- see the readyStage comment below). The parent screen (MapScreen)
   *  uses this to delay its OWN first-mount network bursts (traffic SSE,
   *  regional NOTAMs, weather-along-route, wind) so they don't stack on top
   *  of the PMTiles basemap load during the same cold-start memory spike
   *  that caused the OOM crashes this gate exists for -- see
   *  HANDOFF_oom_investigation.md next-steps #1. Not the same signal as
   *  onDidFinishLoadingMap (full map, incl. all sources/layers) -- style-
   *  loaded is deliberately the EARLIEST safe point, so the map itself still
   *  gets first claim on bandwidth/memory ahead of these secondary fetches. */
  onMapReady?: () => void
  /** Countries whose basemap/landuse/relief/contours the map draws (every served country; each archive is cut at its
   *  border, so they meet without overlap). Default: the home country. */
  mapCountries?: string[]
  /** Countries whose map sources are mounted (a subset of mapCountries; default: all of them): basemap, landuse, relief,
   *  contours, the water cover and the display tiles. Each source keeps its own tile cache once used, so MapScreen passes
   *  only the countries in or near the scope (+ a few minutes, shared retainRecentCountries), capped by device memory.
   *  They can come and go mid-session safely: their layers are placed by beforeId / slot. */
  mountedCountries?: string[]
  /** Countries whose airspace display tiles are drawn besides the mounted ones: every country in view, also zoomed out. */
  airspaceCountries?: string[]
  /** False while zoomed out to an overview: the countries' ground sources (basemap, landuse, relief, contours) are not mounted. */
  groundZoomOn?: boolean
  /** In flight without the "online map detail during flight" setting: mount only the map archives on the device (basemap,
   *  land use, relief, contours), so a dropped connection changes nothing. Aviation layers are not affected. */
  storedMapOnly?: boolean
  /** After every camera change: visible bounds [w, s, e, n] and zoom (MapScreen derives the active countries). */
  onViewportChange?: (bounds: readonly [number, number, number, number], zoom: number) => void
  /** Distance the map extends beyond its parent at the top / bottom, so it renders
   *  under the status bar / home-indicator area. Overlays drawn by the map itself
   *  (compass, info bar) are moved clear of those areas. */
  bleedTop?: number
  bleedBottom?: number
  /** A box drawn over the map that the followed aircraft must not sit under (dp from the map container's
   *  bottom-left corner), e.g. the attitude indicator. Pass a memoized object. */
  followAvoid?: { left: number; bottom: number; width: number; height: number } | null
  /** Keeps the info bar and compass this far from the right edge (the iPhone
   *  Duo cover's rail, which the map itself runs under). */
  overlayRight?: number
  /** Pan/zoom the camera to a point — e.g. Find-a-Destination panel's row
   *  tap. `nonce` must change on every request (even repeat taps on the
   *  same aerodrome) since [lat,lng] alone wouldn't re-trigger the effect. */
  /** Fly the camera here; zoom defaults to 13 when omitted. */
  flyToTarget?: { lat: number; lng: number; zoom?: number; nonce: number } | null
}

/** A route-planning snap candidate — a nearby feature the user might mean
 *  when tapping near several overlapping points. Mirrors web's SnapPicker. */
export type SnapCandidate = {
  kind: string
  waypoint: RouteWaypoint
  /** Verbose picker-only label -- see extractSnapDisplayName below. */
  displayName?: string
  /** Map icon name shown instead of the text badge (obstacles and landmarks). */
  icon?: string | null
}

// Waypoints named "HOLDING ..." -- VFR holding points, published as reporting points (same test as web's map-style).
const IS_HOLDING: ExpressionSpecification = ['==', ['slice', ['upcase', ['coalesce', ['get', 'name'], '']], 0, 8], 'HOLDING ']

// Layers that are valid snap targets during route planning (mirrors web's
// SNAP_LAYERS in MapView.tsx). Obstacles/landmarks are not useful turning
// points but are still offered, matching web.
const SNAP_LAYERS = [
  'aerodromes-circle',
  'navaids-circle',
  'waypoints-mrp-circle', 'waypoints-hold-circle', 'waypoints-rp-circle',
  'obstacles-circle',
  'landmarks-circle',
  'user-waypoints-circle',
]

/** Extract the short identifier STORED as a snapped route-planning
 *  feature's `waypoint.name` -- persists into the route (leg list,
 *  VirtualRadar waypoint-tick label, saved-route storage), so obstacles
 *  deliberately use the kind-only `obstacleWaypointName` here rather than
 *  formatObstacleName's elevation-suffixed fallback -- see
 *  extractSnapDisplayName below for the picker-only verbose form. */
function extractSnapName(feat: Feature): string {
  const p = (feat.properties ?? {}) as Record<string, unknown>
  if (aerodromeId(p)) return aerodromeId(p)
  // Obstacles/landmarks: most have no `name` at all (OpenAIP leaves it as an
  // empty string, not null/undefined, so a plain `p.name ?? ...` fallback
  // never triggers) — fall back to a readable kind label instead of showing
  // a blank row in the disambiguation picker.
  if (extractSnapKind(feat) === 'OBS') {
    return obstacleWaypointName({
      name: typeof p.name === 'string' ? p.name : undefined,
      kind: typeof p.kind === 'string' ? p.kind : undefined,
    })
  }
  if (extractSnapKind(feat) === 'LMK') {
    return formatLandmarkName({
      name: typeof p.name === 'string' ? p.name : undefined,
      kind: typeof p.kind === 'string' ? p.kind : undefined,
      mast_type: typeof p.mast_type === 'string' ? p.mast_type : undefined,
    })
  }
  // User waypoints: `id` is a random UUID (primary key), never a readable
  // identifier like navaids/MRP/RP use theirs for — must prefer `name` or
  // the picker/route shows a raw UUID instead of the name the user gave it.
  if (extractSnapKind(feat) === 'UWP') {
    return String((typeof p.name === 'string' && p.name) || 'UWP')
  }
  const id = p.id
  const name = p.name
  return String((typeof id === 'string' && id) || (typeof name === 'string' && name) || p.kind || 'WP')
}

/** Verbose form of the same feature's name, for the disambiguation picker's
 *  candidate list only -- NOT stored anywhere. Only obstacles differ from
 *  extractSnapName (elevation suffix helps tell apart two unnamed
 *  obstacles near the same tap point, a one-off disambiguation need that
 *  extractSnapName's persisted short name deliberately drops). Every other
 *  feature type's display name is identical to its stored name. */
function extractSnapDisplayName(feat: Feature): string {
  const p = (feat.properties ?? {}) as Record<string, unknown>
  if (extractSnapKind(feat) === 'OBS') {
    return formatObstacleName({
      name: typeof p.name === 'string' ? p.name : undefined,
      kind: typeof p.kind === 'string' ? p.kind : undefined,
      height_m: typeof p.height_m === 'number' ? p.height_m : undefined,
      elevation_ft: typeof p.elevation_ft === 'number' ? p.elevation_ft : undefined,
    })
  }
  return extractSnapName(feat)
}

/** Short kind badge for the disambiguation picker. */
function extractSnapKind(feat: Feature): string {
  const p = (feat.properties ?? {}) as Record<string, unknown>
  if (aerodromeId(p)) return 'AD'
  if (p.kind === 'VOR' || p.kind === 'NDB') return String(p.kind)
  if (p.wp_type === 'MRP' || p.wp_type === 'RP') return String(p.wp_type)
  if (p.folder !== undefined) return 'UWP'
  // Obstacles and landmarks both use a plain `kind` string property (and
  // some kind VALUES even overlap, e.g. 'chimney') so `kind` alone can't
  // tell them apart — native queryRenderedFeatures results don't carry back
  // which layer matched, unlike web's MapGeoJSONFeature.layer.id. Obstacles
  // are the only one of the two with a surveyed elevation (landmarks carry height_m too, so that alone is no tell).
  if (typeof p.kind === 'string' && isObstacleFeature(p)) return 'OBS'
  if (typeof p.kind === 'string') return 'LMK'
  return 'WP'
}

/** Dedupe raw queryRenderedFeatures hits into SnapCandidates by
 *  kind+name+position (mirrors web's buildCandidates in MapView.tsx) —
 *  shared by plan-mode tap, live drag snap, waypoint-move release, and
 *  leg-midpoint-insert release. Real features only: callers append the
 *  'PT' (exact tapped/dropped position) entry when they open the picker.
 *
 *  Position must be part of the key, not just kind+name: most obstacles
 *  have no `name` property at all, so extractSnapName falls back to the
 *  shared `kind` string (e.g. every unnamed tower dedupes to "obs-tower").
 *  Keying on name+kind alone collapsed 2+ distinct nearby obstacles/POIs
 *  into a single picker entry, silently hiding all but the first hit. The
 *  position component still correctly collapses genuine duplicates (the
 *  same feature returned twice across a tile boundary). */
function buildSnapCandidates(hits: Feature[]): SnapCandidate[] {
  const seen = new Set<string>()
  const out: SnapCandidate[] = []
  for (const feat of hits) {
    if (feat.geometry.type !== 'Point') continue
    const [lng, lat] = feat.geometry.coordinates as [number, number]
    const name = extractSnapName(feat)
    const kind = extractSnapKind(feat)
    const key  = `${kind}:${name}:${lat.toFixed(5)}:${lng.toFixed(5)}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ kind, icon: snapIconName(kind, landmarkKind(feat.properties)), displayName: extractSnapDisplayName(feat), waypoint: { lng, lat, name } })
  }
  return out
}

/** Empty data for always-mounted sources. */
const EMPTY_FC: FeatureCollection = { type: 'FeatureCollection', features: [] }
/** How often the bulk NOTAM texts behind the ATC hint badges are fetched (the server refreshes them every ~3 min). */
const NOTAM_HINT_POLL_MS = 5 * 60_000

const sameStrings = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => v === b[i])

const SNAP_PX = 20
/** Obstacle and landmark symbols are small and dense (wind farms): a tap only opens one ON its
 *  symbol. With the general SNAP_PX box, a tap anywhere over a wind farm area opened an obstacle,
 *  and the airspace under the finger could not be reached. Same half-size as web's point hit box. */
/** Tap tolerance (px) at an area edge or circuit line. */
const LOCAL_AREA_EDGE_PX = 12
const SMALL_SYMBOL_TAP_PX = 10
const SMALL_SYMBOL_LAYERS = ['obstacles-circle', 'landmarks-circle']
const TAP_POINT_LAYERS = SNAP_LAYERS.filter(l => !SMALL_SYMBOL_LAYERS.includes(l))
/** An obstacle or landmark feature (openaip-obstacles / osm-landmarks: a `kind` and a height, no ICAO code). */
const isSmallSymbolFeature = (p: Record<string, unknown> | null | undefined) =>
  !!p && typeof p.kind === 'string' && p.height_m !== undefined && p.icao === undefined && p.notamId === undefined
/** Only aerodrome features carry `runways` (same test as MapScreen's isAerodrome). */
const RUNWAY_END_TAP_PX = 22        // a finger is wider than the number: the touch box round a runway number
const AERODROME_TAP_PROPS = (p: Record<string, unknown>) => p.runways !== undefined
/* Traffic and point symbol taps search a box of tapSlopPx(zoom) (shared/tapPick): narrow zoomed out, where a wide box steals taps
 * meant for the airspace under the finger. Route-planning snaps keep SNAP_PX: a dropped point is dragged, a tap is not. */
// While a route point is being dragged the effective drop position is the
// finger position shifted UP by this many screen points, so the point being
// placed stays visible above the fingertip instead of under it.
const DRAG_LIFT_PX = 72
/** A grabbed handle has to move this far (px) before it counts as a drag. A
 *  held-still press (finger jitter) is a long-press: the point's menu for a
 *  route point, nothing for a leg handle. Without it the lift above moved a
 *  point by DRAG_LIFT_PX on every still long-press. */
const DRAG_SLOP_PX = 12
const pastSlop = (d: { start?: [number, number]; moved?: boolean }, point: [number, number]): boolean => {
  if (d.moved) return true
  if (!d.start) { d.start = point; return false }
  if (Math.hypot(point[0] - d.start[0], point[1] - d.start[1]) < DRAG_SLOP_PX) return false
  d.moved = true
  return true
}
// Map long-presses within this long after a route drag ends are ignored.
const DRAG_LONG_PRESS_GUARD_MS = 800
// Colour of the route as it would be after the drop (the original route is
// left in place, faded, while dragging).
// Drag preview / drop ring colour. Cyan: the edit accent, and unlike orange it
// does not merge with the orange obstacle icons the drag snaps onto.
/** A drag with no touch activity for this long is taken as lost (its release never arrived). */
const DRAG_IDLE_ABANDON_MS = 10_000
const DRAG_ROUTE_COLOR = '#22d3ee'
const DRAG_ROUTE_FILL = 'rgba(34,211,238,0.18)'
// Screen distance between direction chevrons along a route leg (same on web).
const ROUTE_CHEVRON_SPACING_PX = 120
/** Route line width by zoom: thin on an overview, a corridor close in
 *  (same stops on web). */
const ROUTE_LINE_WIDTH = ['interpolate', ['linear'], ['zoom'], 6, 2, 10, 2.5, 13, 4, 16, 6] as unknown as number
/** Dark track under the route: the line width plus 2 px. */
const ROUTE_CASING_WIDTH = ['interpolate', ['linear'], ['zoom'], 6, 4, 10, 4.5, 13, 6, 16, 8] as unknown as number

// ---------------------------------------------------------------------------
// Airspace expressions
// ---------------------------------------------------------------------------
// Sourced entirely from @open-vfr/shared/airspaceColors — the single canonical
// palette also used by web's map-style.ts. Previously native had its own
// hardcoded copy in theme.ts (theme.airspaceC/D/E/G) that was missing the
// CTR-vs-TMA distinction entirely (always showed the CTR purple for all of
// class C, TMA included) and could silently drift out of sync with web's
// colours since nothing enforced they stay identical. 'case' is used instead
// of 'match' because the CTR/TMA split needs a compound condition (class AND
// type), which a flat match on a single property can't express.
// Airspace on-map label text — class/type short code + altitude range, placed
// along the boundary line (symbol-placement: 'line'). Same technique + text
// content as web's map-style.ts AIRSPACE_LABEL_TEXT_FIELD.
// Runway line colour per surface; one static-colour layer each (see asVariants).
const RUNWAY_SURFACES = [
  { k: 'asph',  f: ['==', ['get', 'surface'], 'ASPH'], col: RUNWAY_COLORS.asphalt },
  { k: 'conc',  f: ['==', ['get', 'surface'], 'CONC'], col: RUNWAY_COLORS.concrete },
  { k: 'grass', f: ['!', ['in', ['get', 'surface'], ['literal', ['ASPH', 'CONC']]]], col: RUNWAY_COLORS.grass },
]

const BADGE = badgeLayers(8)
/** Obstacle symbols, normal and warning: half of web's, these images are at pixelRatio 1. */
const OBSTACLE_ICON_SIZE = ['interpolate', ['linear'], ['zoom'], 8, 0.28, 10.5, 0.34, 13, 0.4, 15, 0.5]

const LANDMARK_LABEL_COLORS = [
  { k: 'mast',        f: ['==', ['get', 'kind'], 'mast'],        col: LANDMARK_COLORS.mast },
  { k: 'windmill',    f: ['==', ['get', 'kind'], 'windmill'],    col: LANDMARK_COLORS.windmill },
  { k: 'water-tower', f: ['==', ['get', 'kind'], 'water_tower'], col: LANDMARK_COLORS.water_tower },
  { k: 'chimney',     f: ['==', ['get', 'kind'], 'chimney'],     col: LANDMARK_COLORS.chimney },
  { k: 'lighthouse',  f: ['==', ['get', 'kind'], 'lighthouse'],  col: LANDMARK_COLORS.lighthouse },
  { k: 'other',       f: ['!', ['in', ['get', 'kind'], ['literal', ['mast', 'windmill', 'water_tower', 'chimney', 'lighthouse']]]], col: LANDMARK_DEFAULT_COLOR },
]

// Class (CTRs prefixed "CTR", "unknown class" without one) + limits, the same text as on the web map.
const AIRSPACE_LABEL_TEXT_FIELD: any = SHARED_AIRSPACE_LABEL_TEXT_FIELD

const AIRSPACE_ZONE_LABEL_TEXT_FIELD: any = ['concat', ['get', 'type'], ' ', ['get', 'lower'], '-', ['get', 'upper']]

// Restricted areas (R), TRAs and TSAs already have a unique, self-describing
// designator in their 'name' property (e.g. 'ESR1 ESRANGE', 'ESTRA80') —
// showing that is far more useful than the generic 'R'/'TRA' class code.
// A TSA adds its type. Same text as the web map.
const AIRSPACE_RESTRICTED_LABEL_TEXT_FIELD: any = SHARED_RESTRICTED_LABEL_TEXT_FIELD

// ---------------------------------------------------------------------------
// Route GeoJSON helpers — per-leg and per-waypoint features with index props
// ---------------------------------------------------------------------------

// Point drag preview. lat/lng: lifted drop position used for rendering and
// the commit. snapHint: label of the feature the lifted point currently
// snaps to (lat/lng are then that feature's position), undefined when it is
// a free point.
type DragPreview = { wpIndex: number; lat: number; lng: number; snapHint?: string } | null
type LegDragPreviewT = { legIndex: number; lat: number; lng: number; snapHint?: string } | null

/** Live snap while dragging: the position the preview should use (the
 *  chosen feature's, or the raw lifted point) plus the hint text. */
type LiveSnap = { lat: number; lng: number; snapHint?: string }
function resolveLiveSnap(candidates: SnapCandidate[], raw: { lat: number; lng: number }): LiveSnap {
  const i = chooseSnapTarget(candidates, raw)
  if (i < 0) return raw
  const target = candidates[i]
  return { lat: target.waypoint.lat, lng: target.waypoint.lng, snapHint: snapHintText(target, candidates.length - 1) }
}


/** One LineString per leg, each with { featureType:'leg', legIndex:i } */
function routeLegsGeoJSON(wps: RouteWaypoint[]): FeatureCollection {
  if (wps.length < 2) return { type: 'FeatureCollection', features: [] }
  return {
    type: 'FeatureCollection',
    features: wps.slice(0, -1).map((from, i) => ({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: [[from.lng, from.lat], [wps[i + 1].lng, wps[i + 1].lat]] },
      properties: { featureType: 'leg', legIndex: i },
    })),
  }
}

/** Keep only the legs at `indices`. */
function onlyLegs(fc: FeatureCollection, indices: number[]): FeatureCollection {
  return { ...fc, features: fc.features.filter((f) => indices.includes(f.properties?.legIndex as number)) }
}

/** One Point per waypoint with { featureType:'wp', wpIndex:i } */
/**
 * One async job at a time, latest input wins: inputs queued while a job runs
 * replace each other, and the newest runs when it returns. Each input carries
 * its own `alive` check (e.g. "this drag is still the current one"), so a
 * job for a drag that has ended is dropped without dropping the first move of
 * the next drag. Drag events come faster than the snap queries answer, and
 * every stale query was wasted native work.
 */
function useLatestOnly<T>() {
  const busyRef = useRef(false)
  const pendingRef = useRef<{ input: T; alive: () => boolean; work: (input: T) => Promise<unknown> } | null>(null)
  return useCallback((input: T, alive: () => boolean, work: (input: T) => Promise<unknown>) => {
    pendingRef.current = { input, alive, work }
    if (busyRef.current) return
    const run = () => {
      const job = pendingRef.current
      pendingRef.current = null
      // Only the newest input is ever queued: a dead one has no successor.
      if (!job || !job.alive()) { busyRef.current = false; return }
      busyRef.current = true
      job.work(job.input).then(run, run)
    }
    run()
  }, [])
}

function routePointsGeoJSON(wps: RouteWaypoint[]): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: wps.map((w, i) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [w.lng, w.lat] },
      properties: { featureType: 'wp', wpIndex: i, name: w.name ?? `WP${i + 1}`, snapped: !!w.name, endpoint: i === 0 || i === wps.length - 1 },
    })),
  }
}

function aircraftGeoJSON(pos: GpsPosition): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [pos.lng, pos.lat] },
      properties: { trackDeg: pos.trackDeg },
    }],
  }
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------
const FARMLAND_CREAM = 'rgba(232, 240, 218, 0.85)'

/** One map country's archive URLs (pmtiles://, downloaded copy when cached), see AviationMap's countryArchives. The basemap
 *  fields feed the per-country basemap components (the style holds none): `basemapAboveFrom` = first zoom read from
 *  the remote archive above a downloaded Low/Medium copy (online when the URLs were built), null otherwise. */
interface CountryArchiveUrls {
  cc: string; landuse: string; hillshade: string; contours: string; landuseMaxzoom: number; contoursMaxzoom: number
  basemap: string; basemapMaxzoom: number; basemapRemote: string; basemapAboveFrom: number | null
  /** Which of the map archives to mount: all, except in flight with storedMapOnly those not on the device. */
  show: { basemap: boolean; landuse: boolean; hillshade: boolean; contours: boolean }
  /** pmtiles:// URL of each display-tiles archive of the country (stored, else published), absent when there is none. */
  pointTiles: Partial<Record<CountryDisplayTiles, string>>
}

// One basemap stack per country, built once: ~70 layer specs, the same every render.
// (Plain objects: `Map` is the map component in this file.)
const _stacks: Record<string, { stack: AnyLayer[]; above: Record<number, AnyLayer[]> }> = {}
function countryStack(cc: string): AnyLayer[] {
  const s = (_stacks[cc] ??= { stack: basemapStack(cc, { landuse: false, pylons: true }), above: {} })
  return s.stack
}
function countryAboveStack(cc: string, from: number): AnyLayer[] {
  const s = _stacks[cc] ?? (countryStack(cc), _stacks[cc]!)
  return (s.above[from] ??= aboveLevelStack(s.stack, cc, from).filter((l): l is AnyLayer => l != null))
}

/**
 * Highest zoom MapLibre cuts the aviation GeoJSON sources into tiles at; above it the z12 tiles are enlarged. Its
 * GeoJSON tiler keeps every tile it has made, and the default 18 meant airspace polygons, runways and thousands of points
 * clipped and kept at z13-18 for every area visited: measured on a device (release build, four countries) the aviation
 * sources took 220-470 MB, growing over a tour. At z12 a tile resolves about a metre, more than airspace edges, runway
 * outlines or point positions need.
 */
const AVIATION_SOURCE_MAXZOOM = 12

/** The snap and tap queries' layer lists plus the obstacle/landmark symbol layers of the tile sources now mounted
 *  (MapLibre ignores an id that is not in the style). */
const snapLayers = (tileLayers: readonly string[]) => (tileLayers.length ? [...SNAP_LAYERS, ...tileLayers] : SNAP_LAYERS)
const smallSymbolLayers = (tileLayers: readonly string[]) => (tileLayers.length ? [...SMALL_SYMBOL_LAYERS, ...tileLayers] : SMALL_SYMBOL_LAYERS)

/**
 * One dataset (airspace / obstacles / landmarks / taxiways) of the mounted countries from their display tiles
 * (<cc>-<kind>.pmtiles, source layer = kind): the same layers as the GeoJSON source, ids `<id>@cc`, each just below its
 * GeoJSON twin (so a source mounted later keeps the order). Only what the view needs is loaded (Germany's 24 MB of points
 * as GeoJSON froze the JS thread). The stored copy when on the device, else the remote one. Keyed by URL like the landuse
 * sources.
 */
const DisplayTileLayers = React.memo(function DisplayTileLayers({ kind, countries, archives, layers, extraFilter }: {
  kind: CountryDisplayTiles
  countries: readonly string[]
  archives: readonly Pick<CountryArchiveUrls, 'cc' | 'pointTiles'>[]
  layers: readonly LayerProps[]
  /** Per country: a filter its layers also need (airspace: hide what another shown archive draws). */
  extraFilter?: Readonly<Record<string, unknown[]>>
}) {
  return (
    <>
      {archives.filter(a => countries.includes(a.cc) && a.pointTiles[kind]).map(({ cc, pointTiles }) => (
        <VectorSource key={`${kind}-tiles@${cc}|${pointTiles[kind]}`} id={`${kind}-tiles@${cc}`} url={pointTiles[kind]!} onPress={() => {}}
          attribution={kind === 'landmarks' || kind === 'aeroways' || kind === 'summits' ? '© <a href="https://openstreetmap.org">OpenStreetMap</a> contributors (ODbL)' : undefined}>
          {layers.map(p => (
            <Layer key={p.id} {...p} id={`${p.id}@${cc}`} {...{ 'source-layer': kind } as any} beforeId={p.id}
              {...(extraFilter?.[cc] ? { filter: withFilter((p as { filter?: unknown }).filter, extraFilter[cc]) as any } : {})} />
          ))}
        </VectorSource>
      ))}
    </>
  )
})

function withFilter(base: unknown, extra: unknown[]): unknown[] {
  return base ? ['all', base, extra] : extra
}

/** A per-country basemap layer as a component, inserted below its slot (see @open-vfr/shared/basemapStack slots);
 *  hidden (visibility none, not unmounted) when its base id is switched off (BASEMAP_TOGGLE_LAYERS). */
function StackLayer({ spec, hidden }: { spec: AnyLayer; hidden: ReadonlySet<string> }) {
  const off = hidden.size > 0 && hidden.has(stackBaseId(spec.id))
  const props = off ? { ...spec, layout: { ...(spec.layout ?? {}), visibility: 'none' } } : spec
  return <Layer {...(props as unknown as React.ComponentProps<typeof Layer>)} beforeId={stackSlotId(spec.id)} />
}

const LANDUSE_FILLS = [
  { k: 'farmland',    kind: 'farmland',    col: FARMLAND_CREAM },
  { k: 'residential', kind: 'residential', col: 'rgba(230,230,230,0.8)' },
  { k: 'commercial',  kind: 'commercial',  col: 'rgba(222,220,230,0.8)' },
  { k: 'industrial',  kind: 'industrial',  col: 'rgba(209,221,225,0.8)' },
  { k: 'wetland',     kind: 'wetland',     col: 'rgba(188,220,235,0.8)' },
]

/** Cached style -- a stable reference prevents MapLibre style reloads on every re-render. It holds only the overview
 *  and the slot placeholders (the countries' basemaps are components, so mounting one never reloads the style); rebuilt
 *  when the overview's file switches between the downloaded copy and the remote URL, or after
 *  clearProtomapsStyleCache() (an offline download finished). */
let _protomapsStyle: ReturnType<typeof createProtomapsStyle> | null = null
let _protomapsStyleKey = ''
function getProtomapsStyle() {
  const f = 'europe-overview.pmtiles'
  const key = `${f}:${resolveFileUri(f).startsWith('file://') ? 'L' : 'R'}`
  if (!_protomapsStyle || key !== _protomapsStyleKey) {
    _protomapsStyleKey = key
    _protomapsStyle = {
      ...createProtomapsStyle(resolveFileUri),
      // No symbol fade / paint transitions. MapLibre fades symbols for 300 ms
      // after every placement change, rendering at display rate meanwhile, and
      // each GeoJSON update (aircraft, trajectory, traffic) changes placement:
      // ~25 frames per update. Measured on the tablet in Simulate, map frames
      // per 10 s: follow off 157 -> 55, follow on (1:78k) ~100 -> 58.
      transition: { duration: 0, delay: 0 },
    }
  }
  return _protomapsStyle
}
export function clearProtomapsStyleCache() { _protomapsStyle = null }

// Invisible native-drag hit target positioned at a route waypoint's lng/lat
// via MapLibre's own ViewAnnotation (draggable=true). Dragging is handled
// entirely on the native side (Android/iOS map SDK), NOT via an RN
// PanResponder overlay — a PanResponder sibling view never actually received
// touches because MapLibreGLSurfaceView intercepts all touch input before it
// reaches JS-side gesture responders on sibling views (see AGENTS.md
// "MapLibre RN — touch interception"). ViewAnnotation's native drag support
// sidesteps that bridge entirely: the map SDK itself owns the touch stream
// while dragging and reports lngLat directly, no projectApprox/unproject
// math needed.
/** Yellow marker for a chart scrub position. Subscribes to the cursor store
 *  itself so scrub updates re-render only this source, not AviationMap. */
/** Map marker for a point scrubbed in the vertical profile. `trackDeg` set = a flight-log
 *  inspection: drawn as the aircraft pointing along the recorded track, on a yellow halo so it
 *  is not mistaken for the live position. Otherwise a plain yellow ring. */
export type ProfileCursor = { lngLat: [number, number]; trackDeg?: number }

/** The device's own position outside flight: accuracy circle and dot, drawn from the position the app
 *  already tracks. (The map library's UserLocation holds a second, faster location request of its own,
 *  which defeats the slow ground power tier -- see gpsPolicy.) */
const OWN_DOT_PAINT = { 'circle-radius': 7, 'circle-color': '#3b82f6', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2.5 }
const OwnPositionDot = React.memo(function OwnPositionDot({ pos }: { pos: GpsPosition | null | undefined }) {
  const fc = useMemo<FeatureCollection>(() => (pos
    ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [pos.lng, pos.lat] } }] }
    : EMPTY_FC), [pos?.lat, pos?.lng])
  // Accuracy radius in metres -> pixels: metres per pixel at zoom 0 is 156543 * cos(lat), halving per zoom.
  const r0 = pos && pos.accuracy > 0 ? pos.accuracy / (156543.03 * Math.cos((pos.lat * Math.PI) / 180)) : 0
  const accuracyPaint = useMemo(() => ({
    'circle-radius': ['interpolate', ['exponential', 2], ['zoom'], 0, r0, 22, r0 * 4194304] as any,
    'circle-color': '#3b82f6',
    'circle-opacity': 0.15,
  }), [r0])
  return (
    <GeoJSONSource id="own-position-src" data={fc}>
      <Layer
        id="own-position-accuracy"
        type="circle"
        paint={accuracyPaint}
      />
      <Layer
        id="own-position-dot"
        type="circle"
        paint={OWN_DOT_PAINT}
      />
    </GeoJSONSource>
  )
})

/** Live aircraft traffic. Subscribes to the traffic store itself, so each 2 s update re-renders only
 *  this layer, not the map. Always mounted (empty data when there is none). */
function TrafficLayer({ store }: { store: ValueStore<FeatureCollection> }) {
  const trafficFC = useStoreValue(store)
  return (
    // onPress (a no-op): a source only adds its features to the map's press payload when it has a
    // press handler -- without it a tap on an aircraft never reached handleFeatureTap.
    <GeoJSONSource id="traffic-src" data={trafficFC} onPress={() => {}}>
      {([[1, '#22c55e'], [2, '#eab308'], [3, '#ef4444']] as const).map(([u, c]) => (
        <Layer
          key={u}
          id={`traffic-urgency-ring-${u}`}
          type="circle"
          filter={['==', ['get', 'urgency'], u] as any}
          paint={{
            'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 7, 9, 9, 13, 11] as any,
            'circle-color': c,
            'circle-opacity': 0.35,
            'circle-stroke-color': c,
            'circle-stroke-width': 1.5,
            'circle-stroke-opacity': 0.8,
          }}
        />
      ))}
      <Layer
        id="traffic-symbols"
        type="symbol"
        layout={{
          'icon-image': ['coalesce', ['get', 'iconId'], 'traffic-icon-a0'],
          // Shrinks when zoomed out so a busy sky does not bury the map.
          'icon-size': ['interpolate', ['linear'], ['zoom'], 5, 0.3, 9, 0.4, 13, 0.5] as any,
          'icon-rotate': ['get', 'trackDeg'],
          'icon-rotation-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'text-field': ['coalesce', ['get', 'callsign'], ['get', 'icao24']],
          'text-font': ['Noto Sans Regular'],
          'text-size': 9,
          'text-anchor': 'top',
          'text-offset': [0, 0.8],
          'text-allow-overlap': false,
        }}
        paint={{
          'icon-opacity': 0.9,
          'text-color': '#ffffff',
          'text-halo-color': 'rgba(0,0,0,0.7)',
          'text-halo-width': 1,
        }}
      />
    </GeoJSONSource>
  )
}

/** Live drag preview: where a dragged route point (or a point being inserted
 *  into a leg) would land, with the legs to it and the name of what it snaps
 *  to. Fed from a store, so a drag move re-renders only this, not the whole
 *  map (a full AviationMap render took ~70 ms per move on a mid-range
 *  tablet, which made the preview lag the finger). */
type DragPreviewState = { wp: DragPreview; leg: LegDragPreviewT }
function RouteDragPreviewLayer({ store, waypoints }: { store: ValueStore<DragPreviewState>; waypoints: RouteWaypoint[] }) {
  const { wp, leg } = useStoreValue(store)
  const p = wp ?? leg
  // Always mounted, with empty data when there is no drag: unmounting the sources
  // and layers at the end of a drag could leave them behind on the native map
  // (a stuck preview line, ring and snap hint that only an app restart removed).
  const ends: (RouteWaypoint | undefined)[] = !p ? [] : wp
    ? [waypoints[wp.wpIndex - 1], waypoints[wp.wpIndex + 1]]
    : [waypoints[leg!.legIndex], waypoints[leg!.legIndex + 1]]
  const at: [number, number] = p ? [p.lng, p.lat] : [0, 0]
  const legs: FeatureCollection = {
    type: 'FeatureCollection',
    features: !p ? [] : ends.filter((e): e is RouteWaypoint => !!e).map((e) => ({
      type: 'Feature', properties: {},
      geometry: { type: 'LineString', coordinates: [[e.lng, e.lat], at] },
    })),
  }
  const drop: FeatureCollection = {
    type: 'FeatureCollection',
    features: !p ? [] : [{ type: 'Feature', geometry: { type: 'Point', coordinates: at }, properties: { label: p.snapHint ?? '' } }],
  }
  return (
    <>
      <GeoJSONSource id="route-drag-legs-src" data={legs}>
        <Layer key="route-drag-legs" id="route-drag-legs" type="line"
          paint={{ 'line-color': DRAG_ROUTE_COLOR, 'line-width': ROUTE_LINE_WIDTH, 'line-dasharray': [6, 3] }} />
      </GeoJSONSource>
      {/* Ring at the exact position the point will land, above the finger,
          and the name of the feature it currently snaps to. */}
      <GeoJSONSource id="route-drop-src" data={drop}>
        <Layer key="route-drop-ring" id="route-drop-ring" type="circle"
          paint={{ 'circle-radius': 12, 'circle-color': DRAG_ROUTE_FILL, 'circle-stroke-width': 2, 'circle-stroke-color': DRAG_ROUTE_COLOR }} />
        <Layer key="route-drop-hint" id="route-drop-hint" type="symbol"
          layout={{ 'text-field': ['get', 'label'], 'text-size': 13, 'text-offset': [0, -1.6], 'text-anchor': 'bottom', 'text-font': ['Noto Sans Medium'], 'text-allow-overlap': true, 'text-ignore-placement': true }}
          paint={{ 'text-color': DRAG_ROUTE_COLOR, 'text-halo-color': '#0b1220', 'text-halo-width': 2 }} />
      </GeoJSONSource>
    </>
  )
}

function ProfileCursorLayer({ store }: { store: ValueStore<ProfileCursor | null> }) {
  const cursor = useStoreValue(store)
  if (!cursor) return null
  const aircraft = cursor.trackDeg != null
  return (
    <GeoJSONSource id="profile-cursor-src" data={{ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { aircraft: aircraft ? 1 : 0, trackDeg: cursor.trackDeg ?? 0 }, geometry: { type: 'Point', coordinates: cursor.lngLat } }] }}>
      {/* Both layers always mounted (filtered), never toggled by remounting: MapLibre RN throws on a changed id. */}
      <Layer
        id="profile-cursor-circle"
        type="circle"
        filter={['==', ['get', 'aircraft'], 0]}
        paint={{
          'circle-radius': 8,
          'circle-color': '#facc15',
          'circle-opacity': 0.35,
          'circle-stroke-width': 2,
          'circle-stroke-color': '#facc15',
        }}
      />
      <Layer
        id="profile-cursor-aircraft-halo"
        type="circle"
        filter={['==', ['get', 'aircraft'], 1]}
        paint={{
          'circle-radius': 16,
          'circle-color': '#facc15',
          'circle-opacity': 0.25,
          'circle-stroke-width': 2,
          'circle-stroke-color': '#facc15',
        }}
      />
      <Layer
        id="profile-cursor-aircraft"
        type="symbol"
        filter={['==', ['get', 'aircraft'], 1]}
        layout={{
          'icon-image':              'aircraft-icon',
          'icon-rotate':             ['get', 'trackDeg'],
          'icon-rotation-alignment': 'map',
          'icon-allow-overlap':      true,
          'icon-ignore-placement':   true,
          'icon-size':               0.6,
        }}
      />
    </GeoJSONSource>
  )
}

/** Marker for a coordinate tapped in a NOTAM's text (clears itself after a few seconds). */
const NotamCoordinateLayer = React.memo(function NotamCoordinateLayer({ focus }: { focus: NotamCoordinateFocus | null }) {
  // Always mounted (empty when nothing is focused): the data object only changes with the focus,
  // not on every parent render, and the source is not re-created per focus.
  const data = useMemo(() => ({
    type: 'FeatureCollection' as const,
    features: focus
      ? [{ type: 'Feature' as const, properties: {}, geometry: { type: 'Point' as const, coordinates: [focus.lng, focus.lat] } }]
      : [],
  }), [focus?.seq]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <GeoJSONSource id="notam-coordinate-src" data={data}>
      <Layer
        id="notam-coordinate-ring"
        type="circle"
        paint={{ 'circle-radius': 14, 'circle-color': NOTAM_COLOR, 'circle-opacity': 0.2, 'circle-stroke-width': 3, 'circle-stroke-color': NOTAM_COLOR }}
      />
      <Layer id="notam-coordinate-dot" type="circle" paint={{ 'circle-radius': 3.5, 'circle-color': NOTAM_COLOR }} />
    </GeoJSONSource>
  )
})

type MapImages = React.ComponentProps<typeof Images>['images']
let _mapImages: MapImages | null = null
/** The map's images, built on first use and then the same object (a stable prop). */
function mapImages(build: () => MapImages): MapImages {
  return (_mapImages ??= build())
}

/** Press handler of the pressable overlay sources: a source only reports its features in a map press when it has one. A
 *  module constant, not an inline arrow, so a re-render hands the source the same props. */
const NOOP_PRESS = () => {}

/**
 * Saved places, regional NOTAM areas / points / obstacles, the NOTAM-matched charted areas, the Daily Use Plan areas and the
 * wind arrows. Memoized on their (memoized) data: AviationMap renders on every position fix in flight, and each render of
 * a GeoJSONSource serialises its whole data to JSON again (its own memo never holds: its children are new elements).
 * Same layers, order and ids as when they were inline in AviationMap.
 */
const OverlaySources = React.memo(function OverlaySources({
  userWaypointsFC, notamCirclesFC, notamMatchedAirspaceFC, dupActiveAirspaceFC, notamPolygonsFC, notamObstaclesFC,
  notamPointsFC, notamPointsSourceRef, windGridFC, showWind,
}: {
  userWaypointsFC?: FeatureCollection
  notamCirclesFC?: FeatureCollection
  notamMatchedAirspaceFC?: FeatureCollection
  dupActiveAirspaceFC?: FeatureCollection
  notamPolygonsFC?: FeatureCollection
  notamObstaclesFC?: FeatureCollection
  notamPointsFC?: FeatureCollection
  notamPointsSourceRef: React.RefObject<GeoJSONSourceRef | null>
  windGridFC: FeatureCollection | null | undefined
  showWind: boolean
}) {
  return (
    <>
      {/* ── Saved user waypoints (independent of planned route) ───── */}
      {userWaypointsFC && userWaypointsFC.features.length > 0 && (
        <GeoJSONSource id="user-waypoints-src" data={userWaypointsFC}>
          <Layer
            id="user-waypoints-circle" type="circle"
            paint={{
              'circle-radius': 6,
              'circle-color': theme.accentYellow,
              'circle-stroke-width': 2,
              'circle-stroke-color': '#fff',
            }}
          />
          <Layer
            id="user-waypoints-label" type="symbol"
            layout={{
              'text-field': ['get', 'name'],
              'text-size': 11,
              'text-offset': [0, 1.2],
              'text-font': ['Noto Sans Medium'],
            }}
            paint={{
              'text-color': theme.accentYellow,
              'text-halo-color': '#000000',   // dark and wide: yellow text must read on the light basemap too
              'text-halo-width': 2.5,
            }}
          />
        </GeoJSONSource>
      )}

      {notamCirclesFC && notamCirclesFC.features.length > 0 && (
        <GeoJSONSource id="notam-circles-src" data={notamCirclesFC} onPress={NOOP_PRESS}>
          <Layer id="notam-circles-fill" type="fill" paint={{ 'fill-color': NOTAM_COLOR, 'fill-opacity': ACTIVE_AREA_FILL_OPACITY.notam }} />
          <Layer
            id="notam-circles-border" type="line"
            paint={{ 'line-color': NOTAM_COLOR, 'line-width': 1.5, 'line-dasharray': [3, 2], 'line-opacity': 0.8 }}
          />
        </GeoJSONSource>
      )}

      {notamMatchedAirspaceFC && notamMatchedAirspaceFC.features.length > 0 && (
        <GeoJSONSource id="notam-matched-airspace-src" data={notamMatchedAirspaceFC} onPress={NOOP_PRESS}>
          <Layer id="notam-matched-airspace-fill" type="fill" paint={{ 'fill-color': NOTAM_COLOR, 'fill-opacity': ACTIVE_AREA_FILL_OPACITY.notamMatched }} />
          <Layer id="notam-matched-airspace-border" type="line" paint={{ 'line-color': NOTAM_COLOR, 'line-width': 2.5, 'line-opacity': 0.9 }} />
        </GeoJSONSource>
      )}

      {/* Always mounted (empty when off or outside active plan windows): MapLibre Native throws on re-adding a removed source id. */}
      <GeoJSONSource id="dup-active-airspace-src" data={dupActiveAirspaceFC ?? EMPTY_FC} onPress={NOOP_PRESS}>
        <Layer id="dup-active-airspace-fill" type="fill" paint={{ 'fill-color': DAILY_USE_PLAN_COLOR, 'fill-opacity': ACTIVE_AREA_FILL_OPACITY.dailyUsePlan }} />
        <Layer id="dup-active-airspace-border" type="line" paint={{ 'line-color': DAILY_USE_PLAN_COLOR, 'line-width': 3, 'line-opacity': 0.9 }} />
      </GeoJSONSource>

      {notamPolygonsFC && notamPolygonsFC.features.length > 0 && (
        <GeoJSONSource id="notam-polygons-src" data={notamPolygonsFC} onPress={NOOP_PRESS}>
          <Layer id="notam-polygons-fill" type="fill" paint={{ 'fill-color': NOTAM_COLOR, 'fill-opacity': ACTIVE_AREA_FILL_OPACITY.notam }} />
          <Layer
            id="notam-polygons-border" type="line"
            filter={['!=', ['get', 'approximate'], true]}
            paint={{ 'line-color': NOTAM_COLOR, 'line-width': 1.5, 'line-opacity': 0.85 }}
          />
          {/* Edge along a border/coastline drawn straight: dashed. */}
          <Layer
            id="notam-polygons-border-approx" type="line"
            filter={['==', ['get', 'approximate'], true]}
            paint={{ 'line-color': NOTAM_COLOR, 'line-width': 1.5, 'line-opacity': 0.85, 'line-dasharray': [3, 2] }}
          />
        </GeoJSONSource>
      )}

      {notamObstaclesFC && notamObstaclesFC.features.length > 0 && (
        <GeoJSONSource id="notam-obstacles-src" data={notamObstaclesFC} onPress={NOOP_PRESS}>
          <Layer
            id="notam-obstacles-unclustered" type="circle"
            minzoom={NOTAM_OBSTACLE_MIN_ZOOM}
            paint={{
              'circle-color': NOTAM_COLOR,
              'circle-opacity': 0.9,
              'circle-radius': 5,
              'circle-stroke-width': 1.5,
              'circle-stroke-color': '#ffffff',
            }}
          />
        </GeoJSONSource>
      )}

      {notamPointsFC && notamPointsFC.features.length > 0 && (
        <GeoJSONSource
          id="notam-points-src"
          ref={notamPointsSourceRef}
          data={notamPointsFC}
          cluster
          clusterMaxZoom={14}
          clusterRadius={50}
          onPress={NOOP_PRESS}
        >
          <Layer
            id="notam-points-cluster" type="circle"
            filter={['has', 'point_count'] as any}
            paint={{
              'circle-color': NOTAM_COLOR,
              'circle-opacity': 0.85,
              'circle-radius': ['step', ['get', 'point_count'], 12, 10, 16, 25, 20] as any,
              'circle-stroke-width': 1.5,
              'circle-stroke-color': '#ffffff',
            }}
          />
          <Layer
            id="notam-points-cluster-count" type="symbol"
            filter={['has', 'point_count'] as any}
            layout={{
              'text-field': ['get', 'point_count_abbreviated'] as any,
              'text-size': 11,
              'text-font': ['Noto Sans Medium'],
            }}
            paint={{ 'text-color': '#ffffff' }}
          />
          <Layer
            id="notam-points-unclustered" type="circle"
            filter={['!', ['has', 'point_count']] as any}
            paint={{
              'circle-color': NOTAM_COLOR,
              'circle-opacity': 0.9,
              'circle-radius': 7,
              'circle-stroke-width': 1.5,
              'circle-stroke-color': '#ffffff',
            }}
          />
        </GeoJSONSource>
      )}

      {/* ── Ambient wind-arrows overlay ──────────────────────────
          Mirrors web's map-style.ts 'wind-grid' source + 'wind-arrows-
          icon' layer exactly: same bucketed icon-id
          expression (@open-vfr/shared/windBarb), dirDeg rotation (wind-
          FROM convention, no +180 -- see web's comment), bottom anchor.
          Native can't canvas-draw icons at runtime like web's
          registerWindBarbIcon, so all 21 buckets are pre-rendered PNGs
          (apps/native/assets/poi_icons/wind-barb-{0,5,...,100}.png,
          generated by the same barb-drawing algorithm) registered via
          <Images> in AviationMap, matching web's icon set 1:1. */}
      <GeoJSONSource id="wind-grid" data={windGridFC ?? EMPTY_FC}>
        <Layer
          id="wind-arrows-icon"
          type="symbol"
          // Calm (below 3 kt rounds to the 0 kt barb, a ring): nothing to read, so nothing is drawn.
          filter={['>=', ['get', 'speedKts'], 3] as any}
          layout={{
            visibility: showWind ? 'visible' : 'none',
            'icon-image': [
              'concat', 'wind-barb-',
              ['to-string', ['max', 0, ['min', 100,
                ['*', ['round', ['/', ['get', 'speedKts'], 5]], 5],
              ]]],
            ] as any,
            'icon-rotate': ['get', 'dirDeg'] as any,
            'icon-rotation-alignment': 'map',
            'icon-anchor': 'bottom',
            // 2026-09-13 UX pass shrunk this (0.4-0.8/opacity 0.55) to stop
            // barbs dominating the map -- overcorrected into near-invisible.
            // Restored to match web's map-style.ts; the icons themselves are
            // now speed-tiered blue/green/amber (baked into the PNGs by
            // gen-wind-barb-icons.mjs) so strength -- not just size/opacity
            // -- carries the "don't overwhelm the map" signal.
            'icon-size': ['interpolate', ['linear'], ['zoom'], 5, 0.55, 10, 0.85, 14, 1.1] as any,
            'icon-allow-overlap': true,
            'icon-ignore-placement': true,
          }}
          paint={{ 'icon-opacity': 0.9 }}
        />
        {/* Deliberately no permanent "Nkt" text layer alongside the barb
            icon (there used to be one, 'wind-arrows-label') -- see web's
            identical comment in map-style.ts for why: the barb shape
            itself already carries the at-a-glance strength read, and a
            permanent small text label was flagged as hard to read in a
            pre-release pass. */}
      </GeoJSONSource>
    </>
  )
})

const WaypointDragAnnotation = React.memo(function WaypointDragAnnotation({
  wpIndex, lat, lng, onGrab, onMove, onRelease,
}: {
  wpIndex: number
  lat: number
  lng: number
  onGrab: (wpIndex: number) => void
  onMove: (lat: number, lng: number, point: [number, number]) => void
  onRelease: (point: [number, number]) => void
}) {
  const HALF = 22
  const annotationRef = useRef<ViewAnnotationRef>(null)
  const handleDragStart = useCallback(() => onGrab(wpIndex), [wpIndex, onGrab])
  const handleDrag = useCallback((e: NativeSyntheticEvent<ViewAnnotationEvent>) => {
    const [dLng, dLat] = e.nativeEvent.lngLat
    onMove(dLat, dLng, e.nativeEvent.point)
  }, [onMove])
  // ViewAnnotationEvent (extends PressEvent) already carries the touch's
  // screen-pixel `point` directly — use it as-is for the release snap query
  // instead of round-tripping lngLat through mapRef.project(), which never
  // reliably resolved to a matching on-screen position (queried bbox landed
  // nowhere near any real feature, so the disambiguation picker never
  // appeared). This is exactly the same `point` field the already-working
  // plan-mode tap handler uses (see handleMapPress above).
  const handleDragEnd = useCallback((e: NativeSyntheticEvent<ViewAnnotationEvent>) => {
    onRelease(e.nativeEvent.point)
  }, [onRelease])
  // Android renders ViewAnnotation children by rasterizing them to a bitmap
  // (see ViewAnnotationRef doc comment) — the very first frame can show a
  // stale/default placeholder before that capture completes. Force an
  // explicit refresh once mounted so the (deliberately blank/transparent)
  // hit-box view is captured correctly instead of leaving a leftover default
  // marker glyph on screen.
  //
  // collapsable={false} is required here — MLRNPointAnnotation.kt's
  // updateIconImage() falls back to a built-in Android pin icon
  // (DEFAULT_MARKER) whenever its child View has zero actual native
  // subviews. A plain background-only View with no other distinguishing
  // props is exactly the kind of view RN's Fabric renderer silently
  // view-flattens away (zero real native views produced despite one JS
  // element), so childCount stayed 0 and every route waypoint got an
  // unwanted extra default pin stacked on its 'route-pts-circle' marker.
  useEffect(() => { annotationRef.current?.refresh() }, [])
  return (
    <ViewAnnotation
      id={`wp-drag-${wpIndex}`}
      ref={annotationRef}
      lngLat={[lng, lat]}
      draggable
      onDragStart={handleDragStart}
      onDrag={handleDrag}
      onDragEnd={handleDragEnd}
    >
      <View collapsable={false} style={{ width: HALF * 2, height: HALF * 2, backgroundColor: 'transparent' }}>
        {/* A real (invisible) subview: an annotation whose view has no
            children falls back to the SDK's default pink pin, which showed
            next to route points while one was pressed. */}
        <View collapsable={false} style={{ width: 1, height: 1, opacity: 0.01, backgroundColor: '#000' }} />
      </View>
    </ViewAnnotation>
  )
})

// Non-filled circle handle at the midpoint of a route leg — dragging it
// inserts a brand-new waypoint between the leg's two endpoints, mirroring
// web's route-midpoints-layer handle (MapView.tsx). Same native-drag
// technique as WaypointDragAnnotation, so it's immune to the same
// touch-interception issue that broke a PanResponder-sibling approach.
const LegMidpointAnnotation = React.memo(function LegMidpointAnnotation({
  legIndex, lat, lng, onGrab, onMove, onRelease,
}: {
  legIndex: number
  lat: number
  lng: number
  onGrab: (legIndex: number) => void
  onMove: (lat: number, lng: number, point: [number, number]) => void
  onRelease: (point: [number, number]) => void
}) {
  const RADIUS = 6
  const HALF = 16
  const annotationRef = useRef<ViewAnnotationRef>(null)
  const handleDragStart = useCallback(() => onGrab(legIndex), [legIndex, onGrab])
  const handleDrag = useCallback((e: NativeSyntheticEvent<ViewAnnotationEvent>) => {
    const [dLng, dLat] = e.nativeEvent.lngLat
    onMove(dLat, dLng, e.nativeEvent.point)
  }, [onMove])
  // See WaypointDragAnnotation's handleDragEnd comment — uses the event's own
  // screen-pixel `point`, not mapRef.project().
  const handleDragEnd = useCallback((e: NativeSyntheticEvent<ViewAnnotationEvent>) => {
    onRelease(e.nativeEvent.point)
  }, [onRelease])
  useEffect(() => { annotationRef.current?.refresh() }, [])
  return (
    <ViewAnnotation
      id={`leg-mid-${legIndex}`}
      ref={annotationRef}
      lngLat={[lng, lat]}
      draggable
      onDragStart={handleDragStart}
      onDrag={handleDrag}
      onDragEnd={handleDragEnd}
    >
      <View style={{ width: HALF * 2, height: HALF * 2, alignItems: 'center', justifyContent: 'center' }}>
        <View style={{
          width: RADIUS * 2, height: RADIUS * 2, borderRadius: RADIUS,
          borderWidth: 2, borderColor: theme.accentMagenta, backgroundColor: 'transparent',
        }} />
      </View>
    </ViewAnnotation>
  )
})

// Credits list shared with web's MapInfoBar -- see @open-vfr/shared/attributionSources.
const attributionStyles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  card: {
    backgroundColor: '#1e2530', borderTopLeftRadius: 16, borderTopRightRadius: 16,
    paddingTop: 20, paddingHorizontal: 20, paddingBottom: 32, maxHeight: '70%',
  },
  title: { color: '#fff', fontSize: 17, fontWeight: '700', marginBottom: 12 },
  row: { paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.1)' },
  rowName: { color: '#7dd3fc', fontSize: 14, fontWeight: '600' },
  rowNote: { color: '#b5bdc9', fontSize: 12, marginTop: 2 },
  closeBtn: { marginTop: 16, alignSelf: 'center', paddingHorizontal: 24, paddingVertical: 10 },
  closeBtnText: { color: '#fff', fontSize: 14, fontWeight: '600' },
})

// Auto-zoom phase resets to idle below this ground speed (same on web).
const AUTO_ZOOM_RESET_KTS = 15
/** Runway thresholds as plain points: "stopped at an aerodrome" for the taxi zoom. */
const loadThresholdPoints = createTileDerived('runwayThresholds', (fc): { lat: number; lng: number }[] =>
  fc.features.flatMap((f) => f.geometry?.type === 'Point'
    ? [{ lng: (f.geometry as GeoJSON.Point).coordinates[0], lat: (f.geometry as GeoJSON.Point).coordinates[1] }]
    : []))
const NO_POINTS: { lat: number; lng: number }[] = []

/**
 * Position-independent map layers (basemap overlays + aviation data). Split out of
 * AviationMap and memoized: they only depend on data and layer toggles, never on
 * the aircraft position, so a GPS/sim tick no longer re-creates ~300 MapLibre layer
 * elements (that was most of the JS-thread time while flying). Props are primitives
 * or stable references; keep it that way or the memo stops working.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
// ── Experimental aerodrome details ──────────────────────────────────────────
// Same layers, filters, zoom steps and runway focus as web (@open-vfr/shared/aerodromeDetailsStyle); colours are
// fixed per layer (staticColorLayers) because iOS aborts on data-driven colours on GeoJSON layers (see below).
const DETAIL_LAYERS_STATIC = staticColorLayers()
// What a tap on a local area (noise-sensitive area, club circuit) can hit: the area edges / circuit lines (a tap near them) and the
// fills (inside). The static layers carry a kind suffix ("ad-details-outline-noise_sensitive"), hence the prefix match.
const DETAIL_TAP_PREFIXES = (ids: readonly string[]) => DETAIL_LAYERS_STATIC.map(l => l.id).filter(id => ids.some(b => id === b || id.startsWith(`${b}-`)))
const DETAIL_TAP_EDGE_IDS = DETAIL_TAP_PREFIXES(DETAIL_TAP_EDGE_LAYERS)
const DETAIL_TAP_FILL_IDS = DETAIL_TAP_PREFIXES(DETAIL_TAP_FILL_LAYERS)

/** The details files of the active countries plus turn arrows and holding orbits built from the aerodromes data. The
 *  details file is optional per country (absent = nothing extra drawn there). */
function useAerodromeDetailsData(aerodromesData: GeoJSON.FeatureCollection): GeoJSON.FeatureCollection | null {
  const detailsFc = useTileData('aerodromeDetails')
  const details = useMemo(() => parseAerodromeDetails(detailsFc), [detailsFc])
  return useMemo(() => {
    if (aerodromesData.features.length === 0) return null
    return buildDetailsMapData(details?.features ?? [], aerodromesData.features) as GeoJSON.FeatureCollection
  }, [details, aerodromesData])
}

/** The local area (noise-sensitive area ...) of the details data that contains a point, the smallest first: a tap inside it. */
function areaContaining(data: GeoJSON.FeatureCollection | null, lng: number, lat: number): Feature | undefined {
  if (!data) return undefined
  let best: { f: Feature; size: number } | undefined
  for (const f of data.features) {
    const kind = (f.properties as Record<string, unknown> | null)?.['kind'] as string | undefined
    if (!kind || !AREA_KINDS.has(kind as never) || f.geometry.type !== 'Polygon') continue
    const ring = f.geometry.coordinates[0]
    if (!ring || !pointInRing(lng, lat, ring)) continue
    const xs = ring.map(p => p[0]!), ys = ring.map(p => p[1]!)
    const size = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys))
    if (!best || size < best.size) best = { f: f as Feature, size }
  }
  return best?.f
}

/** Landmark and obstacle symbols the map draws near the camera: the places a reporting point is moved clear of (symbolDeclutter). */
function symbolBlockers(landmarks: PointSource | null | undefined, obstacles: PointSource | null | undefined,
  showLandmarks: boolean, showObstacles: boolean, cam: { lon: number; lat: number; zoom: number }): Blocker[] {
  const out: Blocker[] = []
  const span = 0.9 * 360 / 2 ** cam.zoom * 2              // about two screen widths (degrees), generous: the exact cut is the screen in displaceReportingPoints
  const box = [cam.lon - span, cam.lat - span, cam.lon + span, cam.lat + span] as const
  const add = (points: PointSource | null | undefined, r: number) => eachPlaceIn(points, box, (lon, lat) => { out.push({ lon, lat, r }) })
  if (cam.zoom >= 10 && showLandmarks) add(landmarks, NATIVE_RADII.landmark(cam.zoom))
  if (cam.zoom >= 11 && showObstacles) add(obstacles, NATIVE_RADII.obstacle(cam.zoom))
  return out
}

/** A parsed collection, not a file URL (a downloaded country's data is a `file://` address the map source reads itself) and not missing. */
const isCollection = (x: unknown): x is GeoJSON.FeatureCollection => !!x && typeof x === 'object' && Array.isArray((x as GeoJSON.FeatureCollection).features)
const hasDisplaced = (fc: GeoJSON.FeatureCollection): boolean => fc.features.some(f => (f.properties as Record<string, unknown> | null)?.['displaced'])

/** Computes where the base layer's VFR reporting points are drawn (moved beside landmark / obstacle symbols; mandatory ones never) and publishes it. Renders nothing.
 *  It needs the waypoints as data: while they are only a file address (a downloaded country) the map draws them unmoved. */
const WaypointDeclutter = React.memo(function WaypointDeclutter({ waypoints, landmarks, obstacles, showLandmarks, showObstacles }:
  { waypoints?: GeoJSON.FeatureCollection | null; landmarks?: PointSource | null; obstacles?: PointSource | null; showLandmarks: boolean; showObstacles: boolean }) {
  const cam = useCameraView()
  const { width, height } = useWindowDimensions()
  const last = React.useRef<GeoJSON.FeatureCollection | null>(null)
  // The store is shared and outlives this component (a new country mounts a new one): never leave another country's points in it.
  React.useEffect(() => () => { last.current = null; setDisplacedWaypoints(null) }, [waypoints])
  React.useEffect(() => {
    const clear = () => { last.current = null; setDisplacedWaypoints(null) }
    if (!isCollection(waypoints) || !cam) return clear()
    const d = displaceWaypoints(waypoints, symbolBlockers(landmarks, obstacles, showLandmarks, showObstacles, cam), { ...cam, width, height }, NATIVE_RADII)
    if (!hasDisplaced(d)) return clear()
    if (last.current && sameDisplacement(last.current, d)) return
    last.current = d
    setDisplacedWaypoints(d)
  }, [waypoints, cam, width, height, landmarks, obstacles, showLandmarks, showObstacles])
  return null
})

const AerodromeDetailsLayers = React.memo(function AerodromeDetailsLayers({ data, showCircuits, showHoldings, showWaypoints, landmarks, obstacles, showLandmarks, showObstacles, waypoints }:
  { data: GeoJSON.FeatureCollection; showCircuits: boolean; showHoldings: boolean; showWaypoints: boolean
    landmarks?: PointSource | null; obstacles?: PointSource | null; showLandmarks: boolean; showObstacles: boolean
    waypoints?: GeoJSON.FeatureCollection | null }) {
  const chosen = useCircuitFocus()
  const focus = React.useMemo(() => focusWithCircuits(data as { features: readonly Feature[] }, chosen), [data, chosen])      // an end the aerodrome draws no circuit for keeps them all
  const relevant = useRelevantAerodromes()
  const cam = useCameraView()
  const { width, height } = useWindowDimensions()
  const on = { circuits: showCircuits, holdings: showHoldings, reportingPoints: showWaypoints, details: true }
  // The reporting points moved clear of the landmark and obstacle symbols for this camera (labels find room by themselves)
  const shown = React.useMemo(() => {
    if (!cam || !showWaypoints) return data
    // club points keep clear of landmarks, obstacles and every base waypoint (a mandatory reporting point is never moved: they move away from it)
    return displaceReportingPoints(data, [...symbolBlockers(landmarks, obstacles, showLandmarks, showObstacles, cam), ...waypointBlockers(isCollection(waypoints) ? waypoints : null, cam.zoom, NATIVE_RADII)],
      { ...cam, width, height }, f => isDrawnClubPoint(f, relevant), NATIVE_RADII)
  }, [data, cam, width, height, landmarks, obstacles, showLandmarks, showObstacles, showWaypoints, waypoints, relevant])
  return (
    <GeoJSONSource id="aerodrome-details" onPress={() => {}} data={shown} maxzoom={AVIATION_SOURCE_MAXZOOM}>
      {DETAIL_LAYERS_STATIC.map(l => {
        const props = {
          id: l.id, type: l.type, minzoom: l.minzoom, filter: layerFilter(l, focus, relevant),
          layout: { ...(l.layout ?? {}), visibility: on[l.group] ? 'visible' : 'none' }, paint: l.paint,
        } as unknown as React.ComponentProps<typeof Layer>
        return <Layer key={l.id} {...props} />
      })}
    </GeoJSONSource>
  )
})

const StaticMapLayers = React.memo(function StaticMapLayers({
  distanceUnit,
  hazard = null,
  mountedCountries,
  groundZoomOn = true,
  pointTileCountries,
  airspaceTileCountries,
  airspaceArchives,
  airspaceDedupe,
  aerodromesSource,
  obstaclePoints,
  landmarkPoints,
  aerodromesData,
  airspaceCeilingFt,
  airspaceData,
  atcClosedIcaos,
  atcOpenIcaos,
  basemapMode,
  contoursMounted,
  countryArchives,
  hillshadeMounted,
  landmarksData,
  landuseMounted,
  navaidsData,
  notamHintFilter,
  notamHintTextExpr,
  obstaclesData,
  runwayThresholdsData,
  runwayWindExpr,
  runwaysData,
  aeroWaysData,
  showGlider,
  showModel,
  showPara,
  showNra,
  showLfa,
  showAerodromes,
  showClassCtma,
  showClassCtr,
  showClassG,
  showContours,
  showHillshade,
  showLandmarks,
  showSummits,
  metricHeights,
  showLanduse,
  hiddenBaseLayers,
  showNavaids,
  showObstacles,
  showRestricted,
  showRunways,
  showTerrainColor,
  showWaypoints,
  showVfrWaypoints,
  showHoldings,
  showCircuits,
  detailsData,
  terrainColorRefAltFt,
  waypointsData,
  ownAltFt,
}: any) {
  // A landmark a drawn reporting point of the same name sits on: the point's label names it, the landmark's own is left off (one always stays)
  const displacedWaypoints = useDisplacedWaypoints()          // VFR reporting points moved beside other symbols (mandatory ones never)
  const relevantForLabels = useRelevantAerodromes()
  const landmarkNamesTaken = React.useMemo(
    () => landmarkNamesTakenByPoints(detailsData, relevantForLabels, !!showVfrWaypoints), [detailsData, relevantForLabels, showVfrWaypoints])
  const ceilingFilter = ['<=', ['get', 'lower_ft'], airspaceCeilingFt]
  // the official runways a person corrected in the review are not drawn (the corrected one is, from the details)
  const replacedRw = React.useMemo(() => replacedRunwayKeys(detailsData), [detailsData])

  // Per-class filters combined with ceiling
  const mkFilter = (classExpr: unknown[]) => ['all', ceilingFilter, classExpr] as unknown[]
  const isDanger         = DANGER_FILTER
  const filterZones      = mkFilter(['in', ['get', 'type'], ['literal', [...ZONE_TYPES]]])
  const filterRestricted = mkFilter(RESTRICTED_FILTER)   // R, TRA, TSA and danger areas
  const filterRed        = mkFilter(['any', ['==', ['get', 'class'], 'R'], isDanger])
  const filterActivity   = mkFilter(['in', ['get', 'class'], ['literal', ['GLDR', 'MODEL', 'PARA', 'NRA', 'LFA']]])

  // One static-colour layer set per airspace sub-class. iOS aborts at style
  // load when a colour property carries a data-driven expression on a GeoJSON
  // layer (uncaught exception in MLRNStyle set*Color), so colours are never
  // computed from feature properties here; the filter picks the sub-class.
  const subClass = (f: unknown[], c: string) => ['all', f, ['==', ['get', 'class'], c]]
  type AsParams = { inset: { w: number; off: number; op: number }; bdr: { w: number; dash?: number[] }; label: { size: number; field: unknown } }
  // Basemap, relief, contours and the water cover are mounted only for the countries near the view / route / position
  // (mountedCountries, capped by device memory in MapScreen).
  // Not at all while zoomed out to an overview (groundSourcesWanted): the overview archive draws the map there.
  const mountedByView = (cc: string) => groundZoomOn && (!mountedCountries || mountedCountries.includes(cc))
  // parachuting / model flying symbol points of the aerodromes (aerodromeActivityPoints)
  const activityPoints = React.useMemo(() => aerodromeActivityPoints(aerodromesData as never), [aerodromesData])
  const archives = countryArchives as readonly CountryArchiveUrls[]

  // Taxiways, landmarks, obstacles: one layer set each, drawn from the display tiles of every mounted country that has
  // them (DisplayTileLayers: only what the view needs, instead of their whole files) and from the safety countries'
  // GeoJSON only for a country without tiles.
  const aerowayLayers = React.useMemo(() => nativeLayers([
    {
      id: 'taxiway-line', type: 'line', minzoom: 13,
      filter: ['in', ['get', 'kind'], ['literal', ['taxiway', 'apron']]],
      layout: { visibility: showRunways ? 'visible' : 'none', 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['match', ['get', 'kind'], 'taxiway', '#d4cc8a', '#c8c8b0'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 13, 1, 16, ['match', ['get', 'kind'], 'taxiway', 6, 4]],
        'line-opacity': ['interpolate', ['linear'], ['zoom'], 13, 0, 14, 0.85],
      },
    },
    // Designator letters (A, B, Y ...) repeated along the line; text-font is required on MapLibre Native.
    {
      id: 'taxiway-label', type: 'symbol', minzoom: 14,
      filter: ['all', ['==', ['get', 'kind'], 'taxiway'], ['!=', ['get', 'name'], '']],
      layout: {
        visibility: showRunways ? 'visible' : 'none',
        'symbol-placement': 'line',
        'text-field': ['get', 'name'],
        'text-font': ['Noto Sans Medium'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 14, 11, 16, 14, 18, 18],
        'text-allow-overlap': true,
        'text-ignore-placement': true,
      },
      paint: { 'text-color': '#4a3f10', 'text-halo-color': '#fffce0', 'text-halo-width': 2 },
    },
    // OSM windsocks at the aerodromes (shared spec)
    { ...forFullSizeImages(WINDSOCK_LAYER), layout: { ...forFullSizeImages(WINDSOCK_LAYER).layout, visibility: showRunways ? 'visible' : 'none' } },
    // OSM helipads (shared spec), under the Aerodromes switch
    { ...OSM_HELIPAD_LAYER, layout: { ...OSM_HELIPAD_LAYER.layout, visibility: showAerodromes ? 'visible' : 'none' } },
    // OSM model flying fields (shared spec), under the Model flying areas switch
    { ...OSM_MODEL_FIELD_LAYER, layout: { ...OSM_MODEL_FIELD_LAYER.layout, visibility: showModel ? 'visible' : 'none' } },
  ]), [showRunways, showAerodromes, showModel])
  const landmarkLayers = React.useMemo(() => nativeLayers([
    ...LANDMARK_LABEL_COLORS.map(lk => ({
      id: `landmarks-label-${lk.k}`, type: 'symbol', minzoom: 13,
      filter: landmarkLabelFilter(['all', LANDMARK_NAME_FILTER, lk.f] as any, landmarkNamesTaken),
      layout: {
        visibility: showLandmarks ? 'visible' : 'none',
        'text-field': ['get', 'name'],
        'text-font': ['Noto Sans Regular'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 13, 9, 16, 11],
        'text-variable-anchor': LABEL_ANCHORS,
        'text-radial-offset': 1.3, // clear of the landmark's own picture, which gets its place first
        'text-justify': 'auto',
        'text-optional': true,
      },
      paint: { 'text-color': lk.col, 'text-halo-color': 'rgba(255,255,255,0.9)', 'text-halo-width': 1.5 },
    })),
    {
      id: 'landmarks-circle', type: 'symbol', minzoom: 8,
      filter: LANDMARK_SYMBOL_FILTER,
      layout: {
        visibility: showLandmarks ? 'visible' : 'none',
        'icon-image': LANDMARK_ICON_IMAGE,
        'symbol-sort-key': LANDMARK_SORT_KEY,
        'icon-size': ['interpolate', ['linear'], ['zoom'], 8, 0.25, 10, 0.3, 14, 0.4, 16, 0.5],   // half of web's: these images are at pixelRatio 1
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
    },
    // How many a symbol stands for (see pointSymbolStyle).
    {
      id: 'landmarks-badge', type: 'circle', minzoom: 8, filter: GROUP_BADGE_FILTER,
      layout: { visibility: showLandmarks ? 'visible' : 'none' }, paint: BADGE.circle,
    },
    {
      id: 'landmarks-badge-count', type: 'symbol', minzoom: 8, filter: GROUP_BADGE_FILTER,
      layout: { visibility: showLandmarks ? 'visible' : 'none', ...BADGE.text.layout }, paint: BADGE.text.paint,
    },
  ]), [showLandmarks, landmarkNamesTaken])
  const summitMapLayers = React.useMemo(() => summitLayers({ distance: metricHeights ? 'km' : 'nm' }, !!showSummits) as unknown as LayerProps[], [showSummits, metricHeights])
  const obstacleLayers = React.useMemo(() => nativeLayers([
    {
      id: 'obstacles-label', type: 'symbol', minzoom: OBSTACLE_LABEL_MINZOOM, filter: OBSTACLE_SYMBOL_FILTER,
      layout: {
        visibility: showObstacles ? 'visible' : 'none',
        'text-field': obstacleMapLabel(distanceUnit === 'km' ? 'm' : 'ft'),
        'symbol-sort-key': OBSTACLE_LABEL_SORT_KEY,
        'text-size': 11,
        // beside the picture (which gets its place first), on the first side with room
        'text-variable-anchor': ['top', 'bottom', 'right', 'left'],
        'text-radial-offset': 1.3,
        'text-justify': 'auto',
        'text-font': ['Noto Sans Regular'],
      },
      paint: { 'text-color': OBSTACLE_COLORS.label, 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 },
    },
    {
      id: 'obstacles-circle', type: 'symbol', minzoom: 8,
      filter: OBSTACLE_SYMBOL_FILTER,
      layout: {
        visibility: showObstacles ? 'visible' : 'none',
        'icon-image': OBSTACLE_ICON_IMAGE,
        'icon-size': OBSTACLE_ICON_SIZE,
        'icon-allow-overlap': true,
        'icon-ignore-placement': false,   // labels keep clear of obstacles; landmarks give way to place names
      },
    },
    // In flight: the obstacles near the own altitude in red / amber, over their normal symbols.
    {
      id: 'obstacles-hazard', type: 'symbol', minzoom: 8, filter: hazardFilter(hazard),
      layout: {
        visibility: showObstacles ? 'visible' : 'none',
        'icon-image': hazardIconImage(hazard),
        'icon-size': OBSTACLE_ICON_SIZE,
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,   // the normal symbol below keeps the room: this larger one would push the altitude label away
      },
    },
    // How many a symbol stands for (see pointSymbolStyle).
    {
      id: 'obstacles-badge', type: 'circle', minzoom: 8, filter: GROUP_BADGE_FILTER,
      layout: { visibility: showObstacles ? 'visible' : 'none' }, paint: BADGE.circle,
    },
    {
      id: 'obstacles-badge-count', type: 'symbol', minzoom: 8, filter: GROUP_BADGE_FILTER,
      layout: { visibility: showObstacles ? 'visible' : 'none', ...BADGE.text.layout }, paint: BADGE.text.paint,
    },
  ]), [showObstacles, distanceUnit, hazard])
  const AS_PARAMS: Record<'ctr' | 'tma' | 'g' | 'r' | 'dng' | 'act', AsParams> = {
    ctr: { inset: { w: 6, off: 3,   op: 0.22 }, bdr: { w: 1.5, dash: [4, 3] }, label: { size: 10, field: AIRSPACE_LABEL_TEXT_FIELD } },
    tma: { inset: { w: 10, off: 5,  op: 0.28 }, bdr: { w: 1.5, dash: [4, 3] }, label: { size: 10, field: AIRSPACE_LABEL_TEXT_FIELD } },
    g:   { inset: { w: 0, off: 0,   op: 0 },    bdr: { w: 1.0, dash: [2, 2] }, label: { size: 9,  field: AIRSPACE_ZONE_LABEL_TEXT_FIELD } },
    r:   { inset: { w: RESTRICTED_INSET.width, off: RESTRICTED_INSET.offset, op: RESTRICTED_INSET.opacity }, bdr: { w: 1.8 },               label: { size: 10, field: AIRSPACE_RESTRICTED_LABEL_TEXT_FIELD } },
    dng: { inset: { w: RESTRICTED_INSET.width, off: RESTRICTED_INSET.offset, op: RESTRICTED_INSET.opacity }, bdr: { w: 1.8, dash: [4, 3] }, label: { size: 10, field: AIRSPACE_RESTRICTED_LABEL_TEXT_FIELD } },
    act: { inset: { w: 5, off: 2.5, op: 0.16 }, bdr: { w: 1.0, dash: [3, 2] }, label: { size: 9,  field: AIRSPACE_LABEL_TEXT_FIELD } },
  }
  // Controlled airspace (ICAO classes A-F, plus one 'unknown class' set for areas whose
  // source had no class: class = type, CTR/TMA/CTA) x kind (CTR / TMA+CTA): one
  // static-colour layer set each. Class G is never drawn; RMZ/ATZ/TMZ have the 'g'
  // zone variant, danger areas the red restricted variants.
  // TMA/CTA first, CTR last: later layers draw on top, and CTR edges often share
  // a boundary with TMA/CTA limits, so the magenta CTR border must not be buried.
  const controlledVariants = (['tma', 'ctr'] as const).flatMap((kind) =>
    [...CONTROLLED_CLASSES, 'unknown' as const].map((cls) => {
      const kindType = kind === 'ctr' ? 'CTR' : 'TMA'
      const st = cls === 'unknown' ? controlledStyleUnknown(kindType) : controlledStyle(cls, kindType)
      return {
        k: `${cls.toLowerCase()}-${kind}`,
        f: ['all', mkFilter(cls === 'unknown' ? CLASSLESS_CONTROLLED_FILTER : ['==', ['get', 'class'], cls]), controlledKindFilter(kind)] as unknown[],
        col: st.border, fill: st.mapFill, kind, band: st.band, width: st.width,
        show: kind === 'ctr' ? showClassCtr : showClassCtma,
        p: AS_PARAMS[kind],
      }
    }))
  const asVariants: { k: string; f: unknown[]; col: string; fill?: string; kind?: 'ctr' | 'tma'; band?: number; width?: number; show: boolean; p: AsParams }[] = [
    ...controlledVariants,
    { k: 'g', f: filterZones, col: AC.gBorder, fill: 'rgba(120, 120, 120, 0.01)', show: showClassG, p: AS_PARAMS.g },
    { k: 'r',     f: subClass(filterRestricted, 'R'),                   col: AC.rBorder,     show: showRestricted, p: AS_PARAMS.r },
    { k: 'dng',   f: mkFilter(isDanger),                                col: AC.rBorder,     show: showRestricted, p: AS_PARAMS.dng },
    { k: 'tra',   f: subClass(filterRestricted, 'TRA'),                 col: AC.traBorder,   show: showRestricted, p: AS_PARAMS.r },
    // TSA (temporary segregated area): drawn exactly like a TRA, under the same switch; its label adds "TSA"
    { k: 'tsa',   f: subClass(filterRestricted, 'TSA'),                 col: AC.traBorder,   show: showRestricted, p: AS_PARAMS.r },
    { k: 'gldr',  f: subClass(filterActivity, 'GLDR'),                  col: AC.gldrBorder,  show: showGlider,     p: AS_PARAMS.act },
    { k: 'para',  f: subClass(filterActivity, 'PARA'),                  col: AC.paraBorder,  show: showPara !== false, p: AS_PARAMS.act },
    { k: 'model', f: subClass(filterActivity, 'MODEL'),                 col: AC.modelBorder, show: showModel,      p: AS_PARAMS.act },
    { k: 'nra',   f: subClass(filterActivity, 'NRA'),                   col: AC.nraBorder,   show: !!showNra,      p: AS_PARAMS.act },
    { k: 'lfa',   f: subClass(filterActivity, 'LFA'),                   col: AC.lfaBorder,   show: !!showLfa,      p: AS_PARAMS.act },
  ]

  // The airspace layers, drawn from the GeoJSON source and (when available) the display tiles: see the sources below.
  const L = (p: NativeLayer) => nativeLayers([p])[0]!
  const polygon = (f: unknown[]) => ['all', f, ['==', ['geometry-type'], 'Polygon']]
  const airspaceLayers: LayerProps[] = [
    // Static per-class fill colours: no data-driven colour expression on a GeoJSON fill layer. An expression-valued
    // fill-color aborted the app on iOS at style load (uncaught exception in MLRNStyle setFillColor).
    ...asVariants.filter(v => v.fill).map(v => L({ id: `as-fill-${v.k}`, type: 'fill', filter: v.f, paint: { 'fill-color': v.fill, 'fill-opacity': v.kind === 'ctr' ? ['interpolate', ['linear'], ['zoom'], 10, 1, 12, 0.15] : 1 }, layout: { visibility: v.show ? 'visible' : 'none' } })),
    L({ id: 'as-fill-r', type: 'fill', filter: filterRed, paint: { 'fill-color': AC.rMapFill, 'fill-opacity': 1 }, layout: { visibility: showRestricted ? 'visible' : 'none' } }),
    L({ id: 'as-fill-tra', type: 'fill', filter: ['all', filterRestricted, ['==', ['get', 'class'], 'TRA']], paint: { 'fill-color': AC.traMapFill, 'fill-opacity': 1 }, layout: { visibility: showRestricted ? 'visible' : 'none' } }),
    L({ id: 'as-fill-tsa', type: 'fill', filter: ['all', filterRestricted, ['==', ['get', 'class'], 'TSA']], paint: { 'fill-color': AC.traMapFill, 'fill-opacity': 1 }, layout: { visibility: showRestricted ? 'visible' : 'none' } }),
    L({ id: 'as-fill-gldr', type: 'fill', filter: ['all', filterActivity, ['==', ['get', 'class'], 'GLDR']], paint: { 'fill-color': AC.gldrFill, 'fill-opacity': 1 }, layout: { visibility: showGlider ? 'visible' : 'none' } }),
    // the parachute symbol at the middle of each drop zone (PARA_ZONE_SYMBOL_LAYER), under the same switch
    L({ ...PARA_ZONE_SYMBOL_LAYER, layout: { ...PARA_ZONE_SYMBOL_LAYER.layout, visibility: showPara !== false ? 'visible' : 'none' } }),
    L({ id: 'as-fill-para', type: 'fill', filter: ['all', filterActivity, ['==', ['get', 'class'], 'PARA']], paint: { 'fill-color': AC.paraFill, 'fill-opacity': 1 }, layout: { visibility: showPara !== false ? 'visible' : 'none' } }),
    L({ id: 'as-fill-model', type: 'fill', filter: ['all', filterActivity, ['==', ['get', 'class'], 'MODEL']], paint: { 'fill-color': AC.modelFill, 'fill-opacity': 1 }, layout: { visibility: showModel ? 'visible' : 'none' } }),
    L({ id: 'as-fill-nra', type: 'fill', filter: ['all', filterActivity, ['==', ['get', 'class'], 'NRA']], paint: { 'fill-color': AC.nraFill, 'fill-opacity': 1 }, layout: { visibility: showNra ? 'visible' : 'none' } }),
    L({ id: 'as-fill-lfa', type: 'fill', filter: ['all', filterActivity, ['==', ['get', 'class'], 'LFA']], paint: { 'fill-color': AC.lfaFill, 'fill-opacity': 1 }, layout: { visibility: showLfa ? 'visible' : 'none' } }),
    // Inset shading bands -- wide translucent line offset INTO the polygon interior via positive line-offset. Source
    // geometry is Polygon, so MapLibre's polygon-aware line-offset inset/outset is winding-order independent (see
    // AGENTS.md / docs/architecture.md for the style-spec citation). Shows which side of the boundary the airspace occupies.
    ...asVariants.map(v => L({ id: `as-inset-${v.k}`, type: 'line', filter: polygon(v.f), layout: { visibility: v.show ? 'visible' : 'none' }, paint: { 'line-color': v.col, 'line-width': v.p.inset.w, 'line-offset': v.p.inset.off, 'line-opacity': v.p.inset.op * (v.band ?? 1) } })),
    ...asVariants.map(v => L({ id: `as-bdr-${v.k}`, type: 'line', filter: polygon(v.f), layout: { visibility: v.show ? 'visible' : 'none' }, paint: { 'line-color': v.col, 'line-width': v.p.bdr.w * (v.width ?? 1), ...(v.p.bdr.dash ? { 'line-dasharray': v.p.bdr.dash } : {}) } })),
    // On-map class + altitude-range labels along the boundary line (repeats around the perimeter). text-font is
    // required -- MapLibre Native silently drops the whole layer without it.
    ...asVariants.map(v => L({ id: `as-label-${v.k}`, type: 'symbol', filter: polygon(v.f), layout: { visibility: v.show ? 'visible' : 'none', 'symbol-placement': 'line', 'text-offset': [0, 1], 'text-field': v.p.label.field, 'text-size': v.p.label.size, 'symbol-spacing': 200, 'text-font': ['Noto Sans Regular'] }, paint: { 'text-color': v.col, 'text-halo-color': '#ffffff', 'text-halo-width': 1.2 } })),
  ]

  return (
    <>
        {/* ── Basemap per country, mounted by view ──
            Only the countries in mountedCountries (scope + the ring around the view, kept a few minutes, capped by device
            memory in MapScreen); the style holds the slots, each layer goes below its slot, so any set of countries mounted
            in any order keeps the interleaved order. Keyed by URL: a download swaps the source (local <-> remote). Before
            the landuse below: its layers are placed by the landuse slot and the water cover reads protomaps@cc. */}
        {basemapMode !== 'satellite' && archives
          .filter(({ cc, show }) => mountedByView(cc) && show.basemap)
          .map(({ cc, basemap, basemapMaxzoom, basemapRemote, basemapAboveFrom }) => (
          <React.Fragment key={`basemap@${cc}`}>
            <VectorSource key={`${basemapSourceId(cc)}|${basemap}`} id={basemapSourceId(cc)} url={basemap} maxzoom={basemapMaxzoom} attribution={BASEMAP_ATTRIBUTION}>
              {countryStack(cc).map(spec => <StackLayer key={spec.id} spec={spec} hidden={hiddenBaseLayers} />)}
            </VectorSource>
            {basemapAboveFrom != null && (
              <VectorSource key={`${basemapAboveSourceId(cc)}|${basemapRemote}`} id={basemapAboveSourceId(cc)} url={basemapRemote} maxzoom={12} attribution={BASEMAP_ATTRIBUTION}>
                {countryAboveStack(cc, basemapAboveFrom).map(spec => <StackLayer key={spec.id} spec={spec} hidden={hiddenBaseLayers} />)}
              </VectorSource>
            )}
          </React.Fragment>
        ))}

        {/* ── Landuse (farmland/residential/wetland) — static PMTiles ──────── */}
        {/* Retired from Postgres/Martin, same pattern as basemap.pmtiles — see
            apps/web/src/styles/map-style.ts getLanduseSource() and
            docs/self-hosting.md. Matches web landuse-fill layer. Renders
            below all aviation overlays. Lazy-mounted -- see landuseMounted
            comment above; only pays its ~87MB source cost once showLanduse
            has been true at least once this session (true by default). */}
        {landuseMounted && archives.filter(({ cc, show }) => mountedByView(cc) && show.landuse).map(({ cc, landuse, landuseMaxzoom }) => (
        <VectorSource
          // keyed by URL too: MapLibre RN does not re-read a mounted source's url, a new key remounts it (its layers keep
          // their place via beforeId)
          key={`osm-landuse@${cc}|${landuse}`}
          id={`osm-landuse@${cc}`}
          url={landuse}
          maxzoom={landuseMaxzoom}
          // Attribution parity with web's getLanduseSource() (map-style.ts) —
          // MapLibre Native's (i) attribution dialog only lists what each
          // mounted source declares; without this the dialog was silently
          // missing the OSM/ODbL credit that's required and shown on web.
          attribution='© <a href="https://openstreetmap.org">OpenStreetMap</a> contributors (ODbL)'
        >
          {LANDUSE_FILLS.map(lu => (
            <Layer
              key={lu.k}
              id={`landuse-fill-${lu.k}@${cc}`}
              filter={['==', ['get', 'kind'], lu.kind] as any}
              type="fill"
              source={`osm-landuse@${cc}`}
              {...{'source-layer': 'landuse'} as any}
              // BUG FIX (found live on device): MapLibre React Native inserts
              // JSX-declared <Layer> children ABOVE every existing style layer
              // by default (append-only, no implicit position), unlike web's
              // map-style.ts where landuse-fill's position in the raw style
              // JSON array is explicitly chosen (fills before labels). Without
              // beforeId this fill layer rendered on top of the basemap's own
              // place/label text (city names like "Gislaved" became unreadable
              // when landuse was on) -- confirmed NOT reproducible on web,
              // native-only bug. 'address_label' is the FIRST symbol/label
              // layer in protomaps-themes-base's layers() output (verified via
              // node -e against the actual installed @protomaps/basemaps
              // package) -- beforeId places landuse-fill immediately below it,
              // i.e. below every text label, matching web's fill-before-labels
              // z-order exactly.
              // Per-country basemap stacks (@open-vfr/shared/basemapStack): below
              // that country's buildings, as on web (fills under every label;
              // towns come from the basemap now, below forest).
              beforeId="slot:landuse-fill"
              layout={{ visibility: showLanduse ? 'visible' : 'none' }}
              paint={{
                'fill-color': lu.col,
                'fill-opacity': 0.85,
              }}
            />
          ))}
        </VectorSource>
        ))}

        {/* Hillshade (relief shading) -- self-hosted Copernicus GLO-30 DEM,
            Terrarium-encoded raster-dem PMTiles from R2, same source
            getHillshadeSource() uses on web (map-style.ts). Verified
            supported on both platforms at the native binary level (Android:
            MLRNLayer.kt -> HillshadeLayer / org.maplibre.android.style.layers;
            iOS: MLRNLayer.m -> MLNHillshadeStyleLayer) -- see AGENTS.md. Off
            by default; toggled via layout.visibility like every other layer
            here, never unmounted (MapLibre Native throws 'id cannot be
            changed' otherwise). Rendered below landuse-fill and all
            aviation overlays. Lazy-mounted -- see hillshadeMounted comment
            above; ~681MB source, only pays that cost once hillshade or
            terrain-color has actually been turned on this session. */}
        {hillshadeMounted && archives.filter(({ cc, show }) => mountedByView(cc) && show.hillshade).map(({ cc, hillshade }) => (
        <RasterDEMSource
          // keyed by URL too, like the landuse: the file can change while mounted (downloaded, replaced, first manifest), and
          // the relief strength below goes by it
          key={`osm-hillshade@${cc}|${hillshade}`}
          id={`osm-hillshade@${cc}`}
          url={hillshade}
          encoding="terrarium"
          // Attribution parity with web's getHillshadeSource() — Copernicus
          // DEM licence requires its notice for adapted data
          // (COPERNICUS_GLO30_NOTICE). See osm-landuse's
          // attribution comment above for why this must be set here too.
          attribution={`Copernicus DEM GLO-30, ${COPERNICUS_GLO30_NOTICE}`}
          // Must match the archive's REAL base zoom (10), not a desired
          // one -- mirrors getHillshadeSource()'s maxzoom in web's
          // map-style.ts (see its detailed comment). dem_mosaic.sh's
          // ~90m/px downsampled input raster's base (finest) zoom lands
          // at z10; there is no z11/z12 data in this file, only coarser
          // gdaladdo overview zooms below it. A declared maxzoom of 12
          // (as this was) doesn't error -- MapLibre Native overzooms by
          // upsampling the real z10 tile and treating it as if it were
          // native z11/z12 resolution, which recomputes the hillshade
          // slope algorithm's horizontal distance-per-pixel far too small
          // for the *same* real elevation delta, producing grossly
          // exaggerated relief ('huge mountains' rendered even over
          // genuinely flat terrain like Skåne). Confirmed as the root
          // cause on a real device; web's JS SDK fails differently for
          // the identical over-declared-maxzoom mistake (tiles hang in
          // 'loading' state forever instead of rendering wrong) which is
          // why that fix predates this one.
          maxzoom={10}
        >
          <Layer
            id={`hillshade@${cc}`}
            beforeId="slot:hillshade"
            type="hillshade"
            source={`osm-hillshade@${cc}`}
            // Magnified further the heights (~100 m apart) are only a blur, see HILLSHADE_MAXZOOM.
            maxzoom={HILLSHADE_MAXZOOM}
            layout={{ visibility: showHillshade ? 'visible' : 'none' }}
            paint={{
              'hillshade-exaggeration': reliefStrength(hillshade),
              // hillshade-shadow-color/highlight-color intentionally NOT
              // set (library default used instead) -- confirmed against
              // the installed @maplibre/maplibre-react-native 11.3.10
              // Android source (MLRNStyleFactory.kt):
              // setHillshadeShadowColor/HighlightColor's literal-string
              // branch calls getStringArray() on a plain color string and
              // throws UnexpectedNativeTypeException (Double cannot be
              // cast to ReadableArray), crashing on every map mount
              // regardless of whether hillshade is visible. Passing an
              // ['rgba', r, g, b, a] expression instead avoids the crash
              // (routes into the isExpression() branch) but Mbgl's JNI
              // layer then logs "Expected array<color> but found color
              // instead" and silently doesn't apply it for these two
              // properties specifically -- accent-color (below) is the
              // only one of the three that actually accepts the same
              // expression form correctly on this library version. Revisit
              // if a maplibre-react-native update fixes the Android bridge.
              'hillshade-accent-color': ['rgba', 60, 50, 40, 0.3],
            }}
          />

          {/* EXPERIMENTAL -- terrain colour-relief (red/orange/yellow/green
              clearance bands), web equivalent of terrain-color in map-style.ts
              + src/utils/terrainColor.ts. Shares this same osm-hillshade
              raster-dem source. color-relief has a documented GPU/Adreno
              rendering bug (RGBA32F texture format, not mandatory in the
              Vulkan spec) -- off by default, exists specifically so this can
              be checked on real hardware. If colours render wrong (all-brown,
              or stuck on one colour in the ramp) on a given device, that
              confirms the bug and this should stay disabled for that
              device/chipset until MapLibre Native ships a fix. */}
          <Layer
            id={`terrain-color@${cc}`}
            beforeId="slot:terrain-color"
            type="color-relief"
            source={`osm-hillshade@${cc}`}
            layout={{ visibility: showTerrainColor ? 'visible' : 'none' }}
            paint={{
              'color-relief-color': buildTerrainColorExpr(
                ownAltFt > 0 ? ownAltFt : terrainColorRefAltFt,
              ) as any,
            }}
          />
        </RasterDEMSource>
        ))}
        {/* Water cover for hillshade -- mirrors web's 'hillshade-water-cover'
            in map-style.ts. The DEM ships with no alpha/NoData (MapLibre
            Native decodes DEM tiles premultiplied and the hillshade shader
            discards alpha, so any transparent pixel is a -32768 m cliff at
            the coast); the pipeline continues terrain smoothly out to sea
            instead, and this fill paints basemap water back over it. Same
            source-layer/filter/colour as the Protomaps 'water' layer.
            References the style's own 'protomaps' source, so it lives
            outside the RasterDEMSource above. Gated on the same sticky
            hillshadeMounted flag (never unmount a layer once added -- 'id
            cannot be changed'); visibility tied to showHillshade. Vector
            basemap only (satellite style has no 'protomaps' source). */}
        {hillshadeMounted && basemapMode !== 'satellite' && archives.filter(({ cc, show }) => mountedByView(cc) && show.basemap && show.hillshade).map(({ cc }) => (
          <Layer
            key={`hillshade-water-cover@${cc}`}
            id={`hillshade-water-cover@${cc}`}
            beforeId="slot:hillshade-water-cover"
            type="fill"
            source={`protomaps@${cc}`}
            {...{'source-layer': 'water'} as any}
            filter={['==', '$type', 'Polygon'] as any}
            maxzoom={HILLSHADE_MAXZOOM}
            layout={{ visibility: showHillshade ? 'visible' : 'none' }}
            paint={{ 'fill-color': LIGHT.water }}
          />
        ))}

        {/* ── Elevation contour lines (Copernicus GLO-30 DEM, vector) ─────
            Web equivalent: getContoursSource() + 'contour-line'/'contour-label'
            layers in map-style.ts. Same source-layer ('contours') and
            elev_m numeric property. Tiled at -Z6 -z12 (scripts/contours_to_
            pmtiles.sh) -- minzoom/maxzoom below must match the script's
            real -z value exactly, same maxzoom-mismatch bug class as
            hillshade above (see its comment): a vector source degrades
            less catastrophically than raster-dem for a wrong declared
            maxzoom (a fetch to a non-existent tile just empty-tiles rather
            than rendering garbage), but there's no reason to leave it
            wrong. Line width/color widened+darkened to match web's own
            verified-live fix (the original faint styling was invisible in
            practice over real Kiruna-fjell contour data). Off by default;
            toggled via layout.visibility. Lazy-mounted -- see contoursMounted
            comment above; ~234MB source, only pays that cost once contours
            has actually been turned on this session. */}
        {contoursMounted && archives.filter(({ cc, show }) => mountedByView(cc) && show.contours).map(({ cc, contours, contoursMaxzoom }) => (
        <VectorSource
          key={`osm-contours@${cc}|${contours}`}
          id={`osm-contours@${cc}`}
          url={contours}
          minzoom={6}
          maxzoom={contoursMaxzoom}
          // Attribution parity with web's getContoursSource() — same
          // Copernicus DEM source as osm-hillshade above.
          attribution={`Copernicus DEM GLO-30, ${COPERNICUS_GLO30_NOTICE}`}
        >
          <Layer
            id={`contour-line@${cc}`}
            beforeId="slot:contour"
            type="line"
            source={`osm-contours@${cc}`}
            {...{'source-layer': 'contours'} as any}
            minzoom={8}
            layout={{ visibility: showContours ? 'visible' : 'none', 'line-join': 'round' }}
            paint={{
              'line-color': 'rgba(120,80,35,0.85)',
              'line-width': CONTOUR_LINE_WIDTH as any,
              'line-opacity': CONTOUR_LINE_OPACITY as any,
            }}
          />
          <Layer
            id={`contour-label@${cc}`}
            beforeId="slot:contour"
            type="symbol"
            source={`osm-contours@${cc}`}
            {...{'source-layer': 'contours'} as any}
            minzoom={10}
            filter={CONTOUR_LABEL_FILTER as any}
            layout={{
              visibility: showContours ? 'visible' : 'none',
              'symbol-placement': 'line',
              'text-field': CONTOUR_LABEL_TEXT as any,
              'text-font': ['Noto Sans Regular'],
              'text-size': 10,
            }}
            paint={{
              'text-color': 'rgba(120,85,40,0.9)',
              'text-halo-color': 'rgba(255,255,255,0.8)',
              'text-halo-width': 1,
            }}
          />
        </VectorSource>
        ))}

        {/* ── Summits and passes ── only from tiles; the empty source holds the layers the tile ones are placed below. */}
        <GeoJSONSource id="summits" data={EMPTY_FC}>
          {summitMapLayers.map(p => <Layer key={p.id} {...p} />)}
        </GeoJSONSource>
        <DisplayTileLayers kind="summits" countries={pointTileCountries} archives={archives} layers={summitMapLayers} />

        {/* A georeferenced official chart (experimental): below the airspace so aviation data stays readable on top. */}
        <ChartOverlayLayer />

        {/* ── Airspace ──────────────────────────────────── */}
        {/* Always-mounted — visibility toggled via layout.visibility, not mount/unmount.
            MapLibre Native throws 'id cannot be changed' when same id is removed then re-added. */}
        {/* The countries without display tiles from the GeoJSON (its layers also anchor the tile layers' order), the
            others from their tiles. */}
        <GeoJSONSource id="ofm-airspace" onPress={() => {}} data={airspaceData} maxzoom={AVIATION_SOURCE_MAXZOOM}>
          {airspaceLayers.map(p => <Layer key={p.id} {...p} />)}
        </GeoJSONSource>
        <DisplayTileLayers kind="airspace" countries={airspaceTileCountries} archives={airspaceArchives} layers={airspaceLayers} extraFilter={airspaceDedupe} />


        {/* ── OSM taxiways / aprons (under the runways, same toggle) ── */}
        <GeoJSONSource id="osm-aeroways" data={aeroWaysData} maxzoom={AVIATION_SOURCE_MAXZOOM}>
          {aerowayLayers.map(p => <Layer key={p.id} {...p} />)}
        </GeoJSONSource>
        <DisplayTileLayers kind="aeroways" countries={pointTileCountries} archives={archives} layers={aerowayLayers} />

        {/* ── Runways ──────────────────────────────────────── */}
        <GeoJSONSource id="ofm-runways" data={runwaysData} maxzoom={AVIATION_SOURCE_MAXZOOM}>
            <Layer
              id="runways-outline"
              filter={withoutRunways(null, replacedRw.lines, 'line') as any}
              type="line"
              layout={{ visibility: showRunways ? 'visible' : 'none', 'line-cap': 'butt' }}
              minzoom={11}
              paint={{
                'line-color': RUNWAY_COLORS.outline,
                'line-width': [
                  'interpolate', ['exponential', 2], ['zoom'],
                  11, ['*', ['/', ['coalesce', ['get', 'width_m'], 30], 30], 1.5],
                  14, ['*', ['/', ['coalesce', ['get', 'width_m'], 30], 30], 7],
                  17, ['*', ['/', ['coalesce', ['get', 'width_m'], 30], 30], 32],
                ],
                'line-opacity': ['interpolate', ['linear'], ['zoom'], 11, 0, 12, 0.9],
              }}
            />
            {RUNWAY_SURFACES.map(rs => (
              <Layer
                key={rs.k}
                id={`runways-line-${rs.k}`}
                filter={withoutRunways(rs.f as any, replacedRw.lines, 'line') as any}
                type="line"
                layout={{ visibility: showRunways ? 'visible' : 'none', 'line-cap': 'butt' }}
                minzoom={11}
                paint={{
                  'line-color': rs.col,
                  'line-width': [
                    'interpolate', ['exponential', 2], ['zoom'],
                    11, ['*', ['/', ['coalesce', ['get', 'width_m'], 30], 30], 1],
                    14, ['*', ['/', ['coalesce', ['get', 'width_m'], 30], 30], 5],
                    17, ['*', ['/', ['coalesce', ['get', 'width_m'], 30], 30], 24],
                  ],
                  'line-opacity': ['interpolate', ['linear'], ['zoom'], 11, 0, 12, 1],
                }}
              />
            ))}
          </GeoJSONSource>

        {/* Landmarks sit below the details, aerodromes, navaids and reporting points: a church that is also a reporting point must not cover its triangle. */}
        {/* ── OSM Landmarks ─────────────────────────────────── */}
        <GeoJSONSource id="osm-landmarks" onPress={() => {}} data={landmarksData} maxzoom={AVIATION_SOURCE_MAXZOOM}>
          {landmarkLayers.map(p => <Layer key={p.id} {...p} />)}
        </GeoJSONSource>
        <DisplayTileLayers kind="landmarks" countries={pointTileCountries} archives={archives} layers={landmarkLayers} />

        {/* ── Aerodrome details (experimental): areas, circuits, holding orbits ── */}
        {detailsData && <AerodromeDetailsLayers data={detailsData} showCircuits={showCircuits} showHoldings={showHoldings} showWaypoints={showVfrWaypoints}
          landmarks={landmarkPoints} obstacles={obstaclePoints} showLandmarks={!!showLandmarks} showObstacles={!!showObstacles} waypoints={waypointsData} />}
        <WaypointDeclutter waypoints={waypointsData} landmarks={landmarkPoints} obstacles={obstaclePoints} showLandmarks={!!showLandmarks} showObstacles={!!showObstacles} />

        {/* ── Aerodromes ───────────────────────────────────── */}
        <GeoJSONSource id="ofm-aerodromes" onPress={() => {}} data={aerodromesSource} maxzoom={AVIATION_SOURCE_MAXZOOM}>
            {/* Towered-airport ATC status ring -- mirrors web map-style.ts
                aerodromes-atc-ring. Filtered to towered===true only; color
                driven by atcRingMatchExpr state (60s-interval recompute, see
                effect above). Declared before aerodromes-circle so the icon
                symbol paints on top / reads as a halo around it. */}
            {[
              { k: 'unknown', col: AERODROME_COLORS.atcUnknown, f: ['!', ['in', ['get', 'icao'], ['literal', [...atcOpenIcaos, ...atcClosedIcaos]]]] },
              { k: 'open',    col: AERODROME_COLORS.atcOpen,    f: ['in', ['get', 'icao'], ['literal', atcOpenIcaos]] },
              { k: 'closed',  col: AERODROME_COLORS.atcClosed,  f: ['in', ['get', 'icao'], ['literal', atcClosedIcaos]] },
            ].map(r => (
              <Layer
                key={r.k}
                id={r.k === 'unknown' ? 'aerodromes-atc-ring' : `aerodromes-atc-ring-${r.k}`}
                type="circle"
                filter={['all', ['==', ['get', 'towered'], true], r.f] as any}
                layout={{ visibility: showAerodromes ? 'visible' : 'none' }}
                paint={{
                  'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, 5, 10, 7.5, 13, 10],
                  'circle-color': 'rgba(0,0,0,0)',
                  'circle-stroke-width': 2,
                  'circle-stroke-color': r.col,
                }}
              />
            ))}
            <Layer
              id="aerodromes-circle"
              layout={{
                visibility: showAerodromes ? 'visible' : 'none',
                // Circle + main runway turned to its true bearing (see
                // @open-vfr/shared/aerodromeSymbol, same as web).
                'icon-image': aerodromeIconImage as any,
                'icon-rotate': aerodromeIconRotate as any,
                'icon-rotation-alignment': 'map',
                'icon-size': aerodromeIconSize([[6, 0.38], [10, 0.55], [13, 0.7]]) as any,
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
              }}
              type="symbol"
              minzoom={6}
            />
            {/* upright G / M over the glider and ultralight symbols (the symbol turns with its runway, the letter must not) */}
            <Layer
              id={AERODROME_LETTER_LAYER.id}
              type="symbol"
              minzoom={AERODROME_LETTER_LAYER.minzoom}
              filter={AERODROME_LETTER_LAYER.filter as any}
              layout={{
                visibility: showAerodromes ? 'visible' : 'none',
                ...AERODROME_LETTER_LAYER.layout,
                'icon-size': ['interpolate', ['linear'], ['zoom'], 9, 0.45, 10, 0.55, 13, 0.7],
              } as any}
            />
            <Layer
              id="aerodromes-label"
              type="symbol"
              minzoom={8}
              layout={{
                visibility: showAerodromes ? 'visible' : 'none',
                'text-field': ['coalesce', ['get', 'icao'], ['get', 'local_id']],
                'text-size': 11,
                // Anchor the label's top edge below the icon. Icon image is 56 px (pixelRatio 1) = 56 px * icon-size tall
                // (centred on the point), so offset = (~24 * icon-size) / 11 px text.
                // Old centre-anchored [0, 1.3] put the text over the icon at higher zooms.
                'text-anchor': 'top',
                'text-offset': [
                  'interpolate', ['linear'], ['zoom'],
                  8, ['literal', [0, 1.2]],
                  10, ['literal', [0, 1.4]],
                  13, ['literal', [0, 1.7]],
                ] as any,
                'text-font': ['Noto Sans Regular'],
              }}
              paint={{
                'text-color': theme.textPrimary,
                'text-halo-color': theme.surfaceBase,
                'text-halo-width': 1.5,
              }}
            />
            {/* NOTAM keyword hint badge (warning/clock emoji) -- mirrors
                web's map-style.ts 'aerodromes-notam-hint'. filter/text-field
                driven by notamHintFilter/notamHintTextExpr state (60s-
                interval bulk fetch, see effect above). Text-only signal,
                never affects aerodromes-atc-ring's color. */}
            <Layer
              id="aerodromes-notam-hint"
              type="symbol"
              minzoom={7}
              filter={notamHintFilter as any}
              layout={{
                'text-field': notamHintTextExpr as any,
                'text-font': ['Noto Sans Regular'],
                'text-size': 13,
                'text-anchor': 'bottom-left',
                'text-offset': [0.6, -0.6],
                'text-allow-overlap': true,
                'text-ignore-placement': true,
              }}
              paint={{
                'text-halo-color': '#ffffff',
                'text-halo-width': 1.5,
              }}
            />
          </GeoJSONSource>

        {/* ── Parachuting / model flying symbols near the aerodromes (shared spec and points, same as web) ── */}
        <GeoJSONSource id={AERODROME_ACTIVITY_SOURCE} data={activityPoints as any} maxzoom={AVIATION_SOURCE_MAXZOOM}>
          {AERODROME_ACTIVITY_LAYERS.map(forFullSizeImages).map(l => (
            <Layer key={l.id} {...({ ...l, layout: { ...l.layout, visibility: showAerodromes ? 'visible' : 'none' } } as unknown as React.ComponentProps<typeof Layer>)} />
          ))}
        </GeoJSONSource>

        {/* ── Navaids ──────────────────────────────────────── */}
        <GeoJSONSource id="ofm-navaids" onPress={() => {}} data={navaidsData} maxzoom={AVIATION_SOURCE_MAXZOOM}>
            <Layer
              id="navaids-circle"
              layout={{
                visibility: showNavaids ? 'visible' : 'none',
                'icon-image': ['match', ['get', 'kind'], 'VOR', 'nav-vor', 'nav-ndb'],
                'icon-size': ['interpolate', ['linear'], ['zoom'], 6, 0.22, 10, 0.35, 13, 0.5],
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
              }}
              type="symbol"
              minzoom={6}
            />
            <Layer
              id="navaids-label"
              type="symbol"
              minzoom={7}
              layout={{
                visibility: showNavaids ? 'visible' : 'none',
                'text-field': ['get', 'id'],
                'text-size': 10,
                'text-offset': [0, 1.2],
                'text-font': ['Noto Sans Regular'],
              }}
              paint={{
                'text-color': theme.textSecondary,
                'text-halo-color': theme.surfaceBase,
                'text-halo-width': 1.5,
              }}
            />
          </GeoJSONSource>

        {/* ── Waypoints (MRP) ──────────────────────────────── */}
        <GeoJSONSource id="ofm-waypoints" onPress={() => {}} data={displacedWaypoints ?? waypointsData} maxzoom={AVIATION_SOURCE_MAXZOOM}>
            <Layer
              id="waypoints-mrp-circle"
              layout={{
                visibility: showWaypoints ? 'visible' : 'none',
                'icon-image': 'wp-mrp',
                'icon-size': ['interpolate', ['linear'], ['zoom'], 8, 0.22, 10, 0.35, 13, 0.5],
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
              }}
              type="symbol"
              minzoom={8}
              filter={['all', ['==', ['get', 'wp_type'], 'MRP'], ['!', IS_HOLDING]]}
            />
            <Layer
              id="waypoints-mrp-label"
              type="symbol"
              minzoom={9}
              filter={['all', ['==', ['get', 'wp_type'], 'MRP'], ['!', IS_HOLDING]]}
              layout={{
                visibility: showWaypoints ? 'visible' : 'none',
                'text-field': ['get', 'id'],
                'text-size': 9,
                'text-offset': [0, 1.1],
                'text-font': ['Noto Sans Regular'],
              }}
              paint={{
                'text-color': WAYPOINT_COLORS.mrp,
                'text-halo-color': theme.surfaceBase,
                'text-halo-width': 1,
              }}
            />
            {/* VFR holding points: orbit symbol, "HOLD WEST" (same as web's waypoints-hold layers). */}
            <Layer
              id="waypoints-hold-circle"
              layout={{
                visibility: showHoldings ? 'visible' : 'none',
                'icon-image': 'wp-hold',
                'icon-size': ['interpolate', ['linear'], ['zoom'], 8, 0.26, 10, 0.4, 13, 0.56],
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
              }}
              type="symbol"
              minzoom={8}
              filter={IS_HOLDING}
            />
            <Layer
              id="waypoints-hold-label"
              type="symbol"
              minzoom={9}
              filter={IS_HOLDING}
              layout={{
                visibility: showHoldings ? 'visible' : 'none',
                'text-field': ['concat', 'HOLD ', ['slice', ['get', 'name'], 8]],
                'text-size': 9,
                'text-offset': [0, 1.1],
                'text-font': ['Noto Sans Regular'],
              }}
              paint={{
                'text-color': WAYPOINT_COLORS.mrp,
                'text-halo-color': theme.surfaceBase,
                'text-halo-width': 1,
              }}
            />
            <Layer
              id="waypoints-rp-circle"
              layout={{
                visibility: showVfrWaypoints ? 'visible' : 'none',
                'icon-image': 'wp-rp',
                'icon-size': ['interpolate', ['linear'], ['zoom'], 8, 0.22, 10, 0.35, 13, 0.5],
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
              }}
              type="symbol"
              minzoom={8}
              filter={['all', ['==', ['get', 'wp_type'], 'RP'], ['!', IS_HOLDING]]}
            />
            <Layer
              id="waypoints-rp-label"
              type="symbol"
              minzoom={9}
              filter={['all', ['==', ['get', 'wp_type'], 'RP'], ['!', IS_HOLDING]]}
              layout={{
                visibility: showVfrWaypoints ? 'visible' : 'none',
                'text-field': ['get', 'id'],
                'text-size': 9,
                'text-offset': [0, 1.1],
                'text-font': ['Noto Sans Regular'],
              }}
              paint={{
                'text-color': WAYPOINT_COLORS.rp,
                'text-halo-color': theme.surfaceBase,
                'text-halo-width': 1,
              }}
            />
          </GeoJSONSource>

        {/* ── Obstacles ────────────────────────────────────── */}
        <GeoJSONSource id="openaip-obstacles" onPress={() => {}} data={obstaclesData} maxzoom={AVIATION_SOURCE_MAXZOOM}>
            {obstacleLayers.map(p => <Layer key={p.id} {...p} />)}
          </GeoJSONSource>
        <DisplayTileLayers kind="obstacles" countries={pointTileCountries} archives={archives} layers={obstacleLayers} />
        {/* ── Runway threshold designators ─────────────────── */}
        <GeoJSONSource id="ofm-runway-thresholds" data={runwayThresholdsData} maxzoom={AVIATION_SOURCE_MAXZOOM}>
          <Layer
            id="runway-threshold-label"
            filter={withoutRunways(null, replacedRw.ends, 'end') as any}
            type="symbol"
            minzoom={12}
            layout={{
              visibility: showRunways ? 'visible' : 'none',
              'text-field': ['get', 'id'],
              'text-font': ['Noto Sans Medium'],
              // Bumped for the wind-favored end (bigger draws the eye) --
              // same expression/logic web's map-style.ts applies via
              // setPaintProperty, shared via buildRunwayWindHighlight so
              // "favored" means exactly the same thing on both platforms.
              'text-size': runwayWindExpr.size as any,
              // mag_brg is a "not yet computed" placeholder `0` for a large
              // fraction of thresholds in the source data (true_brg is
              // always populated) -- coalesce alone doesn't catch that (only
              // null/undefined substitute), so this falls back to true_brg
              // whenever mag_brg is exactly 0. Same fix as web's
              // map-style.ts 'runway-threshold-label' layer, and matches
              // @open-vfr/shared/runwayWind's effectiveMagBrg used by every
              // JS-side reader of this same field.
              'text-rotate': [
                'case',
                ['==', ['coalesce', ['get', 'mag_brg'], 0], 0],
                ['coalesce', ['get', 'true_brg'], 0],
                ['get', 'mag_brg'],
              ] as any,
              'text-rotation-alignment': 'map',
              'text-allow-overlap': true,
              'text-ignore-placement': true,
            }}
            paint={{
              'text-color': runwayWindExpr.color as any,
              'text-halo-color': runwayWindExpr.haloColor as any,
              'text-halo-width': 2.5,
              'text-opacity': runwayWindExpr.opacity as any,
            }}
          />
        </GeoJSONSource>

    </>
  )
})


// Layer props for the layers that sit on per-tick sources: module constants, so a re-render
// hands the map the same objects instead of new ones.
const AIRCRAFT_LAYOUT = {
  'icon-image':              'aircraft-icon',
  'icon-rotate':             ['get', 'trackDeg'],
  'icon-rotation-alignment': 'map',
  'icon-allow-overlap':      true,
  'icon-ignore-placement':   true,
  'icon-size':               ['interpolate', ['linear'], ['zoom'], 5, 0.35, 9, 0.45, 13, 0.5],
} as any
const TRAJ_LINE_FILTER = ['==', ['get', 'type'], 'line'] as any
const TRAJ_TICK_FILTER = ['==', ['get', 'type'], 'tick'] as any
const TRAJ_PAINT = { 'line-color': '#facc15', 'line-width': 3, 'line-opacity': 0.9 } as any

/** Minimum gap between handled onRegionIsChanging reports (ms). */
const REGION_CHANGING_MIN_MS = 120

export const AviationMap = React.memo(function AviationMap({
  gpsPosition,
  simActive = false,
  flyingActive = false,
  waypoints = [],
  airspaceCeilingFt = 9_500,
  distanceUnit = 'nm',
  showClassCtr   = true,
  showClassCtma  = true,
  showClassG     = true,
  showRestricted = true,
  showGlider     = false,
  showModel      = false,
  showPara       = true,
  showNra        = false,
  showLfa        = false,
  showAerodromes = true,
  showNavaids    = true,
  showWaypoints  = true,
  showVfrWaypoints = false,
  showHoldings   = true,
  showCircuits   = true,
  showObstacles  = true,
  showRunways    = true,
  runwayWindHighlight = null,
  showLandmarks  = false,
  showSummits    = false,
  metricHeights  = false,
  showLanduse    = true,
  showPower      = true,
  showAerialways = true,
  showHillshade  = false,
  showTerrainColor     = false,
  showContours   = false,
  showWind       = false,
  windAltFt      = null,
  windLabel,
  windSurface,
  onToggleWindSurface,
  notamStatus,
  terrainColorRefAltFt = 2000,
  followGps = false,
  showOwnPosition = false,
  showAircraft = true,
  onUserPan,
  mapOrientation = 'north',
  activeWpIdx = 0,
  bearingStore,
  mapCornerSlot,
  resetNorthNonce = 0,
  autoZoom = true,
  autoZoomResumeNonce = 0,
  cruiseMapScale = CRUISE_SCALE_DEFAULT,
  onAutoZoomPausedChange,
  initialCenter,
  initialZoom,
  basemapMode   = 'vector' as const,
  trajectoryNm   = 5,
  trajectoryMode = 'time' as const,
  trajectoryThresholds = DEFAULT_AUTO_FLY_THRESHOLDS,
  terrainFt = null,
  pastTrack,
  pastTrackGeoJson,
  screenFocused = true,
  activeRouteId,
  routeFitNonce = 0,
  profileCursorStore,
  onFeatureTap,
  onLongPress,
  onWaypointMove,
  onWaypointMoveCandidates,
  onWaypointRemove,
  onRouteEndTap,
  onWaypointPress,
  onLegPress,
  onPlanEmptyTap,
  onLegTap,
  onLegInsert,
  onLegInsertCandidates,
  trafficStore,
  liveTrailFC = null,
  userWaypointsFC,
  notamCirclesFC,
  notamPointsFC,
  notamObstaclesFC,
  notamPolygonsFC,
  notamMatchedAirspaceFC,
  dupActiveAirspaceFC,
  planningMode = false,
  editLocked = false,
  unlockedLeg = null,
  unlockedPoint = null,
  onRouteMiss,
  onRouteDragStart,
  extendingEnd = false,
  selectedPoint = null,
  onPlanTap,
  onPlanCandidates,
  showLegLabels = false,
  legLabelHiddenLeg = null,
  legIasKts,
  rulerMode = false,
  rulerPoints,
  onRulerTap,
  onMapReady,
  mapCountries,
  airspaceCountries,
  mountedCountries,
  storedMapOnly = false,
  onViewportChange,
  bleedTop = 0,
  bleedBottom = 0,
  followAvoid = null,
  overlayRight = 0,
  flyToTarget,
}: AviationMapProps) {
  const cameraRef   = useRef<CameraRef>(null)
  // A chart was just put on the map (Charts section, "Map"): frame it.
  const chartFitToken = useChartFitToken()
  useEffect(() => {
    const g = getChartUiState().overlay?.chart.georef
    if (!chartFitToken || !g) return
    const { sw, ne } = cornersBounds(overlayGeometry(g).corners)
    cameraRef.current?.fitBounds([sw[0], sw[1], ne[0], ne[1]], { padding: { top: 80, bottom: 140, left: 40, right: 40 }, duration: 800 })
  }, [chartFitToken])
  const notamPointsSourceRef = useRef<GeoJSONSourceRef>(null)
  // Resolved once per mount (cheap sync fs `.exists` checks) — uses cached local
  // files when the pilot has downloaded offline data via Settings, else remote.
  const chosenEnd = useCircuitFocus()
  const runwayWindExpr = useMemo(
    () => buildRunwayWindHighlight(runwayWindHighlight?.icao ?? '', runwayWindHighlight?.ends ?? [], chosenEnd),
    [runwayWindHighlight, chosenEnd],
  )

  // BUG FIX (same class as web MapView.tsx's identical fix, found live in
  // the same investigation): getResolvedTileUrls()/get*PmtilesUrl() each
  // call versionedTileUrl() internally, but were memoized with an EMPTY
  // dependency array below -- computed once on first render and never
  // recomputed, permanently baking in whatever cachedManifest was (usually
  // still null/not-yet-resolved, since index.js's loadTileManifest() is a
  // real network round trip and this component can mount before it settles)
  // for the entire session. manifestReady (set once waitForTileManifest()
  // resolves, bounded by its own ~3s timeout so a slow/offline launch still
  // degrades gracefully) is added to every affected useMemo's deps below so
  // each recomputes exactly once more, correctly versioned, the moment the
  // manifest is actually available -- cheap synchronous work either way
  // (getResolvedTileUrls doc-commented above as "cheap sync fs .exists
  // checks"), safe to rerun.
  const [manifestReady, setManifestReady] = useState(false)
  useEffect(() => {
    waitForTileManifest(TILE_BASE).then(() => setManifestReady(true))
  }, [])

  // Ticks when the active countries, the manifest or the stored files change. The PMTiles URLs below stay as mounted: a
  // mounted source keeps its URL.
  const dataTick = useTileDataTick()
  // The basemap style is built once (getProtomapsStyle singleton; changing it later reloads the whole style), so the map
  // itself mounts only when the style's archives are local or the manifest has been waited for.
  const [basemapLocal] = useState(() => ['basemap', 'basemapOverview'].every((key) => {
    const asset = OFFLINE_ASSETS.find(a => a.key === key)
    return !!asset && resolveUri(asset).startsWith('file://')
  }))
  const mapMountable = manifestReady || basemapLocal

  // The aviation GeoJSON of every ACTIVE country (view + route + position + home), merged, from the cache the alerts and
  // the profile read too (useTileData: stored copies first when current, retried on failure, kept while the next set
  // loads). Before, the map drew the home country's files only: across a border there was no airspace on the map.
  // Map sources get FILES (useMapData: MapLibre reads them, nothing held in JS or in props); objects only where the code
  // needs the features: aerodromes (ATC ring, details), waypoints (declutter displaces them), obstacles/landmarks of the
  // safety set as tables (declutter; the same ones the alerts use).
  // Airspace, obstacles, landmarks, taxiways: drawn from each country's display tiles when it has them (DisplayTileLayers,
  // the stored copy when on the device -- saved with the dataset, refreshed with it on the ground, so as current as the
  // stored GeoJSON the alerts read). As GeoJSON sources the safety countries' points alone cost ~300 MB natively on a
  // device, four countries' airspace ~80-110 MB; tiles load only the view. The GeoJSON sources carry only the countries
  // WITHOUT tiles (not published yet).
  // One entry per map country; the downloaded copy of a file when cached (offline), else its versioned remote URL.
  const mapCountriesKey = (mapCountries && mapCountries.length > 0 ? mapCountries : [homeCountry()]).join(',')
  const mapCountryList = useMemo(() => mapCountriesKey.split(','), [mapCountriesKey])
  // Every mounted country (the safety countries too: their GeoJSON is for the alerts, not drawn when tiles exist).
  const safetyCountries = useSafetyCountries()
  const pointTileCountries = useMemo(
    () => [...new Set([...(mountedCountries ?? mapCountryList), ...safetyCountries])].sort(),
    [mountedCountries, mapCountryList, safetyCountries],
  )
  const pointTileKey = pointTileCountries.join(',')
  // The airspace tiles of more countries than the rest: everything on a zoomed out map (MapScreen, airspaceCountriesInView).
  const airspaceTileKey = [...new Set([...pointTileCountries, ...(airspaceCountries ?? [])])].filter(cc => mapCountryList.includes(cc)).sort().join(',')
  const airspaceTileCountries = useMemo(() => (airspaceTileKey ? airspaceTileKey.split(',') : []), [airspaceTileKey])
  const tiledCountries = useMemo(() => {
    // only the countries whose tiles are really drawn (DisplayTileLayers: mounted + safety, and in the map's list): one cut
    // by the mount limit gets its GeoJSON instead of neither
    const served = getServedCountries().filter(cc => pointTileCountries.includes(cc) && mapCountryList.includes(cc))
    return Object.fromEntries(DISPLAY_TILE_KINDS.map(k => [k, (k === 'airspace' ? airspaceTileCountries : served).filter(cc => hasDisplayTiles(cc, k))])) as Record<CountryDisplayTiles, string[]>
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manifestReady, dataTick, pointTileKey, airspaceTileCountries, mapCountryList])
  const airspaceData         = useMapData('airspace', 'active', tiledCountries.airspace)
  const aerodromesData       = useTileData('aerodromes')
  const aerodromesSource     = useMapData('aerodromes')
  const navaidsData          = useMapData('navaids')
  const waypointsData        = useTileData('waypoints')
  const runwaysData          = useMapData('runways')
  const runwayThresholdsData = useMapData('runwayThresholds')
  // The heavy point datasets as GeoJSON only for the safety set (route + position + home), not the view: a view touching
  // a large country loaded its whole files (Germany 24 MB) and froze the JS thread on a device. Drawn only for countries
  // without display tiles; the tables (obstaclePoints, landmarkPoints) are for the declutter.
  const aeroWaysData           = useMapData('aeroways', 'safety', tiledCountries.aeroways)
  const obstaclesData        = useMapData('obstacles', 'safety', tiledCountries.obstacles)
  const landmarksData        = useMapData('landmarks', 'safety', tiledCountries.landmarks)
  const obstaclePoints          = useSafetyPoints('obstacles')
  const landmarkPoints          = useSafetyPoints('landmarks')
  const detailsData          = useAerodromeDetailsData(aerodromesData)

  // ── Towered-airport ATC status ring (aerodromes-atc-ring layer) ─────────
  // Cached once from tileUrls.aerodromes, independent of GeoJSONSource's own
  // internal loaded-feature set (which is viewport/rendering-dependent) --
  // same fetch-once-separately pattern as web's MapView.tsx equivalent.
  // Recomputed on a 60s interval, AIP-schedule-derived only (see
  // @open-vfr/shared/atcStatus) -- deliberately never NOTAM-driven, matching
  // AerodromePopup's badge. State (not a ref) since this drives a declarative
  // <Layer paint> prop here, unlike web's imperative setPaintProperty.
  const toweredAerodromesRef = useRef<{ icao: string; lat: number; lng: number; hours: AtcHoursEntry[]; hoursRemarks?: unknown }[]>([])
  // ICAO lists per status; the ring layers filter on these (static colour per
  // layer) instead of one data-driven colour expression. Anything in neither
  // list renders with the 'unknown' colour.
  const [atcOpenIcaos, setAtcOpenIcaos]     = useState<string[]>([])
  const [atcClosedIcaos, setAtcClosedIcaos] = useState<string[]>([])
  // NOTAM keyword hint badge (⚠/⏰) -- mirrors web MapView's equivalent.
  // Text-only signal (see @open-vfr/shared/atcStatus), never affects
  // atcRingMatchExpr's color. Cleared (empty filter) whenever the bulk fetch
  // fails/is unauthenticated -- badge layer just shows nothing, same as
  // being logged out on web.
  const [notamHintFilter, setNotamHintFilter] = useState<unknown[]>(['in', ['get', 'icao'], ['literal', []]])
  const [notamHintTextExpr, setNotamHintTextExpr] = useState<unknown>('')
  const notamHintSigRef = useRef('')

  useEffect(() => {
    // From the merged aerodromes the map draws (every active country), not a second fetch of one country's file.
    const fc = aerodromesData as FeatureCollection
    toweredAerodromesRef.current = fc.features
      .filter((f) => f.geometry.type === 'Point' && (f.properties as Record<string, unknown>)?.towered === true)
      .map((f) => ({
        icao:  (f.properties as Record<string, unknown>).icao as string,
        lat:   (f.geometry as GeoJSON.Point).coordinates[1],
        lng:   (f.geometry as GeoJSON.Point).coordinates[0],
        hours: ((f.properties as Record<string, unknown>).hours_of_operation as AtcHoursEntry[] | undefined) ?? [],
        hoursRemarks: (f.properties as Record<string, unknown>).hours_remarks,
      }))
    recomputeAtcRing()

    function recomputeAtcRing() {
      const entries = toweredAerodromesRef.current
      if (entries.length === 0) return
      const now = new Date()
      const open: string[] = []
      const closed: string[] = []
      for (const e of entries) {
        const sun = sunriseSunset(e.lat, e.lng, now)
        const { status } = computeAtcStatus(e.hours, sun, now, { remarks: e.hoursRemarks, icao: e.icao })
        if (status === 'open') open.push(e.icao)
        else if (status === 'closed') closed.push(e.icao)
      }
      // Same lists as before: no state change, no re-render of this big component (and no layer filter re-sent).
      setAtcOpenIcaos((prev) => (sameStrings(prev, open) ? prev : open))
      setAtcClosedIcaos((prev) => (sameStrings(prev, closed) ? prev : closed))
    }

    // Local schedule maths, cheap, but only worth doing while the app is on screen.
    const interval = setInterval(() => { if (AppState.currentState === 'active') recomputeAtcRing() }, 60_000)
    return () => { clearInterval(interval) }
  }, [aerodromesData])

  // Same NOTAM-keyword hint fetch as web's MapView -- one bulk request for
  // every towered airport's active NOTAM texts (GET /api/notam/aerodrome-
  // texts), then applies isNotamAtcRelated/isNotamHoursChangeRelated
  // client-side. Runs on the same 60s cadence as the ring recompute above
  // but as its own effect (independent failure domain -- a NOTAM fetch
  // hiccup shouldn't touch the AIP-schedule ring at all).
  useEffect(() => {
    let cancelled = false

    async function applyNotamHints() {
      const towered = toweredAerodromesRef.current
      if (towered.length === 0) return
      const toweredIcaos = new Set(towered.map((e) => e.icao))
      let texts: Record<string, string[]>
      try {
        const headers = await authHeaders()
        texts = await fetchAerodromeNotamTexts(API_BASE, undefined, headers, regionsForIcaos(toweredIcaos))
      } catch {
        return  // transient/unauthenticated -- leave previous hint state in place
      }
      if (cancelled) return
      const icaos: string[] = []
      const glyphArgs: string[] = []
      for (const [icao, icaoTexts] of Object.entries(texts)) {
        if (!toweredIcaos.has(icao)) continue
        const atcHit   = icaoTexts.some((t) => isNotamAtcRelated(t))
        const hoursHit = icaoTexts.some((t) => isNotamHoursChangeRelated(t))
        if (!atcHit && !hoursHit) continue
        icaos.push(icao)
        glyphArgs.push(icao, atcHit && hoursHit ? '⚠⏰' : atcHit ? '⚠' : '⏰')
      }
      // Unchanged answer (the usual one): leave the state alone, or this whole component re-renders and the
      // layer filters are sent to the native map again for nothing.
      const sig = JSON.stringify([icaos, glyphArgs])
      if (sig === notamHintSigRef.current) return
      notamHintSigRef.current = sig
      setNotamHintFilter(['in', ['get', 'icao'], ['literal', icaos]])
      setNotamHintTextExpr(icaos.length > 0 ? ['match', ['get', 'icao'], ...glyphArgs, ''] : '')
    }

    // Towered-aerodrome cache (from the effect above) may not be populated
    // yet on the very first tick -- harmless, just means the very first
    // hint application is a no-op until the next 60s tick after it loads.
    void applyNotamHints()
    // Every few minutes (the server refreshes these every ~3), not while the app is in the background, and at
    // once on return to the foreground.
    const interval = setInterval(() => { if (AppState.currentState === 'active') void applyNotamHints() }, NOTAM_HINT_POLL_MS)
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') void applyNotamHints() })
    return () => { cancelled = true; clearInterval(interval); sub.remove() }
  }, [aerodromesData])
  // The archive URLs of the mounted countries only, computed when the set, the manifest or the stored files change
  // (dataTick) -- not per render: AviationMap renders about once a second in flight, and each URL is a few file stats.
  // A download or delete gives the sources their new URL (local file <-> remote): found on device, after downloading DK,
  // osm-landuse@dk kept fetching the remote file (offline: blank landuse) until an app restart.
  // ids of the mounted tile sources' obstacle/landmark symbol layers (snap and tap queries; set by the effect below)
  const tileSymbolLayers = useRef<string[]>([])
  const countryArchives = useMemo<CountryArchiveUrls[]>(() => pointTileCountries.filter(cc => mapCountryList.includes(cc)).map(cc => {
    const isLocal = (k: CountryArchive) => isStored(countryArchiveFile(cc, k))
    return {
      cc,
      // the stored copy when on the device (offline: the safety countries'), else the remote archive when published
      pointTiles: Object.fromEntries(DISPLAY_TILE_KINDS
        .filter(k => hasDisplayTiles(cc, k))
        .map(k => [k, `pmtiles://${resolveFileUri(countryDisplayTilesFile(cc, k))}`])),
      landuse:   countryArchivePmtilesUrl(cc, 'landuse', resolveFileUri),
      hillshade: countryArchivePmtilesUrl(cc, 'terrain', resolveFileUri),
      contours:  countryArchivePmtilesUrl(cc, 'contours', resolveFileUri),
      // a downloaded copy cut to an offline detail level has no deeper tiles: overzoom from its max zoom
      landuseMaxzoom:  localMaxzoom(countryArchiveFile(cc, 'landuse')) ?? 12,
      contoursMaxzoom: localMaxzoom(countryArchiveFile(cc, 'contours')) ?? archiveMaxzoom(countryArchiveFile(cc, 'contours'), 12),
      basemap:         countryArchivePmtilesUrl(cc, 'basemap', resolveFileUri),
      basemapMaxzoom:  localMaxzoom(countryArchiveFile(cc, 'basemap')) ?? 12,
      basemapRemote:   countryArchivePmtilesUrl(cc, 'basemap'),
      // As in the style: online, a stored Low/Medium copy gets the remote archive above its level (not with storedMapOnly).
      basemapAboveFrom: (() => {
        const mz = localMaxzoom(countryArchiveFile(cc, 'basemap'))
        const online = manifestFetchedThisSession()
        return !storedMapOnly && online && mz != null && mz < 12 && isLocal('basemap') ? mz + 1 : null
      })(),
      show: {
        basemap: !storedMapOnly || isLocal('basemap'), landuse: !storedMapOnly || isLocal('landuse'),
        hillshade: !storedMapOnly || isStored(countryTerrainFile(cc)), contours: !storedMapOnly || isLocal('contours'),
      },
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [pointTileKey, mapCountryList, manifestReady, dataTick, storedMapOnly])
  // An airspace several countries publish is in each of their archives (each holds all of its country's own: SE's has
  // Bornholm's), flagged also_<cc>. Drawn from ONE of the archives shown: stored before remote (a remote one counts only
  // online), then alphabetical; the others hide it by the flags.
  const airspaceArchives = useMemo(() => airspaceTileCountries.filter(cc => hasDisplayTiles(cc, 'airspace'))
    .map(cc => ({ cc, pointTiles: { airspace: `pmtiles://${resolveFileUri(countryDisplayTilesFile(cc, 'airspace'))}` } })),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [airspaceTileCountries, manifestReady, dataTick])
  const airspaceDedupe = useMemo(() => {
    const online = manifestFetchedThisSession()
    const shown = airspaceArchives
      .map(a => ({ cc: a.cc, local: a.pointTiles.airspace!.startsWith('pmtiles://file://') }))
      .filter(s => s.local || online)
    return airspaceDedupeFilters(shown)
  }, [airspaceArchives])
  useEffect(() => {
    tileSymbolLayers.current = countryArchives
      .filter(a => pointTileCountries.includes(a.cc))
      .flatMap(a => [
        ...(a.pointTiles.obstacles ? [`obstacles-circle@${a.cc}`] : []),
        ...(a.pointTiles.landmarks ? [`landmarks-circle@${a.cc}`] : []),
      ])
    return () => { tileSymbolLayers.current = [] }
  }, [countryArchives, pointTileCountries])
  // In steps: the layers are only drawn again when the step changes.
  const hazardRef = useRef<HazardLevel | null>(null)
  hazardRef.current = CRASH_CHECK ? CRASH_CHECK_HAZARD : flyingActive ? hazardLevel(hazardRef.current, gpsPosition, terrainFt) : null
  const onViewportChangeRef = useRef(onViewportChange)
  onViewportChangeRef.current = onViewportChange

  // Lazy-mount, sticky-on: each of these PMTiles sources is genuinely heavy
  // (landuse 87MB, hillshade 681MB, contours 234MB -- all fetched header-first
  // by MapLibre Native the instant the <VectorSource>/<RasterDEMSource> JSX
  // mounts, regardless of layout.visibility, which only hides the *layer* at
  // paint time, not the source's own loading). Mounting all three
  // unconditionally from app launch (previous behaviour: "always-mounted,
  // toggled via layout.visibility, never unmounted") meant every session paid
  // the full memory cost of every heavy layer whether or not the pilot ever
  // turned it on -- confirmed via `adb logcat` as a genuine OutOfMemoryError
  // in the OkHttp networking thread even with android:largeHeap="true"
  // raising the ceiling to 512MB (see plugins/withAndroidLargeHeap.js),
  // manifesting downstream as "pmtiles magic number exception" (a truncated
  // mid-read response under memory pressure, not a corrupt file -- both
  // the tile host's range-request responses verified byte-correct).
  //
  // Fix: only mount a heavy source once its layer is actually turned on
  // (sticky -- stays mounted once true, MapLibre Native throws "id cannot be
  // changed" if a source is unmounted then re-added, so this can only ever
  // turn on, never off, for the rest of the session). hillshade/terrain-color/
  // contours default OFF, so most sessions never pay their memory cost at
  // all. landuse defaults on (showLanduse=true) -- see the follow-up bug fix
  // below for why its mount is ALSO gated on styleLoaded, not just showLanduse.
  // BUG FIX (found live on device, real OutOfMemoryError confirmed via
  // adb logcat): landuse used to mount immediately on first render because
  // showLanduse defaults true -- right at the exact moment basemap.pmtiles
  // (670MB archive, though only its header + accessed tile ranges are ever
  // actually read into memory) is ALSO doing its first PMTiles header fetch,
  // plus auth/session-restore + initial route/aircraft/waypoint sync +
  // weather/NOTAM/wind fetches all firing at once on a fresh sign-in or cold
  // app restart. That concurrent memory burst hit Android's 512MB largeHeap
  // ceiling (confirmed via adb logcat: "OutOfMemoryError ... target footprint
  // 536870912" inside an OkHttp TaskRunner thread), which then killed the
  // in-flight basemap.pmtiles header fetch mid-stream ("Error fetching
  // PMTiles header: stream was reset: INTERNAL_ERROR") -- surfacing as a
  // completely blank basemap, reproducible specifically on first sign-in and
  // on a fresh app restart (both = the very first Map mount in the process),
  // never on a warm remount later once the startup burst had already settled.
  //
  // Fix, two parts:
  //  1. Don't mount landuse until the basemap style has actually finished
  //     its own initial load (onDidFinishLoadingStyle below) -- staggers the
  //     two heavy PMTiles header fetches instead of racing them at the exact
  //     same moment. hillshade/contours already default off so aren't part
  //     of this startup race in the common case.
  //  2. Auto-retry: onDidFailLoadingMap force-remounts the whole <Map> (key
  //     bump) up to MAP_MAX_AUTO_RETRIES times -- this class of failure is a
  //     transient memory-pressure race, not a permanent config error, and by
  //     the time of a retry the startup burst has typically already settled
  //     (matches what was observed manually: any later remount/relaunch
  //     always succeeded). Camera position is preserved across the remount
  //     via camStateRef (below) instead of resetting to DEFAULT_CENTER.
  const [styleLoaded, setStyleLoaded] = useState(false)
  // Crash-loop breaker: from here this start counts as unhealthy until the style has loaded and the app has stayed up (utils/bootGuard.ts).
  useEffect(() => { reportMapMounting() }, [])
  const [mapRetryKey, setMapRetryKey] = useState(0)
  // Custom attribution dialog — MapLibre Native Android's own attribution
  // dialog (attribution={true}/showAttribution()) silently collapses
  // multiple sources' credits into a single link (confirmed live on device:
  // Protomaps' and Copernicus DEM's attribution strings, both correctly
  // declared on their sources below/in config.ts's createProtomapsStyle,
  // never appeared — only one merged OpenStreetMap entry did, with no way
  // to scroll to the rest). Rather than fight/trust that native dialog,
  // attribution={false} below disables it entirely and this custom button
  // + Modal renders the same curated list README.md's "Data & attribution"
  // section already documents, so it's just kept in sync with that section
  // rather than depending on the SDK to aggregate per-source strings correctly.
  const [showAttribution, setShowAttribution] = useState(false)
  const mapRetryCountRef = useRef(0)
  const MAP_MAX_AUTO_RETRIES = 3
  const handleMapLoadFailure = useCallback(() => {
    if (mapRetryCountRef.current >= MAP_MAX_AUTO_RETRIES) return
    mapRetryCountRef.current += 1
    setStyleLoaded(false)
    setMapRetryKey(k => k + 1)
  }, [])

  // NOTE: all three gates below wait on readyStage (derived from
  // styleLoaded), not just landuse. showHillshade/showTerrainColor/
  // showContours are persisted to AsyncStorage (see
  // docs/pre-release-checklist.md "Native: map-layer visibility toggles ...
  // persisted") -- so a pilot who has ever turned hillshade or contours on
  // will have them come back true immediately on the NEXT cold restart too,
  // hitting the exact same startup-burst OOM race that hit landuse (worse,
  // even: hillshade alone is ~231MB, contours ~117MB, both bigger than
  // landuse's 87MB). Gating on styleLoaded alone isn't enough by itself
  // either though: if a pilot has landuse+hillshade+contours all enabled,
  // one shared boolean would just move the OOM race from "vs. basemap" to
  // "three heavy PMTiles header fetches firing in the same tick vs. each
  // other" (87+231+117MB = ~435MB concurrently, still enough to threaten the
  // 512MB ceiling). Steps (readyStage 1/2/3) spread their header fetches
  // out in time regardless of which subset is actually enabled -- landuse
  // readiness doesn't gate hillshade's timer or vice versa, so a layer
  // that's off doesn't block/delay a later-staged layer that IS on.
  //
  // Retest on a real device (2026-09-16, Samsung SM_S918B, fresh OTP
  // sign-in, full adb logcat) with the ORIGINAL 300ms/600ms steps still
  // reproduced the OOM crash: heap climbed 175MB -> 511MB in ~9s and the
  // process died in a binder thread (`Throwing OutOfMemoryError ... target
  // footprint 536870912`). 300ms/600ms is negligible next to how long a
  // 100-200MB+ PMTiles archive actually takes to fetch over a real network
  // -- by the time landuse's download is still in flight, hillshade's timer
  // has already fired too, so their transfers overlap anyway and peak
  // memory is barely changed from firing all three at once. (One genuine
  // improvement was observed: only 11 canceled Mbgl-HttpRequest entries at
  // crash time vs. the original investigation's "many" -- so the stagger
  // does reduce request *concurrency* somewhat, just not enough to avoid
  // the memory peak.)
  //
  // STRUCTURAL FIX (superseding the fixed-timer version above): stage
  // transitions now wait for the map to actually report a settled frame
  // (`onDidFinishRenderingMapFully`, wired on <Map> below) instead of a
  // guessed delay -- the same "wait for idle before doing the next expensive
  // thing" pattern as MapLibre GL JS's `map.once('idle', cb)`, adapted to
  // the events this RN wrapper actually exposes (no per-source "tiles
  // loaded" event is exposed here, so a settled full-map frame is the
  // closest available proxy: a vector/DEM source can't finish rendering its
  // visible tiles without its header + those tile ranges having already
  // arrived, so this frame event reliably lags the PMTiles fetch it's
  // gating on). STAGE_MIN_MS is a floor so a frame that was already mid-
  // render from the *previous* stage can't count as this stage's signal;
  // STAGE_FALLBACK_MS is a ceiling so a stall (source disabled, no frames
  // due to backgrounding, event never firing on some MapLibre Native
  // version) still can't block forever -- same backstop role the old fixed
  // timer played, just no longer the primary mechanism. This bounds
  // concurrency by an actual readiness signal on any network speed instead
  // of a constant that was already shown not to hold on a slow network.
  const STAGE_MIN_MS = 500
  const STAGE_FALLBACK_MS = 8000
  const [readyStage, setReadyStage] = useState(0)
  const renderTickRef = useRef(0)
  const handleDidFinishRenderingMapFully = useCallback(() => {
    renderTickRef.current += 1
  }, [])
  useEffect(() => {
    if (!styleLoaded) return
    onMapReady?.()
    setReadyStage(1)
  // onMapReady intentionally excluded -- fire exactly once per real
  // styleLoaded transition (incl. auto-retry remounts), not on every render
  // where the caller happens to pass a fresh callback reference.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [styleLoaded])
  useEffect(() => {
    if (readyStage === 0 || readyStage >= 3) return
    const tickAtStart = renderTickRef.current
    const startedAt = Date.now()
    let cancelled = false
    const poll = setInterval(() => {
      if (cancelled) return
      const elapsed = Date.now() - startedAt
      const settled = elapsed >= STAGE_MIN_MS && renderTickRef.current > tickAtStart
      if (settled || elapsed >= STAGE_FALLBACK_MS) {
        cancelled = true
        clearInterval(poll)
        setReadyStage(s => (s < 3 ? s + 1 : s))
      }
    }, 200)
    return () => { cancelled = true; clearInterval(poll) }
  }, [readyStage])
  const [landuseMounted,   setLanduseMounted]   = useState(false)
  // Base ids of the basemap chart layers switched off (power lines, cableways), one stable Set per combination.
  const hiddenBaseLayers = React.useMemo(() => new Set<string>([
    ...(showPower ? [] : BASEMAP_TOGGLE_LAYERS.power),
    ...(showAerialways ? [] : BASEMAP_TOGGLE_LAYERS.aerialways),
  ]), [showPower, showAerialways])
  const [hillshadeMounted, setHillshadeMounted] = useState(false)
  const [contoursMounted,  setContoursMounted]  = useState(false)
  // A basemap switch (vector <-> satellite) replaces the whole style, and the map is remounted for it (`key` below): a style swapped
  // in on a live map left some devices with no basemap at all, even after switching back. The new map starts like a first mount:
  // style not loaded, staged layers (landuse, hillshade, contours) not mounted until it has loaded. Reset in the same render as the
  // change (not in an effect), so no render mounts those layers against a style that is still loading.
  const [seenBasemap, setSeenBasemap] = useState(basemapMode)
  if (seenBasemap !== basemapMode) {
    setSeenBasemap(basemapMode)
    setStyleLoaded(false)
    setReadyStage(0)
    setLanduseMounted(false); setHillshadeMounted(false); setContoursMounted(false)
  }
  // These archives are always remote: never mount one before its URL is versioned (the map can be up earlier on a
  // downloaded basemap), since a mounted source keeps its URL.
  useEffect(() => { if (showLanduse && readyStage >= 1 && manifestReady) setLanduseMounted(true) }, [showLanduse, readyStage, manifestReady])
  useEffect(() => { if ((showHillshade || showTerrainColor) && readyStage >= 2 && manifestReady) setHillshadeMounted(true) }, [showHillshade, showTerrainColor, readyStage, manifestReady])
  useEffect(() => { if (showContours && readyStage >= 3 && manifestReady) setContoursMounted(true) }, [showContours, readyStage, manifestReady])

  const mapRef      = useRef<MapRef>(null)

  // Track camera state — read by nav-needle/other features elsewhere below.
  const camStateRef = useRef({ lat: 62, lng: 17, zoom: 5, heading: 0 })
  const infoBarRef = useRef<MapInfoBarHandle>(null)

  // Coarse camera snapshot for useWindGrid below -- only needs to be "close
  // enough", not frame-perfect (the hook itself debounces/dedupes further
  // via its own rounded-key check). That downstream dedupe doesn't help
  // here though: onRegionDidChange/onRegionIsChanging can fire a whole
  // burst of callbacks synchronously within a single JS tick (e.g. the
  // sim's camera easeTo re-issued every 200ms tick, each one restarting/
  // fighting the previous still-animating easeTo) -- calling setCamForWind
  // unconditionally on every one of those queued up enough synchronous
  // re-renders in one go to trip React's "Maximum update depth exceeded"
  // safety limit, even though every individual setState was harmless and
  // the useWindGrid effect itself no-ops on the repeat. Round + compare
  // against the last committed value first so a burst of near-identical
  // frames collapses to at most one actual setState.
  const [camForWind, setCamForWind] = useState<{ lat: number; lng: number; zoom: number } | null>(null)
  const lastCamForWindKeyRef = useRef<string>('')
  // Time floor on top of the spatial-key dedupe above: a fast native drag
  // (or followGps's easeTo fighting one -- see onUserPan doc comment) can
  // deliver onRegionIsChanging at up to display refresh rate, and each
  // frame's center/zoom rounds to a *different* 2-decimal key. That's still
  // one real setState per distinct key, but enough of them land in the same
  // JS macrotask (queued while a previous re-render/effect pass was still
  // flushing) to trip React's synchronous update-depth guard. Capping to
  // one commit per 100ms is coarser than the wind grid needs anyway (it
  // already debounces its own fetch by 800ms).
  const lastCamForWindAtRef = useRef(0)
  // Set just before onUserPan disables followGps, consumed by the
  // "restore north-up" effect further below so it can skip its own
  // bearing-reset easeTo when followGps drops out mid-gesture.
  const disabledByPanRef = useRef(false)

  // Only the wind grid reads camForWind, so only track it while wind arrows
  // are shown: each setCamForWind re-renders all of AviationMap, and during
  // a pan that happened up to 10x a second with the layer off too.
  const showWindRef = useRef(showWind); showWindRef.current = showWind
  // True while a manual zoom has paused auto-zoom (see the follow effect).
  const autoZoomPausedRef = useRef(false)
  const lastResizeAtRef = useRef(0)
  const mapSizeRef = useRef<{ w: number; h: number } | null>(null)
  /** Camera events this soon after a layout resize are the resize's, not the pilot's. */
  const RESIZE_USER_FLAG_GRACE_MS = 800
  const [groundZoomOn, setGroundZoomOn] = useState(true)
  const handleRegionChange = useCallback((e: NativeSyntheticEvent<ViewStateChangeEvent>) => {
    const { center, zoom, bearing, bounds } = e.nativeEvent
    if (zoom != null) setGroundZoomOn(on => { const w = groundSourcesWanted(zoom, on); return w === on ? on : w })
    // Ignore "user" flags right after a layout resize (see onLayout).
    const userInteraction = e.nativeEvent.userInteraction && Date.now() - lastResizeAtRef.current > RESIZE_USER_FLAG_GRACE_MS
    if (bounds && zoom != null) onViewportChangeRef.current?.(bounds as unknown as readonly [number, number, number, number], zoom)
    if (center) {
      // A pilot zoom (pinch / double-tap) pauses auto-zoom; a pan alone does not.
      if (userInteraction && zoom != null && Math.abs(zoom - camStateRef.current.zoom) > 0.03 && !autoZoomPausedRef.current) {
        autoZoomPausedRef.current = true
        onAutoZoomPausedChange?.(true)
      }
      camStateRef.current = { lat: center[1], lng: center[0], zoom: zoom ?? 5, heading: bearing ?? 0 }
      setCameraView({ lon: center[0], lat: center[1], zoom: zoom ?? 5, bearing: bearing ?? 0, pitch: (e.nativeEvent as { pitch?: number }).pitch ?? 0 })
      bearingStore?.set(bearing ?? 0)
      infoBarRef.current?.setCamera(center[1], zoom ?? 5)
      // Pilot took manual control of the map -- stop fighting the gesture
      // with followGps's own recenter effect (which re-issues an easeTo
      // back to the GPS position on every position tick otherwise).
      if (userInteraction) { disabledByPanRef.current = true; onUserPan?.() }
      const z = zoom ?? 5
      const key = `${center[1].toFixed(2)},${center[0].toFixed(2)},${z.toFixed(1)}`
      const now = Date.now()
      if (showWindRef.current && key !== lastCamForWindKeyRef.current && now - lastCamForWindAtRef.current >= 100) {
        lastCamForWindKeyRef.current = key
        lastCamForWindAtRef.current = now
        setCamForWind({ lat: center[1], lng: center[0], zoom: z })
      }
    }
  }, [onUserPan, onAutoZoomPausedChange])
  // While the camera animates, the map reports every rendered frame (display
  // refresh rate, 60-90 Hz). Each report crossed into JS to update the scale pill
  // and compass, which kept the JS thread busy for no visible gain: handle at most
  // ~8 per second. The final position still arrives through onRegionDidChange.
  const lastRegionChangingAtRef = useRef(0)
  const handleRegionChanging = useCallback((e: NativeSyntheticEvent<ViewStateChangeEvent>) => {
    const now = Date.now()
    if (now - lastRegionChangingAtRef.current < REGION_CHANGING_MIN_MS) return
    lastRegionChangingAtRef.current = now
    handleRegionChange(e)
  }, [handleRegionChange])

  // Seed camForWind from the last-known camera state as soon as Wind
  // Arrows is enabled, instead of waiting for the first real pan/zoom to
  // fire onRegionDidChange/onRegionIsChanging -- MapLibre RN does NOT fire
  // either event on initial mount, so without this, enabling the layer on
  // a completely untouched fresh map left useWindGrid's `cam` argument
  // null indefinitely and no barbs ever rendered until the user happened
  // to touch the map. camStateRef.current already holds a usable center/
  // zoom at this point (either the real last-known position from a prior
  // region-change, or the initialViewState default from Camera's own
  // props) -- good enough for the wind grid's coarse 4x4 sample, which
  // will self-correct via a real region-change on the next actual pan
  // anyway. Web's equivalent hook doesn't need this because it calls
  // `map.getBounds()` directly inside its own effect instead of depending
  // on a move-event-driven camera snapshot.
  // Also re-seeds on every switch-on: camForWind isn't tracked while the
  // layer is off (see handleRegionChange), so an old value would be stale.
  useEffect(() => {
    if (!showWind) return
    const { lat, lng, zoom } = camStateRef.current
    lastCamForWindKeyRef.current = ''
    setCamForWind({ lat, lng, zoom })
  }, [showWind])

  const windGridFC = useWindGrid(camForWind, showWind, windAltFt)

  // Drag state — driven by WaypointDragAnnotation's native ViewAnnotation
  // drag events (lngLat reported directly by the map SDK, no manual
  // projection/unprojection needed; see WaypointDragAnnotation comment above).
  const dragRef = useRef<{ wpIndex: number; lat: number; lng: number; start?: [number, number]; moved?: boolean } | null>(null)
  const [dragging, setDragging] = useState(false)
  // The route handle under the finger, grab to release: it stays mounted even if the edit lock closes meanwhile.
  // Released together with the handle remount below (resetDragHandles), not inside the drag-end callback.
  const [heldHandle, setHeldHandle] = useState<RouteHandle>(null)
  const heldHandleRef = useRef<RouteHandle>(null)
  const holdHandle = useCallback((h: RouteHandle) => { heldHandleRef.current = h; setHeldHandle(h) }, [])
  // Live preview position while dragging — rendered locally only. Committing
  // every pointer-move frame to onWaypointMove (which persists to AsyncStorage
  // and re-renders the full route) made drags laggy and feel disconnected
  // from the finger. Now onWaypointMove/persistence only fires once on release.
  // Live preview of a point move / leg insert. Kept in a store (drawn by
  // RouteDragPreviewLayer), not React state here, so a drag move does not
  // re-render this whole component; `activeDrag` (which point / leg is being
  // changed) only changes when a drag starts or its preview is cleared.
  const dragPreviewStore = useMemo(() => createValueStore<DragPreviewState>({ wp: null, leg: null }), [])
  const [activeDrag, setActiveDrag] = useState<{ kind: 'wp' | 'leg'; index: number } | null>(null)
  const dragPreviewRef = useRef<DragPreview>(null)
  const setDragPreview = useCallback((p: DragPreview) => {
    dragPreviewRef.current = p
    dragPreviewStore.set({ ...dragPreviewStore.get(), wp: p })
    setActiveDrag((a) => (p ? (a?.kind === 'wp' && a.index === p.wpIndex ? a : { kind: 'wp', index: p.wpIndex }) : (a?.kind === 'wp' ? null : a)))
  }, [dragPreviewStore])

  // Committing a drag move / release — used by each WaypointDragAnnotation's
  // own onDragStart/onDrag/onDragEnd callbacks below.
  // A press on route point `wpIndex` at screen `point` (map coordinates):
  // reports it with the map features under the point (aerodrome, navaid...),
  // for the caller's bubble. Used by a map tap and a short press on a handle.
  const onWaypointPressRef = useRef(onWaypointPress)
  onWaypointPressRef.current = onWaypointPress
  const pressRoutePoint = useCallback((wpIndex: number, point: [number, number]) => {
    const cb = onWaypointPressRef.current
    const wp = dragWaypointsRef.current[wpIndex]
    if (!cb || !wp) return
    const map = mapRef.current
    const box: [[number, number], [number, number]] = [[point[0] - SNAP_PX, point[1] - SNAP_PX], [point[0] + SNAP_PX, point[1] + SNAP_PX]]
    const under = map ? map.queryRenderedFeatures(box, { layers: snapLayers(tileSymbolLayers.current) }).catch(() => [] as Feature[]) : Promise.resolve([] as Feature[])
    void under.then(fs => cb(wpIndex, fs as Feature[], [wp.lng, wp.lat], [point[0], point[1]]))
  }, [])
  const onRouteDragStartRef = useRef(onRouteDragStart)
  onRouteDragStartRef.current = onRouteDragStart
  // Last touch activity of a point/leg drag, and the recovery for a drag whose
  // release never arrived (see abandonStaleDrag below).
  const dragActivityRef = useRef(0)
  const abandonStaleDragRef = useRef<() => void>(() => {})
  const startDrag = useCallback((wpIndex: number, lat: number, lng: number) => {
    abandonStaleDragRef.current()
    dragActivityRef.current = Date.now()
    onRouteDragStartRef.current?.()
    dragRef.current = { wpIndex, lat, lng }
    setDragging(true)
    holdHandle({ kind: 'wp', index: wpIndex })
  }, [holdHandle])
  // A route point handle grabbed (WaypointDragAnnotation onGrab). One stable function for every handle, so
  // the memoized handles do not re-render with the map on every position fix.
  const grabPoint = useCallback((wpIndex: number) => {
    const wp = dragWaypointsRef.current[wpIndex]
    if (wp) startDrag(wpIndex, wp.lat, wp.lng)
  }, [startDrag])
  // Set true by releaseDrag, consumed (and cleared) by the very next
  // handleMapPress call — see releaseDrag comment.
  const suppressNextPressRef = useRef(false)
  // The touch-up that ends a drag (or a still long-press) reaches the map as
  // a tap right away; only that one is swallowed. Cleared shortly after, so
  // a later real tap is never eaten (e.g. after a long-press opened a menu
  // and the menu was closed elsewhere, the next map tap did nothing).
  const suppressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const suppressNextPress = useCallback(() => {
    suppressNextPressRef.current = true
    if (suppressTimerRef.current) clearTimeout(suppressTimerRef.current)
    suppressTimerRef.current = setTimeout(() => { suppressNextPressRef.current = false }, 400)
  }, [])
  // Time the last waypoint/leg drag ended. The map's own long-press
  // recognizer can fire while the finger pauses mid-drag, or just after
  // release (after suppressNextPressRef was already consumed by the tap),
  // which opened the generic Save Waypoint menu at the finger position.
  const lastDragEndRef = useRef(0)
  // Screen point -> map position of the lifted drop point (finger point moved
  // up by DRAG_LIFT_PX). Falls back to the raw position if the conversion fails.
  const liftedLngLat = useCallback(async (
    point: [number, number], fallbackLat: number, fallbackLng: number,
  ): Promise<{ lat: number; lng: number }> => {
    try {
      const ll = await mapRef.current?.unproject([point[0], point[1] - DRAG_LIFT_PX])
      if (ll) return { lat: ll[1], lng: ll[0] }
    } catch { /* fall through */ }
    return { lat: fallbackLat, lng: fallbackLng }
  }, [])
  // Latest waypoints for the async drag callbacks below (they are created
  // once and must not go stale).
  const dragWaypointsRef = useRef(waypoints)
  dragWaypointsRef.current = waypoints
  // Snap targets around the lifted drop point (finger point moved up by
  // DRAG_LIFT_PX), deduped; empty when the query fails or there is no map.
  // With `neighboursOf`, the route points before/after that waypoint are
  // targets too: dropping a point onto its neighbour removes it (see
  // neighbourAtDrop), and the live hint says so.
  const snapCandidatesAt = useCallback(async (point: [number, number], neighboursOf?: number): Promise<SnapCandidate[]> => {
    const map = mapRef.current
    if (!map) return []
    const lifted: [number, number] = [point[0], point[1] - DRAG_LIFT_PX]
    try {
      const hits = await map.queryRenderedFeatures(
        [[lifted[0] - SNAP_PX, lifted[1] - SNAP_PX], [lifted[0] + SNAP_PX, lifted[1] + SNAP_PX]],
        { layers: neighboursOf == null ? snapLayers(tileSymbolLayers.current) : [...snapLayers(tileSymbolLayers.current), 'route-pts-circle'] },
      )
      const out = buildSnapCandidates(hits.filter((f) => f.properties?.featureType !== 'wp'))
      if (neighboursOf != null) {
        const wps = dragWaypointsRef.current
        for (const f of hits) {
          const i = f.properties?.wpIndex as number | undefined
          if (f.properties?.featureType !== 'wp' || i == null || Math.abs(i - neighboursOf) !== 1) continue
          const w = wps[i]
          if (!w) continue
          // Use the stored coordinates so the drop compares equal exactly.
          out.push({ kind: 'WP', waypoint: { lat: w.lat, lng: w.lng, name: w.name ?? `WP${i + 1}` }, displayName: `Remove ${w.name ?? `WP${i + 1}`}` })
        }
      }
      return out
    } catch { return [] }
  }, [])
  // Latest-wins guard: unproject is async, and a slow answer for an older
  // move must not overwrite a newer one.
  const dragSeqRef = useRef(0)
  // One snap query (unproject + queryRenderedFeatures) in flight at a time,
  // latest move wins (useLatestOnly).
  const queueMove = useLatestOnly<{ lat: number; lng: number; point: [number, number] }>()
  const moveDrag = useCallback((lat: number, lng: number, point: [number, number]) => {
    const d = dragRef.current
    if (!d || !pastSlop(d, point)) return
    dragActivityRef.current = Date.now()
    queueMove({ lat, lng, point }, () => dragRef.current === d, (m) => {
      const seq = ++dragSeqRef.current
      // Live snap: the preview (route line, drop ring, hint) follows the
      // feature the point would snap to, so the user sees the result before
      // lifting the finger.
      return Promise.all([liftedLngLat(m.point, m.lat, m.lng), snapCandidatesAt(m.point, d.wpIndex)]).then(([lifted, candidates]) => {
        if (seq !== dragSeqRef.current || dragRef.current !== d) return
        const snap = resolveLiveSnap(candidates, lifted)
        const nb = neighbourAtDrop(dragWaypointsRef.current, d.wpIndex, snap)
        if (nb >= 0) snap.snapHint = `Remove ${dragWaypointsRef.current[d.wpIndex]?.name ?? `WP${d.wpIndex + 1}`}`
        setDragPreview({ wpIndex: d.wpIndex, ...snap })
      })
    })
  }, [queueMove, liftedLngLat, snapCandidatesAt, setDragPreview])
  // Drag handles are native views that keep wherever the finger dropped them.
  // When a drop changes nothing (cancelled picker, dropped back on its own
  // leg end), their coordinate prop is unchanged so nothing moves them back;
  // remounting them after every release puts them on their true position.
  // Deferred a tick so a view is not unmounted inside its own drag-end callback.
  const [handleNonce, setHandleNonce] = useState(0)
  const resetDragHandles = useCallback(() => {
    const released = heldHandleRef.current
    setTimeout(() => {
      setHandleNonce((n) => n + 1)
      // A handle grabbed again within the delay stays held.
      if (heldHandleRef.current === released) holdHandle(null)
    }, 60)
  }, [holdHandle])
  const releaseDrag = useCallback((point: [number, number]) => {
    resetDragHandles()
    const d = dragRef.current
    const preview = dragPreviewRef.current
    dragRef.current = null
    setDragging(false)
    // Touch-up after a drag also reaches the Map's own tap recognizer (the
    // ViewAnnotation only owns the move stream, not the final click), which
    // would otherwise open the waypoint's tap popup right after a drag.
    // Suppress exactly the next handleMapPress call.
    suppressNextPress()
    lastDragEndRef.current = Date.now()
    if (!d || !preview || !d.moved) {
      dragPreviewRef.current = null
      setDragPreview(null)
      // Pressed without moving (the handle took the touch, so the map never
      // saw it): a tap or a long-press both show the point's bubble.
      if (d) pressRoutePoint(d.wpIndex, point)
      return
    }
    const wpIndex = d.wpIndex
    dragSeqRef.current++ // drop any in-flight move answers
    // The drop position is the lifted point, not where the finger lifted.
    const liftedPoint: [number, number] = [point[0], point[1] - DRAG_LIFT_PX]
    // dragPreview is intentionally NOT cleared yet — it keeps the route line
    // rendered at the drop point while the snap query below resolves
    // asynchronously. Clearing it here would flip the waypoint back to its
    // OLD position for a frame (route re-renders from the still-stale
    // `waypoints` prop) before onWaypointMove's result flips it forward again
    // — a visible flicker. Instead, dragPreview and the commit both clear/
    // apply together once the real answer is known.
    const commit = (wp: RouteWaypoint) => {
      // The preview stays until the changed route comes back as the
      // `waypoints` prop (clearPreviewOnRoute), so the line never shows the
      // old route for a frame in between.
      clearPreviewOnRoute()
      // Dropped onto the previous/next point: remove instead of leaving a
      // zero-length leg.
      if (neighbourAtDrop(dragWaypointsRef.current, wpIndex, wp) >= 0 && onWaypointRemove) {
        onWaypointRemove(wpIndex)
        return
      }
      onWaypointMove?.(wpIndex, wp)
    }
    if (!mapRef.current) { commit({ lat: preview.lat, lng: preview.lng }); return }
    // Snap-on-release — mirrors web's commitDrag: query nearby snap targets
    // around the (lifted) drop point. One target commits straight away (the
    // live preview already showed it); 2+ hand candidates to the caller for
    // a disambiguation picker (position stays at the OLD waypoint location
    // until the user picks, same as web).
    Promise.all([liftedLngLat(point, preview.lat, preview.lng), snapCandidatesAt(point, wpIndex)])
      .then(([raw, all]) => {
        if (all.length === 0) { commit(raw); return }
        if (all.length === 1) { commit(all[0].waypoint); return }
        // Same choice as the live preview: when the nearest target is the
        // previous/next route point, the drop removes the dragged point.
        const chosen = chooseSnapTarget(all, raw)
        if (chosen >= 0 && neighbourAtDrop(dragWaypointsRef.current, wpIndex, all[chosen].waypoint) >= 0) {
          commit(all[chosen].waypoint)
          return
        }
        // A neighbour among several targets: the picker can't offer
        // "remove" as a choice (its pick goes through onWaypointMove), so
        // leave neighbours out and decide on what is left.
        const real = all.filter((c) => neighbourAtDrop(dragWaypointsRef.current, wpIndex, c.waypoint) < 0)
        if (real.length === 0) { commit(all[0].waypoint); return }
        if (real.length === 1) { commit(real[0].waypoint); return }
        // Aerodromes first, then by distance; "drop at exact location" last.
        const candidates = sortSnapCandidates([...real, { kind: 'PT', waypoint: raw }], raw)
        if (!onWaypointMoveCandidates) { commit(candidates[0]?.waypoint ?? raw); return }
        // Ambiguous — clear the preview now (falls back to the OLD position
        // while the picker is open) and let the caller's onPick eventually
        // call onWaypointMove with the chosen candidate, same as web.
        dragPreviewRef.current = null
        setDragPreview(null)
        onWaypointMoveCandidates(wpIndex, candidates)
      })
      .catch(() => commit({ lat: preview.lat, lng: preview.lng }))
  }, [onWaypointMove, onWaypointMoveCandidates, onWaypointRemove, liftedLngLat, snapCandidatesAt, resetDragHandles, pressRoutePoint])

  // Leg-midpoint drag-insert state — same native-ViewAnnotation-drag pattern
  // as waypoint move above, but commits via onLegInsert(Candidates) instead
  // (inserting a brand-new waypoint between legIndex/legIndex+1 rather than
  // moving an existing one). A live rubber-band preview line is drawn from
  // both adjacent waypoints to the current drag position (see
  // 'leg-insert-preview' source below) since — unlike a waypoint move —
  // there's no existing route point whose position updates automatically.
  const legDragRef = useRef<{ legIndex: number; start?: [number, number]; moved?: boolean } | null>(null)
  const [legDragging, setLegDragging] = useState(false)
  const legDragPreviewRef = useRef<LegDragPreviewT>(null)
  const setLegDragPreview = useCallback((p: LegDragPreviewT) => {
    legDragPreviewRef.current = p
    dragPreviewStore.set({ ...dragPreviewStore.get(), leg: p })
    setActiveDrag((a) => (p ? (a?.kind === 'leg' && a.index === p.legIndex ? a : { kind: 'leg', index: p.legIndex }) : (a?.kind === 'leg' ? null : a)))
  }, [dragPreviewStore])

  // Clear the drag previews once the edited route arrives as the
  // `waypoints` prop (or after a short fallback when nothing changes, e.g. a
  // picker cancelled), instead of at release: clearing first drew the old
  // route for a frame, so the line jumped back before landing.
  const previewClearPendingRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearPreviewsNow = useCallback(() => {
    if (previewClearPendingRef.current) { clearTimeout(previewClearPendingRef.current); previewClearPendingRef.current = null }
    dragPreviewRef.current = null
    setDragPreview(null)
    legDragPreviewRef.current = null
    setLegDragPreview(null)
  }, [])
  const clearPreviewOnRoute = useCallback(() => {
    if (previewClearPendingRef.current) clearTimeout(previewClearPendingRef.current)
    previewClearPendingRef.current = setTimeout(clearPreviewsNow, 1500)
  }, [clearPreviewsNow])
  useEffect(() => {
    if (previewClearPendingRef.current) clearPreviewsNow()
  }, [waypoints, clearPreviewsNow])
  // No timer may fire into an unmounted map (MapScreen remounts per country).
  useEffect(() => () => {
    if (previewClearPendingRef.current) clearTimeout(previewClearPendingRef.current)
    if (suppressTimerRef.current) clearTimeout(suppressTimerRef.current)
  }, [])
  const startLegDrag = useCallback((legIndex: number) => {
    abandonStaleDragRef.current()
    dragActivityRef.current = Date.now()
    onRouteDragStartRef.current?.()
    legDragRef.current = { legIndex }
    setLegDragging(true)
    holdHandle({ kind: 'leg', index: legIndex })
  }, [holdHandle])
  // A drag whose touch-up never reached us (a busy JS thread, an interrupted
  // gesture) left its preview line, drop ring and snap hint on the map for good,
  // and the next drag started from that state. This puts everything back: the
  // previews go, the drag counts as over, the handles return to the route. Runs
  // when a new drag or a tap on the map starts, when the screen is left, and when
  // a "drag" has had no touch activity for a long time.
  const abandonStaleDrag = useCallback(() => {
    const shown = dragPreviewStore.get()
    if (!dragRef.current && !legDragRef.current && !dragPreviewRef.current && !legDragPreviewRef.current && !shown.wp && !shown.leg) return
    dragRef.current = null
    legDragRef.current = null
    setDragging(false)
    setLegDragging(false)
    dragSeqRef.current++
    legDragSeqRef.current++
    clearPreviewsNow()
    dragPreviewStore.set({ wp: null, leg: null })
    resetDragHandles()
  }, [clearPreviewsNow, resetDragHandles, dragPreviewStore])
  abandonStaleDragRef.current = abandonStaleDrag
  useEffect(() => { if (!screenFocused) abandonStaleDrag() }, [screenFocused, abandonStaleDrag])
  useEffect(() => {
    if (!dragging && !legDragging) return
    const t = setInterval(() => {
      if (Date.now() - dragActivityRef.current > DRAG_IDLE_ABANDON_MS) abandonStaleDrag()
    }, 2000)
    return () => clearInterval(t)
  }, [dragging, legDragging, abandonStaleDrag])
  const legDragSeqRef = useRef(0)
  // Same one-query-in-flight rule as moveDrag.
  const queueLegMove = useLatestOnly<{ lat: number; lng: number; point: [number, number] }>()
  const moveLegDrag = useCallback((lat: number, lng: number, point: [number, number]) => {
    const d = legDragRef.current
    if (!d || !pastSlop(d, point)) return
    dragActivityRef.current = Date.now()
    queueLegMove({ lat, lng, point }, () => legDragRef.current === d, (m) => {
      const seq = ++legDragSeqRef.current
      return Promise.all([liftedLngLat(m.point, m.lat, m.lng), snapCandidatesAt(m.point)]).then(([lifted, candidates]) => {
        if (seq !== legDragSeqRef.current || legDragRef.current !== d) return
        setLegDragPreview({ legIndex: d.legIndex, ...resolveLiveSnap(candidates, lifted) })
      })
    })
  }, [queueLegMove, liftedLngLat, snapCandidatesAt, setLegDragPreview])
  const releaseLegDrag = useCallback((point: [number, number]) => {
    resetDragHandles()
    const d = legDragRef.current
    const preview = legDragPreviewRef.current
    legDragRef.current = null
    setLegDragging(false)
    suppressNextPress()
    lastDragEndRef.current = Date.now()
    if (!d || !preview || !d.moved) { clearPreviewsNow(); return }
    // Keep drawing the inserted point until the new route arrives (or the
    // fallback clears it when nothing is inserted).
    clearPreviewOnRoute()
    const legIndex = d.legIndex
    legDragSeqRef.current++
    const fallbackRaw: RouteWaypoint = { lat: preview.lat, lng: preview.lng }
    if (!mapRef.current) { onLegInsert?.(legIndex, fallbackRaw); return }
    // Snap around the lifted drop point (see DRAG_LIFT_PX), from the drag-end
    // event's own screen-pixel point. Same rule as releaseDrag: one target
    // commits, 2+ open the picker.
    Promise.all([liftedLngLat(point, preview.lat, preview.lng), snapCandidatesAt(point)])
      .then(([raw, all]) => {
        // Dropped back onto either end of the leg: nothing to insert.
        const wps = dragWaypointsRef.current
        const onEnd = (wp: RouteWaypoint) => neighbourAtDrop(wps, legIndex, wp) === legIndex + 1 || neighbourAtDrop(wps, legIndex + 1, wp) === legIndex
        const real = all.filter((c) => !onEnd(c.waypoint))
        if (all.length > 0 && real.length === 0) { clearPreviewsNow(); return }
        if (real.length === 0) { if (!onEnd(raw)) onLegInsert?.(legIndex, raw); else clearPreviewsNow(); return }
        if (real.length === 1) { onLegInsert?.(legIndex, real[0].waypoint); return }
        const candidates = sortSnapCandidates([...real, { kind: 'PT', waypoint: raw }], raw)
        if (!onLegInsertCandidates) { onLegInsert?.(legIndex, candidates[0]?.waypoint ?? raw); return }
        // Picker: back to the route as it is until a choice is made.
        clearPreviewsNow()
        onLegInsertCandidates(legIndex, candidates)
      })
      .catch(() => onLegInsert?.(legIndex, fallbackRaw))
  }, [onLegInsert, onLegInsertCandidates, liftedLngLat, snapCandidatesAt, resetDragHandles, clearPreviewsNow, clearPreviewOnRoute])

  // Fly to home airfield once when initialCenter first resolves (async ICAO lookup)
  const homeCenteredRef = useRef(false)
  const gpsFlewRef = useRef(false)      // the first position fix already moved the camera (it wins over the home airfield, see below)
  useEffect(() => {
    // Only once the style has loaded and the Camera exists: a flyTo issued before that is dropped silently, and the one-shot flag below would
    // then never let it run again (the map stayed on the country-wide start view although the home airfield was known).
    if (!initialCenter || homeCenteredRef.current || readyStage < 1 || !cameraRef.current) return
    homeCenteredRef.current = true
    if (gpsFlewRef.current) return
    cameraRef.current.flyTo({
      center: initialCenter as [number, number],
      zoom:   initialZoom ?? 11,
      duration: 800,
    })
  }, [initialCenter, initialZoom, readyStage])

  // A coordinate tapped in a NOTAM's text: mark it and bring the camera there.
  const [notamCoordFocus, setNotamCoordFocus] = useState<NotamCoordinateFocus | null>(getNotamCoordinateFocus())
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const onFocus = (f: NotamCoordinateFocus | null) => {
      clearTimeout(timer)
      setNotamCoordFocus(f)
      if (!f) return
      cameraRef.current?.flyTo({ center: [f.lng, f.lat], zoom: 11, duration: 800 })
      timer = setTimeout(clearNotamCoordinateFocus, 8000)
    }
    const off = subscribeNotamCoordinateFocus(onFocus)
    return () => { off(); clearTimeout(timer) }
  }, [])

  // Fly to a requested point (Find-a-Destination row, "Show on map" from the plan
  // screen). The request often comes from another screen while the map is covered,
  // and a camera move issued then is lost: wait until the map screen is in front and
  // the style has loaded, after a short settle for the navigation transition. Each
  // request flies once. It also counts as the start-up centring.
  const flownRef = useRef<typeof flyToTarget>(null)
  useEffect(() => {
    if (!flyToTarget || !screenFocused || !styleLoaded || flownRef.current === flyToTarget) return
    homeCenteredRef.current = true
    const t = setTimeout(() => {
      flownRef.current = flyToTarget
      cameraRef.current?.flyTo({
        center: [flyToTarget.lng, flyToTarget.lat],
        zoom:   flyToTarget.zoom ?? 13,
        duration: 1400,
      })
    }, 350)
    return () => clearTimeout(t)
  }, [flyToTarget, screenFocused, styleLoaded])

  // Fit camera to a viewed flight log's track bounds whenever it's selected
  // (or changes) — Logs segment "View" action on PlanScreen. The log is picked
  // on another screen: a fit issued while the map is covered was lost (the map
  // stayed at the own position), so it runs once the map screen is in front,
  // after a short settle for the navigation transition. It also counts as the
  // start-up centring, so a late home / own-position fly-to does not undo it.
  const pastTrackFittedRef = useRef<[number, number][] | null>(null)
  const pastTrackRef = useRef(pastTrack)
  pastTrackRef.current = pastTrack
  useEffect(() => {
    if (!pastTrack || pastTrack.length < 2) { pastTrackFittedRef.current = null; return }
    // Also wait for the style: on a cold start a fit sent before it had loaded was
    // dropped and the map stayed at its default (whole-country) view.
    if (!screenFocused || !styleLoaded || pastTrackFittedRef.current === pastTrack) return
    homeCenteredRef.current = true
    const t = setTimeout(() => {
      pastTrackFittedRef.current = pastTrack
      const lngs = pastTrack.map(p => p[0])
      const lats = pastTrack.map(p => p[1])
      cameraRef.current?.fitBounds(
        [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)],
        { padding: { top: 80, bottom: 60, left: 60, right: 80 }, duration: 600 },
      )
    }, 350)
    return () => clearTimeout(t)
  }, [pastTrack, screenFocused, styleLoaded])

  // Fit camera to the route's bounds right after it's loaded/activated —
  // RouteLibrarySheet's handleLoad (Flight Plan screen) changes activeRouteId,
  // which this screen doesn't otherwise have a map-camera reaction to since
  // the library sheet lives on a separate screen from the map. Skips the very
  // first invocation (component mount / cold-start restore of the last
  // session's linked route) via routeFitMountedRef — that case already gets
  // its own flyTo from the home-airfield/initialCenter effect above, and
  // firing this one too would be two competing camera moves on first paint.
  // Deliberately keyed on activeRouteId, not `waypoints` itself, so this
  // does NOT re-fit on every incremental tap-to-add-a-waypoint edit during
  // ordinary planning (which leaves activeRouteId untouched).
  const fitRoute = useCallback((wps: RouteWaypoint[]) => {
    if (wps.length < 2) return
    const lngs = wps.map(w => w.lng)
    const lats = wps.map(w => w.lat)
    cameraRef.current?.fitBounds(
      [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)],
      { padding: { top: 100, bottom: 100, left: 80, right: 120 }, duration: 800 },
    )
  }, [])
  // Route loaded / re-activated (nonce) or linked route changed.
  const waypointsRef = useRef(waypoints)
  waypointsRef.current = waypoints
  const fitSeenRef = useRef({ nonce: routeFitNonce, id: activeRouteId })
  useEffect(() => {
    const seen = fitSeenRef.current
    if (seen.nonce === routeFitNonce && seen.id === activeRouteId) return
    fitSeenRef.current = { nonce: routeFitNonce, id: activeRouteId }
    homeCenteredRef.current = true
    fitRoute(waypointsRef.current ?? [])
  }, [routeFitNonce, activeRouteId, fitRoute])
  // Map opened with a route already in place (cold start restore, or the map
  // mounted after the route was loaded): fit once as soon as it has 2+ points.
  const initialFitDoneRef = useRef(false)
  const flyToTargetRef = useRef(flyToTarget)
  flyToTargetRef.current = flyToTarget
  useEffect(() => {
    // Wait for the first full render: fitBounds before the map has a size
    // computes a wrong (far too wide) zoom.
    if (readyStage < 1 || initialFitDoneRef.current || !waypoints || waypoints.length < 2) return
    initialFitDoneRef.current = true
    // A point was asked for (e.g. "Show on map" on a pre-flight warning): that move wins.
    if (flyToTargetRef.current) return
    homeCenteredRef.current = true
    fitRoute(waypoints)
  }, [waypoints, fitRoute, readyStage])

  // Fly to the first live position fix (GPS or simulator) — independent of
  // home-airfield centering. A fresh sim/GPS fix can be anywhere on Earth
  // (e.g. X-Plane's default airport), far from both DEFAULT_CENTER and the
  // home airfield, and would otherwise render off-screen with zero feedback
  // that data is flowing. Always wins the most recent flyTo on first fix.
  //
  // Also re-fires when simActive flips false→true: device GPS may already
  // have consumed the one-shot fly-to before the simulator connects, so
  // switching position source needs its own fly-to — otherwise the camera
  // stays anchored on the device's real location while the aircraft dot
  // silently jumps to the simulator's position off-screen.
  const posCenteredRef = useRef(false)
  const prevSimActiveRef = useRef(false)
  useEffect(() => {
    const simJustActivated = simActive && !prevSimActiveRef.current
    prevSimActiveRef.current = simActive
    if (!gpsPosition) return
    if (posCenteredRef.current && !simJustActivated) return
    posCenteredRef.current = true
    // A route or a viewed flight log already in view (fitted on open/load) takes
    // priority over the first passive fix (it used to fly back to the own
    // position at zoom 11 right after a log was fitted); the sim/live flight
    // modes still centre on the aircraft.
    if (!simJustActivated && !followGps && ((waypointsRef.current?.length ?? 0) >= 2 || (pastTrackRef.current?.length ?? 0) >= 2)) return
    // A real position outside every served country (a holiday abroad) has no map data: grey everywhere. Show the home country
    // instead (the home airfield was already flown to, see above); the position button still goes there on request. The
    // simulator always wins: its position is wherever the sim puts it.
    const served = getServedCountries()   // empty = not known yet (manifest): then centre on the position as before
    if (!simJustActivated && !simActive && served.length > 0 && !countriesForPoint(gpsPosition.lat, gpsPosition.lng, served).some(cc => served.includes(cc))) {
      const box = initialCenter ? undefined : EUROPEAN_REGIONS.find(r => r.code === homeCountry())?.bbox   // [s, w, n, e]
      if (box) cameraRef.current?.fitBounds([box[1], box[0], box[3], box[2]], { padding: { top: 80, bottom: 140, left: 40, right: 40 }, duration: 800 })
      return
    }
    gpsFlewRef.current = true
    cameraRef.current?.flyTo({
      center:   [gpsPosition.lng, gpsPosition.lat],
      zoom:     11,
      duration: 800,
    })
  }, [gpsPosition, simActive])

  // ── Follow + auto-zoom ───────────────────────────────────────────────────
  // The camera is moved in steps, not on every position tick: only after the
  // aircraft has moved a meaningful distance across the screen or the map
  // heading is off by 15 deg (see recenterNeeded). Each move is a short ease;
  // steps are seconds apart, so a longer ease than the old every-tick one is
  // safe (that one had to stay <= the 200 ms sim tick to avoid self-fighting).
  // The map's own size, not the window's: in flying mode the profile and the
  // gauges take the lower half, and window-based offsets put the aircraft on
  // the map's bottom edge with a look-ahead sized for a map twice as tall.
  const win = useWindowDimensions()
  const [mapSize, setMapSize] = useState<{ w: number; h: number } | null>(null)
  const viewW = Math.round(mapSize?.w ?? win.width)
  const viewH = Math.round(mapSize?.h ?? win.height)
  const lastFollowRef = useRef<FollowSnapshot | null>(null)
  const focusTrackerRef = useRef(createFocusTracker())
  const focusKeyRef = useRef('')
  // Anything that changes where / how the map should sit forces the next move.
  useEffect(() => { lastFollowRef.current = null }, [followGps, mapOrientation, activeWpIdx, autoZoom, viewW, viewH])
  // Resuming auto-zoom, turning it off and on, or a new focus point (left the
  // departure, new destination) clears a manual-zoom pause.
  const clearAutoZoomPause = useCallback(() => {
    if (autoZoomPausedRef.current) { autoZoomPausedRef.current = false; onAutoZoomPausedChange?.(false) }
  }, [onAutoZoomPausedChange])
  useEffect(() => {
    clearAutoZoomPause()
    lastFollowRef.current = null
  }, [autoZoom, autoZoomResumeNonce, cruiseMapScale, clearAutoZoomPause])

  // Per flight: stopped -> airborne is the
  // take-off, which also clears a manual-zoom pause, and so does stopping.
  // `autoFitRef`: the last move zoomed to fit the departure / destination;
  // once that no longer fits, the map goes back to the cruise scale.
  const airborneRef = useRef(false)
  // Taxi zoom: on becoming stopped at an aerodrome, once.
  const stopTrackerRef = useRef(createStopTracker())
  const thresholdPoints = useTileDerived(loadThresholdPoints) ?? NO_POINTS
  const thresholdPointsRef = useRef(thresholdPoints); thresholdPointsRef.current = thresholdPoints
  const taxiPendingRef = useRef(false)
  useEffect(() => { if (flyingActive) { stopTrackerRef.current.reset(); taxiPendingRef.current = false } }, [flyingActive])
  const autoFitRef = useRef(false)
  const takeoffPendingRef = useRef(false)
  useEffect(() => {
    if (!gpsPosition) return
    if (gpsPosition.speedKts < AUTO_ZOOM_RESET_KTS && airborneRef.current) {
      airborneRef.current = false
      autoFitRef.current = false
      clearAutoZoomPause()
    } else if (gpsPosition.speedKts >= AIRBORNE_KTS && !airborneRef.current) {
      airborneRef.current = true
      takeoffPendingRef.current = true
      clearAutoZoomPause()
    }
  }, [gpsPosition, clearAutoZoomPause])

  const lastAvoidRef = useRef(followAvoid)
  useEffect(() => {
    if (!followGps || !gpsPosition) return
    // Course Up: the active leg points up; with no leg (no route, or still
    // before the first waypoint) it falls back to the track, like web.
    const wps = waypointsRef.current ?? []
    const legBearing = wps.length >= 2 && activeWpIdx > 0 && activeWpIdx < wps.length
      ? bearingDeg(wps[activeWpIdx - 1], wps[activeWpIdx])
      : gpsPosition.trackDeg
    const heading = mapOrientation === 'track' ? gpsPosition.trackDeg
      : mapOrientation === 'course' ? legBearing
      : 0
    const pos = { lat: gpsPosition.lat, lng: gpsPosition.lng }
    const spd = gpsPosition.speedKts
    // Usable map area: the map view minus what it bleeds under (status bar /
    // gesture bar). The aircraft sits relative to that area's centre.
    const usableH = Math.max(1, viewH - bleedTop - bleedBottom)
    const usableShiftY = (bleedTop - bleedBottom) / 2
    // A box drawn over the map (the attitude indicator) is given from the view's bottom-left corner; in offset
    // coordinates (from the usable area's centre) the aircraft keeps clear of it.
    const av = followAvoid
    // The instrument was dropped, shown or hidden: re-place the aircraft now. Waiting for the next follow step (15 mm
    // of flight, a minute or more at cruise scale) would leave it hidden under an instrument dropped onto it.
    if (lastAvoidRef.current !== av) { lastAvoidRef.current = av; lastFollowRef.current = null }
    // The usable area ends bleedBottom above the container's bottom edge, which `bottom` is measured from.
    const avoid = av ? {
      x0: -viewW / 2 + av.left, x1: -viewW / 2 + av.left + av.width,
      y0: usableH / 2 + bleedBottom - av.bottom - av.height, y1: usableH / 2 + bleedBottom - av.bottom,
    } : null
    const offset = followOffset({ orientation: mapOrientation, trackDeg: gpsPosition.trackDeg, viewW, viewH: usableH, airborne: airborneRef.current, avoid })

    // Auto-zoom: from the cruise scale, zoom in as far
    // as the departure / destination still fits. Once it no longer fits, back to
    // the cruise scale; at take-off with nothing to fit, the cruise scale too.
    // Otherwise the pilot's zoom stays.
    const cruiseZoom = zoomForScale(pos.lat, cruiseMapScale)
    let zoom: number | undefined
    let centre: [number, number] = [pos.lng, pos.lat]
    // The tracker sees every fix (parked ones record the departure).
    const focus = autoZoom ? focusTrackerRef.current.update({ pos, speedKts: spd, route: wps, parkedKts: AUTO_ZOOM_RESET_KTS }) : null
    if (focus && focus.key !== focusKeyRef.current) {
      focusKeyRef.current = focus.key
      clearAutoZoomPause()
    }
    if (autoZoom && !autoZoomPausedRef.current && spd >= AUTO_ZOOM_RESET_KTS) {
      const choice = focus ? chooseAutoZoom({
        pos, focus: focus.focus, near: distNm(pos, focus.focus) <= focus.nearNm, bearing: heading,
        viewW, viewH: usableH, aheadOffsetDp: offset.y, aheadOffsetXDp: offset.x, preferred: cruiseZoom,
      }) : null
      if (choice) {
        zoom = choice.zoom
        if (choice.centre) centre = [choice.centre.lng, choice.centre.lat]
        autoFitRef.current = true
      } else if (autoFitRef.current || takeoffPendingRef.current) {
        zoom = cruiseZoom
        autoFitRef.current = false
      }
      takeoffPendingRef.current = false
    }
    // Just stopped (flying mode started on the ground, or landed) at an
    // aerodrome while the map is wider than the closest flight scale: taxi
    // view, once. Waits for the runway thresholds while still stopped (right
    // after start-up they may not be loaded yet).
    if (stopTrackerRef.current.update({ speedKts: spd, altFt: gpsPosition.noAlt ? null : gpsPosition.altFt, nowMs: Date.now() })) taxiPendingRef.current = true
    if (spd >= STOPPED_KTS) taxiPendingRef.current = false
    if (taxiPendingRef.current && thresholdPointsRef.current.length > 0) {
      taxiPendingRef.current = false
      if (autoZoom && camStateRef.current.zoom < zoomForScale(pos.lat, AUTO_ZOOM_CLOSEST_SCALE)
          && nearAnyPoint(pos, thresholdPointsRef.current, AT_AERODROME_NM)) {
        zoom = zoomForScale(pos.lat, TAXI_SCALE)
      }
    }

    // North up: the offset follows the track, so a turn re-places the map
    // like a heading change does in track up.
    const orientKey = mapOrientation === 'north' && airborneRef.current ? gpsPosition.trackDeg : heading
    const curZoom = camStateRef.current.zoom
    const zoomChange = zoom != null && Math.abs(zoom - curZoom) > 0.08
    if (!zoomChange && !recenterNeeded({ last: lastFollowRef.current, pos, targetBearing: orientKey, zoom: curZoom, viewW, viewH })) return
    lastFollowRef.current = { lat: pos.lat, lng: pos.lng, bearing: orientKey }
    // Centre on the aircraft (or, near the field, between aircraft and field),
    // NOT camStateRef.current: that is only updated asynchronously by the map's
    // own region events, so right after re-enabling follow it is still the
    // stale panned-to location and fought the recentre.
    // Padding on one side shifts the camera centre by half of it: put the
    // aircraft (or the aircraft-field midpoint) at its spot in the usable area.
    const isMid = centre[0] !== pos.lng || centre[1] !== pos.lat
    const tx = isMid ? 0 : offset.x
    const ty = usableShiftY + (isMid ? 0 : offset.y)
    const pad = {
      top:    Math.max(0, ty) * 2,
      bottom: Math.max(0, -ty) * 2,
      left:   Math.max(0, tx) * 2,
      right:  Math.max(0, -tx) * 2,
    }
    cameraRef.current?.easeTo({
      center:   centre,
      bearing:  heading,
      ...(zoomChange ? { zoom } : null),
      padding:  pad,
      duration: zoomChange ? 1200 : 450,
    })
  }, [followGps, gpsPosition, mapOrientation, activeWpIdx, autoZoom, cruiseMapScale, viewW, viewH, bleedTop, bleedBottom, clearAutoZoomPause, followAvoid])

  // Compass button: send the map back to north.
  useEffect(() => {
    if (resetNorthNonce <= 0) return
    const { lng, lat } = camStateRef.current
    cameraRef.current?.easeTo({ center: [lng, lat], bearing: 0, duration: 400 })
  }, [resetNorthNonce])

  // Restore north-up when stopping -- but not when followGps just dropped
  // out because the pilot manually panned/rotated the map (onUserPan): in
  // that case they're actively dragging and mid-gesture, so snapping
  // bearing back to 0 here would fight their own touch instead of just
  // leaving the camera exactly where they put it.
  useEffect(() => {
    if (!followGps) {
      if (disabledByPanRef.current) { disabledByPanRef.current = false; return }
      const { lng, lat } = camStateRef.current
      cameraRef.current?.easeTo({ center: [lng, lat], bearing: 0, duration: 500 })
    }
  }, [followGps])

  // Read by handleMapPress: only look for a tapped aircraft while any is drawn.

  const handleMapPress = useCallback(
    (e: NativeSyntheticEvent<PressEvent | PressEventWithFeatures>) => {
      if (suppressNextPressRef.current) {
        suppressNextPressRef.current = false
        return
      }
      // A tap while a drag or its preview is still up means that drag has ended.
      abandonStaleDrag()
      const payload = e.nativeEvent

      // ── Planning mode — every tap adds a waypoint, snapped to a nearby
      // feature within a screen-pixel radius when unambiguous (mirrors web's
      // MapView.tsx planning-mode click handler). ─────────────────────────
      if (rulerMode) {
        const lngLat = (payload as PressEvent).lngLat
        if (!lngLat) return
        const pt: RouteWaypoint = { lng: lngLat[0], lat: lngLat[1] }
        const prev = rulerPoints ?? []
        const next = prev.length < 2 ? [...prev, pt] : [prev[1], pt]
        onRulerTap?.(next)
        return
      }

      if (planningMode) {
        const lngLat = (payload as PressEvent).lngLat
        const point  = (payload as PressEvent).point
        if (!lngLat || !point || !mapRef.current) return
        const SNAP_PX_LOCAL = SNAP_PX
        Promise.all([
          mapRef.current.queryRenderedFeatures(
            [[point[0] - SNAP_PX_LOCAL, point[1] - SNAP_PX_LOCAL], [point[0] + SNAP_PX_LOCAL, point[1] + SNAP_PX_LOCAL]],
            { layers: ['route-legs-hit'] },
          ),
          mapRef.current.queryRenderedFeatures(
            [[point[0] - SNAP_PX_LOCAL, point[1] - SNAP_PX_LOCAL], [point[0] + SNAP_PX_LOCAL, point[1] + SNAP_PX_LOCAL]],
            { layers: snapLayers(tileSymbolLayers.current) },
          ),
          mapRef.current.queryRenderedFeatures(
            [[point[0] - SNAP_PX_LOCAL, point[1] - SNAP_PX_LOCAL], [point[0] + SNAP_PX_LOCAL, point[1] + SNAP_PX_LOCAL]],
            { layers: ['route-pts-circle'] },
          ),
        ])
          .then(([legHits, hits, ptHits]) => {
            // Tapping the route's (ringed) end again stops extending, rather
            // than adding the same point twice.
            if (onRouteEndTap && ptHits.some(f => f.properties?.wpIndex === waypoints.length - 1)) {
              onRouteEndTap()
              return
            }
            // Leg hit takes priority over snap/append — insert waypoint
            // mid-route instead of appending at end (mirrors web's
            // MapView.tsx planning-mode click handler).
            const legHit = legHits[0]
            if (legHit && onLegTap) {
              onLegTap(legHit.properties?.legIndex as number, { lat: lngLat[1], lng: lngLat[0] })
              return
            }
            // Same rule as a drag drop: nothing nearby = raw point; one
            // feature = snap to it; several = picker (aerodromes first,
            // exact tapped position last).
            const raw = { lng: lngLat[0], lat: lngLat[1] }
            const real = buildSnapCandidates(hits)
            if (real.length === 0 && onPlanEmptyTap) {
              onPlanEmptyTap(raw)
              return
            }
            if (real.length <= 1) {
              onPlanTap?.(real[0]?.waypoint ?? raw)
              return
            }
            const candidates = sortSnapCandidates([...real, { kind: 'PT', waypoint: raw }], raw)
            if (!onPlanCandidates) {
              onPlanTap?.(candidates[0]?.waypoint ?? raw)
              return
            }
            onPlanCandidates(candidates, point)
          })
          .catch(() => onPlanTap?.({ lng: lngLat[0], lat: lngLat[1] }))
        return
      }

      // Route points are not reliably part of the press payload (stacked
      // airspace comes first), so the tap handler asks the map for them
      // directly, like the long-press handler does.
      //  - Tap on the LAST point outside planning mode: start extending the
      //    route (see onRouteEndTap).
      //  - Tap on any other point: its menu (onWaypointPress). A double-tap
      //    to remove used to be the gesture, but on Android the map's own
      //    double-tap zoom swallows both taps, so it never worked reliably.
      const handleRoutePoint = (wpIndex: number): boolean => {
        if (!planningMode && onRouteEndTap && wpIndex === waypoints.length - 1) {
          onRouteEndTap()
          return true
        }
        const pt = (payload as PressEvent).point
        if (onWaypointPress && waypoints[wpIndex] && pt) {
          // The press payload only carries the route source's own feature:
          // pressRoutePoint asks the map for what lies under the point.
          pressRoutePoint(wpIndex, [pt[0], pt[1]])
          return true
        }
        return false
      }

      // Feature popup (or NOTAM cluster zoom) for the features of a tap.
      const dispatchFeatures = (fs: Feature[]) => {
        if (fs.length === 0) return
        const f  = fs[0]!
        const p  = f.properties ?? {}

        // Extract tap coordinates from the event
        const ll = (payload as PressEventWithFeatures).lngLat
        const tapLngLat: [number, number] = [ll[0], ll[1]]

        // NOTAM point cluster -- expand zoom instead of opening a popup.
        // Handled entirely here (not forwarded to onFeatureTap) since it needs
        // notamPointsSourceRef + cameraRef, both local to this component.
        if (p.cluster_id !== undefined) {
          const clusterId = p.cluster_id as number
          notamPointsSourceRef.current?.getClusterExpansionZoom(clusterId)
            .then((zoom) => {
              cameraRef.current?.easeTo({ center: tapLngLat, zoom, duration: 300 })
            })
            .catch(() => { /* best-effort -- leave camera where it is */ })
          return
        }

        onFeatureTap?.(fs, tapLngLat)
      }

      const fromPress = 'features' in payload ? payload.features as Feature[] : []
      const pressPoint = (payload as PressEvent).point
      const ll = (payload as PressEvent).lngLat
      const map = mapRef.current
      if (!map || !pressPoint || !ll) { dispatchFeatures(fromPress); return }

      // One round of map queries for everything a tap can mean, run together
      // (each is a bridge call), then picked by priority:
      //  1. traffic: drawn above everything, but the press payload only holds
      //     the top-most pressable source under the finger (Android), and the
      //     NOTAM / route sources can sit above it;
      //  2. a route point, then a route leg (outside planning mode);
      //  3. point features, nearest first (rankTapCandidates: aerodromes
      //     weighted for their larger symbol -- the payload is in drawing
      //     order, and reporting points draw above aerodromes), then the
      //     payload's airspace / NOTAM features.
      const boxOf = (px: number): [[number, number], [number, number]] =>
        [[pressPoint[0] - px, pressPoint[1] - px], [pressPoint[0] + px, pressPoint[1] + px]]
      const slop = tapSlopPx(camStateRef.current.zoom)
      const none = Promise.resolve([] as Feature[])
      const routeTaps = !planningMode && waypoints.length > 0 && (onRouteEndTap || onWaypointPress || onLegPress)
      Promise.all([
        (trafficStore?.get().features.length ?? 0) > 0 ? map.queryRenderedFeatures(boxOf(slop), { layers: ['traffic-symbols'] }) : none,
        routeTaps ? map.queryRenderedFeatures(boxOf(SNAP_PX), { layers: ['route-pts-circle'] }) : none,
        routeTaps && onLegPress && waypoints.length >= 2 ? map.queryRenderedFeatures(boxOf(SNAP_PX), { layers: ['route-legs-hit'] }) : none,
        map.queryRenderedFeatures(boxOf(slop), { layers: TAP_POINT_LAYERS }),
        map.queryRenderedFeatures(boxOf(SMALL_SYMBOL_TAP_PX), { layers: smallSymbolLayers(tileSymbolLayers.current) }),
        // a runway number on the map: tapping it chooses that runway end (see below)
        planningMode ? none : map.queryRenderedFeatures(boxOf(RUNWAY_END_TAP_PX), { layers: ['runway-threshold-label'] }).catch(() => [] as Feature[]),      // fail soft: a missing layer must not break the other taps
        // a local area of an aerodrome (noise-sensitive area ...): near its edge, or anywhere inside it
        Promise.all([
          map.queryRenderedFeatures(boxOf(LOCAL_AREA_EDGE_PX), { layers: DETAIL_TAP_EDGE_IDS }),
          map.queryRenderedFeatures(boxOf(2), { layers: DETAIL_TAP_FILL_IDS }),
        ]).then(([a, b]) => [...a, ...b] as Feature[]).catch(() => [] as Feature[]),
      ]).then(([trafficHits, ptHits, legHits, bigPointHits, smallPointHits, endHits, localHits]) => {
        const pointHits = [...bigPointHits, ...smallPointHits]
        if (trafficHits.length > 0 && onFeatureTap) { onFeatureTap([trafficHits[0] as Feature], [ll[0], ll[1]]); return }
        // A runway end tapped on the map: only that end's circuits are drawn (a loop flown both ways then shows its direction for it). Tapping the same end
        // again shows all circuits; the banner on the map (MapScreen) ends it too.
        const end = (endHits as Feature[]).find(f => typeof f.properties?.icao === 'string' && typeof f.properties?.id === 'string')
        if (end) {
          const aerodrome = String(end.properties!.icao), runway = String(end.properties!.id)
          const cur = getCircuitFocus()
          setCircuitFocus(cur?.aerodrome === aerodrome && cur.runway === runway ? null : { aerodrome, runway })
          return
        }
        if (routeTaps) {
          const idx = ptHits[0]?.properties?.wpIndex
          if (typeof idx === 'number' && handleRoutePoint(idx)) return
          const leg = legHits[0]?.properties?.legIndex
          if (typeof leg === 'number' && onLegPress) { onLegPress(leg, [pressPoint[0], pressPoint[1]]); return }
          onRouteMiss?.()
        }
        const points = rankTapCandidates(
          (pointHits as Feature[]).filter(f => f.geometry?.type === 'Point').map(f => {
            const [lng, lat] = (f.geometry as Point).coordinates as [number, number]
            return { item: f, lng, lat, isAerodrome: AERODROME_TAP_PROPS(f.properties ?? {}) }
          }),
          ll[0], ll[1],
        )
        // The press payload's own obstacles / landmarks were hit with the renderer's wider tolerance:
        // the small-box query above already holds the ones really under the finger.
        const pressed = fromPress.filter(f => f.geometry?.type !== 'Point' || !isSmallSymbolFeature(f.properties))
        // No point under the finger: a local area is the most specific thing there (it opens even under an airspace; the airspace
        // over the point is listed in the same sheet).
        if (points.length === 0) {
          // From the rendered layers; else from the data itself (a fill drawn as a pattern is not always reported by the renderer).
          const local = (localHits as Feature[]).find(f => localAreaInfo(f.properties as Record<string, unknown> | null))
            ?? (camStateRef.current.zoom >= DETAILS_MIN_ZOOM ? areaContaining(detailsData, ll[0], ll[1]) : undefined)
          dispatchFeatures(local ? [local, ...pressed] : pressed)
          return
        }
        // A crowd's symbol: zoom to where it splits. In flight the map stays with the aircraft and its card opens. Not when the press
        // hit a NOTAM (cluster) first: that opens.
        const notamFirst = pressed[0]?.properties?.cluster_id !== undefined || !!pressed[0]?.properties?.notamId
        const top = points[0]!
        const zoomNow = camStateRef.current.zoom
        if (!flyingActive && !notamFirst && isSmallSymbolFeature(top.properties) && groupCount(top.properties, zoomNow) > 1) {
          cameraRef.current?.easeTo({ center: (top.geometry as Point).coordinates as [number, number], zoom: groupSplitZoom(top.properties, zoomNow), duration: 500 })
          return
        }
        // Keep a NOTAM cluster tap (dispatchFeatures) when it is what the press hit first.
        const cluster = pressed[0]?.properties?.cluster_id !== undefined ? [pressed[0]!] : []
        const rest = pressed.filter(f => f.geometry?.type !== 'Point' || f.properties?.notamId)
        // In flight the card of a group's symbol says how many it stands for (GROUP_INFO_KEY, see MapScreen).
        const count = isSmallSymbolFeature(top.properties) ? groupCount(top.properties, zoomNow) : 1
        const shown = count > 1 ? [{ ...top, properties: { ...top.properties, [GROUP_INFO_KEY]: { count, top: groupTop(top.properties, zoomNow) } satisfies GroupInfo } }, ...points.slice(1)] : points
        dispatchFeatures([...cluster, ...shown, ...rest])
      }).catch(() => dispatchFeatures(fromPress))
    },
    [detailsData, flyingActive, onFeatureTap, onLegTap, planningMode, onPlanTap, onPlanCandidates, onPlanEmptyTap, onWaypointMove, onWaypointRemove, onRouteEndTap, onWaypointPress, onLegPress, onRouteMiss, waypoints, rulerMode, rulerPoints, onRulerTap, abandonStaleDrag],
  )

  const handleMapLongPress = useCallback(
    (e: NativeSyntheticEvent<PressEvent | PressEventWithFeatures>) => {
      if (suppressNextPressRef.current) {
        suppressNextPressRef.current = false
        return
      }
      // Never treat a drag (in progress or just finished) as a long-press.
      const dragGuarded = () =>
        dragRef.current !== null || legDragRef.current !== null ||
        Date.now() - lastDragEndRef.current < DRAG_LONG_PRESS_GUARD_MS
      if (dragGuarded()) return
      const payload = e.nativeEvent
      const { lngLat, point } = payload as PressEvent
      const [lng, lat] = lngLat
      // A long-press held perfectly still directly over a route waypoint
      // circle (or leg-midpoint drag handle / route line) never engages the
      // native ViewAnnotation drag gesture at all (that only claims the touch
      // once actual finger movement is detected), so it falls straight
      // through to this generic map long-press instead of
      // WaypointDragAnnotation's/LegMidpointAnnotation's own onDragStart/
      // onDragEnd. Check for a route-pts-circle hit first (→ the point's
      // bubble, same as a tap), then a route-legs-hit
      // hit (→ suppressed entirely — "Add to Route" makes no sense on a
      // point already part of the route, and there's no long-press action
      // defined for a leg yet), and only fall back to the bare-point
      // Add-to-Route/Save-Waypoint menu when neither matches.
      if (mapRef.current && (onWaypointPress || onLegTap)) {
        Promise.all([
          mapRef.current.queryRenderedFeatures(
            [[point[0] - SNAP_PX, point[1] - SNAP_PX], [point[0] + SNAP_PX, point[1] + SNAP_PX]],
            { layers: ['route-pts-circle'] },
          ),
          mapRef.current.queryRenderedFeatures(
            [[point[0] - SNAP_PX, point[1] - SNAP_PX], [point[0] + SNAP_PX, point[1] + SNAP_PX]],
            { layers: ['route-legs-hit'] },
          ),
        ]).then(([wpHits, legHits]) => {
          const wpIndex = wpHits[0]?.properties?.wpIndex
          if (typeof wpIndex === 'number') {
            pressRoutePoint(wpIndex, [point[0], point[1]])
            return
          }
          if (legHits.length > 0) return
          // A drag may have started while the queries ran.
          if (dragGuarded()) return
          if (onLongPress) {
            onLongPress({ type: 'Feature', geometry: { type: 'Point', coordinates: [lng, lat] }, properties: {} }, [point[0], point[1]])
          }
        }).catch(() => {
          if (dragGuarded()) return
          if (onLongPress) onLongPress({ type: 'Feature', geometry: { type: 'Point', coordinates: [lng, lat] }, properties: {} }, [point[0], point[1]])
        })
        return
      }
      if (!onLongPress) return
      onLongPress({ type: 'Feature', geometry: { type: 'Point', coordinates: [lng, lat] }, properties: {} }, [point[0], point[1]])
    },
    [onLongPress, onWaypointMove, onWaypointPress, onLegTap, pressRoutePoint],
  )

  // While a point is being dragged only the legs it touches change: those
  // original legs are drawn as a faded ghost and the legs as they would be
  // after the drop in the drag colour; the rest of the route stays as is.
  const routeDragActive = activeDrag != null
  // Which drag handles exist (routeHandles.ts): all of them without editLocked, otherwise only the
  // unlocked/selected leg's midpoint and two end points, and unlockedPoint. The held handle always stays
  // mounted: removing the native view mid-drag (an in-flight unlock running out) lost the drag-end event.
  const handleLock = { editLocked, unlockedLeg, unlockedPoint, held: heldHandle, previewed: activeDrag }
  const legEditable = (leg: number) => legHandleMounted(leg, handleLock)
  const pointEditable = (wp: number) => pointHandleMounted(wp, handleLock)
  // While dragging, the route sources show the route as it is: the legs
  // being changed drawn faded (ghost), the rest unchanged; the preview is
  // drawn by RouteDragPreviewLayer. So a drag move updates no route source.
  const ghostLegKey = !activeDrag ? ''
    : activeDrag.kind === 'wp' ? `${activeDrag.index - 1},${activeDrag.index}`
    : `${activeDrag.index}`
  const routeLegsAll = useMemo(() => routeLegsGeoJSON(waypoints), [waypoints])
  const routeLegs = useMemo(() => {
    const skip = ghostLegKey ? ghostLegKey.split(',').map(Number) : []
    return skip.length ? { ...routeLegsAll, features: routeLegsAll.features.filter((f) => !skip.includes(f.properties?.legIndex as number)) } : routeLegsAll
  }, [routeLegsAll, ghostLegKey])
  const ghostLegs = useMemo(
    () => (ghostLegKey ? onlyLegs(routeLegsAll, ghostLegKey.split(',').map(Number)) : null),
    [routeLegsAll, ghostLegKey])
  // The chevrons use the same legs (route as it is, minus those being changed).
  const chevronLegs = routeLegs
  // The point being moved is left out while its preview ring is drawn.
  const draggedPointIdx = activeDrag?.kind === 'wp' ? activeDrag.index : -1
  const routePoints = useMemo(() => {
    const fc = routePointsGeoJSON(waypoints)
    return draggedPointIdx >= 0 ? { ...fc, features: fc.features.filter((f) => f.properties?.wpIndex !== draggedPointIdx) } : fc
  }, [waypoints, draggedPointIdx])
  // Leg labels (mag heading + IAS) at each leg midpoint, rotated along the
  // leg and flipped so they never read upside-down. Mirrors web's
  // route-leg-labels source.
  const legLabelsFC = useMemo<FeatureCollection | null>(() => {
    if (!showLegLabels || waypoints.length < 2) return null
    // While dragging only the labels of the legs being changed go: hiding
    // them all freed space the chevrons then jumped into on every leg.
    const skip = ghostLegKey ? ghostLegKey.split(',').map(Number) : []
    if (legLabelHiddenLeg != null) skip.push(legLabelHiddenLeg)
    return {
      type: 'FeatureCollection',
      features: waypoints.slice(0, -1).flatMap((from, i) => {
        if (skip.includes(i)) return []
        const to = waypoints[i + 1]
        const v = legLabelVariants({
          magHdgDeg: magneticBearingDeg(from, to),
          distNm:    distanceNm(from, to),
          speedKts:  legIasKts?.[i],
          unit:      distanceUnit,
        })
        return [{
          type: 'Feature' as const,
          geometry: { type: 'LineString' as const, coordinates: [[from.lng, from.lat], [to.lng, to.lat]] },
          properties: { labelFull: v.full, labelMid: v.mid, labelShort: v.short },
        }]
      }),
    }
  }, [showLegLabels, legLabelHiddenLeg, ghostLegKey, waypoints, legIasKts, distanceUnit])
  // Leg-midpoint drag handles must track a waypoint's live drag position too
  // — otherwise the handle for a leg touching the waypoint being dragged
  // stays planted at the stale pre-drag midpoint, showing as a stray extra
  // marker near (not on) the actively-dragged waypoint.
  const legMidpointWps = waypoints
  // The aircraft symbol and trajectory only change on the map once the aircraft has visibly
  // moved (see ownshipUpdateNeeded): each source update costs the map most of a second of
  // full-rate rendering, a big share of the battery use in flight.
  const ownshipRef = useRef<GpsPosition | null>(null)
  if (!gpsPosition) ownshipRef.current = null
  else if (!ownshipRef.current || ownshipUpdateNeeded(ownshipRef.current, gpsPosition, camStateRef.current.zoom)) { ownshipRef.current = gpsPosition }
  const ownship = ownshipRef.current
  const aircraftFC  = useMemo(() => (ownship && showAircraft ? aircraftGeoJSON(ownship) : null), [ownship, showAircraft])

  // Trajectory: main line + 3 perpendicular tick marks (matches web)
  const trajectoryFC: FeatureCollection = useMemo(() => {
    if (!ownship || !showTrajectoryLine(ownship.speedKts, trajectoryThresholds, ownship.noAlt ? null : ownship.altFt, terrainFt)) {
      return { type: 'FeatureCollection', features: [] }
    }
    const { lat, lng, speedKts, trackDeg } = ownship
    const spd  = speedKts
    // Mark distances in NM
    const marks = trajectoryMode === 'time'
      ? [1, 3, trajectoryNm].map(min => (min / 60) * spd)
      : [1, 3, trajectoryNm]
    const tip     = advancePosition(lat, lng, trackDeg, marks[2])
    const perpBrg = (trackDeg + 90) % 360
    const TICK_WIDTHS = [0.08, 0.11, 0.14]  // half-width NM per tick
    const ticks = marks.map((distNm, i) => {
      const c     = advancePosition(lat, lng, trackDeg, distNm)
      const half  = TICK_WIDTHS[i]
      const left  = advancePosition(c.lat, c.lng, (perpBrg + 180) % 360, half)
      const right = advancePosition(c.lat, c.lng, perpBrg, half)
      return {
        type: 'Feature' as const,
        geometry: { type: 'LineString' as const, coordinates: [[left.lng, left.lat], [right.lng, right.lat]] },
        properties: { type: 'tick' },
      }
    })
    return {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature' as const,
          geometry: { type: 'LineString' as const, coordinates: [[lng, lat], [tip.lng, tip.lat]] },
          properties: { type: 'line' },
        },
        ...ticks,
      ],
    }
  }, [ownship, trajectoryNm, trajectoryMode, trajectoryThresholds, terrainFt])

  // Live altitude for the terrain-colour reference: in flight with the layer on only (on the ground the
  // reference altitude applies), in 100 ft steps with hysteresis so the memoized static layers do not see
  // every position tick (see terrainColorLiveAltFt). 0 = use terrainColorRefAltFt.
  const terrainAltRef = useRef<number | null>(null)
  terrainAltRef.current = terrainColorLiveAltFt(
    terrainAltRef.current, gpsPosition && !gpsPosition.noAlt ? gpsPosition.altFt : null, flyingActive && showTerrainColor)
  const ownAltFt = terrainAltRef.current ?? 0

  return (
    <View
      style={[StyleSheet.absoluteFill, { top: -bleedTop, bottom: -bleedBottom }]}
      onLayout={(e) => {
        const { width: w, height: h } = e.nativeEvent.layout
        const prev = mapSizeRef.current
        if (prev && Math.abs(prev.w - w) < 1 && Math.abs(prev.h - h) < 1) return
        // A resize (flying mode opens the profile / sim panel) makes the native map
        // report a camera change flagged as user interaction: not a pan.
        lastResizeAtRef.current = Date.now()
        mapSizeRef.current = { w, h }
        setMapSize({ w, h })
      }}
    >
      {mapMountable && (
      <Map
        key={`${mapRetryKey}-${basemapMode}`}
        ref={mapRef}
        style={StyleSheet.absoluteFill}
        onRegionDidChange={handleRegionChange}
        onRegionIsChanging={handleRegionChanging}
        mapStyle={basemapMode === 'satellite' ? SATELLITE_STYLE as any : getProtomapsStyle() as any}
        onPress={handleMapPress}
        onLongPress={handleMapLongPress}
        // See handleMapLoadFailure / styleLoaded doc comment above (landuse
        // mount-timing + OOM-triggered blank-basemap fix).
        onDidFinishLoadingStyle={() => { reportMapStyleLoaded(); setStyleLoaded(true) }}
        onDidFailLoadingMap={handleMapLoadFailure}
        // Drives the readyStage settle-detection above -- see that state's
        // doc comment (structural fix for the landuse/hillshade/contours
        // startup-mount race).
        onDidFinishRenderingMapFully={handleDidFinishRenderingMapFully}
        // Only needs to guard against the (now rare) case where the touch
        // grab in the overlay above didn't win the arena in time.
        dragPan={!dragging}
        logo={false}
        // Native attribution dialog disabled -- replaced by the custom
        // button/Modal below. See showAttribution state doc comment above.
        attribution={false}
        // MapLibre's own compass is off: CompassButton (MapScreen) replaces it.
        compass={false}
      >
        {showOwnPosition && <OwnPositionDot pos={gpsPosition} />}
        <Camera
          ref={cameraRef}
          // Preserve camera position across an auto-retry remount (key bump
          // above) instead of snapping back to DEFAULT_CENTER -- camStateRef
          // holds the last known position/zoom from onRegionDidChange, still
          // at its init default (Sweden-wide view) on a genuine first mount.
          initialViewState={{
            center: [camStateRef.current.lng, camStateRef.current.lat],
            zoom: camStateRef.current.zoom,
          }}
        />

        <StaticMapLayers
          hazard={hazardRef.current}
          aerodromesData={aerodromesData}
          aerodromesSource={aerodromesSource}
          obstaclePoints={obstaclePoints}
          landmarkPoints={landmarkPoints}
          airspaceCeilingFt={airspaceCeilingFt}
          airspaceData={airspaceData}
          atcClosedIcaos={atcClosedIcaos}
          atcOpenIcaos={atcOpenIcaos}
          basemapMode={basemapMode}
          contoursMounted={contoursMounted}
          countryArchives={countryArchives}
          mountedCountries={mountedCountries}
          groundZoomOn={groundZoomOn}
          pointTileCountries={pointTileCountries}
          airspaceTileCountries={airspaceTileCountries}
          airspaceArchives={airspaceArchives}
          airspaceDedupe={airspaceDedupe}
          hillshadeMounted={hillshadeMounted}
          landmarksData={landmarksData}
          landuseMounted={landuseMounted}
          navaidsData={navaidsData}
          notamHintFilter={notamHintFilter}
          notamHintTextExpr={notamHintTextExpr}
          obstaclesData={obstaclesData}
          runwayThresholdsData={runwayThresholdsData}
          runwayWindExpr={runwayWindExpr}
          runwaysData={runwaysData}
          aeroWaysData={aeroWaysData}
          showGlider={showGlider}
          showModel={showModel}
          showPara={showPara}
          showNra={showNra}
          showLfa={showLfa}
          showAerodromes={showAerodromes}
          showClassCtma={showClassCtma}
          showClassCtr={showClassCtr}
          showClassG={showClassG}
          showContours={showContours}
          showHillshade={showHillshade}
          showLandmarks={showLandmarks}
          showSummits={showSummits}
          metricHeights={metricHeights}
          showLanduse={showLanduse}
          hiddenBaseLayers={hiddenBaseLayers}
          showNavaids={showNavaids}
          showObstacles={showObstacles}
          distanceUnit={distanceUnit}
          showRestricted={showRestricted}
          showRunways={showRunways}
          showTerrainColor={showTerrainColor}
          showWaypoints={showWaypoints}
          showVfrWaypoints={showVfrWaypoints}
          showHoldings={showHoldings}
          showCircuits={showCircuits}
          detailsData={detailsData}
          terrainColorRefAltFt={terrainColorRefAltFt}
          waypointsData={waypointsData}
          ownAltFt={ownAltFt}
        />

        {profileCursorStore && <ProfileCursorLayer store={profileCursorStore} />}
        <NotamCoordinateLayer focus={notamCoordFocus} />

                {/* ── Past flight log track (Logs segment "View") ──── */}
        {pastTrack && pastTrack.length > 1 && (
          <GeoJSONSource
            id="past-track-src"
            data={pastTrackGeoJson ?? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { kind: 'track' }, geometry: { type: 'LineString', coordinates: pastTrack } }] }}
          >
            <Layer
              id="past-track-line"
              type="line"
              filter={['==', ['get', 'kind'], 'track']}
              paint={{ 'line-color': FLOWN_COLOR, 'line-width': 3, 'line-opacity': 0.85 }}
            />
            <Layer
              id="past-track-gap-line"
              type="line"
              filter={['==', ['get', 'kind'], 'gap']}
              paint={{ 'line-color': FLOWN_GAP_COLOR, 'line-width': 3, 'line-opacity': 0.9, 'line-dasharray': [1.5, 2] }}
            />
          </GeoJSONSource>
        )}

                {/* ── Trajectory line + tick marks ──────────────── */}
        {trajectoryFC.features.length > 0 && (
          <GeoJSONSource id="trajectory-src" data={trajectoryFC}>
            <Layer id="trajectory-line" type="line" filter={TRAJ_LINE_FILTER} paint={TRAJ_PAINT} />
            <Layer id="trajectory-ticks" type="line" filter={TRAJ_TICK_FILTER} paint={TRAJ_PAINT} />
          </GeoJSONSource>
        )}

        {/* Map Ruler — mirrors web's MapView.tsx ruler line + endpoint dots */}
        {rulerPoints && rulerPoints.length >= 1 && (
          <GeoJSONSource
            id="ruler-pts-src"
            data={{
              type: 'FeatureCollection',
              features: rulerPoints.map((p, i) => ({
                type: 'Feature' as const,
                geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] },
                properties: { label: i === 0 ? 'A' : 'B' },
              })),
            }}
          >
            <Layer
              id="ruler-pts-circle"
              type="circle"
              paint={{
                'circle-radius': 6,
                'circle-color': '#facc15',
                'circle-stroke-width': 2,
                'circle-stroke-color': '#000000',
              }}
            />
          </GeoJSONSource>
        )}
        {rulerPoints && rulerPoints.length === 2 && (
          <GeoJSONSource
            id="ruler-line-src"
            data={{
              type: 'FeatureCollection',
              features: [{
                type: 'Feature',
                geometry: { type: 'LineString', coordinates: rulerPoints.map((p) => [p.lng, p.lat]) },
                properties: {},
              }],
            }}
          >
            <Layer
              id="ruler-line"
              type="line"
              paint={{ 'line-color': '#facc15', 'line-width': 2, 'line-dasharray': [2, 2], 'line-opacity': 0.9 }}
            />
          </GeoJSONSource>
        )}

        {/* -- Traffic (ADS-B / OpenSky + FLARM / OGN) --------------------- */}
        {/* Two-layer design mirrors web's map-style.ts 'traffic-urgency-ring' +
            'traffic-symbols': a coloured proximity backdrop behind a
            category-specific aircraft silhouette (iconId pre-computed in
            useTraffic.ts via selectTrafficIcon()), replacing the earlier
            plain-circle-only rendering -- gliders, helicopters, balloons,
            parachutists, UAVs, and airliners now render distinctly instead
            of all being the same dot. */}
        {trafficStore && <TrafficLayer store={trafficStore} />}

        {/* ── Planned Route ──────────────────────────────── */}
        {waypoints.length >= 2 && (
          <>
          {/* Original legs being replaced, faded, while a point is dragged. */}
          {ghostLegs && (
            <GeoJSONSource id="route-ghost-src" data={ghostLegs}>
              <Layer
                id="route-ghost-line" type="line"
                paint={{ 'line-color': theme.accentMagenta, 'line-width': ROUTE_LINE_WIDTH, 'line-dasharray': [6, 3], 'line-opacity': 0.3 }}
              />
            </GeoJSONSource>
          )}
          <GeoJSONSource id="route-legs-src" data={routeLegs} onPress={onLegTap ? () => {} : undefined}>
            {/* Faint dark track under the dashes: keeps the route readable over
                pale terrain and over magenta/purple airspace outlines. */}
            <Layer
              key="route-legs-casing" id="route-legs-casing" type="line"
              paint={{ 'line-color': 'rgba(15,10,30,0.2)', 'line-width': ROUTE_CASING_WIDTH }}
            />
            <Layer
              key="route-legs-line" id="route-legs-line" type="line"
              paint={{ 'line-color': ['case', ['boolean', ['get', 'preview'], false], DRAG_ROUTE_COLOR, theme.accentMagenta], 'line-width': ROUTE_LINE_WIDTH, 'line-dasharray': [6, 3] }}
            />
            {/* In-flight unlocked leg: a wide glow under the dashes while
                it can be dragged. */}
            {unlockedLeg != null && (
              <Layer
                key="route-leg-unlocked" id="route-leg-unlocked" type="line"
                filter={['==', ['get', 'legIndex'], unlockedLeg]}
                paint={{ 'line-color': DRAG_ROUTE_COLOR, 'line-width': 12, 'line-opacity': 0.35 }}
              />
            )}
            {(onLegTap || onLegPress) && (
              <Layer
                key="route-legs-hit" id="route-legs-hit" type="line"
                paint={{ 'line-color': '#000000', 'line-opacity': 0.01, 'line-width': 22 }}
              />
            )}
          </GeoJSONSource>
          {/* Direction chevrons in their own source, fed from the route as
              it is (not the drag preview) minus the legs being changed: the
              chevrons on every other leg stay put while a point is dragged.
              Re-feeding the preview on every move re-placed all of them, so
              they jumped about along the whole route. */}
          <GeoJSONSource id="route-chevrons-src" data={chevronLegs}>
            {/* Direction chevrons along each leg. A text glyph placed along
                the line needs no image asset; keep-upright off so the
                chevron always points in the direction of flight. Skipped
                automatically on legs too short for the spacing. */}
            <Layer
              key="route-legs-dir" id="route-legs-dir" type="symbol"
              layout={{
                'symbol-placement': 'line', 'symbol-spacing': ROUTE_CHEVRON_SPACING_PX,
                'text-field': '>', 'text-size': 16, 'text-font': ['Noto Sans Medium'],
                'text-rotation-alignment': 'map', 'text-pitch-alignment': 'map', 'text-keep-upright': false,
                // Give way to the leg labels (upper layer, placed first);
                // never push anything else aside.
                'text-allow-overlap': false, 'text-ignore-placement': true, 'text-padding': 2,
              }}
              paint={{ 'text-color': theme.accentMagenta, 'text-halo-color': theme.surfaceBase, 'text-halo-width': 1.5 }}
            />
          </GeoJSONSource>
          </>
        )}

        {legLabelsFC && (
          <GeoJSONSource id="route-leg-labels-src" data={legLabelsFC}>
            {/* Three variants of the same label, richest on top: each is
                placed along the leg only if it fits the leg's on-screen
                length, and the collision rules hide the shorter ones under a
                longer one that was placed. Same scheme on web. */}
            {([['route-leg-labels-short', 'labelShort'], ['route-leg-labels-mid', 'labelMid'], ['route-leg-labels-full', 'labelFull']] as const).map(([id, prop]) => (
              <Layer
                key={id} id={id} type="symbol"
                layout={{
                  'symbol-placement': 'line-center',
                  'text-field': ['get', prop], 'text-font': ['Noto Sans Medium'], 'text-size': 11,
                  'text-rotation-alignment': 'map', 'text-pitch-alignment': 'map',
                  'text-offset': [0, -1.1],
                  // Claims its space so the direction chevrons underneath hide.
                  'text-allow-overlap': false, 'text-ignore-placement': false, 'text-padding': 2,
                }}
                paint={{ 'text-color': '#ffffff', 'text-halo-color': '#8b14b0', 'text-halo-width': 1.5 }}
              />
            ))}
          </GeoJSONSource>
        )}

        {/* Live drag preview (legs to the would-be point, drop ring, snap name). */}
        <RouteDragPreviewLayer store={dragPreviewStore} waypoints={waypoints} />

        {waypoints.length >= 1 && (
          <GeoJSONSource id="route-pts-src" data={routePoints} onPress={onWaypointMove ? () => {} : undefined}>
            <Layer
              key="route-pts-casing" id="route-pts-casing" type="circle"
              paint={{
                'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, ['case', ['get', 'endpoint'], 11, 0], 8, 11],
                'circle-color': 'rgba(0,0,0,0)',
                'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 6, ['case', ['get', 'endpoint'], 1.5, 0], 8, 1.5],
                'circle-stroke-color': 'rgba(15,10,30,0.7)',
              }}
            />
            <Layer
              key="route-pts-circle" id="route-pts-circle" type="circle"
              // Hollow ring: a snapped point's own symbol (aerodrome, navaid,
              // VRP) stays visible inside it; a free point shows just the
              // ring. Same on web.
              // Intermediate points vanish on an overview (below zoom 7); the
              // start/end rings always show.
              paint={{
                'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, ['case', ['get', 'endpoint'], 9, 0], 8, 9],
                'circle-color': '#ffffff', 'circle-opacity': 0.15,
                'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 6, ['case', ['get', 'endpoint'], 2.5, 0], 8, 2.5],
                'circle-stroke-color': theme.accentMagenta,
              }}
            />
            {/* The route is being extended from its last point. */}
            {(extendingEnd || selectedPoint != null) && (
              <Layer
                key="route-end-selected" id="route-end-selected" type="circle"
                filter={['==', ['get', 'wpIndex'], extendingEnd ? waypoints.length - 1 : (selectedPoint ?? -1)]}
                paint={{ 'circle-radius': 15, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-width': 3, 'circle-stroke-color': DRAG_ROUTE_COLOR }}
              />
            )}
            <Layer
              key="route-pts-label" id="route-pts-label" type="symbol"
              // Zoomed out, only the start/end names are drawn; from zoom 8 only
              // free points (WP1...) get a label here: a snapped point (aerodrome,
              // navaid, VRP) already carries its own label from zoom 8, so a
              // second one would just duplicate it.
              layout={{ 'text-field': ['step', ['zoom'], ['case', ['get', 'endpoint'], ['get', 'name'], ''], 8, ['case', ['get', 'snapped'], '', ['get', 'name']]], 'text-size': 11, 'text-offset': [0, -1.6], 'text-font': ['Noto Sans Medium'] }}
              paint={{ 'text-color': theme.accentMagenta, 'text-halo-color': theme.surfaceBase, 'text-halo-width': 1.5 }}
            />
          </GeoJSONSource>
        )}

        {/* ── Flown trail (active flight log) ─────────────────────────
            Above the route (flying on track would hide it under the route
            line), below user waypoints, NOTAMs, traffic and the aircraft.
            Same colours as a viewed log; recording gaps dashed. Always
            mounted (empty when off): re-adding a removed source id is
            fragile in MapLibre Native. */}
        <GeoJSONSource id="live-trail-src" data={liveTrailFC ?? EMPTY_FC}>
          <Layer
            id="live-trail-line"
            type="line"
            filter={['==', ['get', 'kind'], 'track']}
            layout={{ 'line-cap': 'round', 'line-join': 'round' }}
            paint={{ 'line-color': FLOWN_COLOR, 'line-width': 3, 'line-opacity': 0.85 }}
          />
          <Layer
            id="live-trail-gap-line"
            type="line"
            filter={['==', ['get', 'kind'], 'gap']}
            paint={{ 'line-color': FLOWN_GAP_COLOR, 'line-width': 3, 'line-opacity': 0.9, 'line-dasharray': [1.5, 2] }}
          />
        </GeoJSONSource>

        {/* Saved places, NOTAM areas / points, Daily Use Plan areas and the wind arrows: one memoized block
            (OverlaySources), so a position tick does not re-send their GeoJSON to the native map. */}
        <OverlaySources
          userWaypointsFC={userWaypointsFC}
          notamCirclesFC={notamCirclesFC}
          notamMatchedAirspaceFC={notamMatchedAirspaceFC}
          dupActiveAirspaceFC={dupActiveAirspaceFC}
          notamPolygonsFC={notamPolygonsFC}
          notamObstaclesFC={notamObstaclesFC}
          notamPointsFC={notamPointsFC}
          notamPointsSourceRef={notamPointsSourceRef}
          windGridFC={windGridFC}
          showWind={showWind}
        />
        {/* ── Aircraft position ──────────────────────────── */}
        {/* One image set for the map's lifetime (mapImages): a new object per render made Images resolve every asset
            again and hand the native map a new image list on every position fix. */}
        <Images images={mapImages(() => ({
          'aircraft-icon':    require('../../assets/aircraft_icons/cessna.png'),
          [NSA_HATCH_IMAGE]:  require('../../assets/poi_icons/nsa-hatch.png'),
          'wind-barb-0':      require('../../assets/poi_icons/wind-barb-0.png'),
          'wind-barb-5':      require('../../assets/poi_icons/wind-barb-5.png'),
          'wind-barb-10':     require('../../assets/poi_icons/wind-barb-10.png'),
          'wind-barb-15':     require('../../assets/poi_icons/wind-barb-15.png'),
          'wind-barb-20':     require('../../assets/poi_icons/wind-barb-20.png'),
          'wind-barb-25':     require('../../assets/poi_icons/wind-barb-25.png'),
          'wind-barb-30':     require('../../assets/poi_icons/wind-barb-30.png'),
          'wind-barb-35':     require('../../assets/poi_icons/wind-barb-35.png'),
          'wind-barb-40':     require('../../assets/poi_icons/wind-barb-40.png'),
          'wind-barb-45':     require('../../assets/poi_icons/wind-barb-45.png'),
          'wind-barb-50':     require('../../assets/poi_icons/wind-barb-50.png'),
          'wind-barb-55':     require('../../assets/poi_icons/wind-barb-55.png'),
          'wind-barb-60':     require('../../assets/poi_icons/wind-barb-60.png'),
          'wind-barb-65':     require('../../assets/poi_icons/wind-barb-65.png'),
          'wind-barb-70':     require('../../assets/poi_icons/wind-barb-70.png'),
          'wind-barb-75':     require('../../assets/poi_icons/wind-barb-75.png'),
          'wind-barb-80':     require('../../assets/poi_icons/wind-barb-80.png'),
          'wind-barb-85':     require('../../assets/poi_icons/wind-barb-85.png'),
          'wind-barb-90':     require('../../assets/poi_icons/wind-barb-90.png'),
          'wind-barb-95':     require('../../assets/poi_icons/wind-barb-95.png'),
          'wind-barb-100':    require('../../assets/poi_icons/wind-barb-100.png'),
          // power-line pylons of the basemap stack (@2x/@3x carry the scale: scripts/gen-pylon-icon.mjs)
          [PYLON_IMAGE]:      require('../../assets/poi_icons/power-pylon.png'),
          [WINDSOCK_IMAGE]:   require('../../assets/poi_icons/ad-windsock.png'),
          [OSM_HELIPAD_IMAGE]: require('../../assets/poi_icons/osm-helipad.png'),
          [OSM_MODEL_FIELD_IMAGE]: require('../../assets/poi_icons/osm-model-field.png'),
          [PARACHUTING_IMAGE]: require('../../assets/poi_icons/ad-act-para.png'),
          [MODEL_FLYING_IMAGE]: require('../../assets/poi_icons/ad-act-model.png'),
          'obs-wind-turbine': require('../../assets/poi_icons/obs-wind-turbine.png'),
          'obs-tower':        require('../../assets/poi_icons/obs-tower.png'),
          'obs-chimney':      require('../../assets/poi_icons/obs-chimney.png'),
          'obs-building':     require('../../assets/poi_icons/obs-building.png'),
          'obs-other':        require('../../assets/poi_icons/obs-other.png'),
          // in the warning colours (hazardIconImage)
          'obs-wind-turbine-red': require('../../assets/poi_icons/obs-wind-turbine-red.png'),
          'obs-wind-turbine-amber': require('../../assets/poi_icons/obs-wind-turbine-amber.png'),
          'obs-tower-red': require('../../assets/poi_icons/obs-tower-red.png'),
          'obs-tower-amber': require('../../assets/poi_icons/obs-tower-amber.png'),
          'obs-chimney-red': require('../../assets/poi_icons/obs-chimney-red.png'),
          'obs-chimney-amber': require('../../assets/poi_icons/obs-chimney-amber.png'),
          'obs-building-red': require('../../assets/poi_icons/obs-building-red.png'),
          'obs-building-amber': require('../../assets/poi_icons/obs-building-amber.png'),
          'obs-water-tower-red': require('../../assets/poi_icons/obs-water-tower-red.png'),
          'obs-water-tower-amber': require('../../assets/poi_icons/obs-water-tower-amber.png'),
          'obs-other-red': require('../../assets/poi_icons/obs-other-red.png'),
          'obs-other-amber': require('../../assets/poi_icons/obs-other-amber.png'),
          'lmk-church':       require('../../assets/poi_icons/lmk-church.png'),
          'lmk-mast':         require('../../assets/poi_icons/lmk-mast.png'),
          'lmk-windmill':     require('../../assets/poi_icons/lmk-windmill.png'),
          'lmk-water-tower':  require('../../assets/poi_icons/lmk-water-tower.png'),
          'lmk-chimney':      require('../../assets/poi_icons/lmk-chimney.png'),
          'lmk-lighthouse':   require('../../assets/poi_icons/lmk-lighthouse.png'),
          'lmk-floodlight':   require('../../assets/poi_icons/lmk-floodlight.png'),
          'nav-vor':          require('../../assets/poi_icons/nav-vor.png'),
          'nav-ndb':          require('../../assets/poi_icons/nav-ndb.png'),
          'wp-mrp':           require('../../assets/poi_icons/wp-mrp.png'),
          'wp-rp':            require('../../assets/poi_icons/wp-rp.png'),
          'wp-hold':          require('../../assets/poi_icons/wp-hold.png'),
          'ad-airport':       require('../../assets/poi_icons/ad-airport.png'),
          'ad-heliport':      require('../../assets/poi_icons/ad-heliport.png'),
          'ad-civ-hard':      require('../../assets/poi_icons/ad-civ-hard.png'),
          'ad-civ-soft':      require('../../assets/poi_icons/ad-civ-soft.png'),
          'ad-civ-none':      require('../../assets/poi_icons/ad-civ-none.png'),
          'ad-civ-open-hard': require('../../assets/poi_icons/ad-civ-open-hard.png'),
          'ad-civ-open-soft': require('../../assets/poi_icons/ad-civ-open-soft.png'),
          'ad-civ-open-none': require('../../assets/poi_icons/ad-civ-open-none.png'),
          'ad-mil-hard':      require('../../assets/poi_icons/ad-mil-hard.png'),
          'ad-mil-soft':      require('../../assets/poi_icons/ad-mil-soft.png'),
          'ad-mil-none':      require('../../assets/poi_icons/ad-mil-none.png'),
          'ad-joint-hard':    require('../../assets/poi_icons/ad-joint-hard.png'),
          'ad-joint-soft':    require('../../assets/poi_icons/ad-joint-soft.png'),
          'ad-joint-none':    require('../../assets/poi_icons/ad-joint-none.png'),
          'ad-minor-hard':    require('../../assets/poi_icons/ad-minor-hard.png'),
          'ad-minor-soft':    require('../../assets/poi_icons/ad-minor-soft.png'),
          'ad-minor-none':    require('../../assets/poi_icons/ad-minor-none.png'),
          'ad-glider-hard':require('../../assets/poi_icons/ad-glider-hard.png'),
          'ad-glider-soft':require('../../assets/poi_icons/ad-glider-soft.png'),
          'ad-glider-none':require('../../assets/poi_icons/ad-glider-none.png'),
          'ad-ulm-hard': require('../../assets/poi_icons/ad-ulm-hard.png'),
          'ad-ulm-soft': require('../../assets/poi_icons/ad-ulm-soft.png'),
          'ad-ulm-none': require('../../assets/poi_icons/ad-ulm-none.png'),
          'ad-closed':        require('../../assets/poi_icons/ad-closed.png'),
          'ad-letter-g':      require('../../assets/poi_icons/ad-letter-g.png'),
          'ad-letter-m':      require('../../assets/poi_icons/ad-letter-m.png'),
          [OSM_STRIP_IMAGE]:  require('../../assets/poi_icons/ad-osm.png'),
          'ad-heliport-mil':  require('../../assets/poi_icons/ad-heliport-mil.png'),
          // Traffic silhouettes -- id-for-id parity with web's TRAFFIC_ICON_ENTRIES
          // (apps/web/src/utils/trafficIcons.ts), pre-rasterized by
          // scripts/gen-aircraft-icons.mjs since native can't recolor SVGs
          // at runtime. Selection logic (category+speed -> id) lives in
          // src/utils/trafficIcons.ts, applied in useTraffic.ts.
          'traffic-icon-a0':      require('../../assets/aircraft_icons/traffic-icon-a0.png'),
          'traffic-icon-a7':      require('../../assets/aircraft_icons/traffic-icon-a7.png'),
          'traffic-icon-b1':      require('../../assets/aircraft_icons/traffic-icon-b1.png'),
          'traffic-icon-b2':      require('../../assets/aircraft_icons/traffic-icon-b2.png'),
          'traffic-icon-b3':      require('../../assets/aircraft_icons/traffic-icon-b3.png'),
          'traffic-icon-b4':      require('../../assets/aircraft_icons/traffic-icon-b4.png'),
          'traffic-icon-c0':      require('../../assets/aircraft_icons/traffic-icon-c0.png'),
          'traffic-icon-cessna':  require('../../assets/aircraft_icons/traffic-icon-cessna.png'),
          'traffic-icon-learjet': require('../../assets/aircraft_icons/traffic-icon-learjet.png'),
          'traffic-icon-dh8a':    require('../../assets/aircraft_icons/traffic-icon-dh8a.png'),
          'traffic-icon-crjx':    require('../../assets/aircraft_icons/traffic-icon-crjx.png'),
          'traffic-icon-a320':    require('../../assets/aircraft_icons/traffic-icon-a320.png'),
          'traffic-icon-b737':    require('../../assets/aircraft_icons/traffic-icon-b737.png'),
          'traffic-icon-b747':    require('../../assets/aircraft_icons/traffic-icon-b747.png'),
          'traffic-icon-a380':    require('../../assets/aircraft_icons/traffic-icon-a380.png'),
          'traffic-icon-f15':     require('../../assets/aircraft_icons/traffic-icon-f15.png'),
        }))} />

        {aircraftFC && (
          <GeoJSONSource id="aircraft-src" data={aircraftFC}>
            <Layer id="aircraft-symbol" type="symbol" layout={AIRCRAFT_LAYOUT} />
          </GeoJSONSource>
        )}

        {/* Per-waypoint native drag targets — must be children of <Map>
            (ViewAnnotation is positioned/managed by the native map SDK
            itself, not by RN's view/touch layout system) so drag touches
            are owned natively and never race the map's own pan/pinch/long-
            press recognizers. A prior PanResponder-sibling-overlay approach
            never received touches at all: MapLibreGLSurfaceView intercepts
            all touch input before it reaches JS gesture responders on
            sibling views (see AGENTS.md "MapLibre RN — touch interception").
            Long-press-for-popup and normal map pan continue to work
            everywhere except exactly on a waypoint's small drag handle. */}
        {onWaypointMove && waypoints.map((wp, i) => pointEditable(i) && (
          <WaypointDragAnnotation
            key={`${i}-${handleNonce}`}
            wpIndex={i}
            // The native view follows the finger by itself while dragged.
            lat={wp.lat}
            lng={wp.lng}
            onGrab={grabPoint}
            onMove={moveDrag}
            onRelease={releaseDrag}
          />
        ))}

        {/* Leg-midpoint drag-insert handles — non-filled circle at the
            midpoint of every leg. Mirrors web's route-midpoints-layer.
            Rendered unconditionally per-leg (like WaypointDragAnnotation
            above) — the native SDK owns the visual position while a drag is
            in progress regardless of the lngLat prop we pass on re-render,
            so there's no need to hide/swap the active one. */}
        {onLegInsert && waypoints.length >= 2 && legMidpointWps.slice(0, -1).map((from, i) => {
          if (!legEditable(i)) return null
          const to = legMidpointWps[i + 1]
          return (
            <LegMidpointAnnotation
              key={`${i}-${handleNonce}`}
              legIndex={i}
              lat={(from.lat + to.lat) / 2}
              lng={(from.lng + to.lng) / 2}
              onGrab={startLegDrag}
              onMove={moveLegDrag}
              onRelease={releaseLegDrag}
            />
          )
        })}
      </Map>
      )}

      {/* Status pill (bottom-right): (i) attribution button, airspace altitude
          filter, scale bar and 1:N ratio -- same content as web's MapInfoBar.
          The (i) replaces MapLibre Native's own button/dialog, which drops all
          but one source's credit on Android. */}
      <MapInfoBar
        ref={infoBarRef}
        bottomOffset={bleedBottom}
        rightOffset={overlayRight}
        above={mapCornerSlot}
        ceilingFt={airspaceCeilingFt}
        windLabel={showWind ? windLabel : undefined}
        windSurface={windSurface}
        onToggleWindSurface={onToggleWindSurface}
        notamStatus={notamStatus}
        distanceUnit={distanceUnit}
        initialCamera={{ lat: camStateRef.current.lat, zoom: camStateRef.current.zoom }}
        onInfoPress={() => setShowAttribution(true)}
      />
      <NativeSheet
        isPresented={showAttribution}
        onDismiss={() => setShowAttribution(false)}
        title="Map data & attribution"
        testID="attribution-sheet"
        contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 24 }}
      >
        {[...ATTRIBUTION_SOURCES, FULL_CREDITS_LINK].map((s) => (
          <TouchableOpacity
            key={s.name}
            style={attributionStyles.row}
            onPress={() => Linking.openURL(s.url)}
          >
            <Text style={attributionStyles.rowName}>{s.name}</Text>
            <Text style={attributionStyles.rowNote}>{s.note}</Text>
          </TouchableOpacity>
        ))}
      </NativeSheet>

    </View>
  )
})
