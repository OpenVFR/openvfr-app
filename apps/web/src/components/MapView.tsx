import { carryLegOverrides, legOverridesWithout } from '@open-vfr/shared/legOverrides'
import { isOwnTraffic, trafficUrgency } from '@open-vfr/shared/trafficState'
import { trackToGeoJson, liveTrailGeoJson } from '@open-vfr/shared/flightLogStats'
import { flightLogProfile, flownCoordinateAt, flownPointAt } from '@open-vfr/shared/flightLogProfile'
import { parseLogRoute, type FlightLogRoute } from '@open-vfr/shared/flightLogRoute'
import { FLOWN_COLOR, FLOWN_GAP_COLOR } from '@open-vfr/shared/radarStyle'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as maplibregl from 'maplibre-gl'
import { createPortal } from 'react-dom'
import AutoFlyPrompt from './AutoFlyPrompt'
import { useThrottledValue } from '../hooks/useThrottledValue'
import { useStableProps } from '../hooks/useStableProps'
import { useAutoFlyDetect } from '../hooks/useAutoFlyDetect'
import { autoFlyThresholds, showTrajectoryLine, AUTO_FLY_RECENT_FLIGHT_MS } from '@open-vfr/shared/autoFlyDetect'
import { useRecentlyEnded } from '../hooks/useRecentlyEnded'
import { iasToTas } from '@open-vfr/shared/airspeed'
import MapToolbar, { type ToolGroupDef, type ToolItem } from './MapToolbar'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  IconCurrentLocation, IconCurrentLocationFilled, IconHome, IconPlaneDeparture, IconPlaneArrival,
  IconRulerMeasure, IconSearch, IconNews, IconMapPinPlus, IconBadge3d,
  IconZoomScan, IconArrowBigRight, IconX } from '@tabler/icons-react'

// Map control button glyphs (Tabler Icons). The imperative MapLibre buttons
// take innerHTML, hence static markup; MapToolbar takes the elements directly.
const CTRL_ICON = { size: 18, stroke: 2 } as const
const LOCATE_ICON_SVG         = renderToStaticMarkup(<IconCurrentLocation {...CTRL_ICON} />)
const LOCATE_ON_ICON_SVG      = renderToStaticMarkup(<IconCurrentLocationFilled {...CTRL_ICON} />)

import type { GeoJSONSource, ExpressionSpecification } from 'maplibre-gl'
// MapLibre v6 is ESM-only and locates its worker via a computed
// `new URL('./maplibre-gl-worker.mjs', import.meta.url)` inside its own
// source — Rollup/Vite can't statically analyze that, so the worker chunk
// never gets emitted to dist/assets/. The browser then requests a
// nonexistent /assets/maplibre-gl-worker.mjs at runtime, which a typical
// SPA-fallback static host serves as index.html instead of a 404 —
// producing a "non-JavaScript MIME type" module-script error. Explicitly
// importing the worker with `?worker&url` routes it through Vite's worker
// plugin so the file (plus its shared-chunk deps) is actually emitted, and
// wiring maplibregl.setWorkerUrl() points MapLibre at the real emitted path.
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
maplibregl.setWorkerUrl(maplibreWorkerUrl)
import 'maplibre-gl/dist/maplibre-gl.css'
import { ACTIVE_AREA_FILL_OPACITY, DAILY_USE_PLAN_COLOR, NOTAM_COLOR } from '@open-vfr/shared/airspaceColors'
import {
  getMapStyle,
  COUNTRY_GEOJSON_SOURCES,
  DEFAULT_REGION,
  LAYER_GROUPS,
  AIRSPACE_BASE_FILTERS,
  buildAltitudeFilter,
  AVIATION_LABEL_LAYERS,
  AIRSPACE_BORDER_WIDTHS,
  getBasemapSource,
  getLanduseSource,
  getHillshadeSource,
  getContoursSource,
} from '../styles/map-style'
import { addCountryToMap, layersWithBaseId, PYLON_IMAGE, pylonImage } from '../styles/basemapStack'
import { AERODROME_ACTIVITY_SOURCE, aerodromeActivityPoints } from '@open-vfr/shared/aerodromeSymbol'
import { K_COUNTRIES_AVAILABLE } from '../utils/countryData'

import { buildRunwayWindHighlight, effectiveMagBrg, type RunwayWindEnd } from '@open-vfr/shared/runwayWind'
import { withTimeout } from '@open-vfr/shared/promiseTimeout'
import { computeAtcStatus, isNotamAtcRelated, isNotamHoursChangeRelated, type HoursEntry as AtcHoursEntry } from '@open-vfr/shared/atcStatus'
import { sunriseSunset } from '@open-vfr/shared/sunCalc'
import { chooseSnapTarget, sortSnapCandidates, snapHintText, neighbourAtDrop } from '@open-vfr/shared/snapChoice'
import { navigatingLeg, routeDirect, samePoint, directActionKind, DIRECT_ACTION_LABELS, presentPositionName, LEG_UNLOCK_MS } from '@open-vfr/shared/routeNavigation'
import { AERODROME_COLORS } from '@open-vfr/shared/featureColors'
import { fetchAerodromeNotamTexts, type NotamItem } from '@open-vfr/shared/fetchNotam'
import { API_BASE_URL } from '../utils/env'
import { useChartAccessGuard, useChartsEnabled } from '../utils/charts'
import ChartOverlay from './ChartOverlay'
import AerodromeDetailsLayer from './AerodromeDetailsLayer'
import ChartViewer from './ChartViewer'
import { type AerodromeFeatureProps } from './AerodromePopup'
import { registerObstacleImages } from '../utils/obstacleIcons'
import { registerLandmarkImages } from '../utils/landmarkIcons'
import { registerNsaHatch } from '../utils/nsaHatch'
import { registerAerodromeImages } from '../utils/aerodromeIcons'
import { registerNavaidImages } from '../utils/navaidIcons'
import { registerWindBarbIcon, registerAllWindBarbIcons } from '../utils/windBarbIcons'
import { useWindGrid } from '../hooks/useWindGrid'
import { windOverlayAltitude } from '@open-vfr/shared/windGrid'
import { type AirspaceFeature, type AirspaceSubject, type RegionalNotamHit, airspaceRowKey, notamRowKey } from './AirspacePopup'
import { queryAirspaceAtPoint } from '@open-vfr/shared/airspaceQuery'
import { EUROPEAN_REGIONS } from '@open-vfr/shared/regions'
import {
  countryDatasetSource, loadCountryGeojson, prefetchCountryFiles, onActiveCountriesChange, onCountryDataRetry, setActiveCountries, getServedCountries,
  onServedCountriesChange, setSafetyCountries, getSafetyCountries, getActiveCountries, onSafetyCountriesChange,
} from '@open-vfr/shared/countryData'
import { baseLayerId, idsWithClones, syncPointTiles, withTileClones, POINT_TILE_SOURCES } from '../utils/pointTiles'
import { setSummitUnits, syncSummits } from '../utils/summitTiles'
import { scopeSets, countriesNearView } from '@open-vfr/shared/countryScope'
import { holdCells, trafficCells } from '@open-vfr/shared/trafficCells'
import { useActiveCountries } from '../utils/countryData'
import { snapIconName, formatObstacleName, formatLandmarkName, obstacleWaypointName, landmarkKind } from '@open-vfr/shared/snapLabels'
import { type PointFeature, pointAirspaceSubject } from './FeaturePopup'
import { localAreaInfo } from '@open-vfr/shared/aerodromeDetails'
import { aerodromeId } from '@open-vfr/shared/aerodromeId'
import { chooseRunwayEndOnMap, useCircuitFocus } from '../utils/aerodromeDetails'
import { DETAIL_TAP_EDGE_LAYERS, DETAIL_TAP_FILL_LAYERS } from '@open-vfr/shared/aerodromeDetailsStyle'
import type { WhatsHereItem, RouteAction } from './WhatsHerePopup'
import SnapPicker, { type SnapCandidate } from './SnapPicker'
import RouteEditBanner from './RouteEditBanner'
import UnreviewedBanner from './UnreviewedBanner'
import MapDataNotice from './MapDataNotice'
import VirtualRadar from './VirtualRadar'
import VrResizeGrip from './VrResizeGrip'
import RulerSummaryStrip from './RulerSummaryStrip'
import { useWeatherAlongRoute } from '../hooks/useWeatherAlongRoute'
import { tafChangeIcaos } from '@open-vfr/shared/parseTaf'
import { useVicinityAerodromes } from '../hooks/useVicinityAerodromes'
import { useNearbyFrequencies } from '../hooks/useNearbyFrequencies'
import VicinityBriefPanel from './VicinityBriefPanel'
import { useGpsVerticalSpeed } from '../hooks/useGpsVerticalSpeed'
import {
  recenterNeeded, chooseAutoZoom, createFocusTracker, distNm,
  FOLLOW_RETURN_MS, followCountdownSecs, followOffset, zoomForScale, AIRBORNE_KTS, type FollowSnapshot,
  createStopTracker, nearAnyPoint, AT_AERODROME_NM, AUTO_ZOOM_CLOSEST_SCALE, TAXI_SCALE, STOPPED_KTS,
} from '@open-vfr/shared/followZoom'
import LivePlogPanel from './LivePlogPanel'
import WpActionMenu from './WpActionMenu'
import LegActionMenu from './LegActionMenu'
import SideDrawer from './SideDrawer'
import ProfilePanel from './ProfilePanel'
import type { RouteWaypoint } from '../utils/routeCalc'
import { magneticBearingDeg, bearingDeg, advancePosition } from '../utils/routeCalc'
import { legLabelVariants } from '@open-vfr/shared/legLabels'
import { usePersistedRoute, waitForSavedRoute } from '../db/useRouteDb'
import { isRouteDirty } from '@open-vfr/shared/routeDirty'
import { useHomeAirfield, useUnits, useAlternate, useTheme, useAutoZoom, useMapOrientation, useCruiseMapScale, useTrajectoryMode, useAirspaceWarnLookahead, useAirspaceWarnVerticalFt, useTerrainColoring, useTrafficVertFilter, useLayerVisibility, useAirspaceCeiling, useSelectedAircraftId, useParkTimeout, useAutoFlyMode, useRecordSimulatedFlights, useAlertBanners, useFlownTrail, useView3dSettings } from '../db/useSettings'
import { useAircraftProfiles } from '../db/useAircraftProfiles'
import { useUserWaypoints } from '../db/useUserWaypoints'
import { nextPlaceName } from '../utils/places'
import { getDb, type TrackPoint, type LegOverride } from '../db'
import { distanceNm } from '../utils/routeCalc'
import { distanceAlongRouteNm, coordinateAlongRouteNm, routeCrossTrackNm } from '@open-vfr/shared/virtualRadarCalc'
import { fetchWind, windLevelFor, type WindAloft } from '@open-vfr/shared/fetchWind'
import { aircraftIconUrl, registerAircraftImageFromSvg } from '../utils/aircraftIcon'
import { buildTerrainColorExpr } from '../utils/terrainColor'
import { useLivePlog } from '../hooks/useLivePlog'
import { useGoFlying } from '../hooks/useGoFlying'
import { useNearestFeature, type TrackedPoint } from '../hooks/useNearestFeature'
import { useAirspaceWarnings } from '../hooks/useAirspaceWarnings'
import { useTerrainElevation } from '../hooks/useTerrainElevation'
import { observeGroundSample } from '@open-vfr/shared/gpsAltitudeReference'
import { useAutoCruiseLevel } from '../hooks/useAutoCruiseLevel'
import { useAirspaceNotifications } from '../hooks/useAirspaceNotifications'
import { useObstructionWarnings } from '../hooks/useObstructionWarnings'
import { useAirfieldProximity } from '../hooks/useAirfieldProximity'
import { useFlightLog } from '../hooks/useFlightLog'
import { useTraffic } from '../hooks/useTraffic'
import { useShownRegionalNotams } from '../hooks/useRegionalNotams'
import { notamListStatus } from '@open-vfr/shared/notamView'
import { usePlannedNotamPeriod } from '../hooks/usePlannedNotamPeriod'
import { useCountries } from '../hooks/useCountries'
import { usePassivePosition, readLastPosition, geolocationAlreadyGranted } from '../hooks/usePassivePosition'
import { useNotamVfrOnly } from '../hooks/useNotamPrefs'
import { isIfrOnly } from '@open-vfr/shared/notamRelevance'
import { getNotamCoordinateFocus, subscribeNotamCoordinateFocus, clearNotamCoordinateFocus } from '@open-vfr/shared/notamCoordinateFocus'
import { notamRegionsFor, regionsForIcaos } from '@open-vfr/shared/notamRegionScope'
import { useNotamWarnings } from '../hooks/useNotamWarnings'
import { useNotamNotifications } from '../hooks/useNotamNotifications'
import { useNotamAirspaceMatch } from '../hooks/useNotamAirspaceMatch'
import { useDailyUsePlanAreas } from '../hooks/useDailyUsePlanAreas'
import { notamMapFeatures, matchedAirspaceFeatures, notamsInWindow, NOTAM_MAP_HORIZON_MS, NOTAM_OBSTACLE_MIN_ZOOM } from '@open-vfr/shared/notamMapLayers'
import { makeCirclePolygon } from '@open-vfr/shared/geoCircle'
import { registerTrafficIcons, selectTrafficIcon } from '../utils/trafficIcons'
import { rankTapCandidates, tapSlopPx } from '@open-vfr/shared/tapPick'
import { trimPreroll } from '@open-vfr/shared/flightLogPreroll'
import { nextPathAhead, pathAheadLegOverrides, type PathAheadState } from '@open-vfr/shared/pathAhead'
import GoFlyingPanel from './GoFlyingPanel'
import type { MissingAlertData } from '@open-vfr/shared/alertStack'
import { NotificationCenter } from './NotificationCenter'
import AirfieldBriefPanel from './AirfieldBriefPanel'
import DirectToPanel from './DirectToPanel'
import FeatureCard, { type ActiveInfo } from './FeatureCard'
import FindDestPanel from './FindDestPanel'
import { useAirfieldBrief } from '../hooks/useAirfieldBrief'
import { useAerodromeWxHighlight } from '../hooks/useAerodromeWxHighlight'
import { useDataManifest } from '../hooks/useDataManifest'
import { useOnlineStatus } from '../hooks/useOnlineStatus'
import type { AuthState } from '../hooks/useAuth'
import type { FlyingMode, MapOrientation, GpsPosition } from '../utils/gpsTypes'
import { TILES_BASE_URL } from '../utils/env'
import { crashedWith, crashNotice, tileCacheZoomLevels, watchHeavy, type HeavyFeature } from '../utils/memoryGuard'
import { waitForTileManifest, onTileManifestChanged } from '@open-vfr/shared/tileManifest'
import { groupCount, groupSplitZoom, groupTop, hazardFilter, hazardIconImage, hazardLevel, obstacleMapLabel, type HazardLevel } from '@open-vfr/shared/pointSymbolStyle'
import { parseMapLink, hasMapLink, stripMapLinkParams } from '@open-vfr/shared/deepLink'
import css from './MapView.module.css'
import MapInfoBar from './MapInfoBar'
import MapCompass from './MapCompass'
import { standsStill } from '../map3d/standing'
import Scene3dView, { Scene3dFailed } from '../map3d/Scene3dView'
import { formatNumber } from '@open-vfr/shared/formatNumber'
import { truePosition } from '@open-vfr/shared/symbolDeclutter'
import { glideReachNm } from '@open-vfr/shared/findDestination'

/**
 * Countries whose basemap + landuse archives the style draws: every served
 * country (the /api/countries list cached by useCountries) + the active one.
 * Each archive is cut at its country's border and a PMTiles source only fetches
 * tiles inside its bounds, so drawing all of them costs a header each.
 * VITE_BASEMAP_COUNTRIES (comma list) overrides, for local tests.
 * Read once at map creation: a changed list applies at the next reload.
 */
function mapCountries(active: string): string[] {
  const override = (import.meta.env.VITE_BASEMAP_COUNTRIES as string | undefined)?.split(',').map((c) => c.trim().toLowerCase()).filter(Boolean)
  if (override?.length) return [...new Set([active, ...override])]
  try {
    const list = JSON.parse(localStorage.getItem(K_COUNTRIES_AVAILABLE) ?? '[]') as { code?: string }[]
    return [...new Set([active, ...list.map((c) => (c.code ?? '').toLowerCase()).filter(Boolean)])]
  } catch {
    return [active]
  }
}

// MapLibre layer IDs we listen to for aerodrome clicks.
// All layers that reference the ofm-aerodromes source.
const AERODROME_LAYERS = ['aerodromes-icon', 'aerodromes-letter', 'aerodromes-label']

/** Finest tiles of the own aircraft, its trajectory and the runway centrelines ahead: about 1 m precise, and few tiles to rebuild for each position. */
const OWN_SHIP_MAXZOOM = 12

// ── Glide range circle helper ─────────────────────────────────────────────
// Returns a GeoJSON Polygon approximating a circle of `radiusNm` NM centered
// at `lat/lng`.  Used for the glide-range ring layer.
// makeCirclePolygon now lives in @open-vfr/shared/geoCircle -- promoted
// there once native needed the identical math for its own NOTAM circle
// layer, rather than duplicating it a second time.

// Extracts the outer ring [[lng,lat]…] from a queried NOTAM feature's own
// geometry, for the AirspacePopup shape thumbnail — works for both the
// synthesized circle Polygon and a real-geometry Polygon/MultiPolygon;
// Point geometry (individual marker, no area) returns undefined so
// PolygonThumb falls back to its plain-square placeholder.
function notamGeometryRing(geom: GeoJSON.Geometry): number[][] | undefined {
  if (geom.type === 'Polygon') return geom.coordinates[0]
  if (geom.type === 'MultiPolygon') return geom.coordinates[0]?.[0]
  return undefined
}

// Same ring extraction as notamGeometryRing above, but from a NotamItem's
// OWN stored geometry (real polygon, or synthesized from lat/lon/radiusNm)
// rather than a queried map feature -- used by the sidebar's "MAP" jump-to
// action, which has no click event / queried feature to read from.
function notamItemRing(n: NotamItem): number[][] | undefined {
  if (n.polygon) {
    return n.polygon.type === 'Polygon' ? n.polygon.coordinates[0] : n.polygon.coordinates[0]?.[0]
  }
  if (n.lat !== null && n.lon !== null && n.radiusNm !== null && n.radiusNm > 0) {
    return makeCirclePolygon(n.lat, n.lon, n.radiusNm).geometry.coordinates[0]
  }
  return undefined
}

function ringBounds(ring: number[][]): [[number, number], [number, number]] {
  let minLng = Infinity, maxLng = -Infinity, minLat = Infinity, maxLat = -Infinity
  for (const [lng, lat] of ring) {
    if (lng < minLng) minLng = lng; if (lng > maxLng) maxLng = lng
    if (lat < minLat) minLat = lat; if (lat > maxLat) maxLat = lat
  }
  return [[minLng, minLat], [maxLng, maxLat]]
}

// ── Extended centreline helper ────────────────────────────────────────────
// A runway threshold has a `mag_brg` (bearing FROM threshold toward the runway).
// The extended centreline is projected AWAY from the runway — i.e. the inbound
// approach direction is the RECIPROCAL of mag_brg. mag_brg is a "not yet
// computed" placeholder `0` for a large fraction of thresholds in the
// underlying dataset -- true_brg is carried alongside it and always
// populated, so every read goes through effectiveMagBrg (see runwayWind.ts)
// rather than trusting mag_brg directly.
interface ThresholdEntry { icao: string; lat: number; lng: number; mag_brg: number; true_brg: number | null }

function buildCentrelines(
  thresholds: ThresholdEntry[],
  aircraftLat: number,
  aircraftLng: number,
  aircraftHeading: number,
  nearDistNm: number,     // only show for airports within this radius
  lineNm: number,         // how far the extended centreline extends
): GeoJSON.FeatureCollection {
  // Find nearby airports (any threshold within nearDistNm)
  const nearbyIcaos = new Set<string>()
  for (const t of thresholds) {
    const dlat = (t.lat - aircraftLat) * 60           // approx NM
    const dlng = (t.lng - aircraftLng) * 60 * Math.cos(t.lat * Math.PI / 180)
    if (Math.sqrt(dlat * dlat + dlng * dlng) <= nearDistNm) nearbyIcaos.add(t.icao)
  }
  if (nearbyIcaos.size === 0) return { type: 'FeatureCollection', features: [] }

  // Inbound bearing = reciprocal of the effective (mag_brg-or-true_brg-
  // fallback) bearing.
  const inboundBrg = (t: ThresholdEntry) => ((effectiveMagBrg(t.mag_brg, t.true_brg) ?? 0) + 180) % 360
  // Angular difference between two bearings
  const angleDiff = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180)

  const features: GeoJSON.Feature[] = []
  for (const t of thresholds) {
    if (!nearbyIcaos.has(t.icao)) continue
    const inbound = inboundBrg(t)
    const diff    = angleDiff(aircraftHeading, inbound)
    // Extend lineNm outward from the threshold in the inbound (approach) direction
    const end     = advancePosition(t.lat, t.lng, inbound, lineNm)
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: [[t.lng, t.lat], [end.lng, end.lat]] },
      properties: { icao: t.icao, mag_brg: effectiveMagBrg(t.mag_brg, t.true_brg), highlight: diff <= 30 },
    })
  }
  return { type: 'FeatureCollection', features }
}

/** A mouse is more precise than a finger: the tap boxes (tapSlopPx) are a quarter narrower. */
const finePointer = () => typeof window.matchMedia === 'function' && window.matchMedia('(pointer: fine)').matches

// All clickable point-feature layers — hover cursor + click dispatch. Which
// hit a click opens is decided by rankTapCandidates (nearest, aerodromes
// weighted for their larger symbol), not by this order.
const POINT_LAYERS = [
  'aerodromes-icon',
  'aerodromes-label',
  'navaids-vor-icon',
  'navaids-ndb-icon',
  'waypoints-mrp-icon',
  'waypoints-hold-icon',
  'waypoints-rp-icon',
  'obstacles-circle',
  'landmarks-icon',
]

// Airspace fill layers — queried for polygon click after point features.
const AIRSPACE_FILL_LAYERS = [
  'airspace-fill-ctr',
  'airspace-fill-tma',
  'airspace-fill-g',
  'airspace-fill-restricted',
  'airspace-fill-glider',
  'airspace-fill-para',
  'airspace-fill-model',
  'airspace-fill-nra',
  'airspace-fill-lfa',
]

// Airspace edge layers (inset band, border, boundary label) -- a click
// within EDGE_HIT_PX of one of these picks that specific airspace out of
// the stacked popup. Derived from AIRSPACE_BASE_FILTERS so a new class
// only needs registering there.
const AIRSPACE_EDGE_LAYERS = Object.keys(AIRSPACE_BASE_FILTERS).filter((id) => !id.startsWith('airspace-fill-'))
const EDGE_HIT_PX = 8

/** Rough planar area of a lng/lat ring (cos-lat corrected), only used to
 *  rank shapes against each other -- smaller = more specific. */
function ringArea(ring: number[][] | undefined): number {
  if (!ring || ring.length < 3) return Infinity
  const cosLat = Math.cos((ring[0][1] * Math.PI) / 180)
  let a = 0
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    a += (ring[j][0] * cosLat) * ring[i][1] - (ring[i][0] * cosLat) * ring[j][1]
  }
  return Math.abs(a / 2)
}

/** Which single row of the airspace/NOTAM stack popup the pilot actually
 *  clicked (AirspacePopup's focusKey). The stack lists EVERY layer
 *  containing the point, so "the one clicked" is inferred:
 *   1. a rendered airspace edge (inset band/border/label) near the click --
 *      the inset band is drawn on the inside, so it's checked first -- or a
 *      point-only NOTAM marker under the cursor;
 *   2. otherwise the smallest shape containing the point (a CTR inside its
 *      TMA, a small NOTAM circle inside a big restricted area).
 *  Only candidates actually present in the popup's lists count, so a
 *  neighbouring airspace's border just outside the click never wins. */
function pickClickedAirspaceRow(
  map: maplibregl.Map,
  pt: maplibregl.Point,
  features: AirspaceFeature[],
  notamHits: RegionalNotamHit[],
): string | undefined {
  const airspaceKeys = new Set(features.map(airspaceRowKey))
  const notamKeys = new Set(notamHits.flatMap((h) => h.notams.map((n) => notamRowKey(n.nmsId))))

  const edgeLayers = AIRSPACE_EDGE_LAYERS.filter((id) => map.getLayer(id))
  if (edgeLayers.length > 0) {
    const box: [maplibregl.PointLike, maplibregl.PointLike] = [
      [pt.x - EDGE_HIT_PX, pt.y - EDGE_HIT_PX], [pt.x + EDGE_HIT_PX, pt.y + EDGE_HIT_PX],
    ]
    const hits = map.queryRenderedFeatures(box, { layers: edgeLayers })
    // Inset hits first, then border/label, each in MapLibre's topmost-first order.
    const ordered = [
      ...hits.filter((h) => h.layer.id.startsWith('airspace-inset-')),
      ...hits.filter((h) => !h.layer.id.startsWith('airspace-inset-')),
    ]
    for (const h of ordered) {
      const p = h.properties as Record<string, unknown>
      const key = airspaceRowKey({ name: String(p.name ?? ''), lower_ft: Number(p.lower_ft ?? 0), upper_ft: Number(p.upper_ft ?? 0) })
      if (airspaceKeys.has(key)) return key
    }
  }
  if (map.getLayer('notam-points-unclustered') && map.getLayer('notam-obstacles-unclustered')) {
    for (const h of map.queryRenderedFeatures(pt, { layers: ['notam-points-unclustered', 'notam-obstacles-unclustered'] })) {
      const key = notamRowKey(String((h.properties as Record<string, unknown>).nmsId ?? ''))
      if (notamKeys.has(key)) return key
    }
  }

  let best: { key: string; area: number } | undefined
  const consider = (key: string, area: number) => {
    if (!best || area < best.area) best = { key, area }
  }
  for (const f of features) consider(airspaceRowKey(f), ringArea(f.coords))
  for (const h of notamHits) if (h.notams[0]) consider(notamRowKey(h.notams[0].nmsId), ringArea(h.coords))
  return best?.key
}

// Layers that are valid snap targets during route planning.
// Obstacles and landmarks are not useful as route turning points.
const SNAP_LAYERS = [
  'aerodromes-icon', 'aerodromes-label',
  'navaids-vor-icon', 'navaids-ndb-icon',
  'waypoints-mrp-icon', 'waypoints-hold-icon', 'waypoints-rp-icon',
  'obstacles-circle',
  'landmarks-icon',
  'user-waypoints-circle',
]


/** In flight: after the pilot pans away, return to following the aircraft
 *  once the map has been left alone this long. A forgotten Re-center in
 *  flight otherwise leaves the map parked away from the aircraft. */

/** Track-/course-up follow: aircraft sits this fraction of the map height
 *  below centre (0.25 × height = aircraft at 75% down the screen). */






const noop = () => {}
/** Retry of an aviation dataset load that failed for every country (as native useTileData does). */
const COUNTRY_DATA_RETRY_MS = 20_000
/** How often the bulk NOTAM texts (the map's ATC hint badges) are fetched: the server refreshes them every ~3 min. */
const NOTAM_HINT_POLL_MS = 5 * 60_000

// Stable empty list for alert categories the pilot turned off.
const NO_ALERTS: never[] = []
const NO_TRAFFIC: never[] = []

/** Route point for a clicked navaid / reporting point (popup's route action). */
function pointRouteWp(feat: maplibregl.MapGeoJSONFeature, name: string): RouteWaypoint {
  const [lng, lat] = truePosition(feat)
  return { lng, lat, name }
}

/** How long a tapped point waits for the airspace lookup before it opens without it. */
const AIRSPACE_LOOKUP_TIMEOUT_MS = 1500

/** After the start-up route fit, a map resize within this long (the bottom
 *  pane opening) re-fits the route rather than keeping the top edge. */
const STARTUP_FIT_SETTLE_MS = 3000
/** Pointer travel (px) before a press on the route counts as a drag. */
const DRAG_SLOP_PX = 6
/** Touch drags place the point this far above the finger (~5 mm). */
const FINGER_LIFT_PX = 20
/** An intermediate route point this close to the previous one drops its label below zoom 11. */
const CROWDED_POINT_NM = 1.5

/** The three leg-label variant layers (see the addLayer loop in map init). */
const LEG_LABEL_LAYERS: readonly string[] = ['route-leg-labels-short', 'route-leg-labels-mid', 'route-leg-labels-full']

/** Route line width by zoom: thin on an overview, a corridor close in. */
const ROUTE_LINE_WIDTH: maplibregl.ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], 6, 2, 10, 2.5, 13, 4, 16, 6]
/** Dark track under the route: the line width plus 2 px. */
const ROUTE_CASING_WIDTH: maplibregl.ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], 6, 4, 10, 4.5, 13, 6, 16, 8]
/** Drag preview / drop ring colour. Cyan: the edit accent, and unlike orange it
 *  does not merge with the orange obstacle icons the drag snaps onto. */
const DRAG_ROUTE_COLOR = '#22d3ee'
const DRAG_ROUTE_FILL = 'rgba(34,211,238,0.18)'

// Popup state — discriminated union covering every interactive feature type.
type ActivePopup =
  | { kind: 'aerodrome'; props: AerodromeFeatureProps; lng: number; lat: number; x: number; y: number }
  | { kind: 'airspace';  features: AirspaceFeature[]; regionalNotams?: RegionalNotamHit[]; focusKey?: string; subject?: AirspaceSubject | null; at?: { lat: number; lng: number }; routeWp?: RouteWaypoint; x: number; y: number }
  | { kind: 'point';     feature: PointFeature;        routeWp?: RouteWaypoint; x: number; y: number }
  | { kind: 'whatshere'; items: WhatsHereItem[]; airspaceFeatures: AirspaceFeature[]; lng: number; lat: number; x: number; y: number }

// Apply altitude ceiling filter to all airspace layers on a ready map.
function applyAltitudeCeiling(map: maplibregl.Map, ceilingFt: number) {
  for (const [layerId, baseFilter] of Object.entries(AIRSPACE_BASE_FILTERS)) {
    if (map.getLayer(layerId)) {
      map.setFilter(layerId, buildAltitudeFilter(baseFilter, ceilingFt))
    }
  }
}

/** Extract the short identifier STORED as a snapped route-planning
 *  feature's `waypoint.name` -- this persists into the route (leg table,
 *  VirtualRadar waypoint-tick label, saved-route storage), so obstacles
 *  deliberately use the kind-only `obstacleWaypointName` here rather than
 *  formatObstacleName's elevation-suffixed fallback -- see
 *  extractSnapDisplayName below for the picker-only verbose form. */
function extractSnapName(feat: maplibregl.MapGeoJSONFeature): string {
  const p = feat.properties as Record<string, unknown>
  const id = baseLayerId(feat.layer.id)   // a tile clone (`obstacles-circle@de`) is the same layer
  if (id.startsWith('aerodromes'))        return String(p.icao ?? p.name ?? 'AD')
  if (id.startsWith('navaids'))           return String(p.id   ?? p.name ?? 'NAV')
  if (id === 'obstacles-circle')          return obstacleWaypointName(p as { name?: string; kind?: string })
  if (id === 'landmarks-icon')            return formatLandmarkName(p as { name?: string; kind?: string; mast_type?: string })
  if (id === 'user-waypoints-circle')     return String(p.name ?? 'UWP')
  return String(p.id ?? p.name ?? 'WP')
}

/** Verbose form of the same feature's name, for SnapPicker's candidate list
 *  only -- NOT stored anywhere. Only obstacles differ from extractSnapName
 *  (elevation suffix helps tell apart two unnamed obstacles near the same
 *  click point, a one-off disambiguation need that extractSnapName's
 *  persisted short name deliberately drops). Every other feature type's
 *  display name is identical to its stored name, so this just delegates. */
function extractSnapDisplayName(feat: maplibregl.MapGeoJSONFeature): string {
  const id = baseLayerId(feat.layer.id)
  if (id === 'obstacles-circle') {
    const p = feat.properties as Record<string, unknown>
    return formatObstacleName(p as { name?: string; kind?: string; height_m?: number; elevation_ft?: number })
  }
  return extractSnapName(feat)
}

/** A viewed flight log has no planned levels. Stable reference: the profile chart is memoised. */
const NO_LEG_OVERRIDES: LegOverride[] = []

/** Short kind badge for disambiguation picker. */
function extractSnapKind(feat: maplibregl.MapGeoJSONFeature): string {
  const p = feat.properties as Record<string, unknown>
  const id = baseLayerId(feat.layer.id)
  if (id.startsWith('aerodromes'))        return 'AD'
  if (id === 'navaids-vor-icon')          return 'VOR'
  if (id === 'navaids-ndb-icon')          return 'NDB'
  if (id === 'waypoints-mrp-icon')        return 'MRP'
  if (id === 'waypoints-rp-icon' || id === 'waypoints-hold-icon') return 'RP'
  if (id === 'obstacles-circle')          return 'OBS'
  if (id === 'landmarks-icon')            return 'LMK'
  if (id === 'user-waypoints-circle')     return 'UWP'
  return String(p.wp_type ?? 'WP')
}

// Safely parse a GeoJSON property that may be a JSON string or already parsed.
function parseJsonProp<T>(val: unknown, fallback: T): T {
  if (typeof val === 'string') {
    try { return JSON.parse(val) as T } catch { return fallback }
  }
  return (val as T) ?? fallback
}

// Stable empty input for the ruler's useWeatherAlongRoute instance while the
// ruler profile is hidden -- a fresh [] per render would re-run its effect.
const NO_WAYPOINTS: RouteWaypoint[] = []

export default function MapView({ auth }: { auth: AuthState }) {
  const chartsEnabled = useChartsEnabled()
  useChartAccessGuard()
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  // Active altitude-filter range, shown beside the scale bar so it's always
  // visible that airspace above the ceiling is hidden (the slider itself
  // lives in a collapsible drawer section).
  // ── Location button: 'off' | 'passive' outside Go Flying (Follow is the
  // flying-mode followAircraft state). Passive = own-position dot, camera
  // only moves on an explicit tap. See usePassivePosition.
  const [locMode, setLocMode] = useState<'off' | 'passive'>('off')
  const locateBtnRef = useRef<HTMLButtonElement | null>(null)
  const locateClickRef = useRef<() => void>(() => {})
  const pendingLocateCenterRef = useRef(false)
  const extendingRef = useRef(false)
  const routeWaypointsRef = useRef<RouteWaypoint[]>([])
  const rulerModeRef = useRef(false)
  const rulerPointsRef = useRef<RouteWaypoint[]>([])
  const placingUserWpRef = useRef(false)
  // Idle map cursor by active tool. '' inherits the map's own grab hand;
  // tools that turn a click into an action (measure, add waypoint, place a
  // user waypoint) show a crosshair. Hover cursors over handles/features are
  // set by their own handlers and fall back to this. While the map is being
  // panned the cursor is 'grabbing' whichever tool is active (dragstart/end).
  const baseCursor = (): string =>
    (rulerModeRef.current || extendingRef.current || placingUserWpRef.current) ? 'crosshair' : ''
  const hasInitialCenteredRef = useRef(false)
  // Non-null while a midpoint drag-insert is in progress.
  // `moved` turns true once the pointer leaves DRAG_SLOP_PX around
  // `startPt`, so finger jitter on a tap never reshapes the route.
  const dragInsertRef = useRef<{ legIndex: number; cur: maplibregl.LngLat; moved?: boolean; startPt?: { x: number; y: number } } | null>(null)
  // Non-null while an existing waypoint drag-move is in progress.
  const dragMoveRef = useRef<{ wpIndex: number; cur: maplibregl.LngLat; moved: boolean; startPt?: { x: number; y: number } } | null>(null)
  // Long-press timer for leg-line touch (fires at 500 ms, auto-inserts WP).
  const legLongPressRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // A touch on the route armed one of its own handlers (point drag, leg
  // drag / long-press menu): the synthesized contextmenu of that long press
  // is theirs. Otherwise a long press on the route opens What's Here?.
  const routeTouchArmedRef = useRef(false)
  // Suppresses the next map click event after a drag-move mousedown fires.
  const suppressNextClickRef = useRef(false)
  const [visibility, setVisibilityGroup] = useLayerVisibility()
  const [ceilingFt, setCeilingFt] = useAirspaceCeiling()
  const [activePopup, setActivePopup] = useState<ActivePopup | null>(null)
  // Escape closes the open feature popup. Skipped while typing (Escape in a
  // search field clears/closes that field instead) and when another handler
  // already consumed it (e.g. the drag-cancel handler in the map-init effect).
  useEffect(() => {
    if (!activePopup) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
      // Consumed: one Esc closes one thing (card, leg editor, extending).
      e.preventDefault()
      setActivePopup(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [activePopup])

  // Wind-derived favored/severity state for whichever aerodrome's popup is
  // currently open, reported up by AerodromePopup (see onRunwayWind prop) so
  // the map's own 'runway-threshold-label' layer can highlight the same
  // favored runway end, not just inside the popup panel.
  const [runwayWindHighlight, setRunwayWindHighlight] =
    useState<{ icao: string; ends: RunwayWindEnd[] } | null>(null)

  // The runway end chosen for circuits (card button or tap on the number): its map number is drawn in the circuit blue
  const circuitFocus = useCircuitFocus()
  const handleRunwayWind = useCallback((icao: string, ends: RunwayWindEnd[]) => {
    setRunwayWindHighlight(ends.length > 0 ? { icao, ends } : null)
  }, [])

  // Airfield Brief's NOTAMs tab "MAP" jump-to action (RegionalNotamsPanel,
  // embedded in VicinityBriefPanel) -- flies to the NOTAM's own geometry
  // and opens it in the same rich airspace-style popup a map click on its
  // circle/polygon produces (shape thumbnail + details), rather than a
  // plain text-only popup with no visual context.
  const handleShowNotamOnMap = useCallback((notam: NotamItem) => {
    const map = mapRef.current
    if (!map) return
    const ring = notamItemRing(notam)
    const openPopupAt = (lng: number, lat: number) => {
      map.once('moveend', () => {
        const pt = map.project([lng, lat])
        setActivePopup({ kind: 'airspace', features: [], regionalNotams: [{ notams: [notam], coords: ring }], focusKey: notamRowKey(notam.nmsId), x: pt.x, y: pt.y })
      })
    }
    if (ring) {
      const bounds = ringBounds(ring)
      map.fitBounds(bounds, { padding: 100, maxZoom: 12, duration: 1000 })
      const [[minLng, minLat], [maxLng, maxLat]] = bounds
      openPopupAt((minLng + maxLng) / 2, (minLat + maxLat) / 2)
    } else if (notam.lat !== null && notam.lon !== null) {
      map.flyTo({ center: [notam.lon, notam.lat], zoom: 10, speed: 1.4 })
      openPopupAt(notam.lon, notam.lat)
    }
  }, [])

  // Apply/clear the highlight expressions on the map whenever it changes.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !map.getLayer('runway-threshold-label')) return
    const expr = buildRunwayWindHighlight(
      runwayWindHighlight?.icao ?? '',
      runwayWindHighlight?.ends ?? [],
      circuitFocus,
    )
    map.setPaintProperty('runway-threshold-label', 'text-color', expr.color as ExpressionSpecification | string)
    map.setPaintProperty('runway-threshold-label', 'text-halo-color', expr.haloColor as ExpressionSpecification | string)
    map.setLayoutProperty('runway-threshold-label', 'text-size', expr.size as ExpressionSpecification)
    map.setPaintProperty('runway-threshold-label', 'text-opacity', expr.opacity as ExpressionSpecification)
  }, [runwayWindHighlight, circuitFocus])
  // Countries the user works in, picked in Settings from the server's list
  // (useCountries). Region-scoped data (regional NOTAMs) takes the whole
  // list. One active country for now (MAX_SELECTED_COUNTRIES); the
  // landuse/hillshade/contour sources below follow it.
  // selectedRegions = the home country (Settings), not a filter: every served country is active (useCountries)
  const { available: availableCountries, selected: selectedRegions, setSelected: setSelectedRegions, chosen: countryChosen } = useCountries()
  const region = selectedRegions[0] ?? DEFAULT_REGION
  // Country the map's per-country sources currently point at (null until
  // the map exists). See the source-swap effects further down.
  const appliedRegionRef = useRef<string | null>(null)
  const { key: countriesKey } = useActiveCountries()
  const [basemapMode, setBasemapMode] = useState<'vector' | 'satellite'>('vector')
  // Extending the route: its end point is selected, and clicks on map
  // features (aerodromes, navaids, reporting points...) append them. Starts
  // when a route is started or added to from a popup or search, or when the
  // route's last point is clicked; ends on Esc, Done or clicking the end
  // again (a click on empty map adds that exact spot, see 0c). Ground only. Moving points and reshaping legs
  // needs no mode on the ground (undo is the safety net); in flight a leg
  // has to be tapped first (see unlockedLeg).
  const [extending, setExtending] = useState(false)
  // Leg whose editor is open in the route table (ground): picked by clicking
  // its row or the leg on the map; glows on the map like an unlocked leg.
  const [selectedLeg, setSelectedLeg] = useState<number | null>(null)
  const selectedLegRef = useRef<number | null>(null)
  useEffect(() => { selectedLegRef.current = selectedLeg }, [selectedLeg])
  // Read by the touch drag handlers (wired once at map init).
  const editSessionActiveRef = useRef(false)
  const [rulerMode, setRulerMode] = useState(false)
  const [rulerPoints, setRulerPoints] = useState<RouteWaypoint[]>([])
  const [placingUserWp, setPlacingUserWp] = useState(false)
  const [pendingUserWpCoords, setPendingUserWpCoords] = useState<{ lng: number; lat: number } | null>(null)
  const [folderVisibility, setFolderVisibility] = useState<Record<string, boolean>>(() => {
    try {
      const v = localStorage.getItem('ovfr:uwp:folderVis')
      return v ? (JSON.parse(v) as Record<string, boolean>) : {}
    } catch { return {} }
  })
  const [homeAirfield, setHomeAirfield] = useHomeAirfield()
  const [units, setUnits] = useUnits()
  const [theme, setTheme] = useTheme()
  const [autoZoom, setAutoZoom] = useAutoZoom()
  const autoZoomRef = useRef(autoZoom)
  useEffect(() => { autoZoomRef.current = autoZoom }, [autoZoom])
  // Cruise map scale (Settings): auto-zoom's widest view in flight.
  const [cruiseMapScale] = useCruiseMapScale()
  const cruiseMapScaleRef = useRef(cruiseMapScale)
  useEffect(() => { cruiseMapScaleRef.current = cruiseMapScale }, [cruiseMapScale])
  // A manual zoom pauses auto-zoom until the next takeoff or landing, a new
  // focus point, or Resume in the tools menu; turning the setting
  // off and on, or a new cruise scale, also clears the pause.
  const [autoZoomPaused, setAutoZoomPaused] = useState(false)
  const autoZoomPausedRef = useRef(false)
  useEffect(() => { autoZoomPausedRef.current = autoZoomPaused }, [autoZoomPaused])
  useEffect(() => { setAutoZoomPaused(false) }, [autoZoom, cruiseMapScale])
  // Flight situation for follow / auto-zoom: airborne (offset, take-off zoom),
  // whether the last move zoomed to fit the departure / destination, and the
  // focus point it fitted.
  const airborneRef = useRef(false)
  const autoFitRef = useRef(false)
  const takeoffPendingRef = useRef(false)
  const focusKeyRef = useRef('')
  // Taxi zoom: on becoming stopped at an aerodrome, once.
  const stopTrackerRef = useRef(createStopTracker())
  const taxiPendingRef = useRef(false)
  // Deadline of the pending return-to-follow (null = none); drives the countdown on the locate button.
  const [followReturnAt, setFollowReturnAt] = useState<number | null>(null)
  const lastFollowRef = useRef<FollowSnapshot | null>(null)
  const focusTrackerRef = useRef(createFocusTracker())
  const [trajectoryMode, setTrajectoryMode] = useTrajectoryMode()
  const trajectoryModeRef = useRef(trajectoryMode)
  useEffect(() => { trajectoryModeRef.current = trajectoryMode }, [trajectoryMode])
  const [airspaceWarnLookahead, setAirspaceWarnLookahead] = useAirspaceWarnLookahead()
  const [airspaceWarnVerticalFt, setAirspaceWarnVerticalFt] = useAirspaceWarnVerticalFt()
  const [alertBanners] = useAlertBanners()
  const [terrainColoring, setTerrainColoring] = useTerrainColoring()
  const [trafficVertFilter, setTrafficVertFilter] = useTrafficVertFilter()
  const [parkTimeout, setParkTimeout] = useParkTimeout()
  const [recordSimulatedFlights, setRecordSimulatedFlights] = useRecordSimulatedFlights()
  const [autoFlyMode, setAutoFlyMode] = useAutoFlyMode()
  const [alternate, setAlternate] = useAlternate()
  const [routeWaypoints, setRouteWaypoints, legOverrides, setLegOverrides, loadRouteIntoMap, routeAircraftId, setRouteAircraftId, activeRouteId, setActiveRouteId, routeUndo] = usePersistedRoute()
  // Stop extending; a lone start point is not a route, so it goes too.
  const finishExtending = useCallback(() => {
    setExtending(false)
    setSnapPicker(null)
    if (routeWaypointsRef.current.length === 1) setRouteWaypoints([])
  }, [setRouteWaypoints])
  const finishExtendingRef = useRef(finishExtending)
  finishExtendingRef.current = finishExtending
  useEffect(() => {
    if (!extending) return
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || ev.defaultPrevented) return
      const t = ev.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
      ev.preventDefault()
      finishExtendingRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [extending])
  // Computed once here (not inside SideDrawer) so VirtualRadar's wind-arrow/
  // cloud-layer overlay and SideDrawer's Weather-Along-Route panel share the
  // same fetched station list instead of each independently hitting
  // /api/weather for the same route.
  const routeWeatherStations = useWeatherAlongRoute(routeWaypoints)
  // Separate lookup along the Map Ruler line -- passing the planned route's
  // stations to the ruler's VirtualRadar projected them onto an unrelated
  // line. Only enabled while the ruler profile is showing; the aerodrome
  // list itself is shared with the instance above (module-level cache).
  const showRulerProfile = rulerMode && rulerPoints.length === 2
  const rulerWeatherStations = useWeatherAlongRoute(
    showRulerProfile ? rulerPoints : NO_WAYPOINTS,
    showRulerProfile,
  )
  const { waypoints: userWaypoints, saveWaypoint: saveUserWaypoint, deleteWaypoint: deleteUserWaypoint, renameWaypoint: renameUserWaypoint, moveToFolder: moveUserWpFolder } = useUserWaypoints()
  const [snapPicker, setSnapPicker] = useState<{
    candidates: SnapCandidate[]
    x: number
    y: number
    /** When set, inserts the picked WP at this index rather than appending. */
    insertAt?: number
    /** When true, replaces the waypoint at insertAt instead of inserting. */
    replaceMode?: boolean
  } | null>(null)
  // Aircraft profile selection — persisted to RxDB
  const { profiles: aircraftProfiles } = useAircraftProfiles()
  const [selectedAircraftId, setSelectedAircraftId] = useSelectedAircraftId()
  const selectedAircraftProfile = aircraftProfiles.find((p) => p.id === selectedAircraftId) ?? undefined
  // Keep the current working route's stored aircraftId in sync with the global selection.
  useEffect(() => {
    if ((selectedAircraftId ?? '') !== routeAircraftId) setRouteAircraftId(selectedAircraftId ?? '')
  }, [selectedAircraftId, routeAircraftId, setRouteAircraftId])
  // Ref so the map's styledata handler can always read the latest profile value.
  const selectedAircraftProfileRef = useRef(selectedAircraftProfile)
  selectedAircraftProfileRef.current = selectedAircraftProfile
  // Set to true after INIT_CALLBACK finishes adding all route/alternate sources+layers.
  // More reliable than isStyleLoaded() for syncing route data after RxDB loads.
  const [mapReady, setMapReady] = useState(false)

  // Obstacle labels follow the units setting (feet with NM, metres with km).
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady || !map.getLayer('obstacles-label')) return
    for (const id of idsWithClones(map, 'obstacles-label')) {
      map.setLayoutProperty(id, 'text-field', obstacleMapLabel(units.distance === 'km' ? 'm' : 'ft') as ExpressionSpecification)
    }
  }, [units.distance, mapReady])
  // Map opened with a route already restored from storage: fit it into view once.
  const initialRouteFitRef = useRef(false)
  // The start-up route fit, so a layout change right after it (the bottom
  // pane opening) can fit the route again instead of cutting it off.
  const startupFitRef = useRef<{ bounds: [[number, number], [number, number]]; at: number } | null>(null)
  useEffect(() => {
    const map = mapRef.current
    // Wait until the stored route has been read: before that the route is
    // empty and the home-airfield centring would win the race.
    if (!mapReady || !map || initialRouteFitRef.current || !routeUndo.loaded) return
    initialRouteFitRef.current = true
    // A route the user is building in this session (it has undo history)
    // was not restored: never jump the map while they plan it.
    if (routeUndo.canUndo || routeWaypoints.length < 2) return
    const lngs = routeWaypoints.map((w) => w.lng)
    const lats = routeWaypoints.map((w) => w.lat)
    // Instant: an animated fit was cancelled by any other start-up camera
    // change (the home-airfield jump, layout settling), so a reload often
    // stayed on the last position instead of showing the route.
    const bounds: [[number, number], [number, number]] = [[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]]
    map.fitBounds(bounds, { padding: 80, maxZoom: 13, duration: 0 })
    startupFitRef.current = { bounds, at: Date.now() }
  }, [mapReady, routeWaypoints, routeUndo.canUndo, routeUndo.loaded])

  // ── Go Flying (GPS / simulation) ─────────────────────────────────────────
  const {
    mode:     flyingMode,
    position: gpsPosition,
    gpsLost,
    startGps,
    startSim,
    stop:     stopFlying,
    teleport,
    setSimTarget,
  } = useGoFlying(routeWaypoints)

  // Satellite imagery is a planning-only basemap. Its provider's terms class
  // aircraft navigation as a "High Risk Activity" the imagery is not intended
  // for, and it's the wrong basemap for reading airspace in flight anyway --
  // so entering any flight mode forces vector and LayerPanel greys the
  // option out until the flight ends. Mirrored in native's MapScreen.
  const satelliteLocked = flyingMode !== 'off'
  useEffect(() => {
    if (satelliteLocked && basemapMode === 'satellite') setBasemapMode('vector')
  }, [satelliteLocked, basemapMode])
  // The 3D view has its own ground setting (satellite by default) and leaves the 2D choice alone; same lock in flight.
  const [view3d, setView3d] = useState(false)
  const [view3dSettings] = useView3dSettings()
  const satelliteShown = basemapMode === 'satellite' || (view3d && view3dSettings.satellite && !satelliteLocked)
  // Airfield Brief panel's aerodrome picker -- route-buffer > GPS-radius >
  // home-airfield fallback, see useVicinityAerodromes.ts doc comment.
  const vicinityAerodromes = useVicinityAerodromes({
    waypoints: routeWaypoints,
    position: gpsPosition,
    homeIcao: homeAirfield?.icao ?? null,
  })
  const nearbyFreqs = useNearbyFrequencies(gpsPosition)
  // GPS-derived vertical speed — see useGpsVerticalSpeed's header for why
  // this is explicitly a lower-quality fallback vs. native's baro/vario
  // tiering, kept only active while actually flying (mirrors gpsPosition's
  // own flyingMode gating used everywhere else in this file).
  const gpsVSpeedFpm = useGpsVerticalSpeed(flyingMode !== 'off' ? gpsPosition : null)
  const [mapOrientation, setMapOrientation] = useMapOrientation()
  const [followAircraft, setFollowAircraft] = useState(false)
  const [showModePicker, setShowModePicker] = useState(false)
  const [profileOpen,    setProfileOpen]    = useState(false)
  const [showDirectTo,   setShowDirectTo]   = useState(false)
  const [showFindDest,   setShowFindDest]   = useState(false)
  const [showVicinityBrief, setShowVicinityBrief] = useState(false)
  // ICAO dismissed by the user; resets when a different aerodrome enters range
  const [briefDismissed, setBriefDismissed] = useState<string | null>(null)
  const [showPlog, setShowPlog] = useState(false)
  // In flight the route is locked against stray touches, one leg at a time:
  // tapping a leg unlocks just that leg (and its two end points) for
  // LEG_UNLOCK_MS. Any route change locks it again. Explicit actions (menus,
  // Direct To, the pilot log) need no unlock.
  const [unlockedLeg, setUnlockedLeg] = useState<number | null>(null)
  const unlockedLegRef = useRef<number | null>(null)
  useEffect(() => { unlockedLegRef.current = unlockedLeg }, [unlockedLeg])
  useEffect(() => {
    if (unlockedLeg == null) return
    const t = setTimeout(() => setUnlockedLeg(null), LEG_UNLOCK_MS)
    return () => clearTimeout(t)
  }, [unlockedLeg])
  useEffect(() => { setUnlockedLeg(null) }, [routeWaypoints, flyingMode])
  // Short on-map hint ("Tap the leg to unlock it"); auto-hides.
  const [routeHint, setRouteHint] = useState<string | null>(null)
  useEffect(() => {
    if (!routeHint) return
    const t = setTimeout(() => setRouteHint(null), 2500)
    return () => clearTimeout(t)
  }, [routeHint])
  // Every route change opens an edit session (ground and flight), so the
  // banner offers Undo / Redo and a one-tap revert to the route as it was
  // before the first change, until Apply / Keep. Starting or ending a
  // flight closes the session, so a revert never crosses that boundary.
  const { setEditSessionArmed, applyEditSession } = routeUndo
  editSessionActiveRef.current = routeUndo.editSessionActive
  useEffect(() => { setEditSessionArmed(true) }, [setEditSessionArmed])
  const flyingNow = flyingMode !== 'off'
  // Touch-first device (no Alt, no click): hint texts say "tap".
  const coarsePointer = useMemo(() => typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches, [])
  useEffect(() => { applyEditSession() }, [flyingNow, applyEditSession])

  // Leg level dragged in the Virtual Radar: null clears the leg's override so
  // it falls back to the route level. One state change = one undo step.
  const handleLegLevelChange = useCallback((idx: number, altFt: number | null) => {
    setLegOverrides((prev) => {
      const next = [...prev]
      const cur = { ...(next[idx] ?? {}) }
      if (altFt == null) delete cur.altFt
      else cur.altFt = altFt
      next[idx] = cur
      return next
    })
  }, [setLegOverrides])
  // Ctrl/Cmd+Z = undo, Ctrl/Cmd+Shift+Z or Ctrl+Y = redo -- ignored while
  // typing so text fields keep their native undo.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
      const k = e.key.toLowerCase()
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); routeUndo.undo() }
      else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); routeUndo.redo() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [routeUndo.undo, routeUndo.redo])
  // Small context menu shown when tapping a route waypoint in flight
  const [wpMenu, setWpMenu] = useState<{ wpIdx: number; x: number; y: number } | null>(null)
  // Context menu shown after long-press on a route leg
  const [legMenu, setLegMenu] = useState<{ legIndex: number; lngLat: maplibregl.LngLat; x: number; y: number } | null>(null)
  // NM along the route where the VirtualRadar hover cursor is — drives a map crosshair marker
  const [profileCursorNm, setProfileCursorNm] = useState<number | null>(null)
  // Stable ref to the setter so map event handlers can call it without stale closures
  const setProfileCursorNmRef = useRef(setProfileCursorNm)
  // Historical log track — declared here so the cursor effect below can reference it
  const [selectedLogId,    setSelectedLogId]    = useState<string | null>(null)
  const [selectedLogTrack, setSelectedLogTrack] = useState<TrackPoint[]>([])
  // Route planned for the viewed log (stored with it when it was recorded), for the planned-level line.
  const [selectedLogRoute, setSelectedLogRoute] = useState<FlightLogRoute | null>(null)
  // The viewed log as a profile path (simplified track) plus every recorded point on its distance axis.
  const selectedLogProfile = useMemo(() => flightLogProfile(selectedLogTrack), [selectedLogTrack])
  const closeSelectedLog = useCallback(() => setSelectedLogId(null), [])
  // Opened from an event in the Logs list: the profile inspects that moment.
  const [logJumpTs, setLogJumpTs] = useState<{ ts: number; n: number } | null>(null)
  const selectLog = useCallback((id: string, atTs?: number) => {
    setSelectedLogId(id)
    setLogJumpTs((j) => (atTs != null ? { ts: atTs, n: (j?.n ?? 0) + 1 } : null))
  }, [])

  // ── In-flight profile: the path ahead of the aircraft ───────────────────────
  // In flight the profile shows what lies ahead (@open-vfr/shared/pathAhead):
  // the remaining planned route from the aircraft while on it (turns
  // included), else a straight line along the track. The whole route (A to
  // B, aircraft moving along it) is one click away (showWholeRoute); it was
  // the default and kept the aircraft pinned to one end of a route it was not
  // flying. Rebuilt per nextPathAhead's thresholds; the terrain fetch inside
  // VirtualRadar restarts on each rebuild.
  const [aheadState, setAheadState] = useState<PathAheadState | null>(null)
  const [showWholeRoute, setShowWholeRoute] = useState(false)
  useEffect(() => {
    if (flyingMode === 'off' || !gpsPosition) {
      setAheadState(null)
      if (flyingMode === 'off') setShowWholeRoute(false)
      return
    }
    setAheadState(prev => nextPathAhead(prev, routeWaypoints, gpsPosition, Date.now()))
  }, [flyingMode, routeWaypoints, gpsPosition])
  const aheadPath = aheadState?.path ?? null
  const aheadWaypoints = useMemo(() => aheadPath?.waypoints ?? [], [aheadPath])
  // The path ends on the ground only where it reaches the planned destination.
  const aheadAirborneEnds = useMemo(() => ({
    start: true,
    end: !(aheadPath?.onRoute && aheadWaypoints[aheadWaypoints.length - 1] === routeWaypoints[routeWaypoints.length - 1]),
  }), [aheadPath, aheadWaypoints, routeWaypoints])
  const showAheadProfile = flyingMode !== 'off' && !(showWholeRoute && routeWaypoints.length >= 2)
  // NM along the planned route where the aircraft currently is — drives the
  // live position marker on the VirtualRadar chart. Only computed during flight.
  // The profile chart (hundreds of SVG nodes) is by far the most expensive
  // thing to re-render; it only needs ~1 Hz position, not every tick.
  const chartPos = useThrottledValue(gpsPosition, 2000)
  const chartVSpeedFpm = useThrottledValue(gpsVSpeedFpm, 2000)
  const alongHintRef = useRef<number | undefined>(undefined)
  const aircraftDistNm = useMemo(() => {
    if (flyingMode === 'off' || !chartPos || routeWaypoints.length < 2) { alongHintRef.current = undefined; return undefined }
    // The last position as a hint: on an out-and-back route the marker must not jump to the other pass.
    const d = distanceAlongRouteNm(routeWaypoints, chartPos, alongHintRef.current)
    alongHintRef.current = d
    return d
  }, [flyingMode, chartPos, routeWaypoints])
  // Lateral deviation from the planned line — mirrors native's identical
  // crossTrackNm wiring. VirtualRadar's terrain/airspace/MSA data is only
  // ever sampled along the *planned* route, so this drives an in-chart badge
  // once the aircraft has meaningfully diverged from it.
  const crossTrackNm = useMemo(() => {
    if (flyingMode === 'off' || !chartPos || routeWaypoints.length < 2) return undefined
    return routeCrossTrackNm(routeWaypoints, chartPos)
  }, [flyingMode, chartPos, routeWaypoints])

  // Aircraft's live progress along the path ahead: the path is only rebuilt
  // per nextPathAhead's thresholds, so between rebuilds the marker moves along
  // it from just behind the left edge.
  const aheadDistNm = useMemo(() => {
    if (!chartPos || aheadWaypoints.length < 2) return 0
    return distanceAlongRouteNm(aheadWaypoints, chartPos)
  }, [chartPos, aheadWaypoints])
  // Planned levels per leg of the path ahead: the route leg's where it lies on
  // the route, the current altitude and speed elsewhere.
  const aheadLegOverrides = useMemo(() => {
    if (!aheadPath) return [] as LegOverride[]
    const here = { altFt: chartPos?.altFt ?? 1000, speedKts: chartPos?.speedKts || (selectedAircraftProfile?.cruiseIas ? iasToTas(selectedAircraftProfile.cruiseIas, chartPos?.altFt ?? 1000) : 90) } as LegOverride
    // Empty entries (route legs without their own level) mean the default
    // level, like gaps in the route's own legOverrides (computeProfile: `?? {}`).
    return pathAheadLegOverrides(aheadPath, legOverrides, here) as LegOverride[]
  }, [aheadPath, legOverrides, chartPos?.altFt, chartPos?.speedKts, selectedAircraftProfile?.cruiseIas])

  // A coordinate tapped in a NOTAM's text: mark it, and bring it into view when
  // it is off screen. The marker clears itself after a few seconds.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const draw = (f: { lat: number; lng: number } | null) => {
      const src = map.getSource('notam-coordinate-highlight') as GeoJSONSource | undefined
      clearTimeout(timer)
      // No source (yet): drop the focus now, so it is not replayed on a later mount.
      if (!src) { if (f) clearNotamCoordinateFocus(); return }
      if (!f) { src.setData({ type: 'FeatureCollection', features: [] }); return }
      src.setData({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [f.lng, f.lat] }, properties: {} }] })
      if (!map.getBounds().contains([f.lng, f.lat])) map.easeTo({ center: [f.lng, f.lat], zoom: Math.max(map.getZoom(), 10), duration: 800 })
      timer = setTimeout(clearNotamCoordinateFocus, 8000)
    }
    const current = getNotamCoordinateFocus()
    if (current) draw(current)
    const off = subscribeNotamCoordinateFocus(draw)
    return () => { off(); clearTimeout(timer) }
  }, [mapReady])

  // Update the profile-cursor map marker when the VirtualRadar hover changes.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const src = map.getSource('profile-cursor') as GeoJSONSource | undefined
    if (!src) return
    if (profileCursorNm == null) {
      src.setData({ type: 'FeatureCollection', features: [] })
      return
    }
    let coord: { lng: number; lat: number } | null = null
    // (A viewed flight log drives the marker directly, see setLogCursor below.)
    if (selectedLogProfile) return
    if (showAheadProfile && aheadWaypoints.length >= 2) {
      // Hovering the path-ahead chart: place cursor on the map ahead of the aircraft.
      coord = coordinateAlongRouteNm(aheadWaypoints, profileCursorNm)
    } else if (routeWaypoints.length >= 2) {
      coord = coordinateAlongRouteNm(routeWaypoints, profileCursorNm)
    }
    if (coord) {
      src.setData({
        type: 'FeatureCollection',
        features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [coord.lng, coord.lat] }, properties: {} }],
      })
    } else {
      src.setData({ type: 'FeatureCollection', features: [] })
    }
  }, [profileCursorNm, routeWaypoints, selectedLogProfile, aheadWaypoints, showAheadProfile, mapReady])

  // Flight-log inspection moves the map marker straight on the map source, not through React
  // state: as state, every step of a drag re-rendered this whole view (hundreds of ms on a long
  // log). Drawn as the aircraft, pointing along the recorded track.
  const selectedLogProfileRef = useRef(selectedLogProfile)
  selectedLogProfileRef.current = selectedLogProfile
  const setLogCursor = useCallback((nm: number | null) => {
    const map = mapRef.current
    const src = map?.getSource('profile-cursor') as GeoJSONSource | undefined
    const prof = selectedLogProfileRef.current
    if (!src) return
    const coord = nm != null && prof ? flownCoordinateAt(prof.points, nm) : null
    if (!coord || !prof || nm == null) { src.setData({ type: 'FeatureCollection', features: [] }); return }
    const p = flownPointAt(prof.points, nm)
    src.setData({
      type: 'FeatureCollection',
      features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [coord.lng, coord.lat] }, properties: { kind: 'aircraft', trackDeg: p?.trkDeg ?? 0 } }],
    })
  }, [])
  // Another log (or none): its marker starts hidden until the new one is inspected.
  useEffect(() => { setLogCursor(null) }, [selectedLogProfile, setLogCursor])

  // Swap the aircraft map icon whenever the selected profile (or map readiness) changes.
  // The styledata handler handles the basemap-swap case via selectedAircraftProfileRef.
  useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map) return
    const url = (selectedAircraftProfile ? aircraftIconUrl(selectedAircraftProfile.category) : null)
      ?? '/aircraft_icons/cessna.svg'
    registerAircraftImageFromSvg(map, url).catch(console.warn)
  }, [selectedAircraftProfile, mapReady])
  // Leg being flown, picked from position and track (see routeNavigation):
  // follows corner cuts, wide passes, shortcuts and edits without any state.
  // The track only breaks near-ties, and is ignored while (nearly) stopped.
  const activeLeg = useMemo(() => {
    if (flyingMode === 'off' || !gpsPosition || routeWaypoints.length < 2) return -1
    const track = gpsPosition.speedKts >= 15 ? gpsPosition.trackDeg : null
    return navigatingLeg(routeWaypoints, gpsPosition, track)
  }, [flyingMode, gpsPosition, routeWaypoints])
  // Index of the waypoint the aircraft is heading for (the active leg's end).
  const activeWpIdx = activeLeg >= 0 ? activeLeg + 1 : 1
  // Remove one route point (waypoint menu, drop-onto-neighbour). Kept in a
  // ref too so the map's drag handlers, wired once at map init, see the
  // latest closure.
  const removeWaypointAt = (idx: number) => {
    // From the list as it is now: setRouteWaypoints trims it by itself.
    const ovr = legOverridesWithout(legOverrides, idx, routeWaypoints.length)
    setRouteWaypoints(prev => prev.filter((_, i) => i !== idx))
    setLegOverrides(ovr)
  }
  // Direct To / shortcut / divert from the present position, applied to the
  // working route (flown legs kept; see routeDirect). One undo step; in
  // flight the route-changed banner offers Revert.
  const flyDirect = (target: RouteWaypoint, rejoin = false) => {
    const pos = gpsPosition
    if (!pos) return
    const r = routeDirect({
      waypoints: routeWaypoints, legOverrides, activeLeg, position: pos, target, rejoin,
      positionName: presentPositionName(new Date()),
    })
    setRouteWaypoints(r.waypoints)
    setLegOverrides(r.legOverrides)
    // Diverting to the alternate makes it the destination.
    if (alternate && samePoint(alternate, target)) setAlternate(null)
  }
  // Label for the Direct To action on `target`: a point further along the
  // route is a shortcut (the rest of the route stays).
  const directToLabel = (target: { lat: number; lng: number }) =>
    DIRECT_ACTION_LABELS[directActionKind(routeWaypoints, activeLeg, target)].long
  const directToShort = (target: { lat: number; lng: number }) =>
    DIRECT_ACTION_LABELS[directActionKind(routeWaypoints, activeLeg, target)].short
  const removeWaypointAtRef = useRef(removeWaypointAt)
  removeWaypointAtRef.current = removeWaypointAt
  const flyingModeRef   = useRef<FlyingMode>('off')

  // ── Location button behaviour (see locMode above) ─────────────────────
  const { position: passivePos, denied: locDenied } = usePassivePosition(locMode === 'passive' && flyingMode === 'off')
  // Takeoff / landing detection: passive position while on the ground, GPS
  // position in GPS flying mode; sim / external feeds never auto start or stop.
  // Memoised on the fix objects: a new object every render would re-run the
  // detector on unrelated re-renders and over-count fixes.
  const flyingPosition = flyingMode !== 'off' ? gpsPosition : null
  // GPS flying mode ended a short while ago (stopped in the air, a hover read as a landing): the terrain is
  // then looked up for the passive position too, so flying mode finds its way back without a climb.
  const recentGpsFlight = useRecentlyEnded(flyingMode === 'gps', AUTO_FLY_RECENT_FLIGHT_MS)
  const restartCheckPos = useMemo(() => (
    flyingMode === 'off' && passivePos && recentGpsFlight ? { lat: passivePos.lat, lng: passivePos.lng } : null
  ), [flyingMode, passivePos, recentGpsFlight])
  const terrainFt = useTerrainElevation(flyingPosition ?? restartCheckPos)
  // Ref, not a dep of the fix below: a new terrain sample must not count as a fix.
  const terrainFtRef = useRef(terrainFt)
  terrainFtRef.current = terrainFt
  const autoFlyFix = useMemo(() => (
    flyingMode === 'off' && passivePos
      // On the ground no terrain lookup runs here: the start needs a 300 ft climb within a few minutes
      // instead (see @open-vfr/shared/autoFlyDetect), except shortly after a flight (restartCheckPos).
      ? { speedKts: passivePos.speedKts, accuracyM: passivePos.accuracyM, altFt: passivePos.altFt, groundFt: restartCheckPos ? terrainFtRef.current : null }
      : flyingMode === 'gps' && gpsPosition
        // A fix without a speed or an altitude says nothing about either (0 kt would read as landed). With the
        // terrain known, a slow spell well above it is no landing.
        ? { speedKts: gpsPosition.noSpeed ? null : gpsPosition.speedKts, accuracyM: gpsPosition.accuracy, altFt: gpsPosition.noAlt ? null : gpsPosition.altFt, groundFt: terrainFtRef.current }
        : null
  ), [flyingMode, passivePos, gpsPosition, restartCheckPos])
  // Takeoff / landing speeds from the selected aircraft (category default when unset).
  const flyThresholds = useMemo(
    () => autoFlyThresholds(selectedAircraftProfile?.takeoffSpeedKts, selectedAircraftProfile?.category),
    [selectedAircraftProfile?.takeoffSpeedKts, selectedAircraftProfile?.category],
  )
  // The trajectory line only shows from the aircraft's takeoff speed (profile, else category default, else 30 kt): while
  // taxiing the GPS track is noisy and a straight 5-min projection across the apron is misleading clutter.
  const trajectoryThrRef = useRef(flyThresholds)
  trajectoryThrRef.current = flyThresholds
  // Recent real fixes (on the ground: the passive position) for useFlightLog
  // to start a log at the takeoff roll (@open-vfr/shared/flightLogPreroll).
  const prerollRef = useRef<TrackPoint[]>([])
  useEffect(() => {
    // Fields per source. A fix without altitude or speed is skipped: these
    // points become the start of a log, and an invented 0 ft would show in
    // its profile and stats.
    const fix = flyingMode === 'off' && passivePos
      ? (passivePos.altFt == null || passivePos.speedKts == null ? null : {
          lat: passivePos.lat, lng: passivePos.lng, altFt: passivePos.altFt,
          spdKts: passivePos.speedKts, trkDeg: passivePos.headingDeg ?? 0,
        })
      : flyingMode === 'gps' && gpsPosition && !gpsPosition.noAlt && !gpsPosition.noSpeed
        ? { lat: gpsPosition.lat, lng: gpsPosition.lng, altFt: gpsPosition.altFt, spdKts: gpsPosition.speedKts, trkDeg: gpsPosition.trackDeg }
        : null
    if (!fix) return
    const now = Date.now()
    const buf = prerollRef.current
    if (buf.length > 0 && now - buf[buf.length - 1]!.ts < 1000) return
    prerollRef.current = trimPreroll([...buf, { ...fix, ts: now }], now)
  }, [flyingMode, passivePos, gpsPosition])
  // Set just before an AUTO stop so useFlightLog leaves a parked log to its park timer.
  const deferLogCloseRef = useRef(false)
  const autoFly = useAutoFlyDetect(
    autoFlyMode,
    autoFlyFix,
    flyingMode === 'gps',
    { start: () => startGps(() => {}), stop: () => { deferLogCloseRef.current = true; stopFlying() } },
    flyThresholds,
  )
  // Startup: if permission was already granted, show the dot straight away
  // (no prompt, camera untouched). Otherwise nothing until the user taps.
  useEffect(() => {
    let cancelled = false
    geolocationAlreadyGranted().then(ok => { if (ok && !cancelled) setLocMode(m => (m === 'off' ? 'passive' : m)) })
    return () => { cancelled = true }
  }, [])
  useEffect(() => { if (locDenied) setLocMode('off') }, [locDenied])

  locateClickRef.current = () => {
    const map = mapRef.current
    if (flyingModeRef.current !== 'off') {
      // Flying: the button is the Follow toggle's re-centre.
      setFollowAircraft(true)
      const pos = gpsPositionRef.current
      if (pos && map) map.flyTo({ center: [pos.lng, pos.lat], speed: 2 })
      return
    }
    if (locMode === 'off') {
      setLocMode('passive')
      pendingLocateCenterRef.current = true   // centre once on first fix
      return
    }
    if (!map || !passivePos) { pendingLocateCenterRef.current = true; return }
    // Already centred on the dot -> a further tap turns location off.
    const c = map.getCenter()
    if (distanceNm({ lat: c.lat, lng: c.lng }, passivePos) * 1852 < 50) {
      setLocMode('off')
    } else {
      map.flyTo({ center: [passivePos.lng, passivePos.lat], zoom: Math.max(map.getZoom(), 11), speed: 1.6 })
    }
  }

  // Is the map centred on the passive position dot? Drives the locate button's
  // highlight: yellow = locked on position.
  const [locCentred, setLocCentred] = useState(false)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !passivePos) { setLocCentred(false); return }
    const update = () => {
      const c = map.getCenter()
      setLocCentred(distanceNm({ lat: c.lat, lng: c.lng }, passivePos) * 1852 < 50)
    }
    update()
    map.on('moveend', update)
    return () => { map.off('moveend', update) }
  }, [passivePos, mapReady])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !passivePos || !pendingLocateCenterRef.current) return
    pendingLocateCenterRef.current = false
    map.flyTo({ center: [passivePos.lng, passivePos.lat], zoom: Math.max(map.getZoom(), 11), speed: 1.6 })
  }, [passivePos])

  // Own-position dot (DOM marker: independent of the style, so it survives
  // basemap swaps without touching sources/layers). Hidden while flying --
  // the aircraft symbol takes over then.
  const posMarkerRef = useRef<maplibregl.Marker | null>(null)
  useEffect(() => {
    const map = mapRef.current
    const show = mapReady && map && passivePos && flyingMode === 'off'
    if (!show) { posMarkerRef.current?.remove(); posMarkerRef.current = null; return }
    if (!posMarkerRef.current) {
      const el = document.createElement('div')
      el.className = 'ovfr-own-position'
      el.innerHTML = '<div class="ovfr-own-position-heading"></div><div class="ovfr-own-position-dot"></div>'
      el.title = 'Your position'
      posMarkerRef.current = new maplibregl.Marker({ element: el, rotationAlignment: 'map' }).setLngLat([passivePos.lng, passivePos.lat]).addTo(map)
    }
    const m = posMarkerRef.current
    m.setLngLat([passivePos.lng, passivePos.lat])
    const heading = m.getElement().querySelector<HTMLElement>('.ovfr-own-position-heading')
    if (heading) heading.style.display = passivePos.headingDeg === null ? 'none' : ''
    m.setRotation(passivePos.headingDeg ?? 0)
  }, [passivePos, mapReady, flyingMode])

  const [toolbarHost, setToolbarHost] = useState<HTMLElement | null>(null)
  const handleOrientation = (o: MapOrientation) => {
    setMapOrientation(o)
    // If following, immediately re-orient the map.
    const pos = gpsPositionRef.current
    const map = mapRef.current
    if (followAircraft && pos && map) {
      const legBearing =
        routeWaypoints.length >= 2 && activeWpIdx > 0 && activeWpIdx < routeWaypoints.length
          ? bearingDeg(routeWaypoints[activeWpIdx - 1], routeWaypoints[activeWpIdx])
          : pos.trackDeg
      const bearing =
        o === 'track'  ? pos.trackDeg
        : o === 'course' ? legBearing
        : 0
      map.easeTo({ bearing, duration: 400 })
    }
  }
  const dropWaypointHere = () => {
    const pos = gpsPositionRef.current
    if (!pos) return
    const name = `Drop ${new Date().toUTCString().slice(17, 22)}z`
    saveUserWaypoint({ name, lat: pos.lat, lng: pos.lng, folder: 'Dropped in Flight' })
  }

  // Button appearance per state.
  useEffect(() => {
    const btn = locateBtnRef.current
    if (!btn) return
    const flying = flyingMode !== 'off'
    const on = flying ? followAircraft : locMode === 'passive'
    // Highlight (yellow) only while actually locked on; shown-but-panned-away stays plain.
    const locked = flying ? followAircraft : locMode === 'passive' && locCentred
    btn.title = flying
      ? (followAircraft ? 'Following aircraft' : 'Re-centre on aircraft (returns automatically after 15 s)')
      : locMode === 'off'
        ? (locDenied ? 'Location permission denied' : 'Show my position')
        : 'Showing my position — tap to centre, tap again when centred to turn off'
    // Same highlight as the map-tools toolbar's active state (MapToolbar .active):
    // accent-blue outline and icon, no fill.
    btn.style.color = locked ? 'var(--accent-blue)' : ''
    btn.style.boxShadow = locked ? 'inset 0 0 0 1px var(--accent-blue)' : ''
    // The small span shows the seconds left until a panned map returns to the aircraft.
    btn.innerHTML = (on ? LOCATE_ON_ICON_SVG : LOCATE_ICON_SVG)
      + '<span data-follow-countdown style="position:absolute;right:2px;bottom:0;font:800 10px/1 system-ui,sans-serif;color:var(--accent-blue);pointer-events:none"></span>'
    btn.style.position = 'relative'
    btn.setAttribute('aria-pressed', String(on))
    btn.setAttribute('aria-label', btn.title)
  }, [locMode, locDenied, followAircraft, flyingMode, mapReady, locCentred])
  // Follow-return countdown: write the remaining seconds into the locate button's span.
  useEffect(() => {
    const write = () => {
      const el = locateBtnRef.current?.querySelector('[data-follow-countdown]')
      if (el) el.textContent = String(followCountdownSecs(followReturnAt, Date.now()) ?? '')
    }
    write()
    if (followReturnAt == null) return
    const id = window.setInterval(write, 250)
    return () => window.clearInterval(id)
  }, [followReturnAt])
  // Following again (by button or by the timer) ends the countdown.
  useEffect(() => { if (followAircraft) setFollowReturnAt(null) }, [followAircraft])
  const gpsPositionRef  = useRef<GpsPosition | null>(null)
  const aircraftDragRef = useRef(false)
  // Cache of all runway threshold entries, loaded once from se-runway-thresholds.geojson
  const runwayThresholdsRef = useRef<ThresholdEntry[]>([])
  // Cache of every towered aerodrome's coords + hours, loaded once from
  // se-aerodromes.geojson -- used to periodically recolor 'aerodromes-atc-ring'
  // (see the effect below). Cached independently of the ofm-aerodromes map
  // source so the ring color is correct even for airports currently outside
  // the viewport, not just whatever's been tile-loaded.
  const toweredAerodromesRef = useRef<{ icao: string; lat: number; lng: number; hours: AtcHoursEntry[]; hoursRemarks?: unknown }[]>([])
  const stopFlyingRef   = useRef(stopFlying)
  const teleportRef     = useRef(teleport)
  const setSimTargetRef = useRef(setSimTarget)

  // Position report — nearest aviation feature to current GPS position
  const [trackedPoint, setTrackedPoint] = useState<TrackedPoint | null>(null)
  const nearestFeature = useNearestFeature(flyingMode !== 'off' ? gpsPosition : null, trackedPoint)
  // Ground elevation under the aircraft lifts AGL airspace limits ("1500ft AGL",
  // "300m AGL" ceilings of model/glider areas) to altitudes before comparing.
  // Verify the GPS altitude reference (ellipsoid vs sea level) against the
  // terrain under real GPS fixes only (not the keyboard simulator).
  useEffect(() => {
    if (flyingMode !== 'gps' || !gpsPosition || gpsPosition.rawAltM == null || terrainFt == null) return
    observeGroundSample({
      rawAltM: gpsPosition.rawAltM, altAccuracyM: gpsPosition.altAccuracyM ?? null,
      groundElevM: terrainFt / 3.28084, lat: gpsPosition.lat, lng: gpsPosition.lng,
      speedKts: gpsPosition.speedKts, t: Date.now(),
    })
  }, [flyingMode, gpsPosition, terrainFt])
  const alertPosition = useMemo(
    () => (flyingPosition ? { ...flyingPosition, terrainFt } : null),
    [flyingPosition, terrainFt],
  )
  const { alerts: airspaceAlerts,     dismiss: dismissAlert, dataMissing: airspaceMissing }       = useAirspaceWarnings(alertPosition, airspaceWarnLookahead, airspaceWarnVerticalFt, alertBanners.suppressOnCourse, routeWaypoints, alertBanners.airspaceLevels)
  const { notifications: airspaceNotifications }                     = useAirspaceNotifications(alertPosition, alertBanners.airspaceLevels)
  const { alerts: obstructionAlerts,  dismiss: dismissObstruction, dataMissing: obstaclesMissing } = useObstructionWarnings(alertPosition)
  const missingAlertData = useMemo<MissingAlertData[]>(
    () => [...(airspaceMissing ? ['airspace' as const] : []), ...(obstaclesMissing && alertBanners.obstacles ? ['obstacles' as const] : [])],
    [airspaceMissing, obstaclesMissing, alertBanners.obstacles],
  )
  const { alerts: airfieldAlerts,     dismiss: dismissAirfield }    = useAirfieldProximity(flyingMode !== 'off' ? gpsPosition : null, routeWaypoints)
  const airfieldBrief = useAirfieldBrief(flyingMode !== 'off' ? gpsPosition : null, routeWaypoints, activeWpIdx)

  // Geofenced, automatic favoured-runway-end highlight -- same map paint
  // (runwayWindHighlight/buildRunwayWindHighlight above) as an open
  // AerodromePopup already drives, but triggered by GPS/Simulate position
  // alone (bigger radius than airfieldBrief's own 3/8 NM -- see
  // useAerodromeWxHighlight's header) so it works with no popup open at
  // all. Disabled while an aerodrome popup IS open -- that popup's own
  // onRunwayWind effect is the sole driver of runwayWindHighlight then, so
  // the two never race to write it; closing the popup hands control back
  // (this hook re-asserts from its own per-ICAO cache with no new fetch
  // needed if the cache already has that aerodrome).
  const aerodromePopupOpen = activePopup?.kind === 'aerodrome'
  const geofenceWxHighlight = useAerodromeWxHighlight(
    flyingMode !== 'off' ? gpsPosition : null,
    routeWaypoints,
    activeWpIdx,
    !aerodromePopupOpen,
  )
  useEffect(() => {
    if (aerodromePopupOpen) return
    setRunwayWindHighlight(geofenceWxHighlight)
  }, [geofenceWxHighlight, aerodromePopupOpen])
  const { manifest, hasUpdate, checking, markSeen, refresh: refreshManifest, outdatedAirac, currentAirac } = useDataManifest()
  // Session-only dismissal, keyed on the exact outdated set: a newly
  // superseded cycle (or another country going stale) re-shows the banner.
  const outdatedAiracKey = outdatedAirac.map(o => `${o.country}:${o.cycle}`).join(',')
  const [dismissedAiracKey, setDismissedAiracKey] = useState<string | null>(null)
  const isOnline = useOnlineStatus()
  const plogData = useLivePlog(flyingMode !== 'off' ? gpsPosition : null, flyingMode, routeWaypoints, activeWpIdx)
  // Reset the dismiss when a different aerodrome becomes active
  useEffect(() => {
    if (airfieldBrief && briefDismissed && airfieldBrief.icao !== briefDismissed) {
      setBriefDismissed(null)
    }
  }, [airfieldBrief?.icao])

  // Close plog + route point menu when flying stops
  useEffect(() => {
    if (flyingMode === 'off') {
      setShowPlog(false)
      setWpMenu(null)
    }
  }, [flyingMode])

  // Sync terrain coloring settings → map paint properties.
  // In-flight: use live GPS altitude as the reference so colour bands
  // update continuously as the aircraft climbs / descends.
  // On ground / planning: use the manually configured refAltFt.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    // one terrain-color@cc per country (its hillshade DEM), see the styledata handler. By the served list and getLayer,
    // not getStyle(): that serialises the whole style (every country's basemap stack), and this runs per GPS altitude.
    const ids = ['terrain-color', ...getServedCountries().map(cc => `terrain-color@${cc}`)].filter(id => map.getLayer(id))
    if (!terrainColoring.enabled || satelliteShown) {
      for (const id of ids) map.setLayoutProperty(id, 'visibility', 'none')
      return
    }
    const flying = flyingMode !== 'off'
    const refAltFt = flying && gpsPosition && gpsPosition.altFt > 0
      ? gpsPosition.altFt
      : terrainColoring.refAltFt
    const expr = buildTerrainColorExpr(refAltFt)
    for (const id of ids) {
      map.setPaintProperty(id, 'color-relief-color', expr)
      map.setLayoutProperty(id, 'visibility', 'visible')
    }
  }, [terrainColoring, mapReady, flyingMode, gpsPosition?.altFt, satelliteShown])

  // Obstacles near the own altitude: their symbol in red / amber (in steps, see hazardLevel).
  const hazardRef = useRef<HazardLevel | null>(null)
  hazardRef.current = hazardLevel(hazardRef.current, alertPosition, alertPosition?.terrainFt)
  const hazard = hazardRef.current
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    // A country's layers added later are copies of these, with the filter and colours of that moment.
    for (const id of idsWithClones(map, 'obstacles-hazard')) {
      map.setFilter(id, hazardFilter(hazard) as maplibregl.FilterSpecification)
      map.setLayoutProperty(id, 'icon-image', hazardIconImage(hazard) as ExpressionSpecification)
    }
  }, [hazard, mapReady])

  // The route being flown, kept with a new flight log (a closed route is gone, so any route counts).
  const plannedRouteRef = useRef<FlightLogRoute | null>(null)
  plannedRouteRef.current = routeWaypoints.length >= 2
    ? { waypoints: routeWaypoints, legOverrides, aircraftId: selectedAircraftId ?? undefined }
    : null
  // Flight log: records the in-flight track
  const { liveTrack } = useFlightLog(
    flyingMode !== 'off' ? gpsPosition : null,
    flyingMode,
    selectedAircraftId ?? '',
    selectedAircraftProfile?.registration ?? '',
    nearestFeature?.kind === 'aerodrome' ? nearestFeature.name : null,
    parkTimeout * 1000,
    flyThresholds,
    deferLogCloseRef,
    // The keyboard simulator is not the device GPS.
    { simulated: flyingMode === 'sim', record: recordSimulatedFlights },
    plannedRouteRef,
    prerollRef,
  )
  // Flown trail behind the aircraft: the active log's track, pushed to the
  // map every 5 s while flying (and once at once when the mode / setting
  // changes). Thinned with gaps dashed, like a viewed log (liveTrailGeoJson).
  const [flownTrail] = useFlownTrail()
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    let pushed = -1
    const push = () => {
      const src = map.getSource('live-trail') as GeoJSONSource | undefined
      const t = flyingMode !== 'off' && flownTrail ? liveTrack() : null
      // nothing recorded since (parked): the map need not draw again
      if ((t?.length ?? 0) === pushed) return
      pushed = t?.length ?? 0
      src?.setData(t && t.length > 1 ? liveTrailGeoJson(t) : { type: 'FeatureCollection', features: [] })
    }
    push()
    if (flyingMode === 'off' || !flownTrail) return
    const timer = setInterval(push, 5_000)
    return () => clearInterval(timer)
  }, [flyingMode, flownTrail, mapReady, liveTrack])

  // ── Regional NOTAMs (FIR-wide, ad-hoc circles from coordinates+radius) ──
  // Fetched independent of the 'notamCircles' layer-visibility toggle --
  // that toggle only controls whether notam-circles/notam-polygons/
  // notam-points *draw* on the map (via LAYER_GROUPS' generic layerIds
  // visibility application), same as any other layer group. The underlying
  // data must keep flowing regardless, since AirspacePopup's inline NOTAM
  // match, the airspace-vs-NOTAM designator match (notamAirspaceMatches
  // below), useNotamWarnings, and RegionalNotamsPanel all depend on it --
  // none of those are the map layer itself, and a user hiding the on-map
  // circles to declutter shouldn't also go blind to the same NOTAMs
  // everywhere else.
  const regionalNotamsEnabled = !!auth.user
  // Full list (lists/popups apply their own relevance filtering so they can
  // say what they hid); map layers + in-flight warnings use the VFR-filtered
  // one per the shared "VFR only" preference.
  // Scope: selected region(s) + every region the route crosses + the region
  // the aircraft is in while flying -- never just the selected countries, or a
  // cross-border leg would silently lose the neighbour's NOTAMs. Position is
  // rounded to 0.1 deg so a GPS tick doesn't recompute this every second.
  const notamPosLat = flyingMode !== 'off' && gpsPosition ? Math.round(gpsPosition.lat * 10) / 10 : null
  const notamPosLng = flyingMode !== 'off' && gpsPosition ? Math.round(gpsPosition.lng * 10) / 10 : null
  // + the active countries (those the map shows from z6, see below): NOTAM
  // markers where the pilot is looking too. The set only changes when a
  // country enters/leaves the view, and the hook refetches only on a change.
  const notamRegions = useMemo(
    () => notamRegionsFor({
      selected: [...selectedRegions, ...(countriesKey ? countriesKey.split(',') : [])],
      route: routeWaypoints,
      position: notamPosLat !== null && notamPosLng !== null ? { lat: notamPosLat, lng: notamPosLng } : null,
    }),
    [selectedRegions, countriesKey, routeWaypoints, notamPosLat, notamPosLng],
  )

  // ── Active countries (multi-country model, no picker) ─────────────────────
  // The served countries the map shows (from MIN_VIEW_ZOOM), the route touches,
  // the own position lies in, + the home country (countryScope.ts). Their
  // aviation data is loaded and merged; everything else is not fetched at all.
  // The view part runs in a debounced moveend handler reading refs -- no React
  // state, so panning never re-renders this component; setActiveCountries only
  // notifies (reloads data) when the SET changes. Position rounded to 0.1 deg.
  const scopePosLat = gpsPosition ? Math.round(gpsPosition.lat * 10) / 10 : null
  const scopePosLng = gpsPosition ? Math.round(gpsPosition.lng * 10) / 10 : null
  const scopeInputRef = useRef({ route: routeWaypoints as readonly { lat: number; lng: number }[], position: null as { lat: number; lng: number } | null, home: region })
  scopeInputRef.current = {
    route: routeWaypoints,
    position: scopePosLat !== null && scopePosLng !== null ? { lat: scopePosLat, lng: scopePosLng } : null,
    home: region,
  }
  const applyScopeRef = useRef<() => void>(() => {})
  applyScopeRef.current = () => {
    const map = mapRef.current
    const b = map?.getBounds()
    const view = b ? [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()] as const : null
    const served = getServedCountries()
    const { active, safety } = scopeSets({ served, view, zoom: map?.getZoom(), ...scopeInputRef.current })
    // Safety set (route, position, home; no view): their obstacles/landmarks/taxiways come from the GeoJSON files, the
    // other active countries' from display tiles (utils/pointTiles). Set before the active set (the sync reads both).
    setSafetyCountries(safety)
    setActiveCountries(active)
    // Served countries just outside the scope: fetch their aviation files now (cached, not shown), so panning across the
    // border shows the neighbour's airspace/aerodromes at once instead of after its download. Not on a data-saver link.
    const near = countriesNearView(served, view, map?.getZoom()).filter((c) => !active.includes(c))
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData
    if (near.length > 0 && navigator.onLine !== false && !saveData) {
      // Not the datasets drawn from display tiles outside the safety set (obstacles, landmarks, taxiways): their GeoJSON
      // is never used for these countries, and it is the heavy part the tiles are there to avoid.
      const tiled = new Set(Object.values(POINT_TILE_SOURCES))
      const kinds = [...new Set(Object.entries(COUNTRY_GEOJSON_SOURCES).filter(([src]) => !tiled.has(src)).map(([, k]) => k))]
      void prefetchCountryFiles(near, kinds)
    }
  }
  useEffect(() => { applyScopeRef.current() }, [routeWaypoints, scopePosLat, scopePosLng, region, mapReady])
  useEffect(() => onServedCountriesChange(() => applyScopeRef.current()), [])
  // A country served after the map was created (enabled while the app is open):
  // add its basemap/landuse/relief/contour sources + layers in place, no reload.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const sourceFor = (id: string) => {
      const [kind, cc] = id.split('@') as [string, string]
      return kind === 'protomaps' ? getBasemapSource(cc)
        : kind === 'osm-landuse' ? getLanduseSource(cc)
          : kind === 'osm-hillshade' ? getHillshadeSource(cc)
            : getContoursSource(cc)
    }
    const addAll = (codes: string[]) => {
      for (const cc of codes) {
        try { addCountryToMap(map as never, cc, sourceFor) } catch (err) { console.warn(`[MapView] adding ${cc} to the map failed:`, err) }
      }
    }
    addAll(getServedCountries())
    return onServedCountriesChange(addAll)
  }, [mapReady])
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    let t: ReturnType<typeof setTimeout> | undefined
    const onMoveEnd = () => { clearTimeout(t); t = setTimeout(() => applyScopeRef.current(), 400) }
    map.on('moveend', onMoveEnd)
    return () => { clearTimeout(t); map.off('moveend', onMoveEnd) }
  }, [mapReady])

  // ── ADS-B traffic (OpenSky Network via server SSE) ──────────────────────
  // Subscribed by AREA, not country (@open-vfr/shared/trafficCells): the 1-degree
  // cells around the own position (50 NM) and the route (20 NM), plus the view
  // from z8. A cell that leaves the view stays for 60 s (holdCells), so panning
  // around does not reconnect the stream; React state changes only when the
  // cell SET changes. Closed while the tab is hidden (not in flight).
  const trafficEnabled = (visibility['traffic'] ?? false) && !!auth.user
  const [trafficCellList, setTrafficCellList] = useState<string[]>([])
  const trafficHeldRef = useRef(new Map<string, number>())
  const trafficCellsKeyRef = useRef('')
  const applyTrafficCellsRef = useRef<() => void>(() => {})
  applyTrafficCellsRef.current = () => {
    const map = mapRef.current
    const b = map?.getBounds()
    const wanted = trafficCells({
      position: scopeInputRef.current.position,
      route: scopeInputRef.current.route,
      view: b ? [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()] : null,
      zoom: map?.getZoom(),
    })
    const list = holdCells(wanted, trafficHeldRef.current, Date.now())
    const key = list.join(',')
    if (key !== trafficCellsKeyRef.current) { trafficCellsKeyRef.current = key; setTrafficCellList(list) }
  }
  useEffect(() => { if (trafficEnabled) applyTrafficCellsRef.current() }, [trafficEnabled, routeWaypoints, scopePosLat, scopePosLng, mapReady])
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady || !trafficEnabled) return
    let t: ReturnType<typeof setTimeout> | undefined
    const onMoveEnd = () => { clearTimeout(t); t = setTimeout(() => applyTrafficCellsRef.current(), 600) }
    map.on('moveend', onMoveEnd)
    const expiry = setInterval(() => applyTrafficCellsRef.current(), 30_000)  // held cells run out
    return () => { clearTimeout(t); clearInterval(expiry); map.off('moveend', onMoveEnd) }
  }, [mapReady, trafficEnabled])
  const trafficTargets = useTraffic({
    ownAltFt: gpsPosition && !gpsPosition.noAlt ? gpsPosition.altFt : null,
    enabled:  trafficEnabled && mapReady,
    cells:    trafficCellList,
    regions:  notamRegions,   // for an API older than cells (it ignores them and would serve its default region)
    pauseWhenHidden: flyingMode === 'off',
  })
  // Ref so the map click handler (registered once) always sees latest targets.
  const trafficTargetsRef = useRef(trafficTargets)
  useEffect(() => { trafficTargetsRef.current = trafficTargets }, [trafficTargets])

  // ── 3D view (map3d/Scene3dView): its own component, so its state never re-renders this screen ──
  const exit3d = useCallback(() => setView3d(false), [])
  const [view3dFailed, setView3dFailed] = useState(false)
  const failed3d = useCallback(() => { setView3d(false); setView3dFailed(true) }, [])
  // The flight log shown on the map, for its 3D track and replay (stable while the same log is shown).
  const log3d = useMemo(() => (selectedLogId && selectedLogProfile && selectedLogProfile.points.length >= 2
    ? { points: selectedLogProfile.points, route: selectedLogRoute } : null), [selectedLogId, selectedLogProfile, selectedLogRoute])

  // What is shown (map, lists, print) follows the planned flight; alerts always use the NOTAMs in force now.
  usePlannedNotamPeriod(routeWaypoints, legOverrides, selectedAircraftProfile, flyingMode !== 'off')
  const { now: regionalNotamsNow, shown: regionalNotamsState, period: notamPeriod } = useShownRegionalNotams(regionalNotamsEnabled && mapReady, notamRegions)
  // No label without a list being asked for (signed out): it would say "loading" for ever.
  const notamPillStatus = regionalNotamsEnabled && mapReady && (visibility['notamCircles'] ?? false) ? notamListStatus(regionalNotamsState) : undefined
  const regionalNotamsAll = regionalNotamsState.notams
  const notamVfrOnly = useNotamVfrOnly()
  const regionalNotams = useMemo(
    () => (notamVfrOnly ? regionalNotamsAll.filter(n => !isIfrOnly(n)) : regionalNotamsAll),
    [regionalNotamsAll, notamVfrOnly],
  )
  const nowNotams = useMemo(
    () => (notamVfrOnly ? regionalNotamsNow.notams.filter(n => !isIfrOnly(n)) : regionalNotamsNow.notams),
    [regionalNotamsNow.notams, notamVfrOnly],
  )
  // Another region set starts without a list (it would be the wrong one to read); the alerts keep the last list until the
  // new one is here, or crossing a border without a connection would take away the alert the aircraft is inside of.
  const lastNotamsRef = useRef(nowNotams)
  if (regionalNotamsNow.fetchedAt != null) lastNotamsRef.current = nowNotams
  const alertNotams = regionalNotamsNow.fetchedAt != null ? nowNotams : lastNotamsRef.current
  const regionalNotamsRef = useRef(regionalNotams)
  useEffect(() => { regionalNotamsRef.current = regionalNotams }, [regionalNotams])

  // ── Ambient wind arrows (grid overlay of speed/direction wind barbs) ────────
  // Surface wind while on the ground/unknown altitude, live GPS altitude
  // once flying — same convention fetchWind itself documents.
  const windEnabled = visibility['wind'] ?? false
  // Planned route altitude: the highest leg level (cruise), as the leg/fuel
  // planner resolves it per leg.
  const plannedWindAltFt = routeWaypoints.length >= 2
    ? Math.max(...routeWaypoints.slice(1).map((_, i) => legOverrides[i]?.altFt ?? (selectedAircraftProfile?.cruiseAltFt || 3500)))
    : null
  const [windSurface, setWindSurface] = useState(false)
  const windOverlay = windOverlayAltitude(
    flyingMode !== 'off' ? (gpsPosition?.altFt ?? null) : null,
    plannedWindAltFt,
    windSurface,
  )
  const windGridFC = useWindGrid(
    mapReady ? mapRef.current : null,
    windEnabled,
    windOverlay.altFt,
  )
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const src = map.getSource('wind-grid') as import('maplibre-gl').GeoJSONSource | undefined
    src?.setData(windGridFC)
  }, [windGridFC, mapReady])

  // Match regional NOTAMs to charted restricted/danger area polygons by
  // designator code (e.g. "ESD873") -- see useNotamAirspaceMatch.ts. Powers
  // both the polygon highlight layer below and AirspacePopup's inline NOTAM
  // display (matchedAirspaceRef, used in the click handler further down).
  // Schedule-aware: NOTAMs whose own schedule (D / leading E text) is off for
  // the whole look-ahead window aren't drawn or matched. Re-evaluated every
  // 5 min; unparseable schedules count as in force.
  const [notamClock, setNotamClock] = useState(() => Math.floor(Date.now() / 300_000))
  useEffect(() => {
    const t = setInterval(() => setNotamClock(Math.floor(Date.now() / 300_000)), 60_000)
    return () => clearInterval(t)
  }, [])
  const mapNotams = useMemo(
    () => (notamPeriod
      ? notamsInWindow(regionalNotams, notamPeriod.window.fromMs, notamPeriod.window.toMs)
      : notamsInWindow(regionalNotams, notamClock * 300_000, notamClock * 300_000 + NOTAM_MAP_HORIZON_MS)),
    [regionalNotams, notamClock, notamPeriod],
  )
  const { matches: notamAirspaceMatches, matchedNotamIds } = useNotamAirspaceMatch(mapNotams)
  // Restricted/danger areas the country's Daily Use Plan has active now (planned activity), see useDailyUsePlanAreas.ts.
  const dupActiveAreas = useDailyUsePlanAreas(visibility['restricted'] ?? true)
  const matchedAirspaceRef = useRef(notamAirspaceMatches)
  useEffect(() => { matchedAirspaceRef.current = notamAirspaceMatches }, [notamAirspaceMatches])

  // Regional NOTAMs -> circle / polygon / point features. What gets drawn
  // (and which circles a charted area replaces) is decided in
  // @open-vfr/shared/notamMapLayers, shared with native. Properties carry
  // enough to reconstruct a RegionalNotamFeature on click without a re-fetch.
  const notamFeatures = useMemo(
    () => notamMapFeatures(mapNotams, matchedNotamIds, undefined, { ceilingFt }),
    [mapNotams, matchedNotamIds, ceilingFt],
  )
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const set = (id: string, features: GeoJSON.Feature[]) =>
      (map.getSource(id) as import('maplibre-gl').GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features })
    set('notam-circles', notamFeatures.circles)
    set('notam-points', notamFeatures.points)
    set('notam-obstacles', notamFeatures.obstacles)
    set('notam-polygons', notamFeatures.polygons)
  }, [notamFeatures, mapReady])

  // Feed matched (charted, permanent) restricted/danger areas into the
  // 'notam-matched-airspace' highlight source -- visually distinguishes
  // "this charted area has an active NOTAM right now" from the plain
  // airspace-fill-* layers underneath, without altering their own paint.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const src = map.getSource('notam-matched-airspace') as import('maplibre-gl').GeoJSONSource | undefined
    if (!src) return

    src.setData({ type: 'FeatureCollection', features: matchedAirspaceFeatures(notamAirspaceMatches) })
  }, [notamAirspaceMatches, mapReady])

  // Feed the areas the Daily Use Plan has active now into the 'dup-active-airspace' highlight source.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const src = map.getSource('dup-active-airspace') as import('maplibre-gl').GeoJSONSource | undefined
    src?.setData({ type: 'FeatureCollection', features: dupActiveAreas })
  }, [dupActiveAreas, mapReady])

  // Proactive lookahead alerts + silent entry/exit toasts for NOTAM circles --
  // same treatment as se-airspace.geojson polygons (useAirspaceWarnings/
  // useAirspaceNotifications above), fed from the same regionalNotams data
  // already being polled for the map circles (no duplicate fetch).
  const { alerts: notamAlerts, dismiss: dismissNotam } = useNotamWarnings(flyingMode !== 'off' ? gpsPosition : null, alertNotams)
  const { notifications: notamNotifications } = useNotamNotifications(flyingMode !== 'off' ? gpsPosition : null, alertNotams)

  // Track which icao24s were already proximate (urgency=3) to avoid repeat beeps
  const proxAlertedRef = useRef(new Set<string>())

  const trafficEmptyRef = useRef(false)
  // Feed dead-reckoned traffic positions into the MapLibre GeoJSON source
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const src = map.getSource('traffic') as import('maplibre-gl').GeoJSONSource | undefined
    if (!src) return
    // No traffic, before or now: writing the empty source again draws the whole map, with every position fix.
    if (trafficTargets.length === 0 && trafficEmptyRef.current) return
    trafficEmptyRef.current = trafficTargets.length === 0

    const ownLat = gpsPosition?.lat ?? null
    const ownLon = gpsPosition?.lng ?? null
    const ownAlt = gpsPosition && !gpsPosition.noAlt ? gpsPosition.altFt : null

    // Compute proximity urgency (0=white,1=green,2=yellow,3=red)
    function getUrgency(lat: number, lon: number, relAlt: number | null): 0 | 1 | 2 | 3 {
      if (ownLat === null || ownLon === null) return 0
      const dLat = (lat - ownLat) * Math.PI / 180
      const dLon = (lon - ownLon) * Math.PI / 180
      const a = Math.sin(dLat / 2) ** 2 +
        Math.cos(ownLat * Math.PI / 180) * Math.cos(lat * Math.PI / 180) * Math.sin(dLon / 2) ** 2
      const distNm = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 3440.065
      return trafficUrgency(distNm, relAlt)
    }

    // Apply vertical filter and compute urgency per target
    const proximate = new Set<string>()
    const features = trafficTargets
      .filter(t => {
        if (flyingNow && isOwnTraffic(t, selectedAircraftProfileRef.current)) return false
        // Only while flying: otherwise show all traffic (use it like a flight radar).
        if (!flyingNow || trafficVertFilter === 0 || ownAlt === null) return true
        if (t.relAltFt === null) return true
        return Math.abs(t.relAltFt) <= trafficVertFilter
      })
      .map(t => {
        // Not flying: flight-radar view. No proximity colours or beeps, and the
        // label shows the target's own altitude instead of one relative to you.
        const relAltFt = flyingNow ? t.relAltFt : null
        const urgency = flyingNow ? getUrgency(t.lat, t.lon, relAltFt) : 0
        if (urgency === 3) proximate.add(t.icao24)
        return {
          type: 'Feature' as const,
          geometry: { type: 'Point' as const, coordinates: [t.lon, t.lat] },
          properties: {
            icao24:    t.icao24,
            callsign:  t.callsign,
            altFt:     t.altFt,
            speedKts:  t.speedKts,
            trackDeg:  t.trackDeg,
            vertFpm:   t.vertFpm,
            onGround:  t.onGround,
            ...(relAltFt !== null ? { relAltFt } : {}),
            category:  t.category ?? 0,
            urgency,
            iconId:    selectTrafficIcon(t.category, t.speedKts ?? 0),
          },
        }
      })

    src.setData({ type: 'FeatureCollection', features })

    // Audible alert for newly proximate targets
    const alerted = proxAlertedRef.current
    let newProx = false
    for (const id of proximate) {
      if (!alerted.has(id)) { newProx = true; alerted.add(id) }
    }
    // Clean up targets that are no longer proximate so they can alert again if they return
    for (const id of alerted) {
      if (!proximate.has(id)) alerted.delete(id)
    }
    if (newProx) {
      try {
        const ctx = new AudioContext()
        const osc = ctx.createOscillator()
        const gain = ctx.createGain()
        osc.connect(gain); gain.connect(ctx.destination)
        osc.type = 'sine'
        osc.frequency.setValueAtTime(880, ctx.currentTime)
        osc.frequency.setValueAtTime(660, ctx.currentTime + 0.12)
        gain.gain.setValueAtTime(0.25, ctx.currentTime)
        gain.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.25)
        osc.start(ctx.currentTime)
        osc.stop(ctx.currentTime + 0.25)
        osc.onended = () => ctx.close()
      } catch { /* audio not available */ }
    }
  }, [trafficTargets, mapReady, gpsPosition, trafficVertFilter, flyingNow])

  // Traffic for the Virtual Radar: the same targets and vertical filter as the map symbols.
  // Undefined when the traffic layer is off, which also hides the chart's Traffic entry.
  const radarTraffic = useMemo(() => {
    if (!trafficEnabled) return undefined
    return trafficTargets.filter((t) => {
      if (!flyingNow || trafficVertFilter === 0 || t.relAltFt === null) return true
      return Math.abs(t.relAltFt) <= trafficVertFilter
    })
  }, [trafficEnabled, trafficTargets, trafficVertFilter, flyingNow])

  // Post-flight track viewer — selected historical log (state declared above near profileCursorNm)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const src = map.getSource('past-track') as GeoJSONSource | undefined
    if (!selectedLogId) {
      setSelectedLogTrack([])
      setSelectedLogRoute(null)
      src?.setData({ type: 'FeatureCollection', features: [] })
      return
    }
    getDb().then(db => db.flight_logs.findOne(selectedLogId).exec()).then(doc => {
      if (!doc) return
      const track: TrackPoint[] = JSON.parse(doc.trackJson)
      setSelectedLogTrack(track)
      setSelectedLogRoute(parseLogRoute(doc.routeJson))
      if (track.length < 2) return
      src?.setData(trackToGeoJson(track))
      const lngs = track.map(p => p.lng)
      const lats = track.map(p => p.lat)
      map.fitBounds(
        [[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]],
        { padding: 60, maxZoom: 13, duration: 600 },
      )
    }).catch(console.warn)
  }, [selectedLogId, mapReady])

  // Live wind at the current position + altitude while flying: on the first
  // position, every 5 minutes, whenever the aircraft enters another wind
  // level (surface / pressure level), and 30 s after a failure. The effect
  // restarts only on those changes, never on a plain position tick (that
  // would clear the timers -- see the native useWind hook).
  const [liveWind, setLiveWind] = useState<WindAloft | null>(null)
  const liveWindAlt = (altFt: number) => (altFt > 100 ? altFt : null)
  const hasGpsPosition = gpsPosition != null
  // Own ref, set during render: gpsPositionRef is only filled by a later
  // effect (and only once the map is ready), so it can still be empty here.
  const liveWindPosRef = useRef(gpsPosition)
  liveWindPosRef.current = gpsPosition
  const liveWindLevel = gpsPosition ? windLevelFor(liveWindAlt(gpsPosition.altFt)) : null
  useEffect(() => {
    if (flyingMode === 'off') { setLiveWind(null); return }
    if (!hasGpsPosition) return
    const ac = new AbortController()
    let retry: ReturnType<typeof setTimeout> | undefined
    const doFetch = () => {
      clearTimeout(retry)
      const pos = liveWindPosRef.current
      if (!pos) return
      // API_BASE_URL: a relative path hits the static app host in
      // split-origin production (index.html back, no live wind).
      fetchWind(pos.lat, pos.lng, liveWindAlt(pos.altFt), API_BASE_URL, ac.signal)
        .then((w) => { if (!ac.signal.aborted) setLiveWind(w) })
        .catch((err) => {
          if (ac.signal.aborted || (err as { name?: string }).name === 'AbortError') return
          // Keep the last wind; retry in 30 s instead of waiting 5 minutes.
          retry = setTimeout(doFetch, 30_000)
        })
    }
    doFetch()
    const id = setInterval(doFetch, 5 * 60 * 1000)
    return () => { ac.abort(); clearInterval(id); clearTimeout(retry) }
  }, [flyingMode, hasGpsPosition, liveWindLevel])

  // Airspace ceiling auto-escalation: if within 500 ft of ceiling, raise by 2 000 ft.
  const [ceilingEscalatedMsg, setCeilingEscalatedMsg] = useState<string | null>(null)
  useEffect(() => {
    if (!ceilingEscalatedMsg) return
    const id = setTimeout(() => setCeilingEscalatedMsg(null), 5000)
    return () => clearTimeout(id)
  }, [ceilingEscalatedMsg])
  useEffect(() => {
    if (flyingMode === 'off' || !gpsPosition) return
    if (gpsPosition.altFt < ceilingFt - 500) return
    // Jump directly to a ceiling that clears the current altitude (+500 ft
    // margin) in ONE step -- see native MapScreen.tsx's identical fix for
    // the full rationale (2026-09-13, "Maximum update depth exceeded"
    // reproduced during a Simulate-mode climb). The old fixed +2000-per-
    // effect-run step could take a dozen+ consecutive escalations to catch
    // up when the persisted ceiling was far below current altitude, all
    // firing in one rapid synchronous chain.
    const newCeiling = Math.min(
      Math.max(ceilingFt + 2000, Math.ceil((gpsPosition.altFt + 500) / 2000) * 2000),
      66000,
    )
    if (newCeiling === ceilingFt) return
    setCeilingFt(newCeiling)
    setCeilingEscalatedMsg(`Ceiling raised to ${formatNumber(newCeiling)} ft`)
  }, [gpsPosition, ceilingFt, flyingMode])

  // BUG FIX (found live, real production impact): getMapStyle() bakes a
  // versionedTileUrl() call into EVERY tile source (aerodromes, navaids,
  // airspace, hillshade, contours, landuse, basemap, ...) exactly once,
  // synchronously, right here at map construction -- and MapLibre sources
  // generally can't have their URL changed after creation (see the region-
  // swap pattern elsewhere in this file, only exercised for actual region
  // changes). React mounts and this effect runs essentially immediately,
  // while manifest.json is a real network round trip -- this effect was
  // LOSING that race on every single page load, permanently baking in
  // unversioned URLs for the entire session. Confirmed live via a real
  // browser's Network tab: every tile fetch, not just hillshade, came back
  // with NO ?v= query string, and Cloudflare's edge cache showed a HIT with
  // `age` in the hundreds of thousands of seconds (multiple DAYS stale) for
  // an unversioned se-aerodromes.geojson URL that should never have existed
  // -- the entire cache-busting system @open-vfr/shared/tileManifest exists
  // for was silently defeated for every file, this whole time. Fixed with a
  // small gating state flag (manifestReady, set by the separate effect
  // below) added to this effect's own dependency array -- the FIRST run (on
  // mount, manifest not ready yet) bails out via the guard below without
  // creating a map or registering a cleanup function; once manifestReady
  // flips true, this effect re-runs (no stale cleanup to worry about, since
  // the bailed-out first run returned none) and proceeds exactly as before.
  // Bounded by waitForTileManifest()'s own timeout, so a slow/offline first
  // launch still degrades gracefully to unversioned URLs after ~3s rather
  // than blocking the map forever.
  const [manifestReady, setManifestReady] = useState(false)
  useEffect(() => {
    waitForTileManifest(TILES_BASE_URL).then(() => setManifestReady(true))
  }, [])

  // Initialise map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current || !manifestReady) return

    // Sources start on the active country; the swap effects below take
    // over when it changes.
    appliedRegionRef.current = region
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: getMapStyle(region, mapCountries(region)),
      // Last known own position (Passive location mode) when there is one;
      // the home-airfield fly-to below still takes over when set.
      // Without one, the middle of the active country.
      center: (() => {
        const lp = readLastPosition()
        if (lp) return [lp.lng, lp.lat] as [number, number]
        const bb = EUROPEAN_REGIONS.find((x) => x.code === region)?.bbox
        return bb ? [(bb[1] + bb[3]) / 2, (bb[0] + bb[2]) / 2] as [number, number] : [18.07, 59.33] as [number, number]
      })(),
      zoom: 8,
      minZoom: 4,
      maxZoom: 17,
      maxPitch: 0,
      pitchWithRotate: false,
      attributionControl: false,
      // No symbol fade: MapLibre fades symbols for 300 ms after every
      // placement change and repaints at display rate meanwhile; each GeoJSON
      // update in flight (aircraft, trajectory, traffic) changes placement.
      // Same setting as native (getProtomapsStyle's transition: 0).
      fadeDuration: 0,
      maxTileCacheZoomLevels: tileCacheZoomLevels(),
    })
    mapRef.current = map

    // Zoom buttons only: orientation lives in MapCompass (bottom right, as on native).
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right')
    // Prototype: the map tools menu button (3x3 dot grid) is React, portalled
    // into this host so they sit in MapLibre's top-right stack.
    const toolbarCtrlDiv = document.createElement('div')
    toolbarCtrlDiv.className = 'maplibregl-ctrl'
    setToolbarHost(toolbarCtrlDiv)
    map.addControl({ onAdd: () => toolbarCtrlDiv, onRemove: () => {} }, 'top-right')
    // Scale, altitude-filter band and data attribution live in MapInfoBar
    // (React overlay, bottom-right) -- MapLibre's own ScaleControl and
    // AttributionControl are deliberately not added. attributionControl:
    // false above; credits are listed in MapInfoBar's (i) dialog instead.

    // Locate button (Off / Passive; Follow while flying) -- behaviour lives
    // in locateClickRef so the click always sees current React state.
    const locateBtn = document.createElement('button')
    locateBtn.innerHTML = LOCATE_ICON_SVG
    locateBtn.style.cssText = 'display:flex;align-items:center;justify-content:center;'
    locateBtn.addEventListener('click', () => locateClickRef.current())
    locateBtnRef.current = locateBtn
    const locateCtrlDiv = document.createElement('div')
    locateCtrlDiv.className = 'maplibregl-ctrl maplibregl-ctrl-group'
    locateCtrlDiv.appendChild(locateBtn)
    map.addControl({ onAdd: () => locateCtrlDiv, onRemove: () => {} }, 'top-right')

    // Register canvas-drawn icons on demand — fires for each missing image ID
    // before the layer renders. This handles the init race where symbol layers
    // in the initial style try to resolve images before styledata fires.
    const registerAllImages = () => {
      registerAerodromeImages(map)
      registerNsaHatch(map)
      registerNavaidImages(map)
      registerObstacleImages(map)
      registerLandmarkImages(map)
      registerAllWindBarbIcons(map)
      registerTrafficIcons(map).catch(console.warn)  // async fire-and-forget
      // Register the SVG aircraft icon — category-specific if a profile is selected,
      // otherwise the default cessna icon.
      const profile = selectedAircraftProfileRef.current
      const url = (profile ? aircraftIconUrl(profile.category) : null) ?? '/aircraft_icons/cessna.svg'
      registerAircraftImageFromSvg(map, url).catch(console.warn)
    }
    const handleStyleImageMissing = (ev: { id: string }) => {
      if (ev.id === PYLON_IMAGE && !map.hasImage(PYLON_IMAGE)) {
        const img = pylonImage()
        if (img) map.addImage(PYLON_IMAGE, img, { pixelRatio: 2 })
        return
      }
      registerAllImages()
      registerWindBarbIcon(map, ev.id)
    }
    map.on('styleimagemissing', handleStyleImageMissing)

    // Suppress the PMTiles "Wrong magic number" transient error that fires on
    // first startup when the pmtiles library reads the archive header before the
    // Vite dev server's response is fully available. The library retries and the
    // map loads successfully — without this handler, MapLibre re-throws the error
    // as an uncaught promise rejection attributed to the map-creation line.
    map.on('error', (ev) => {
      if (ev.error?.message?.includes('Wrong magic number')) return
      console.error('[map]', ev.error ?? ev)
    })

    // 'styledata' fires when the style object is fully parsed (layers exist).
    // NOTE: initial altitude ceiling + layer visibility are deliberately NOT
    // applied here anymore -- they used to call applyAltitudeCeiling(DEFAULT_CEILING_FT)
    // and LAYER_GROUPS.forEach(defaultOn) unconditionally, racing the dedicated
    // sync effects below (ceilingFt effect, visibility effect) that apply the
    // real persisted RxDB value. Both effects already self-handle the
    // not-yet-loaded case (`map.isStyleLoaded() ? apply() : map.once('styledata', apply)`),
    // so they're the single source of truth. Confirmed via live repro: whichever
    // handler's 'styledata' listener happened to fire LAST won, so a toggle whose
    // persisted value differed from its `defaultOn` (e.g. hillshade turned ON and
    // saved) would render at the WRONG visibility after a fresh page load --
    // reading 'off' on the map despite the panel correctly showing ON -- until the
    // user manually re-toggled it (which runs setVisibility() and forces a fresh,
    // unambiguous apply()). Removing this block leaves exactly one writer per
    // setting, eliminating the race outright rather than trying to win it.
    // The cleanup this handler builds (the window keydown listener) is kept here: a value returned from an event
    // handler is thrown away, so the listener used to stay on window after the map was removed.
    let styleReadyCleanup: (() => void) | undefined
    map.once('styledata', () => {
      // Also register here so images are guaranteed present before any render.
      registerAllImages()

      // ── Route planning sources + layers (rendered above all aviation layers) ──
      map.addSource('route-line', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addSource('route-points', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      // Faint dark track under the dashes: keeps the route readable over pale
      // terrain and over magenta/purple airspace outlines.
      map.addLayer({
        id: 'route-line-casing',
        type: 'line',
        source: 'route-line',
        paint: { 'line-color': 'rgba(15,10,30,0.2)', 'line-width': ROUTE_CASING_WIDTH },
      })
      // Glow under the leg that is unlocked for dragging in flight (filter
      // set from unlockedLeg; matches nothing otherwise).
      map.addLayer({
        id: 'route-leg-unlocked',
        type: 'line',
        source: 'route-line',
        filter: ['==', ['get', 'legIndex'], -1],
        paint: { 'line-color': DRAG_ROUTE_COLOR, 'line-opacity': 0.45, 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 10, 13, 14, 16, 18], 'line-blur': 2 },
      })
      map.addLayer({
        id: 'route-line-layer',
        type: 'line',
        source: 'route-line',
        // Width grows with zoom so the line reads as a corridor close in
        // and stays thin on an overview (same stops on native).
        paint: { 'line-color': '#e040fb', 'line-width': ROUTE_LINE_WIDTH, 'line-dasharray': [4, 2] },
      })
      // Direction chevrons along each leg. A text glyph placed along the
      // line needs no image asset; keep-upright off so the chevron always
      // points in the direction of flight. Skipped automatically on legs
      // too short for the spacing. Same spacing as native.
      map.addLayer({
        id: 'route-direction-layer',
        type: 'symbol',
        source: 'route-line',
        layout: {
          'symbol-placement': 'line',
          'symbol-spacing': 120,
          'text-field': '>',
          'text-size': 16,
          'text-font': ['Noto Sans Medium'],
          'text-rotation-alignment': 'map',
          'text-pitch-alignment': 'map',
          'text-keep-upright': false,
          // Chevrons give way to the leg labels (placed first, being the
          // upper layer) but never push anything else aside.
          'text-allow-overlap': false,
          'text-ignore-placement': true,
          'text-padding': 2,
        },
        paint: { 'text-color': '#e040fb', 'text-halo-color': 'rgba(0,0,0,0.8)', 'text-halo-width': 1.5 },
      })
      map.addLayer({
        id: 'route-waypoints-casing',
        type: 'circle',
        source: 'route-points',
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, ['case', ['get', 'endpoint'], 11, 0], 8, 11],
          'circle-color': 'rgba(0,0,0,0)',
          'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 6, ['case', ['get', 'endpoint'], 1.5, 0], 8, 1.5],
          'circle-stroke-color': 'rgba(15,10,30,0.7)',
        },
      })
      map.addLayer({
        id: 'route-waypoints-circle',
        type: 'circle',
        source: 'route-points',
        // Hollow ring: a snapped point's own symbol (aerodrome, navaid, VRP)
        // stays visible inside it; a free point shows just the ring. Same
        // on native.
        // Intermediate points vanish on an overview (below zoom 7); the
        // start/end rings always show.
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, ['case', ['get', 'endpoint'], 9, 0], 8, 9],
          'circle-color': '#ffffff',
          'circle-opacity': 0.15,
          'circle-stroke-color': '#e040fb',
          'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 6, ['case', ['get', 'endpoint'], 2.5, 0], 8, 2.5],
        },
      })
      // Selected route end while extending the route (filter set from
      // `extending`; matches nothing otherwise).
      map.addLayer({
        id: 'route-end-selected',
        type: 'circle',
        source: 'route-points',
        filter: ['==', ['get', 'seq'], -1],
        paint: { 'circle-radius': 14, 'circle-color': DRAG_ROUTE_FILL, 'circle-stroke-width': 2.5, 'circle-stroke-color': DRAG_ROUTE_COLOR },
      })
      map.addLayer({
        id: 'route-waypoints-label',
        type: 'symbol',
        source: 'route-points',
        layout: {
          // Zoomed out, only the start/end names are drawn; intermediate
          // names reappear from zoom 8 (same rule on native).
          // Points crowding a neighbour (e.g. the present-position points
          // a Direct To leaves behind) keep their name for zoom 11+.
          'text-field': ['step', ['zoom'], ['case', ['get', 'endpoint'], ['get', 'name'], ''], 8, ['case', ['get', 'crowded'], '', ['get', 'name']], 11, ['get', 'name']],
          'text-font': ['Noto Sans Medium'],
          'text-size': 11,
          'text-anchor': 'bottom-left',
          'text-offset': [0.5, -0.3],
          'text-allow-overlap': true,
          'text-ignore-placement': true,
        },
        paint: {
          'text-color': '#e040fb',
          'text-halo-color': '#ffffff',
          'text-halo-width': 1.5,
        },
      })

      // ── Alternate destination line ────────────────────────────────────────
      map.addSource('alternate-line', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addSource('alternate-point', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addLayer({
        id: 'alternate-line-layer',
        type: 'line',
        source: 'alternate-line',
        paint: { 'line-color': '#fb923c', 'line-width': 2, 'line-dasharray': [3, 4] },
      })
      map.addLayer({
        id: 'alternate-point-layer',
        type: 'circle',
        source: 'alternate-point',
        paint: {
          'circle-radius': 6,
          'circle-color': '#ffffff',
          'circle-stroke-color': '#fb923c',
          'circle-stroke-width': 2,
        },
      })
      map.addLayer({
        id: 'alternate-label-layer',
        type: 'symbol',
        source: 'alternate-point',
        layout: {
          'text-field': ['get', 'name'],
          'text-font': ['Noto Sans Medium'],
          'text-size': 11,
          'text-anchor': 'bottom-left',
          'text-offset': [0.5, -0.3],
          'text-allow-overlap': true,
        },
        paint: {
          'text-color': '#fdba74',
          'text-halo-color': '#000000',
          'text-halo-width': 1.5,
        },
      })

      // All route/alternate sources are now registered — safe to sync route data.

      // ── Rubber-band drag-insert sources + layers ──────────────────────────
      // route-midpoints: grab handles at the midpoint of each planned leg.
      map.addSource('route-midpoints', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      // route-drag-preview: live two-segment preview while a drag is in progress.
      map.addSource('route-drag-preview', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      // While dragging, the route as it will be after the drop is drawn in a
      // distinct colour and the original route stays in place, faded.
      map.addLayer({
        id: 'route-drag-preview-layer',
        type: 'line',
        source: 'route-drag-preview',
        paint: { 'line-color': DRAG_ROUTE_COLOR, 'line-width': ROUTE_LINE_WIDTH, 'line-dasharray': [4, 2] },
      })
      // route-snap-hint: the feature the dragged point currently snaps to
      // (ring at its position, name above it), so the result is visible
      // before the drop.
      map.addSource('route-snap-hint', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addLayer({
        id: 'route-snap-hint-ring',
        type: 'circle',
        source: 'route-snap-hint',
        paint: { 'circle-radius': 12, 'circle-color': DRAG_ROUTE_FILL, 'circle-stroke-width': 2, 'circle-stroke-color': DRAG_ROUTE_COLOR },
      })
      map.addLayer({
        id: 'route-snap-hint-label',
        type: 'symbol',
        source: 'route-snap-hint',
        layout: {
          'text-field': ['get', 'label'],
          'text-size': 13,
          'text-offset': [0, -1.6],
          'text-anchor': 'bottom',
          'text-font': ['Noto Sans Medium'],
          'text-allow-overlap': true,
          'text-ignore-placement': true,
        },
        paint: { 'text-color': DRAG_ROUTE_COLOR, 'text-halo-color': 'rgba(0,0,0,0.8)', 'text-halo-width': 2 },
      })
      // Fade only the original legs a drag replaces (both legs at a moved
      // point, the one leg being split); the rest of the route stays as is.
      const fadeRoute = (legs: number[]) => {
        const opacity = legs.length === 0 ? 1
          : ['case', ['in', ['get', 'legIndex'], ['literal', legs]], 0.35, 1] as unknown as number
        if (map.getLayer('route-line-layer')) map.setPaintProperty('route-line-layer', 'line-opacity', opacity)
        if (map.getLayer('route-line-casing')) {
          map.setPaintProperty('route-line-casing', 'line-opacity', legs.length === 0 ? 1
            : ['case', ['in', ['get', 'legIndex'], ['literal', legs]], 0.3, 1] as unknown as number)
        }
        if (map.getLayer('route-direction-layer')) map.setPaintProperty('route-direction-layer', 'text-opacity', opacity)
      }
      map.addLayer({
        id: 'route-midpoints-layer',
        type: 'circle',
        source: 'route-midpoints',
        paint: {
          'circle-radius': 5,
          'circle-color': 'rgba(255,255,255,0.15)',
          'circle-stroke-color': '#e040fb',
          'circle-stroke-width': 1.5,
          'circle-stroke-opacity': 0.65,
        },
      })

      // ── Leg labels (heading + IAS) — shown when not in planning mode ─────
      map.addSource('route-leg-labels', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      // Three variants of the same label (richest first in placement order,
      // i.e. added last): each is placed along the leg only if it fits the
      // leg's on-screen length, and the collision rules hide the shorter
      // ones under a longer one that was placed. Same scheme on native.
      for (const [id, prop] of [['route-leg-labels-short', 'labelShort'], ['route-leg-labels-mid', 'labelMid'], ['route-leg-labels-full', 'labelFull']] as const) {
        map.addLayer({
          id,
          type: 'symbol',
          source: 'route-leg-labels',
          layout: {
            'symbol-placement': 'line-center',
            'text-field': ['get', prop],
            'text-font': ['Noto Sans Medium'],
            'text-size': 11,
            'text-rotation-alignment': 'map',
            'text-pitch-alignment': 'map',
            'text-offset': [0, -1.1],
            'text-allow-overlap': false,
            // Claims its space so the direction chevrons underneath hide.
            'text-ignore-placement': false,
            'text-padding': 2,
          },
          paint: {
            'text-color': '#ffffff',
            'text-halo-color': '#8b14b0',
            'text-halo-width': 1.5,
          },
        })
      }

      // ── Past-track overlay ───────────────────────────────────────────────
      map.addSource('past-track', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addLayer({
        id: 'past-track-layer',
        type: 'line',
        source: 'past-track',
        filter: ['==', ['get', 'kind'], 'track'],
        paint: { 'line-color': FLOWN_COLOR, 'line-width': 2.5, 'line-opacity': 0.9 },
      })
      // Recording gaps (GPS loss): dashed red bridge, not a believable line.
      map.addLayer({
        id: 'past-track-gap-layer',
        type: 'line',
        source: 'past-track',
        filter: ['==', ['get', 'kind'], 'gap'],
        paint: { 'line-color': FLOWN_GAP_COLOR, 'line-width': 2.5, 'line-opacity': 0.9, 'line-dasharray': [1.5, 2] },
      })

      // ── Flown trail (active flight log, in flying mode) ───────────────────
      // Added after the route layers and before the aircraft symbol: above
      // the route (flying on track would hide it), below the aircraft.
      map.addSource('live-trail', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addLayer({
        id: 'live-trail-layer',
        type: 'line',
        source: 'live-trail',
        filter: ['==', ['get', 'kind'], 'track'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': FLOWN_COLOR, 'line-width': 2.5, 'line-opacity': 0.85 },
      })
      map.addLayer({
        id: 'live-trail-gap-layer',
        type: 'line',
        source: 'live-trail',
        filter: ['==', ['get', 'kind'], 'gap'],
        paint: { 'line-color': FLOWN_GAP_COLOR, 'line-width': 2.5, 'line-opacity': 0.9, 'line-dasharray': [1.5, 2] },
      })

      // Panning: 'grabbing' regardless of the tool cursor, restored on release.
      map.on('dragstart', () => { map.getCanvas().style.cursor = 'grabbing' })
      map.on('dragend', () => { map.getCanvas().style.cursor = baseCursor() })

      // ── Drag-insert interaction ────────────────────────────────────────────
      map.on('mouseenter', 'route-midpoints-layer', () => {
        map.getCanvas().style.cursor = 'grab'
      })
      map.on('mouseleave', 'route-midpoints-layer', () => {
        if (!dragInsertRef.current && !dragMoveRef.current) {
          map.getCanvas().style.cursor = baseCursor()
        }
      })

      // ── Route-line hover → sync VirtualRadar crosshair cursor ─────────────
      map.on('mousemove', 'route-line-layer', (e) => {
        if (routeWaypointsRef.current.length < 2) return
        const distNm = distanceAlongRouteNm(routeWaypointsRef.current, e.lngLat)
        setProfileCursorNmRef.current(distNm)
      })
      map.on('mouseleave', 'route-line-layer', () => {
        setProfileCursorNmRef.current(null)
        if (!dragInsertRef.current && !dragMoveRef.current) map.getCanvas().style.cursor = baseCursor()
      })
      map.on('mouseenter', 'route-line-layer', () => {
        if (dragInsertRef.current || dragMoveRef.current || editBlocked()) return
        // Ground: the leg itself can be dragged. Flight: a tap unlocks it.
        map.getCanvas().style.cursor = flyingModeRef.current === 'off' ? 'grab' : 'pointer'
      })

      // Route editing guard (see unlockedLeg): on the ground every leg and
      // point can be dragged; in flight only the unlocked leg and its two end
      // points. A press on a locked one lets the map pan as usual and arms
      // the "tap to unlock" hint, shown if that press turns into a drag.
      const editBlocked = () => rulerModeRef.current || placingUserWpRef.current
      const legDraggable = (leg: number) =>
        !editBlocked() && (flyingModeRef.current === 'off' || unlockedLegRef.current === leg)
      const pointDraggable = (wp: number) => {
        if (editBlocked()) return false
        if (flyingModeRef.current === 'off') return true
        const u = unlockedLegRef.current
        return u != null && (wp === u || wp === u + 1)
      }
      // Touch on the ground: a finger pan that starts on the route must not
      // edit it by surprise (a mouse drag on the line is deliberate, a finger
      // pan is not). Until an edit is open, only the leg selected by a tap
      // (and its end points) can be dragged; once the edit banner is up
      // (and not while adding points) everything can. Same rule as native.
      const touchFreeEdit = () => editSessionActiveRef.current && !extendingRef.current
      const touchLegDraggable = (leg: number) => legDraggable(leg) &&
        (flyingModeRef.current !== 'off' || touchFreeEdit() || selectedLegRef.current === leg)
      const touchPointDraggable = (wp: number) => {
        if (!pointDraggable(wp)) return false
        if (flyingModeRef.current !== 'off' || touchFreeEdit()) return true
        const s = selectedLegRef.current
        if (s != null && (wp === s || wp === s + 1)) return true
        return extendingRef.current && wp === routeWaypointsRef.current.length - 1
      }
      let lockedPress = false
      const noteLockedPress = () => { lockedPress = flyingModeRef.current !== 'off' && !editBlocked() }
      map.on('dragstart', () => {
        if (lockedPress) setRouteHint('Route is locked in flight. Tap a leg to unlock it.')
        lockedPress = false
      })
      // A press that ends without a drag is a click. (dragstart can fire a
      // frame after the pointer is already up, so not reset on mouseup.)
      map.on('click', () => { lockedPress = false })

      // ── Drag-move existing waypoints ─────────────────────────────────────
      map.on('mouseenter', 'route-waypoints-circle', (e) => {
        if (dragInsertRef.current || dragMoveRef.current) return
        const wpIndex = (e.features?.[0]?.properties?.seq as number) - 1
        if (pointDraggable(wpIndex)) map.getCanvas().style.cursor = 'grab'
        else if (flyingModeRef.current !== 'off') map.getCanvas().style.cursor = 'pointer'
      })
      map.on('mouseleave', 'route-waypoints-circle', () => {
        if (!dragInsertRef.current && !dragMoveRef.current) {
          map.getCanvas().style.cursor = baseCursor()
        }
      })
      map.on('mousedown', 'route-waypoints-circle', (e) => {
        if (e.originalEvent.button !== 0) return
        const feat = e.features?.[0]
        const seq = feat?.properties?.seq as number
        const wpIndex = seq - 1   // seq is 1-based
        if (wpIndex < 0) return
        if (!pointDraggable(wpIndex)) { noteLockedPress(); return }
        e.preventDefault()
        e.originalEvent.stopPropagation()
        suppressNextClickRef.current = true
        dragMoveRef.current = { wpIndex, cur: e.lngLat, moved: false, startPt: e.point }
        map.getCanvas().style.cursor = 'grabbing'
        map.dragPan.disable()
      })

      map.on('mousedown', 'route-midpoints-layer', (e) => {
        if (e.originalEvent.button !== 0 || dragMoveRef.current) return
        const feat = e.features?.[0]
        const legIndex = feat?.properties?.legIndex as number ?? -1
        if (legIndex < 0) return
        if (!legDraggable(legIndex)) { noteLockedPress(); return }
        e.preventDefault()
        e.originalEvent.stopPropagation()

        dragInsertRef.current = { legIndex, cur: e.lngLat, moved: false, startPt: e.point }
        map.getCanvas().style.cursor = 'grabbing'
        // Disable map panning during drag.
        map.dragPan.disable()
      })

      // The leg line itself is a drag handle too (rubber-band a new point
      // into it), not only the midpoint circle shown while adding points.
      // Hit-tested with a few px of slack: the line is only 2-4 px wide.
      const LINE_HIT_PX = 6
      const onRouteLine = (p: maplibregl.Point): boolean => {
        if (!map.getLayer('route-line-layer')) return false
        const box: [maplibregl.PointLike, maplibregl.PointLike] = [[p.x - LINE_HIT_PX, p.y - LINE_HIT_PX], [p.x + LINE_HIT_PX, p.y + LINE_HIT_PX]]
        return map.queryRenderedFeatures(box, { layers: ['route-line-layer'] }).length > 0
      }
      map.on('mousedown', (e) => {
        if (e.originalEvent.button !== 0 || dragInsertRef.current || dragMoveRef.current) return
        const wps = routeWaypointsRef.current
        if (wps.length < 2 || !onRouteLine(e.point)) return
        const handles = ['route-waypoints-circle', 'route-midpoints-layer'].filter((id) => map.getLayer(id))
        if (map.queryRenderedFeatures(e.point, { layers: handles }).length > 0) return
        const legIndex = navigatingLeg(wps, e.lngLat)
        if (!legDraggable(legIndex)) { noteLockedPress(); return }
        e.preventDefault()
        dragInsertRef.current = { legIndex, cur: e.lngLat, moved: false, startPt: e.point }
        map.dragPan.disable()
      })

      // Shared snap-query helper used by the live drag preview and both
      // commitDrag variants.
      // Holding Alt while dragging turns snapping off, so a point can be placed
      // (or nudged) exactly where it is dropped even next to, or on top of, a
      // POI. Without it every drop within SNAP_PX of a POI snaps to it, and a
      // point already on a POI can only be moved by dragging far away.
      type DragEvent = { lngLat: maplibregl.LngLat; point: maplibregl.Point; originalEvent?: { altKey?: boolean } }
      // With `neighboursOf`, the route points before/after that waypoint
      // are targets too: dropping a point onto its neighbour removes it
      // (see neighbourAtDrop), and the live hint says so.
      const snapQuery = (e: DragEvent, neighboursOf?: number): SnapCandidate[] => {
        if (e.originalEvent?.altKey) return []
        const SNAP_PX = 20
        const box: [maplibregl.PointLike, maplibregl.PointLike] = [
          [e.point.x - SNAP_PX, e.point.y - SNAP_PX],
          [e.point.x + SNAP_PX, e.point.y + SNAP_PX],
        ]
        const layers = withTileClones(map, neighboursOf == null ? SNAP_LAYERS : [...SNAP_LAYERS, 'route-waypoints-circle'])
        const hits = map.queryRenderedFeatures(box, { layers })
        const out = buildCandidates(hits.filter((f) => f.layer.id !== 'route-waypoints-circle'))
        if (neighboursOf != null) {
          const wps = routeWaypointsRef.current
          for (const f of hits) {
            if (f.layer.id !== 'route-waypoints-circle') continue
            const i = (f.properties?.seq as number) - 1
            if (Math.abs(i - neighboursOf) !== 1) continue
            const w = wps[i]
            if (!w) continue
            const name = w.name ?? `WP${i + 1}`
            // Stored coordinates, so the drop compares equal exactly.
            out.push({ kind: 'WP', waypoint: { lat: w.lat, lng: w.lng, name }, displayName: `Remove ${name}` })
          }
        }
        return out
      }

      const buildCandidates = (hits: maplibregl.MapGeoJSONFeature[]): SnapCandidate[] => {
        const seen = new Set<string>()
        const out: SnapCandidate[] = []
        for (const feat of hits) {
          const [gLng, gLat] = truePosition(feat)       // a reporting point the map moved beside another symbol is routed at its true place
          const name = extractSnapName(feat)
          const key  = `${name}|${gLng.toFixed(4)}|${gLat.toFixed(4)}`
          if (seen.has(key)) continue
          seen.add(key)
          const snapKind = extractSnapKind(feat)
          out.push({ kind: snapKind, icon: snapIconName(snapKind, landmarkKind(feat.properties)), displayName: extractSnapDisplayName(feat), waypoint: { lng: gLng, lat: gLat, name } })
        }
        return out
      }

      // Live snap while dragging: where the preview should end (the chosen
      // feature's position, or the pointer) and the hint drawn there.
      const liveSnap = (e: DragEvent, neighboursOf?: number): [number, number] => {
        const candidates = snapQuery(e, neighboursOf)
        const i = chooseSnapTarget(candidates, e.lngLat)
        const hint = map.getSource('route-snap-hint') as GeoJSONSource | undefined
        if (i < 0) {
          hint?.setData({ type: 'FeatureCollection', features: [] })
          return [e.lngLat.lng, e.lngLat.lat]
        }
        const t = candidates[i]
        const wps = routeWaypointsRef.current
        const label = neighboursOf != null && neighbourAtDrop(wps, neighboursOf, t.waypoint) >= 0
          ? `Remove ${wps[neighboursOf]?.name ?? `WP${neighboursOf + 1}`}`
          : snapHintText(t, candidates.length - 1)
        hint?.setData({
          type: 'FeatureCollection',
          features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [t.waypoint.lng, t.waypoint.lat] },
            properties: { label } }],
        })
        return [t.waypoint.lng, t.waypoint.lat]
      }

      // Drag-insert preview: midpoint handle → new waypoint between two legs.
      const beyondSlop = (start: { x: number; y: number } | undefined, p: maplibregl.Point) =>
        !start || Math.hypot(p.x - start.x, p.y - start.y) > DRAG_SLOP_PX
      const previewInsert = (dragI: { legIndex: number; cur: maplibregl.LngLat; moved?: boolean; startPt?: { x: number; y: number } }, e: DragEvent) => {
        dragI.cur = e.lngLat
        if (!dragI.moved && !beyondSlop(dragI.startPt, e.point)) return
        dragI.moved = true
        const wps = routeWaypointsRef.current
        const { legIndex } = dragI
        if (legIndex < 0 || legIndex >= wps.length - 1) return
        const from = wps[legIndex]
        const to   = wps[legIndex + 1]
        const mid  = liveSnap(e)
        fadeRoute([legIndex])
        ;(map.getSource('route-drag-preview') as GeoJSONSource | undefined)?.setData({
          type: 'FeatureCollection',
          features: [{ type: 'Feature', geometry: { type: 'MultiLineString', coordinates: [
            [[from.lng, from.lat], mid],
            [mid, [to.lng, to.lat]],
          ] }, properties: {} }],
        })
      }

      // Drag-move preview: existing waypoint → new position.
      const previewMove = (dragM: { wpIndex: number; cur: maplibregl.LngLat; moved: boolean; startPt?: { x: number; y: number } }, e: DragEvent) => {
        dragM.cur = e.lngLat
        if (!dragM.moved && !beyondSlop(dragM.startPt, e.point)) return
        dragM.moved = true
        const wps = routeWaypointsRef.current
        const { wpIndex } = dragM
        const cur = liveSnap(e, wpIndex)
        const segs: [number, number][][] = []
        if (wpIndex > 0)              segs.push([[wps[wpIndex - 1].lng, wps[wpIndex - 1].lat], cur])
        if (wpIndex < wps.length - 1) segs.push([cur, [wps[wpIndex + 1].lng, wps[wpIndex + 1].lat]])
        fadeRoute([wpIndex - 1, wpIndex])
        ;(map.getSource('route-drag-preview') as GeoJSONSource | undefined)?.setData({
          type: 'FeatureCollection',
          features: segs.length > 0 ? [{ type: 'Feature', geometry: { type: 'MultiLineString', coordinates: segs }, properties: {} }] : [],
        })
      }

      map.on('mousemove', (e) => {
        const dragI = dragInsertRef.current
        if (dragI) { previewInsert(dragI, e); return }
        const dragM = dragMoveRef.current
        if (dragM) { previewMove(dragM, e); return }

        // Extending the route: a dashed line from the route's end to the
        // pointer shows where the next click would go.
        if (extendingRef.current) {
          const wps = routeWaypointsRef.current
          const end = wps[wps.length - 1]
          if (end) {
            ;(map.getSource('route-drag-preview') as GeoJSONSource | undefined)?.setData({
              type: 'FeatureCollection',
              features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: [[end.lng, end.lat], [e.lngLat.lng, e.lngLat.lat]] }, properties: {} }],
            })
          }
        }

        // Aircraft drag-to-reposition (sim mode): live preview follows cursor.
        if (aircraftDragRef.current) {
          ;(map.getSource('aircraft-position') as GeoJSONSource | undefined)?.setData({
            type: 'FeatureCollection',
            features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [e.lngLat.lng, e.lngLat.lat] }, properties: { trackDeg: gpsPositionRef.current?.trackDeg ?? 0 } }],
          })
        }
      })

      const clearPreview = () => {
        fadeRoute([])
        ;(map.getSource('route-drag-preview') as GeoJSONSource | undefined)?.setData(
          { type: 'FeatureCollection', features: [] },
        )
        ;(map.getSource('route-snap-hint') as GeoJSONSource | undefined)?.setData(
          { type: 'FeatureCollection', features: [] },
        )
      }

      const clearLegLongPress = () => {
        if (legLongPressRef.current !== null) {
          clearTimeout(legLongPressRef.current)
          legLongPressRef.current = null
        }
      }

      const commitDrag = (e: DragEvent) => {
        // ── Commit drag-move (existing waypoint repositioned) ─────────────
        const dragM = dragMoveRef.current
        if (dragM) {
          dragMoveRef.current = null
          map.dragPan.enable()
          clearPreview()
          map.getCanvas().style.cursor = baseCursor()
          if (!dragM.moved) {
            // Stationary tap. In flight: the point's action menu (the click
            // that follows stays suppressed). On the ground: let the click
            // through, so the feature under the point opens as usual (or the
            // route's last point starts adding points).
            if (flyingModeRef.current !== 'off') {
              setWpMenu({ wpIdx: dragM.wpIndex, x: e.point.x, y: e.point.y })
            } else {
              suppressNextClickRef.current = false
            }
            return
          }
          // A drag produces no click, so nothing is left to suppress.
          suppressNextClickRef.current = false

          const { wpIndex } = dragM
          const moveWp = (wp: RouteWaypoint) => {
            // Dropped onto the previous/next point: remove instead of
            // leaving a zero-length leg.
            if (neighbourAtDrop(routeWaypointsRef.current, wpIndex, wp) >= 0) {
              removeWaypointAtRef.current(wpIndex)
              return
            }
            setRouteWaypoints((prev) => {
              const next = [...prev]
              next[wpIndex] = wp
              return next
            })
          }
          // One nearby target commits straight away (the live preview
          // already showed it); 2+ open the picker, aerodromes first.
          const all = snapQuery(e, wpIndex)
          // The picker can't offer "remove" (its pick goes through a move),
          // so neighbours only count when they are the sole target.
          const real = all.filter((c) => neighbourAtDrop(routeWaypointsRef.current, wpIndex, c.waypoint) < 0)
          if (all.length === 0) {
            moveWp({ lng: e.lngLat.lng, lat: e.lngLat.lat })
          } else if (all.length === 1 || real.length === 0) {
            moveWp(all[0].waypoint)
          } else if (neighbourAtDrop(routeWaypointsRef.current, wpIndex, all[Math.max(0, chooseSnapTarget(all, e.lngLat))].waypoint) >= 0) {
            // Same choice as the live preview: the nearest target is the
            // previous/next route point, so the drop removes the dragged point.
            moveWp(all[chooseSnapTarget(all, e.lngLat)].waypoint)
          } else if (real.length === 1) {
            moveWp(real[0].waypoint)
          } else {
            const candidates = sortSnapCandidates([...real, { kind: 'PT', waypoint: { lng: e.lngLat.lng, lat: e.lngLat.lat } }], e.lngLat)
            setSnapPicker({ candidates, x: e.point.x, y: e.point.y, insertAt: wpIndex, replaceMode: true })
          }
          return
        }

        // ── Commit drag-insert (new waypoint inserted between two legs) ────
        const dragI = dragInsertRef.current
        if (!dragI) return
        dragInsertRef.current = null
        map.dragPan.enable()
        clearPreview()
        map.getCanvas().style.cursor = baseCursor()
        // A press on a leg without dragging is a tap, not an insert: the
        // click that follows handles it (popup, unlock, add point).
        suppressNextClickRef.current = false
        if (!dragI.moved) return

        const { legIndex } = dragI
        const insertWp = (wp: RouteWaypoint) => {
          setRouteWaypoints((prev) => [
            ...prev.slice(0, legIndex + 1),
            wp,
            ...prev.slice(legIndex + 1),
          ])
          setLegOverrides((prev) => {
            const next = [...prev]
            const inherited = next[legIndex] ?? {}
            next.splice(legIndex + 1, 0, inherited)
            return next
          })
        }
        // Dropped back onto either end of the leg: nothing to insert.
        const wps = routeWaypointsRef.current
        const onEnd = (wp: RouteWaypoint) => neighbourAtDrop(wps, legIndex, wp) === legIndex + 1 || neighbourAtDrop(wps, legIndex + 1, wp) === legIndex
        const all = snapQuery(e)
        const real = all.filter((c) => !onEnd(c.waypoint))
        if (all.length > 0 && real.length === 0) return
        if (real.length === 0) {
          if (!onEnd({ lng: e.lngLat.lng, lat: e.lngLat.lat })) insertWp({ lng: e.lngLat.lng, lat: e.lngLat.lat })
        } else if (real.length === 1) {
          insertWp(real[0].waypoint)
        } else {
          const candidates = sortSnapCandidates([...real, { kind: 'PT', waypoint: { lng: e.lngLat.lng, lat: e.lngLat.lat } }], e.lngLat)
          setSnapPicker({ candidates, x: e.point.x, y: e.point.y, insertAt: legIndex + 1 })
          dragInsertRef.current = { legIndex, cur: dragI.cur }
        }
      }

      map.on('mouseup', commitDrag)

      // Aircraft drag commit — separate handler, runs after commitDrag.
      map.on('mouseup', (e) => {
        if (!aircraftDragRef.current) return
        aircraftDragRef.current = false
        map.dragPan.enable()
        map.getCanvas().style.cursor = baseCursor()
        teleportRef.current(e.lngLat.lat, e.lngLat.lng)
      })

      // ── Touch: start drag on waypoint handle ───────────────────────────
      map.on('touchstart', 'route-waypoints-circle', (e) => {
        if (e.originalEvent.touches.length !== 1) return  // ignore multi-touch / pinch
        const feat = e.features?.[0]
        const seq = feat?.properties?.seq as number
        const wpIndex = seq - 1
        if (wpIndex < 0) return
        if (!touchPointDraggable(wpIndex)) { noteLockedPress(); return }
        e.preventDefault()
        e.originalEvent.stopPropagation()
        suppressNextClickRef.current = true
        dragMoveRef.current = { wpIndex, cur: e.lngLat, moved: false, startPt: e.point }
        routeTouchArmedRef.current = true
        map.dragPan.disable()
      })

      // ── Touch: start drag on midpoint handle ───────────────────────────
      map.on('touchstart', 'route-midpoints-layer', (e) => {
        if (e.originalEvent.touches.length !== 1 || dragMoveRef.current) return
        const feat = e.features?.[0]
        const legIndex = feat?.properties?.legIndex as number ?? -1
        if (legIndex < 0) return
        if (!touchLegDraggable(legIndex)) { noteLockedPress(); return }
        e.preventDefault()
        e.originalEvent.stopPropagation()
        dragInsertRef.current = { legIndex, cur: e.lngLat, moved: false, startPt: e.point }
        routeTouchArmedRef.current = true
        map.dragPan.disable()
      })

      // ── Touch: tap or drag on leg line to insert a new waypoint ────────
      // Makes the full line a touch target, not just the small midpoint circle.
      //   short tap  (no drag)  → a plain click (popup / unlock / add point)
      //   long press (≥500 ms)  → leg menu: insert here / append
      //   touch + drag          → rubber-band drag-insert (same as midpoint)
      // In flight only on the unlocked leg; a locked leg pans the map, and a
      // long press there opens the leg menu via contextmenu.
      map.on('touchstart', (e) => {
        if (e.originalEvent.touches.length !== 1) return
        if (dragInsertRef.current || dragMoveRef.current) return  // midpoint / WP drag already active
        const wps = routeWaypointsRef.current
        if (wps.length < 2 || !onRouteLine(e.point)) return
        const handles = ['route-waypoints-circle', 'route-midpoints-layer'].filter((id) => map.getLayer(id))
        if (map.queryRenderedFeatures(e.point, { layers: handles }).length > 0) return
        const legIndex = Math.max(0, navigatingLeg(wps, e.lngLat))
        if (!touchLegDraggable(legIndex)) { noteLockedPress(); return }
        e.preventDefault()
        e.originalEvent.stopPropagation()
        suppressNextClickRef.current = true
        dragInsertRef.current = { legIndex, cur: e.lngLat, moved: false, startPt: e.point }
        routeTouchArmedRef.current = true
        map.dragPan.disable()
        // Long-press: show a context menu instead of auto-inserting.
        // The menu offers: Insert here / Append to end / Take Shortcut.
        legLongPressRef.current = setTimeout(() => {
          legLongPressRef.current = null
          const di = dragInsertRef.current
          if (!di || di.legIndex !== legIndex) return
          const cur = di.cur
          // Only fire if the finger hasn't drifted more than ~50 m.
          if (Math.abs(cur.lng - e.lngLat.lng) > 0.0005 || Math.abs(cur.lat - e.lngLat.lat) > 0.0005) return
          dragInsertRef.current = null
          map.dragPan.enable()
          clearPreview()
          const pt = map.project(cur)
          setLegMenu({ legIndex, lngLat: cur, x: pt.x, y: pt.y })
        }, 500)
      })

      // ── Touch: move ────────────────────────────────────────────────────
      map.on('touchmove', (e) => {
        if (e.originalEvent.touches.length !== 1) return
        const dragI = dragInsertRef.current
        if (dragI) {
          // Finger still within the tap slop: not a drag yet (and the
          // long-press menu may still come).
          if (!dragI.moved && !beyondSlop(dragI.startPt, e.point)) return
          dragI.moved = true
          clearLegLongPress()  // finger moved — cancel long-press auto-insert
          previewInsert(dragI, liftAboveFinger(e.point))
          return
        }
        const dragM = dragMoveRef.current
        if (dragM) {
          if (!dragM.moved && !beyondSlop(dragM.startPt, e.point)) return
          dragM.moved = true
          previewMove(dragM, liftAboveFinger(e.point))
        }
      })
      // On touch the dragged point sits FINGER_LIFT_PX above the finger, so
      // the finger does not cover the point being placed (or the snap hint).
      function liftAboveFinger(p: maplibregl.Point): DragEvent {
        const lifted = new maplibregl.Point(p.x, p.y - FINGER_LIFT_PX)
        return { point: lifted, lngLat: map.unproject(lifted) }
      }

      // ── Touch: commit drag on finger-lift ──────────────────────────────
      // lngLat is unreliable on touchend (finger lifted), so use last stored cur.
      map.on('touchend', () => {
        // Reset after this gesture's contextmenu (fired during the press).
        setTimeout(() => { routeTouchArmedRef.current = false }, 0)
        clearLegLongPress()
        if (!dragInsertRef.current && !dragMoveRef.current) return
        const cur = dragMoveRef.current?.cur ?? dragInsertRef.current?.cur
        if (!cur) return
        const point = map.project(cur)
        commitDrag({ lngLat: cur, point })
      })

      // Cancel a drag: Escape, or the browser cancelling the touch (a system gesture, palm rejection, a
      // notification). Without the second, the drag state stayed set with panning disabled, and the next touchend
      // committed a move the pilot never made.
      const cancelDrag = () => {
        clearLegLongPress()
        dragInsertRef.current = null
        dragMoveRef.current   = null
        map.dragPan.enable()
        clearPreview()
        map.getCanvas().style.cursor = baseCursor()
      }
      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape' && (dragInsertRef.current || dragMoveRef.current || legLongPressRef.current !== null)) {
          ev.preventDefault() // consumed: don't also close the open popup
          cancelDrag()
        }
      }
      map.on('touchcancel', () => { if (dragInsertRef.current || dragMoveRef.current || legLongPressRef.current !== null) cancelDrag() })
      window.addEventListener('keydown', onKeyDown)

      // ── Ruler measurement sources + layers ────────────────────────────────
      map.addSource('ruler-line', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addSource('ruler-points', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addLayer({
        id: 'ruler-line-layer',
        type: 'line',
        source: 'ruler-line',
        paint: { 'line-color': '#facc15', 'line-width': 2, 'line-dasharray': [6, 3] },
      })
      map.addLayer({
        id: 'ruler-points-layer',
        type: 'circle',
        source: 'ruler-points',
        paint: {
          'circle-radius': 6,
          'circle-color': '#facc15',
          'circle-stroke-color': '#1a1a2e',
          'circle-stroke-width': 2,
        },
      })
      map.addLayer({
        id: 'ruler-labels-layer',
        type: 'symbol',
        source: 'ruler-points',
        layout: {
          'text-field': ['get', 'label'],
          'text-font': ['Noto Sans Medium'],
          'text-size': 11,
          'text-anchor': 'bottom',
          'text-offset': [0, -0.9],
          'text-allow-overlap': true,
        },
        paint: {
          'text-color': '#facc15',
          'text-halo-color': '#000000',
          'text-halo-width': 1.5,
        },
      })

      // ── User waypoints sources + layers ───────────────────────────────────
      map.addSource('user-waypoints', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addLayer({
        id: 'user-waypoints-circle',
        type: 'circle',
        source: 'user-waypoints',
        paint: {
          'circle-radius': 7,
          'circle-color': '#facc15',
          'circle-stroke-color': '#7c3aed',
          'circle-stroke-width': 2,
        },
      })
      map.addLayer({
        id: 'user-waypoints-label',
        type: 'symbol',
        source: 'user-waypoints',
        layout: {
          'text-field': ['get', 'name'],
          'text-font': ['Noto Sans Medium'],
          'text-size': 11,
          'text-anchor': 'bottom-left',
          'text-offset': [0.6, -0.4],
          'text-allow-overlap': true,
        },
        paint: {
          'text-color': '#facc15',
          'text-halo-color': '#000000',
          'text-halo-width': 2.5,
        },
      })

      // ── Aircraft trajectory line ──────────────────────────────────────────
      // Line from aircraft to 5-min/5-NM ahead + perpendicular tick marks at
      // 1, 3, and 5 minute / NM intervals. Updated on every GPS tick.
      map.addSource('aircraft-trajectory', {
        type: 'geojson',
        maxzoom: OWN_SHIP_MAXZOOM,
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addLayer({
        id: 'aircraft-trajectory-line',
        type: 'line',
        source: 'aircraft-trajectory',
        filter: ['==', ['get', 'type'], 'line'],
        paint: {
          'line-color': '#facc15',
          'line-width': 2,
          'line-opacity': 0.75,
        },
      })
      map.addLayer({
        id: 'aircraft-trajectory-ticks',
        type: 'line',
        source: 'aircraft-trajectory',
        filter: ['==', ['get', 'type'], 'tick'],
        paint: {
          'line-color': '#facc15',
          'line-width': 2,
          'line-opacity': 0.75,
        },
      })

      // ── Aircraft position source + symbol layer ───────────────────────────
      // Rendered above all other layers; icon rotates with trackDeg.
      map.addSource('aircraft-position', {
        type: 'geojson',
        maxzoom: OWN_SHIP_MAXZOOM,
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addLayer({
        id: 'aircraft-symbol',
        type: 'symbol',
        source: 'aircraft-position',
        layout: {
          'icon-image':                'aircraft-icon',
          'icon-rotate':               ['get', 'trackDeg'],
          'icon-rotation-alignment':   'map',
          'icon-allow-overlap':        true,
          'icon-ignore-placement':     true,
          'icon-size':                 ['interpolate', ['linear'], ['zoom'], 5, 0.5, 9, 0.65, 13, 0.75],
        },
      })

      // ── Glide Range ring ──────────────────────────────────────────────────
      // Turquoise polygon ring showing maximum safe glide distance from current
      // GPS altitude + aircraft glide ratio. Updated every position tick.
      map.addSource('glide-range', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addLayer({
        id: 'glide-range-fill',
        type: 'fill',
        source: 'glide-range',
        paint: {
          'fill-color': '#06b6d4',
          'fill-opacity': 0.06,
        },
      })
      map.addLayer({
        id: 'glide-range-border',
        type: 'line',
        source: 'glide-range',
        paint: {
          'line-color': '#06b6d4',
          'line-width': 1.5,
          'line-dasharray': [4, 3],
          'line-opacity': 0.7,
        },
      })

      // ── Regional NOTAM circles ───────────────────────────────────────
      // Ad-hoc circles built from each FIR-wide NOTAM's own coordinates+
      // radius (see useRegionalNotams.ts) -- covers restricted/danger areas
      // that don't correspond to any charted airspace polygon (e.g.
      // temporary areas established mid-AIRAC-cycle via AIP supplement).
      map.addSource('notam-circles', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addLayer({
        id: 'notam-circles-fill',
        type: 'fill',
        source: 'notam-circles',
        paint: {
          'fill-color': NOTAM_COLOR,
          'fill-opacity': ACTIVE_AREA_FILL_OPACITY.notam,
        },
      })
      map.addLayer({
        id: 'notam-circles-border',
        type: 'line',
        source: 'notam-circles',
        paint: {
          'line-color': NOTAM_COLOR,
          'line-width': 1.5,
          'line-dasharray': [3, 2],
          'line-opacity': 0.8,
        },
      })

      // ── Regional NOTAM polygons (real area geometry) ──────────────────
      // Distinct from notam-circles above: these are NOTAMs where NMS-API
      // itself resolved the NOTAM text's area description into actual
      // multi-vertex Polygon/MultiPolygon geometry (see apps/api/src/
      // notam.ts's extractNotamPolygon()) -- e.g. a cross-border military
      // exercise box defined by a list of lat/lon vertices in the NOTAM
      // text, not a single point+radius. A solid (non-dashed) border
      // distinguishes a real charted shape from notam-circles' approximated
      // circle at a glance.
      map.addSource('notam-polygons', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addLayer({
        id: 'notam-polygons-fill',
        type: 'fill',
        source: 'notam-polygons',
        paint: {
          'fill-color': NOTAM_COLOR,
          'fill-opacity': ACTIVE_AREA_FILL_OPACITY.notam,
        },
      })
      map.addLayer({
        id: 'notam-polygons-border',
        type: 'line',
        source: 'notam-polygons',
        filter: ['!=', ['get', 'approximate'], true],
        paint: {
          'line-color': NOTAM_COLOR,
          'line-width': 1.5,
          'line-opacity': 0.85,
        },
      })
      // A polygon with an edge along a border/coastline that is drawn straight:
      // dashed, so it is not mistaken for an exact shape.
      map.addLayer({
        id: 'notam-polygons-border-approx',
        type: 'line',
        source: 'notam-polygons',
        filter: ['==', ['get', 'approximate'], true],
        paint: {
          'line-color': NOTAM_COLOR,
          'line-width': 1.5,
          'line-opacity': 0.85,
          'line-dasharray': [3, 2],
        },
      })

      // ── Matched restricted/danger area highlight ──────────────────────────
      // Drawn ABOVE the plain ofm airspace-fill-* layers so a charted area
      // with an active NOTAM stands out from the same-class areas without
      // one, without needing to mutate those layers' own paint expressions.
      map.addSource('notam-matched-airspace', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addLayer({
        id: 'notam-matched-airspace-fill',
        type: 'fill',
        source: 'notam-matched-airspace',
        paint: {
          'fill-color': NOTAM_COLOR,
          'fill-opacity': ACTIVE_AREA_FILL_OPACITY.notamMatched,
        },
      })
      map.addLayer({
        id: 'notam-matched-airspace-border',
        type: 'line',
        source: 'notam-matched-airspace',
        paint: {
          'line-color': NOTAM_COLOR,
          'line-width': 2.5,
          'line-opacity': 0.9,
        },
      })

      // ── Areas the Daily Use Plan has active now ─────────────────────────────
      // Amber, so it reads apart from the red restricted fill and the pink NOTAM highlight. Planned activity, not a clearance.
      map.addSource('dup-active-airspace', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addLayer({
        id: 'dup-active-airspace-fill',
        type: 'fill',
        source: 'dup-active-airspace',
        paint: { 'fill-color': DAILY_USE_PLAN_COLOR, 'fill-opacity': ACTIVE_AREA_FILL_OPACITY.dailyUsePlan },
      })
      map.addLayer({
        id: 'dup-active-airspace-border',
        type: 'line',
        source: 'dup-active-airspace',
        paint: { 'line-color': DAILY_USE_PLAN_COLOR, 'line-width': 3, 'line-opacity': 0.9 },
      })

      // ── Point-only NOTAM markers (clustered) ─────────────────────
      // Regional NOTAMs with coordinates but NO radius (obstacle lights,
      // single-point navaid faults, etc.) have nothing meaningful to draw as
      // a circle -- they were previously only visible in the RegionalNotamsPanel
      // list, invisible on the map entirely. Rendered as clustered points here
      // (MapLibre's built-in cluster support, only applies to Point geometry --
      // this is why these are handled as a separate source from notam-circles,
      // which is all Polygon geometry and can't use the same mechanism).
      // Small numbered pins that collapse into a cluster count at low zoom
      // keeps a dense NOTAM area readable instead of a wall of overlapping pins.
      map.addSource('notam-points', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
        cluster: true,
        clusterMaxZoom: 14,
        clusterRadius: 50,
      })
      map.addLayer({
        id: 'notam-points-cluster',
        type: 'circle',
        source: 'notam-points',
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': NOTAM_COLOR,
          'circle-opacity': 0.85,
          'circle-radius': ['step', ['get', 'point_count'], 12, 10, 16, 25, 20],
          'circle-stroke-width': 1.5,
          'circle-stroke-color': '#ffffff',
        },
      })
      map.addLayer({
        id: 'notam-points-cluster-count',
        type: 'symbol',
        source: 'notam-points',
        filter: ['has', 'point_count'],
        layout: {
          'text-field': ['get', 'point_count_abbreviated'],
          'text-size': 11,
          'text-font': ['Noto Sans Medium'],
        },
        paint: { 'text-color': '#ffffff' },
      })
      map.addLayer({
        id: 'notam-points-unclustered',
        type: 'circle',
        source: 'notam-points',
        filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-color': NOTAM_COLOR,
          'circle-opacity': 0.9,
          'circle-radius': 7,
          'circle-stroke-width': 1.5,
          'circle-stroke-color': '#ffffff',
        },
      })
      // Obstacle NOTAMs (lights out, new obstacles): separate, unclustered,
      // only from NOTAM_OBSTACLE_MIN_ZOOM -- see notamMapLayers.
      map.addSource('notam-obstacles', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
      map.addLayer({
        id: 'notam-obstacles-unclustered',
        type: 'circle',
        source: 'notam-obstacles',
        minzoom: NOTAM_OBSTACLE_MIN_ZOOM,
        paint: {
          'circle-color': NOTAM_COLOR,
          'circle-opacity': 0.9,
          'circle-radius': 5,
          'circle-stroke-width': 1.5,
          'circle-stroke-color': '#ffffff',
        },
      })
      map.addLayer({
        id: 'notam-points-label',
        type: 'symbol',
        source: 'notam-points',
        filter: ['!', ['has', 'point_count']],
        layout: { 'text-field': 'N', 'text-size': 9, 'text-font': ['Noto Sans Medium'] },
        paint: { 'text-color': '#ffffff' },
      })

      // ── Profile cursor — crosshair marker driven by VirtualRadar hover ────
      // A single Point feature updated whenever the user hovers the profile chart.
      map.addSource('profile-cursor', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addLayer({
        id: 'profile-cursor-circle',
        type: 'circle',
        source: 'profile-cursor',
        filter: ['!=', ['get', 'kind'], 'aircraft'],
        paint: {
          'circle-radius': 10,
          'circle-color': 'rgba(250,204,21,0.4)',
          'circle-stroke-color': '#facc15',
          'circle-stroke-width': 3,
        },
      })
      // Flight-log inspection: the aircraft at the inspected point, on a yellow halo
      // so it is not mistaken for the live position.
      map.addLayer({
        id: 'profile-cursor-aircraft-halo',
        type: 'circle',
        source: 'profile-cursor',
        filter: ['==', ['get', 'kind'], 'aircraft'],
        paint: { 'circle-radius': 16, 'circle-color': 'rgba(250,204,21,0.25)', 'circle-stroke-color': '#facc15', 'circle-stroke-width': 2 },
      })
      map.addLayer({
        id: 'profile-cursor-aircraft',
        type: 'symbol',
        source: 'profile-cursor',
        filter: ['==', ['get', 'kind'], 'aircraft'],
        layout: {
          'icon-image':              'aircraft-icon',
          'icon-rotate':             ['get', 'trackDeg'],
          'icon-rotation-alignment': 'map',
          'icon-allow-overlap':      true,
          'icon-ignore-placement':   true,
          'icon-size':               0.6,
        },
      })

      // ── NOTAM coordinate marker ──────────────────────────────────────────────
      // One point, set when a coordinate in a NOTAM's text is tapped (see
      // notamCoordinateFocus); cleared after a few seconds.
      map.addSource('notam-coordinate-highlight', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      })
      map.addLayer({
        id: 'notam-coordinate-highlight-ring',
        type: 'circle',
        source: 'notam-coordinate-highlight',
        paint: {
          'circle-radius': 14,
          'circle-color': 'rgba(230,73,128,0.18)',
          'circle-stroke-color': NOTAM_COLOR,
          'circle-stroke-width': 3,
        },
      })
      map.addLayer({
        id: 'notam-coordinate-highlight-dot',
        type: 'circle',
        source: 'notam-coordinate-highlight',
        paint: { 'circle-radius': 3.5, 'circle-color': NOTAM_COLOR },
      })

      // ── Terrain colour-relief (DEM elevation bands) ──────────────────────────
      // Reuses the self-hosted 'osm-hillshade' raster-dem source (Terrarium
      // encoding, Copernicus GLO-30 DEM, static PMTiles from R2 -- see
      // getHillshadeSource() in map-style.ts) already declared in the base
      // style, instead of the previous live AWS/Mapzen Terrarium bucket. Same
      // encoding, no expression changes needed -- removes a runtime external
      // dependency and lets this layer keep working offline once
      // se-hillshade.pmtiles is cached. Requires MapLibre ≥ 5.6 (color-relief).
      // Inserted before the first airspace fill layer so it renders below aviation data.
      //
      // NOTE: 'osm-hillshade' is swapped on region change (removeSource/
      // addSource -- PMTiles url-based sources have no setTiles()) -- the
      // region-swap effect below finds and reinserts every layer that
      // references this source generically, not just the 'hillshade' layer,
      // so 'terrain-color' survives a region change too.
      const terrainBefore = layersWithBaseId(map.getStyle()?.layers ?? [], 'landuse-fill')[0]
      for (const src of Object.keys(map.getStyle()?.sources ?? {}).filter((k) => k.startsWith('osm-hillshade@'))) {
      map.addLayer({
        id: `terrain-color@${src.slice('osm-hillshade@'.length)}`,
        type: 'color-relief',
        source: src,
        layout: { visibility: 'none' },  // toggled on/off via setLayoutProperty
        paint: {
          'color-relief-color': buildTerrainColorExpr(2000),
        },
      } as maplibregl.LayerSpecification, terrainBefore)
      }

      // ── Extended runway centrelines ───────────────────────────────────────
      // Two-layer setup: faint lines for all nearby ends, bright line for the
      // one whose inbound bearing best matches the aircraft heading.
      map.addSource('extended-centrelines', {
        type: 'geojson',
        maxzoom: OWN_SHIP_MAXZOOM,
        data: { type: 'FeatureCollection', features: [] },
      })
      // Faint dashed lines for all centrelines around the destination
      map.addLayer({
        id: 'extended-centrelines-faint',
        type: 'line',
        source: 'extended-centrelines',
        filter: ['!=', ['get', 'highlight'], true],
        paint: {
          'line-color': '#ffffff',
          'line-width': 1,
          'line-opacity': 0.4,
          'line-dasharray': [6, 5],
        },
      })
      // Bright solid line for the best-matching runway end
      map.addLayer({
        id: 'extended-centrelines-highlight',
        type: 'line',
        source: 'extended-centrelines',
        filter: ['==', ['get', 'highlight'], true],
        paint: {
          'line-color': '#38bdf8',
          'line-width': 2,
          'line-opacity': 0.9,
          'line-dasharray': [8, 4],
        },
      })

      // ── Aircraft drag-to-reposition (sim mode) ────────────────────────────
      map.on('mouseenter', 'aircraft-symbol', () => {
        if (flyingModeRef.current === 'sim') map.getCanvas().style.cursor = 'grab'
      })
      map.on('mouseleave', 'aircraft-symbol', () => {
        if (!aircraftDragRef.current) map.getCanvas().style.cursor = baseCursor()
      })
      map.on('mousedown', 'aircraft-symbol', (e) => {
        if (flyingModeRef.current !== 'sim') return
        e.preventDefault()
        e.originalEvent.stopPropagation()
        suppressNextClickRef.current = true
        aircraftDragRef.current = true
        map.getCanvas().style.cursor = 'grabbing'
        map.dragPan.disable()
      })

      setMapReady(true)
      styleReadyCleanup = () => { clearLegLongPress(); window.removeEventListener('keydown', onKeyDown) }
    })

    // ── Click → popup ─────────────────────────────────────────────────────
    // Show pointer cursor over all clickable layers (point features +
    // airspace) — unconditionally, including while a tool is active — so an
    // actionable feature always has a hover affordance. Leaving restores the
    // idle cursor for the active tool (baseCursor: crosshair for measure /
    // add-waypoint tools, else the map's own grab hand).
    // While a point is being dragged (route waypoint, midpoint insert, sim
    // aircraft) or the map is being panned, the cursor stays 'grabbing': the
    // drag handlers own it, and hover handlers firing as the pointer crosses
    // POIs/obstacles used to flip it between crosshair and hand.
    let panning = false
    map.on('dragstart', () => { panning = true })
    map.on('dragend', () => { panning = false })
    const dragActive = () => panning || !!dragMoveRef.current || !!dragInsertRef.current || !!aircraftDragRef.current
    const onEnter = () => { if (!dragActive()) map.getCanvas().style.cursor = 'pointer' }
    const onLeave = () => { if (!dragActive()) map.getCanvas().style.cursor = baseCursor() }
    ;[...POINT_LAYERS, ...AIRSPACE_FILL_LAYERS, ...DETAIL_TAP_EDGE_LAYERS, ...DETAIL_TAP_FILL_LAYERS, 'user-waypoints-circle', 'traffic-symbols', 'notam-circles-fill', 'notam-polygons-fill', 'notam-points-cluster', 'notam-points-unclustered', 'notam-obstacles-unclustered'].forEach((id) => {
      map.on('mouseenter', id, onEnter)
      map.on('mouseleave', id, onLeave)
    })

    // The aerodrome card for a tapped aerodrome symbol, or for the aerodrome of a runway end tapped on the map.
    const openAerodromeCard = (feat: maplibregl.MapGeoJSONFeature, point: maplibregl.Point) => {
      // Nested arrays are JSON-serialised in MapLibre GeoJSON properties.
      const props = feat.properties as unknown as AerodromeFeatureProps
      const geom = feat.geometry as { type: 'Point'; coordinates: [number, number] }
      setActivePopup({
        kind: 'aerodrome',
        props: {
          ...props,
          frequencies: parseJsonProp(props.frequencies, []),
          fuel:         parseJsonProp(props.fuel, []),
          ppr_remarks:  parseJsonProp(props.ppr_remarks, []),
          contacts:     parseJsonProp(props.contacts, []),
          runways:      parseJsonProp(props.runways, []),
          hours_of_operation:   parseJsonProp(props.hours_of_operation, []),
          handling_facilities:  parseJsonProp(props.handling_facilities, []),
          passenger_facilities: parseJsonProp(props.passenger_facilities, []),
        },
        lng: geom.coordinates[0],
        lat: geom.coordinates[1],
        x: point.x,
        y: point.y,
      })
    }

    // The newest tap: a slower airspace lookup of an earlier tap must not replace the popup of a later one.
    let tapSeq = 0
    map.on('click', async (e) => {
      // Suppress click immediately following a waypoint drag-move mousedown.
      if (suppressNextClickRef.current) { suppressNextClickRef.current = false; return }
      const seq = ++tapSeq

      // ── T. Traffic symbol click — show aircraft details ─────────────────
      // Checked before the route / sim-target handlers below: traffic is
      // drawn on top of everything, and an aircraft flying along the route
      // line used to unlock the leg (in flight) or set the sim target
      // instead of opening its details. Ruler, placing a saved place and
      // extending the route keep the tap: a moving aircraft is no fix.
      if (!rulerModeRef.current && !placingUserWpRef.current && !extendingRef.current &&
          map.getLayer('traffic-symbols')) {
        const pad = tapSlopPx(map.getZoom(), finePointer())
        const trafficHits = map.queryRenderedFeatures(
          [[e.point.x - pad, e.point.y - pad], [e.point.x + pad, e.point.y + pad]],
          { layers: ['traffic-symbols'] },
        )
        if (trafficHits.length > 0) {
          const p = trafficHits[0].properties as Record<string, unknown>
          const icao24 = String(p.icao24 ?? '')
          const target = trafficTargetsRef.current.find(t => t.icao24 === icao24)
          if (target) {
            setActivePopup({
              kind: 'point',
              feature: {
                kind:     'traffic',
                icao24:   target.icao24,
                callsign: target.callsign,
                altFt:    target.altFt,
                speedKts: target.speedKts,
                trackDeg: target.trackDeg,
                vertFpm:  target.vertFpm,
                relAltFt: target.relAltFt,
                category: target.category,
                onGround: target.onGround,
                source:   target.source,
                registration: target.registration,
                typeCode: target.typeCode,
                model:    target.model,
              },
              x: e.point.x,
              y: e.point.y,
            })
            return
          }
        }
      }

      // In flight: tapping a route point opens its action menu; tapping a
      // leg unlocks that leg (and its end points) for dragging for a few
      // seconds -- the in-flight guard against stray touches.
      if (flyingModeRef.current !== 'off' && !rulerModeRef.current && !placingUserWpRef.current &&
          map.getLayer('route-line-layer') && routeWaypointsRef.current.length >= 2) {
        const pad = 8
        const box: [maplibregl.PointLike, maplibregl.PointLike] = [[e.point.x - pad, e.point.y - pad], [e.point.x + pad, e.point.y + pad]]
        const hits = map.queryRenderedFeatures(box, { layers: ['route-waypoints-circle', 'route-line-layer'] })
        const wpHit = hits.find((f) => f.layer.id === 'route-waypoints-circle')
        if (wpHit) {
          setWpMenu({ wpIdx: (wpHit.properties?.seq as number) - 1, x: e.point.x, y: e.point.y })
          return
        }
        if (hits.length > 0) {
          setUnlockedLeg(Math.max(0, navigatingLeg(routeWaypointsRef.current, e.lngLat)))
          setRouteHint('Leg unlocked: drag it or its end points to change the route.')
          return
        }
      }

      // ── 0. Sim mode click-to-navigate ─────────────────────────────────────
      // In sim mode, any click that doesn't hit a point feature sets the
      // navigation target. Airspace polygon fills are intentionally excluded —
      // nearly the whole map is covered by airspace and they should not block this.
      if (flyingModeRef.current === 'sim' &&
          !rulerModeRef.current &&
          !extendingRef.current &&
          !placingUserWpRef.current) {
        const hits = map.queryRenderedFeatures(e.point, { layers: withTileClones(map, [...POINT_LAYERS, 'user-waypoints-circle']) })
        if (hits.length === 0) {
          setSimTargetRef.current(e.lngLat.lat, e.lngLat.lng)
          return
        }
      }

      // ── 0a0. Route's last point (ground): select it to extend the route
      // from there, or deselect it when already extending.
      if (!rulerModeRef.current && !placingUserWpRef.current &&
          flyingModeRef.current === 'off' && map.getLayer('route-waypoints-circle')) {
        const n = routeWaypointsRef.current.length
        const pad = 6
        const hitEnd = n >= 1 && map.queryRenderedFeatures(
          [[e.point.x - pad, e.point.y - pad], [e.point.x + pad, e.point.y + pad]],
          { layers: ['route-waypoints-circle'] },
        ).some((f) => (f.properties?.seq as number) === n)
        if (hitEnd) {
          if (extendingRef.current) finishExtendingRef.current()
          else { setActivePopup(null); setExtending(true) }
          return
        }
      }

      // ── 0a. Ruler mode — set measurement point A or B ────────────────────
      if (rulerModeRef.current) {
        setRulerPoints(prev => {
          const pt: RouteWaypoint = { lng: e.lngLat.lng, lat: e.lngLat.lat }
          if (prev.length < 2) return [...prev, pt]
          // Replace A with old B, set new B
          return [prev[1], pt]
        })
        return
      }

      // ── 0b. Placing user waypoint mode ────────────────────────────────────
      if (placingUserWpRef.current) {
        setPlacingUserWp(false)
        setPendingUserWpCoords({ lng: e.lngLat.lng, lat: e.lngLat.lat })
        return
      }

      // ── 0c. Extending the route: a click on an aerodrome, navaid,
      // reporting point, place or obstacle appends it (several nearby: a
      // picker); a click on empty map appends that exact spot (a mouse click
      // lands where it is aimed; undo is in the edit banner). Alt+click
      // always takes the exact spot, even next to a feature. Esc / Done or a
      // click on the route's end stops.
      if (extendingRef.current) {
        setActivePopup(null)
        const SNAP_PX = 20
        const snapBox: [maplibregl.PointLike, maplibregl.PointLike] = [
          [e.point.x - SNAP_PX, e.point.y - SNAP_PX],
          [e.point.x + SNAP_PX, e.point.y + SNAP_PX],
        ]
        const hits = map.queryRenderedFeatures(snapBox, { layers: withTileClones(map, SNAP_LAYERS) })
        const last = routeWaypointsRef.current[routeWaypointsRef.current.length - 1]
        const seen = new Set<string>()
        const real: SnapCandidate[] = []
        for (const feat of hits) {
          const [gLng, gLat] = truePosition(feat)
          const name = extractSnapName(feat)
          const kind = extractSnapKind(feat)
          const key = `${kind}:${name}:${gLat.toFixed(5)}:${gLng.toFixed(5)}`
          const wp = { lng: gLng, lat: gLat, name }
          // The route's own end is not a new point.
          if (!seen.has(key) && !(last && samePoint(last, wp))) {
            seen.add(key)
            real.push({ kind, icon: snapIconName(kind, landmarkKind(feat.properties)), displayName: extractSnapDisplayName(feat), waypoint: wp })
          }
        }
        const raw = { lng: e.lngLat.lng, lat: e.lngLat.lat }
        if (e.originalEvent.altKey) {
          // Alt+click: a free point exactly here, ignoring nearby features.
          setRouteWaypoints((prev) => [...prev, raw])
        } else if (real.length === 0) {
          setRouteWaypoints((prev) => [...prev, raw])
        } else if (real.length === 1) {
          setRouteWaypoints((prev) => [...prev, real[0].waypoint])
        } else {
          // Several nearby: the picker, with the exact clicked position last.
          setSnapPicker({ candidates: sortSnapCandidates([...real, { kind: 'PT', waypoint: raw }], e.lngLat), x: e.point.x, y: e.point.y })
        }
        return
      }

      // ── 0c2. A click on a route leg (ground) opens that leg's editor in the
      // route table (again: closes it). Route points keep their own behaviour.
      if (flyingModeRef.current === 'off' && !rulerModeRef.current && !placingUserWpRef.current &&
          routeWaypointsRef.current.length >= 2 && map.getLayer('route-line-layer')) {
        const pad = 6
        const box: [maplibregl.PointLike, maplibregl.PointLike] = [[e.point.x - pad, e.point.y - pad], [e.point.x + pad, e.point.y + pad]]
        const hits = map.queryRenderedFeatures(box, { layers: ['route-waypoints-circle', 'route-line-layer'] })
        if (hits.length > 0 && !hits.some((f) => f.layer.id === 'route-waypoints-circle')) {
          const leg = Math.max(0, navigatingLeg(routeWaypointsRef.current, e.lngLat))
          setSelectedLeg(selectedLegRef.current === leg ? null : leg)
          return
        }
      }

      // ── 0e. (formerly) Regional NOTAM circle/polygon click — REMOVED as an
      // exclusive, click-blocking layer. Large ad-hoc NOTAM areas used to
      // intercept every click within their (often huge, cross-border-scale)
      // extent, making anything charted underneath them unreachable. Ad-hoc
      // NOTAM circles/polygons are now queried alongside charted airspace at
      // step 2 below and merged into the SAME popup as sibling entries
      // (mirroring a reference NOTAM app's own "click selects everything
      // here, each shown as its own list card" pattern) instead of being an
      // independently click-priority layer that shadows everything else.


      // ── 0f. Point-only NOTAM marker click ── cluster expands zoom, individual
      // point shows the same NOTAM popup as circles (radiusNm always null here).
      {
        const pad = 10
        const box: [maplibregl.PointLike, maplibregl.PointLike] = [
          [e.point.x - pad, e.point.y - pad], [e.point.x + pad, e.point.y + pad],
        ]
        const clusterHits = map.queryRenderedFeatures(box, { layers: ['notam-points-cluster'] })
        if (clusterHits.length > 0) {
          const clusterId = clusterHits[0].properties?.cluster_id as number
          const src = map.getSource('notam-points') as import('maplibre-gl').GeoJSONSource
          const zoom = await src.getClusterExpansionZoom(clusterId)
          const coords = (clusterHits[0].geometry as GeoJSON.Point).coordinates as [number, number]
          map.easeTo({ center: coords, zoom })
          return
        }
        // Same rich airspace-style popup as a circle/polygon click (step 2
        // below) -- point-only markers just never resolve a `coords` ring
        // (no area extent to draw), so PolygonThumb falls back to its
        // plain-square placeholder. Kept as its own priority-checked step
        // (not folded into step 2's queryRenderedFeatures list) only
        // because of the padded hit box below vs step 2's exact-point query
        // -- these markers are small enough that padding is needed to hit
        // them reliably, unlike circles/polygons.
        const pointHits = map.queryRenderedFeatures(box, { layers: ['notam-points-unclustered', 'notam-obstacles-unclustered'] })
        if (pointHits.length > 0) {
          const p = pointHits[0].properties as Record<string, unknown>
          const nmsId = String(p.nmsId ?? '')
          setActivePopup({
            kind: 'airspace',
            features: [],
            regionalNotams: [{
              notams: [{
                id:             String(p.notamId ?? ''),
                nmsId,
                text:           String(p.text ?? ''),
                effective:      (p.effective as string | null) ?? null,
                expires:        (p.expires as string | null) ?? null,
                classification: (p.classification as string | null) ?? null,
                icaoLocation:   (p.icaoLocation as string | null) ?? null,
                qCode:          (p.qCode as string | null) ?? null,
                polygon:        null,
                lat:            null,
                lon:            null,
                radiusNm:       null,
              }],
              coords: undefined,
            }],
            focusKey: notamRowKey(nmsId),
            x: e.point.x,
            y: e.point.y,
          })
          return
        }
      }

      // ── 0z. A runway end (its number on the runway): choose it, so only that end's circuits are drawn. Opens the aerodrome's card, which owns the choice
      // (a second tap on the same end clears it). Checked first: the runway number sits on the aerodrome symbol's own ground and used to open nothing.
      if (map.getLayer('runway-threshold-label')) {
        const rpad = 14
        const end = map.queryRenderedFeatures([[e.point.x - rpad, e.point.y - rpad], [e.point.x + rpad, e.point.y + rpad]], { layers: ['runway-threshold-label'] })
          .find(f => typeof f.properties?.icao === 'string' && typeof f.properties?.id === 'string')
        if (end) {
          const id = String(end.properties!.icao), runway = String(end.properties!.id)
          if (!chooseRunwayEndOnMap({ aerodrome: id, runway })) {
            const symbol = map.queryRenderedFeatures({ layers: AERODROME_LAYERS })
              .find(f => f.geometry.type === 'Point' && aerodromeId(f.properties as Record<string, unknown>) === id)
            if (symbol) openAerodromeCard(symbol, e.point)
          }
          return
        }
      }

      // A tapped point opens with the airspace around and above it when there is any (the point as the popup's header, the layers
      // below, its route action in the header); with none it is the plain point popup.
      const openPointWithAirspace = async (
        feature: PointFeature, feat: maplibregl.MapGeoJSONFeature, routeWp: RouteWaypoint | undefined, point: { x: number; y: number },
      ) => {
        const [oLng, oLat] = (feat.geometry as GeoJSON.Point).coordinates
        // Not waited on for long: the first lookup loads the whole airspace file, and a tap must not seem dead on a slow link.
        const asp = await withTimeout(queryAirspaceAtPoint(oLng, oLat, countryDatasetSource('airspace')), AIRSPACE_LOOKUP_TIMEOUT_MS, []) as AirspaceFeature[]
        if (seq !== tapSeq) return
        if (asp.length > 0 && (feature.kind === 'obstacle' || feature.kind === 'landmark' || feature.kind === 'navaid' || feature.kind === 'waypoint' || feature.kind === 'place')) {
          const withNotams = asp.map((f) => {
            const match = matchedAirspaceRef.current.find((m) => m.airspaceName === f.name)
            return match ? { ...f, notams: match.notams } : f
          })
          setActivePopup({ kind: 'airspace', features: withNotams, subject: pointAirspaceSubject(feature), routeWp, x: point.x, y: point.y })
        } else {
          setActivePopup({ kind: 'point', feature, routeWp, x: point.x, y: point.y })
        }
      }

      // ── 1. Point features (±10 px hit area, higher priority than polygons) ──
      const pad = tapSlopPx(map.getZoom(), finePointer())
      const hitBox: [maplibregl.PointLike, maplibregl.PointLike] = [
        [e.point.x - pad, e.point.y - pad],
        [e.point.x + pad, e.point.y + pad],
      ]
      // Nearest to the click, aerodromes weighted for their larger symbol
      // (rankTapCandidates). The map returns hits in drawing order, and
      // reporting points draw above aerodromes: zoomed out, a click on an
      // aerodrome used to open its reporting point instead.
      const pointHits = rankTapCandidates(
        map.queryRenderedFeatures(hitBox, { layers: withTileClones(map, POINT_LAYERS) })
          .filter(f => f.geometry.type === 'Point')
          .map(f => {
            const [lng, lat] = (f.geometry as GeoJSON.Point).coordinates
            return { item: f, lng, lat, isAerodrome: AERODROME_LAYERS.includes(f.layer.id) }
          }),
        e.lngLat.lng, e.lngLat.lat,
      )

      if (pointHits.length > 0) {
        const feat    = pointHits[0]!
        const p       = feat.properties as Record<string, unknown>
        const layerId = baseLayerId(feat.layer.id)

        if (AERODROME_LAYERS.includes(layerId)) {
          openAerodromeCard(feat, e.point)
        } else if (layerId === 'navaids-vor-icon' || layerId === 'navaids-ndb-icon') {
          const navFeature: PointFeature = {
            kind:         'navaid',
            id:           String(p.id          ?? ''),
            name:         String(p.name        ?? ''),
            navaid_type:  String(p.navaid_type ?? ''),
            freq_str:     String(p.freq_str    ?? ''),
            has_dme:      Boolean(p.has_dme),
            elevation_ft: p.elevation_ft != null ? Number(p.elevation_ft) : null,
          }
          await openPointWithAirspace(navFeature, feat, pointRouteWp(feat, String(p.id ?? '')), e.point)
        } else if (layerId === 'waypoints-mrp-icon' || layerId === 'waypoints-rp-icon' || layerId === 'waypoints-hold-icon') {
          const wpFeature: PointFeature = {
            kind:      'waypoint',
            id:        String(p.id      ?? ''),
            name:      String(p.name    ?? ''),
            wp_type:   String(p.wp_type ?? ''),
            aerodrome: p.aerodrome ? String(p.aerodrome) : null,
          }
          await openPointWithAirspace(wpFeature, feat, pointRouteWp(feat, String(p.id ?? '')), e.point)
        } else if (layerId === 'obstacles-circle' || layerId === 'landmarks-icon') {
          // A crowd's symbol: zoom to where it splits. In flight the map stays with the aircraft and the card of the highest one opens.
          if (flyingModeRef.current === 'off' && groupCount(p, map.getZoom()) > 1) {
            map.easeTo({ center: (feat.geometry as GeoJSON.Point).coordinates as [number, number], zoom: groupSplitZoom(p, map.getZoom()), duration: 500 })
            return
          }
          // The airspace around and above the object, listed in its popup (the object's own position, not the click).
          const objFeature: PointFeature = layerId === 'obstacles-circle'
            ? {
              kind:         'obstacle',
              obstacleKind: String(p.kind      ?? ''),
              name:         String(p.name      ?? ''),
              elevation_ft: Number(p.elevation_ft ?? 0),
              height_m:     Number(p.height_m     ?? 0),
              height_est_m: Number(p.height_est_m ?? 0) || 0,
              group:        groupCount(p, map.getZoom()),
              groupTop:     groupTop(p, map.getZoom()),
            }
            : {
              kind:         'landmark',
              landmarkKind: landmarkKind(p),
              name:         String(p.name     ?? ''),
              height_m:     Number(p.height_m ?? 0),
              group:        groupCount(p, map.getZoom()),
            }
          await openPointWithAirspace(objFeature, feat, pointRouteWp(feat, extractSnapName(feat)), e.point)
        }
        return
      }

      // ── 1b. User waypoints (shown as What's Here panel with single item) ──
      const uwpHits = map.queryRenderedFeatures(hitBox, { layers: ['user-waypoints-circle'] })
      if (uwpHits.length > 0) {
        const uf = uwpHits[0]
        const up = uf.properties as Record<string, unknown>
        const ug = uf.geometry as { type: 'Point'; coordinates: [number, number] }
        // A saved place opens like every other point: its name as the header, the airspace around it below, the route action in the header.
        await openPointWithAirspace(
          { kind: 'place', id: String(up.id ?? ''), name: String(up.name ?? ''), folder: String(up.folder ?? '') },
          uf as unknown as maplibregl.MapGeoJSONFeature,
          { lng: ug.coordinates[0], lat: ug.coordinates[1], name: String(up.name ?? '') },
          e.point,
        )
        return
      }

      // ── 1c. Aerodrome local areas (noise-sensitive area, club circuit): a tap on a drawn edge or line, or inside an area.
      // The most specific thing wins, so it opens even where an airspace covers it (ESSN lies under a TMA); the airspace over
      // the point is listed in the same popup.
      const localLayers = [...DETAIL_TAP_EDGE_LAYERS, ...DETAIL_TAP_FILL_LAYERS].filter((id) => map.getLayer(id))
      if (localLayers.length > 0) {
        const pad = 7
        const edgeIds = DETAIL_TAP_EDGE_LAYERS.filter((id) => map.getLayer(id))
        const hits = [
          ...(edgeIds.length ? map.queryRenderedFeatures([[e.point.x - pad, e.point.y - pad], [e.point.x + pad, e.point.y + pad]], { layers: [...edgeIds] }) : []),
          ...map.queryRenderedFeatures(e.point, { layers: [...DETAIL_TAP_FILL_LAYERS.filter((id) => map.getLayer(id))] }),
        ]
        for (const h of hits) {
          const info = localAreaInfo(h.properties as Record<string, unknown>)
          if (!info) continue
          const asp = await queryAirspaceAtPoint(e.lngLat.lng, e.lngLat.lat, countryDatasetSource('airspace'))
          setActivePopup({
            kind: 'point',
            feature: { ...info, kind: 'localArea', airspace: (asp as AirspaceFeature[]).map(a => ({ class: a.class, name: a.name, lower: a.lower, upper: a.upper })) },
            x: e.point.x, y: e.point.y,
          })
          return
        }
      }

      // ── 2. Airspace polygons + ad-hoc regional NOTAMs (exact click point,
      // no padding) ──────────────────────────────────────────────────────
      // Independent of the altitude-ceiling filter and per-class layer
      // toggles — those only control what's drawn, not what's queried here.
      const airspaceHits = await queryAirspaceAtPoint(e.lngLat.lng, e.lngLat.lat, countryDatasetSource('airspace'))
      if (seq !== tapSeq) return

      // Ad-hoc NOTAM circles/polygons geometrically covering the exact click
      // point -- queried alongside airspace (not as an independent click-
      // priority layer, see the removed step 0e above) so a large NOTAM
      // area never blocks clicking whatever's charted underneath it.
      // Individual point-only markers included too (harmless, small hit
      // area); the cluster-expand-zoom interaction (step 0f) already
      // short-circuits before reaching here.
      const notamGeomHits = map.queryRenderedFeatures(e.point, {
        layers: ['notam-circles-fill', 'notam-polygons-fill', 'notam-points-unclustered', 'notam-obstacles-unclustered'],
      })
      const seenNotamHitIds = new Set<string>()
      const regionalNotamHits: RegionalNotamHit[] = []
      for (const hit of notamGeomHits) {
        const p = hit.properties as Record<string, unknown>
        const nmsId = String(p.nmsId ?? '')
        if (!nmsId || seenNotamHitIds.has(nmsId)) continue
        seenNotamHitIds.add(nmsId)

        // Prefer the FULL, un-clipped NotamItem already held in
        // regionalNotamsRef (same data useRegionalNotams() polls, same
        // source handleShowNotamOnMap's notamItemRing() reads from) over
        // the queried map feature's own geometry. MapLibre tiles GeoJSON
        // sources internally (geojson-vt) even for a single feature spanning
        // multiple internal tiles at the current zoom -- queryRenderedFeatures
        // returns that tile-local, boundary-clipped geometry, not the full
        // source feature, so a wide NOTAM circle/polygon rendered this way
        // came back as a partial wedge/arc instead of the whole shape. Only
        // fall back to the queried (possibly clipped) geometry if this NOTAM
        // isn't in the currently-loaded regional list for some reason.
        const fullItem = regionalNotamsRef.current.find((n) => n.nmsId === nmsId)
        const notam: NotamItem = fullItem ?? {
          id:             String(p.notamId ?? ''),
          nmsId,
          text:           String(p.text ?? ''),
          effective:      (p.effective as string | null) ?? null,
          expires:        (p.expires as string | null) ?? null,
          classification: (p.classification as string | null) ?? null,
          icaoLocation:   (p.icaoLocation as string | null) ?? null,
          qCode:          (p.qCode as string | null) ?? null,
          polygon:        null,
          lat:            null,
          lon:            null,
          radiusNm:       (p.radiusNm as number | null) ?? null,
        }
        regionalNotamHits.push({
          notams: [notam],
          coords: fullItem ? notamItemRing(fullItem) : notamGeometryRing(hit.geometry),
        })
      }

      if (airspaceHits.length > 0 || regionalNotamHits.length > 0) {
        // Attach matched active NOTAM(s) to each clicked feature by name --
        // see useNotamAirspaceMatch.ts. Uses the ref (not the hook value
        // directly) since this click handler closure is registered once.
        const withNotams = (airspaceHits as AirspaceFeature[]).map((f) => {
          const match = matchedAirspaceRef.current.find((m) => m.airspaceName === f.name)
          return match ? { ...f, notams: match.notams } : f
        })
        setActivePopup({
          kind: 'airspace',
          features: withNotams,
          regionalNotams: regionalNotamHits,
          focusKey: pickClickedAirspaceRow(map, e.point, withNotams, regionalNotamHits),
          at: { lat: e.lngLat.lat, lng: e.lngLat.lng },
          x: e.point.x,
          y: e.point.y,
        })
        return
      }

      // ── 3. Empty click — leave popup open; only × button closes it ────────
    })

    // ── Right-click → "What's Here?" (or remove route waypoint) ──────────
    map.on('contextmenu', async (e) => {
      const SNAP_PX = 14
      const hitBox: [maplibregl.PointLike, maplibregl.PointLike] = [
        [e.point.x - SNAP_PX, e.point.y - SNAP_PX],
        [e.point.x + SNAP_PX, e.point.y + SNAP_PX],
      ]

      // maplibre-gl ≥ 6.11 also fires `contextmenu` on a touch long-press,
      // as a synthesized (untrusted) MouseEvent — a real right-click is
      // always trusted. Touch long-press must respect the in-flight
      // route-edit lock (see AGENTS.md) and must not fight our own touch
      // handlers, which already own long-press on route features while
      // editing (waypoint drag, leg long-press menu).
      const fromTouch = !e.originalEvent.isTrusted
      const routeLayers = ['route-waypoints-circle', 'route-midpoints-layer', 'route-line-layer']
        .filter(id => map.getLayer(id))
      const routeHits = routeLayers.length > 0 ? map.queryRenderedFeatures(hitBox, { layers: routeLayers }) : []
      const wpHits = routeHits.filter((f) => f.layer.id === 'route-waypoints-circle')

      // In flight, a long press / right-click on the route opens its action
      // menu (direct to, shortcut, insert, remove) -- explicit actions that
      // need no leg unlock.
      if (flyingModeRef.current !== 'off' && routeHits.length > 0) {
        e.preventDefault()
        if (wpHits.length > 0) {
          const seq = (wpHits[0].properties as { seq: number }).seq
          setWpMenu({ wpIdx: seq - 1, x: e.point.x, y: e.point.y })
        } else if (routeWaypointsRef.current.length >= 2) {
          const legIndex = Math.max(0, navigatingLeg(routeWaypointsRef.current, e.lngLat))
          setLegMenu({ legIndex, lngLat: e.lngLat, x: e.point.x, y: e.point.y })
        }
        return
      }
      // On the ground the route's own touch handlers own a long press on it
      // when they armed (selected leg / its points: drag, leg menu). On a
      // leg not being edited they did not: fall through to What's Here?.
      if (fromTouch && routeHits.length > 0 && routeTouchArmedRef.current) {
        e.preventDefault()
        return
      }

      // Right-click on a route point removes it (never a touch long press:
      // that reaches here only on a point not being edited, see above).
      if (wpHits.length > 0 && !fromTouch) {
        const seq = (wpHits[0].properties as { seq: number }).seq
        removeWaypointAtRef.current(seq - 1)
        e.preventDefault()
        return
      }

      // Build "What's Here?" for all other right-clicks.
      e.preventDefault()
      const pad = 10
      const qBox: [maplibregl.PointLike, maplibregl.PointLike] = [
        [e.point.x - pad, e.point.y - pad],
        [e.point.x + pad, e.point.y + pad],
      ]

      const allPointLayers = withTileClones(map, [...POINT_LAYERS, 'user-waypoints-circle'])
      const phits = map.queryRenderedFeatures(qBox, { layers: allPointLayers })
      const whItems: WhatsHereItem[] = []
      const seen = new Set<string>()

      for (const feat of phits) {
        const fp = feat.properties as Record<string, unknown>
        const lid = baseLayerId(feat.layer.id)
        const [fLng, fLat] = truePosition(feat)

        if (AERODROME_LAYERS.includes(lid)) {
          const key = `ad:${fp.icao}`
          if (!seen.has(key)) {
            seen.add(key)
            const props = fp as unknown as AerodromeFeatureProps
            whItems.push({
              kind: 'aerodrome',
              props: {
                ...props,
                frequencies: parseJsonProp(props.frequencies, []),
                fuel:         parseJsonProp(props.fuel, []),
                ppr_remarks:  parseJsonProp(props.ppr_remarks, []),
                contacts:     parseJsonProp(props.contacts, []),
                runways:      parseJsonProp(props.runways, []),
                hours_of_operation:   parseJsonProp(props.hours_of_operation, []),
                handling_facilities:  parseJsonProp(props.handling_facilities, []),
                passenger_facilities: parseJsonProp(props.passenger_facilities, []),
              },
              lng: fLng, lat: fLat,
            })
          }
        } else if (lid === 'navaids-vor-icon' || lid === 'navaids-ndb-icon') {
          const key = `nav:${fp.id}`
          if (!seen.has(key)) {
            seen.add(key)
            whItems.push({
              kind: 'navaid',
              feature: {
                kind: 'navaid',
                id:           String(fp.id          ?? ''),
                name:         String(fp.name        ?? ''),
                navaid_type:  String(fp.navaid_type ?? ''),
                freq_str:     String(fp.freq_str    ?? ''),
                has_dme:      Boolean(fp.has_dme),
                elevation_ft: fp.elevation_ft != null ? Number(fp.elevation_ft) : null,
              },
              lng: fLng, lat: fLat,
            })
          }
        } else if (lid === 'waypoints-mrp-icon' || lid === 'waypoints-rp-icon' || lid === 'waypoints-hold-icon') {
          const key = `wp:${fp.id}`
          if (!seen.has(key)) {
            seen.add(key)
            whItems.push({
              kind: 'waypoint',
              feature: {
                kind:      'waypoint',
                id:        String(fp.id      ?? ''),
                name:      String(fp.name    ?? ''),
                wp_type:   String(fp.wp_type ?? ''),
                aerodrome: fp.aerodrome ? String(fp.aerodrome) : null,
              },
              lng: fLng, lat: fLat,
            })
          }
        } else if (lid === 'obstacles-circle') {
          const key = `obs:${fLng.toFixed(5)},${fLat.toFixed(5)}`
          if (!seen.has(key)) {
            seen.add(key)
            whItems.push({
              kind: 'obstacle',
              feature: {
                kind: 'obstacle',
                obstacleKind: String(fp.kind      ?? ''),
                name:         String(fp.name      ?? ''),
                elevation_ft: Number(fp.elevation_ft ?? 0),
                height_m:     Number(fp.height_m     ?? 0),
                height_est_m: Number(fp.height_est_m ?? 0) || 0,
              },
            })
          }
        } else if (lid === 'landmarks-icon') {
          const key = `lmk:${fLng.toFixed(5)},${fLat.toFixed(5)}`
          if (!seen.has(key)) {
            seen.add(key)
            whItems.push({
              kind: 'landmark',
              feature: {
                kind: 'landmark',
                landmarkKind: landmarkKind(fp),
                name:         String(fp.name     ?? ''),
                height_m:     Number(fp.height_m ?? 0),
              },
            })
          }
        } else if (lid === 'user-waypoints-circle') {
          const key = `uwp:${fp.id}`
          if (!seen.has(key)) {
            seen.add(key)
            whItems.push({
              kind: 'userWaypoint',
              id:     String(fp.id     ?? ''),
              name:   String(fp.name   ?? ''),
              folder: String(fp.folder ?? ''),
              lng: fLng, lat: fLat,
            })
          }
        }
      }

      // Airspace at the exact click point — same rationale as the left-click
      // handler above: always complete, regardless of filter/visibility.
      const whAirspace = await queryAirspaceAtPoint(e.lngLat.lng, e.lngLat.lat, countryDatasetSource('airspace')) as AirspaceFeature[]

      setActivePopup({
        kind: 'whatshere',
        items: whItems,
        airspaceFeatures: whAirspace,
        lng: e.lngLat.lng,
        lat: e.lngLat.lat,
        x: e.point.x,
        y: e.point.y,
      })
    })

    // Stop auto-following when the user manually pans or pitches the map.
    let followReturnTimer = 0
    const armFollowReturn = () => {
      clearTimeout(followReturnTimer)
      setFollowReturnAt(Date.now() + FOLLOW_RETURN_MS)
      followReturnTimer = window.setTimeout(() => {
        setFollowReturnAt(null)
        // Not while deliberately adjusting the route in flight.
        if (flyingModeRef.current !== 'off' && unlockedLegRef.current == null) setFollowAircraft(true)
      }, FOLLOW_RETURN_MS)
    }
    const disableFollow = () => {
      if (flyingModeRef.current !== 'off') {
        setFollowAircraft(false)
        armFollowReturn()
      }
    }
    // Suppress the synthetic click that touch/pointer devices fire after a pan drag.
    // Set the flag at dragstart; clear it on dragend after a 0ms timeout so any
    // pending synthetic click event (which fires synchronously before the timeout)
    // gets consumed by the click handler first.
    const onDragStart = () => {
      suppressNextClickRef.current = true
      disableFollow()
    }
    let dragEndTimer = 0
    const onDragEnd = () => {
      clearTimeout(dragEndTimer)
      dragEndTimer = window.setTimeout(() => { suppressNextClickRef.current = false }, 0)
      // Count the idle period from the end of the gesture, not its start.
      if (flyingModeRef.current !== 'off') armFollowReturn()
    }
    // Catches every user-originated map movement — trackpad two-finger pan and
    // scroll-wheel pan/zoom fire as 'movestart' (with originalEvent set) rather
    // than 'dragstart', so relying on dragstart/pitchstart/rotatestart alone let
    // those gestures leave followAircraft=true and the next GPS tick's easeTo
    // snapped the map straight back mid-pan.
    const onMoveStart = (e: { originalEvent?: unknown }) => {
      if (e.originalEvent) disableFollow()
    }
    map.on('dragstart', onDragStart)
    map.on('dragend',   onDragEnd)
    map.on('movestart', onMoveStart)
    // Only gestures: a programmatic pitch / turn (the 3D follow camera, track up) is not the pilot taking over.
    const onPitchRotateStart = (e: { originalEvent?: unknown }) => { if (e.originalEvent) disableFollow() }
    map.on('pitchstart', onPitchRotateStart)
    map.on('rotatestart', onPitchRotateStart)
    // A pilot zoom (not a pan) pauses auto-zoom.
    const onZoomStart = (e: { originalEvent?: unknown }) => {
      if (e.originalEvent && flyingModeRef.current !== 'off' && !autoZoomPausedRef.current) setAutoZoomPaused(true)
    }
    map.on('zoomstart', onZoomStart)

    return () => {
      ;[...POINT_LAYERS, ...AIRSPACE_FILL_LAYERS, 'user-waypoints-circle', 'traffic-symbols', 'notam-circles-fill', 'notam-polygons-fill', 'notam-points-cluster', 'notam-points-unclustered', 'notam-obstacles-unclustered'].forEach((id) => {
        map.off('mouseenter', id, onEnter)
        map.off('mouseleave', id, onLeave)
      })
      map.off('styleimagemissing', handleStyleImageMissing)
      map.off('dragstart', onDragStart)
      map.off('dragend',   onDragEnd)
      map.off('movestart', onMoveStart)
      map.off('pitchstart', onPitchRotateStart)
      map.off('rotatestart', onPitchRotateStart)
      map.off('zoomstart', onZoomStart)
      clearTimeout(dragEndTimer)
      clearTimeout(followReturnTimer)
      styleReadyCleanup?.()
      map.remove()
      mapRef.current = null
    }
  }, [manifestReady])

  // On first load: fly to home airfield instead of the hardcoded Stockholm default.
  // Only fires once (ref guard) and only when both homeAirfield and mapReady are set.
  useEffect(() => {
    const map = mapRef.current
    // Decided once the stored route has been read: a restored route is
    // fitted into view instead (initialRouteFitRef). Checking before that
    // saw an empty route, jumped home and cancelled the route fit.
    if (!map || !mapReady || hasInitialCenteredRef.current || !homeAirfield || !routeUndo.loaded) return
    hasInitialCenteredRef.current = true
    if (routeWaypoints.length >= 2) return
    // Instant: an animated fly was cancelled by any camera change during
    // start-up (layout settling, a restored route fit), so a reload often
    // stayed on the last position / country centre instead.
    map.jumpTo({ center: [homeAirfield.lng, homeAirfield.lat], zoom: 11 })
  }, [homeAirfield, mapReady, routeUndo.loaded, routeWaypoints.length])

  // Read when a country's summits are added to the map (utils/summitTiles).
  const summitsRef = useRef({ units, on: true })
  summitsRef.current = { units, on: (visibility['summits'] ?? true) && !view3d }
  useEffect(() => {
    if (mapRef.current && mapReady) setSummitUnits(mapRef.current, units)
  }, [units, mapReady])

  // Sync visibility toggles → MapLibre
  // basemapMode is also a dependency: terrain is hidden in satellite mode.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return

    const apply = () => {
      LAYER_GROUPS.forEach((group) => {
        // Every Terrain-section layer (landuse fill, hillshade incl. its
        // water-cover fill, contours) is suppressed in satellite mode --
        // the imagery already shows the ground, and the fills would paint
        // over it. Terrain colour is gated the same way in its own effect.
        const on =
          (visibility[group.id] ?? group.defaultOn) &&
          !(satelliteShown && group.section === 'Terrain') &&
          // the 3D view has its own summits, standing on the terrain
          !(view3d && group.id === 'summits')
        // a base id also covers its per-country copies (`landuse-fill@se`, see basemapStack.ts)
        const styleLayers = map.getStyle()?.layers ?? []
        group.layerIds.flatMap((id) => layersWithBaseId(styleLayers, id)).forEach((layerId) => {
          if (map.getLayer(layerId)) {
            map.setLayoutProperty(layerId, 'visibility', on ? 'visible' : 'none')
          }
        })
      })
    }

    // Always apply immediately -- apply() is a safe no-op per layer (guarded by
    // map.getLayer()) if the style hasn't parsed yet. Do NOT gate this on
    // map.isStyleLoaded(): that flag lags briefly right after 'styledata' fires
    // (same lagging-flag gotcha documented for map.getFilter() elsewhere in this
    // file), so an effect run holding the freshly-loaded persisted visibility
    // value could see isStyleLoaded()===false, skip applying, and instead queue
    // a map.once('styledata', apply) listener that never fires again (that
    // event only fires once during init) -- leaving the map stuck showing an
    // earlier run's stale default values forever. Confirmed via live repro:
    // toggling airspace groups off, refreshing, and finding the settings panel
    // correctly showing OFF while the actual MapLibre layers stayed 'visible'.
    // Calling apply() unconditionally on every run fixes it outright; the
    // 'styledata' listener below remains only as a fallback for the genuinely
    // too-early case (style not parsed at all yet, no layers exist).
    //
    // BUG FIX (2nd, related bug, found live -- same symptom, different root
    // cause): mapReady added to this effect's own dependency array below.
    // On initial mount, mapRef.current is still null (map construction is
    // now gated behind waitForTileManifest() -- see the map-init effect's
    // own comment -- so this is measurably later than before, not just
    // instant). Without mapReady as a dependency, THIS effect's initial run
    // hits the `if (!map) return` guard and does nothing -- and since
    // `visibility`/`basemapMode` don't change on their own afterward (a
    // pilot who doesn't touch any toggle never changes either), the effect
    // never runs again once the map actually finishes loading. Every layer
    // group (not just hillshade) would then show correctly "on" in the
    // Settings panel while never actually being visible on the map, until
    // manually toggled off/on once (which DOES change `visibility` state,
    // triggering a fresh, now-successful run). mapReady already exists and
    // flips true from the map's own 'load' handler -- adding it here means
    // this effect gets a guaranteed second chance to apply the real,
    // already-correct persisted state at the moment the map is genuinely
    // ready, with no dependency on any toggle actually changing.
    apply()
    if (!map.isStyleLoaded()) map.once('styledata', apply)
  }, [visibility, satelliteShown, view3d, mapReady])

  // Switch between vector (Protomaps) and satellite (ESRI) basemap.
  // Uses MapLibre runtime API — no full style reload, all aviation layers preserved.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return

    const apply = () => {
      const isSat = satelliteShown

      // Toggle satellite raster layer at the bottom of the stack
      if (map.getLayer('satellite-raster')) {
        map.setLayoutProperty('satellite-raster', 'visibility', isSat ? 'visible' : 'none')
      }

      // Toggle all Protomaps vector layers
      // every layer on a basemap source (overview + each country's `protomaps@cc`)
      for (const l of map.getStyle()?.layers ?? []) {
        const src = (l as { source?: string }).source ?? ''
        // the 3D view's own buildings and peaks (also basemap data) belong on the image too
        if (l.id.startsWith('scene3d-')) continue
        // ov-background has no source, but it is painted above the satellite raster and would cover it
        if ((src.startsWith('protomaps') || l.id === 'ov-background') && !layersWithBaseId([l], 'hillshade-water-cover').length) {
          map.setLayoutProperty(l.id, 'visibility', isSat ? 'none' : 'visible')
        }
      }

      // OSM landuse-fill comes from its own PMTiles source, not Protomaps —
      // must be hidden separately in satellite mode.
      for (const id of layersWithBaseId(map.getStyle()?.layers ?? [], 'landuse-fill')) {
        map.setLayoutProperty(id, 'visibility', isSat ? 'none' : 'visible')
      }


      // Boost text-halo width on aviation labels for readability over imagery
      AVIATION_LABEL_LAYERS.forEach((id) => {
        if (!map.getLayer(id)) return
        // The place label is yellow: a white halo would hide it, so it keeps a dark one (wide enough to read on any basemap).
        const dark = id === 'user-waypoints-label'
        map.setPaintProperty(id, 'text-halo-color', dark ? '#000000' : '#ffffff')
        map.setPaintProperty(id, 'text-halo-width', dark ? (isSat ? 3 : 2.5) : isSat ? 2.5 : 1.5)
      })

      // Boost / restore airspace border line-widths for legibility over satellite imagery
      AIRSPACE_BORDER_WIDTHS.forEach(({ id, vector, sat }) => {
        if (!map.getLayer(id)) return
        map.setPaintProperty(id, 'line-width', isSat ? sat : vector)
      })
    }

    // apply() is guarded per layer (getLayer); isStyleLoaded() is false while tiles load, so never gate on it.
    apply()
    if (!map.isStyleLoaded()) map.once('styledata', apply)

    // BUG FIX: mapReady added -- same class of bug as the layer-visibility
    // effect above (see its comment for the full explanation). If a pilot
    // previously chose satellite mode (persisted basemapMode) and refreshes,
    // mapRef.current is null on this effect's initial run (map construction
    // gated behind waitForTileManifest()), so it does nothing; basemapMode
    // doesn't change again on its own, so the map stays stuck in vector mode
    // (with the Layers panel showing satellite selected) until manually toggled.
  }, [satelliteShown, mapReady])

  // Sync extending → ref so the click handler closure always reads current value.
  useEffect(() => {
    extendingRef.current = extending
  }, [extending])

  // Sync routeWaypoints → ref so the contextmenu handler closure always reads current value.
  useEffect(() => {
    routeWaypointsRef.current = routeWaypoints
  }, [routeWaypoints])

  // Ruler and route editing are mutually exclusive: turning editing on (from
  // the tools menu or anywhere else) switches the ruler off and clears it.
  useEffect(() => {
    if (extending) { setRulerMode(false); setRulerPoints([]) }
  }, [extending])

  // Sync ruler state → refs.
  useEffect(() => {
    rulerModeRef.current = rulerMode
  }, [rulerMode])

  useEffect(() => {
    rulerPointsRef.current = rulerPoints
  }, [rulerPoints])

  // Sync placingUserWp → ref.
  useEffect(() => {
    placingUserWpRef.current = placingUserWp
  }, [placingUserWp])

  // Persist folderVisibility to localStorage.
  useEffect(() => {
    try { localStorage.setItem('ovfr:uwp:folderVis', JSON.stringify(folderVisibility)) } catch { /* quota */ }
  }, [folderVisibility])

  // Keep the map's top edge anchored when its height changes (the bottom
  // pane opens as soon as a route has two points): MapLibre keeps the
  // centre, which would slide everything half the pane height up between
  // two clicks of route planning. Not in flight, where the follow logic
  // owns the camera.
  useEffect(() => {
    const map = mapRef.current
    const el = containerRef.current
    if (!map || !mapReady || !el) return
    // On MapLibre's own resize (its container observer): it has already
    // resized the map, so a fit here uses the new size, and there is no
    // second resize per layout change.
    let lastH = el.clientHeight
    const onResize = () => {
      const h = el.clientHeight
      const dh = h - lastH
      lastH = h
      if (dh === 0 || flyingModeRef.current !== 'off') return
      // Right after the start-up route fit the bottom pane is still opening
      // (it appears once a route is loaded): fit the route again into the
      // final map size, otherwise its far end ends up under the pane.
      const fit = startupFitRef.current
      if (fit && Date.now() - fit.at < STARTUP_FIT_SETTLE_MS) {
        map.fitBounds(fit.bounds, { padding: 80, maxZoom: 13, duration: 0 })
        return
      }
      // Never during a camera animation: an instant pan cancels it (it cut
      // the start-up fly to the home airfield short when the layout settled).
      if (map.isMoving()) return
      map.panBy([0, dh / 2], { duration: 0 })
    }
    map.on('resize', onResize)
    return () => { map.off('resize', onResize) }
  }, [mapReady])

  // Extending: ring on the route's end; rubber-band line cleared when done.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady || !map.getLayer('route-end-selected')) return
    map.setFilter('route-end-selected', ['==', ['get', 'seq'], extending ? routeWaypoints.length : -1])
    if (!extending) {
      ;(map.getSource('route-drag-preview') as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: [] })
    }
  }, [extending, routeWaypoints.length, mapReady])

  // Highlight of the leg unlocked for dragging in flight.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady || !map.getLayer('route-leg-unlocked')) return
    const leg = unlockedLeg ?? (flyingMode === 'off' ? selectedLeg : null)
    map.setFilter('route-leg-unlocked', ['==', ['get', 'legIndex'], leg ?? -1])
  }, [unlockedLeg, selectedLeg, flyingMode, mapReady])
  // A selected leg that no longer exists (route shortened) closes the leg
  // editor, and so does a flight starting or ending (a fresh context). In
  // flight the editor can still be opened from the route table: an explicit
  // edit (level, wind, note), not a drag, so the leg lock does not apply.
  useEffect(() => {
    if (selectedLeg != null && selectedLeg > routeWaypoints.length - 2) setSelectedLeg(null)
  }, [selectedLeg, routeWaypoints.length])
  useEffect(() => { setSelectedLeg(null) }, [flyingNow])

  // Add-points mode: line style, midpoint handles; also re-applies the idle
  // cursor for the active tool (see baseCursor).
  useEffect(() => {
    const map = mapRef.current
    if (map) map.getCanvas().style.cursor = baseCursor()
    if (map && mapReady) {
      // Dashed while adding points or while route changes are not yet
      // applied (the Editing route banner shows) -- a draft look that matches
      // the banner; solid once applied or cancelled. Not in flight, where the
      // line must stay as easy to see as possible.
      const draft = extending || (routeUndo.editSessionActive && flyingMode === 'off')
      map.setPaintProperty('route-line-layer', 'line-dasharray', draft ? [4, 2] : undefined)
      // Midpoint handles and leg labels are mutually exclusive.
      map.setLayoutProperty('route-midpoints-layer', 'visibility', extending ? 'visible' : 'none')
      for (const id of LEG_LABEL_LAYERS) map.setLayoutProperty(id, 'visibility', extending ? 'none' : 'visible')
    }
  }, [extending, rulerMode, placingUserWp, mapReady, routeUndo.editSessionActive, flyingMode])

  // Sync route waypoints → MapLibre GeoJSON sources.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    // One feature per leg so a drag can fade just the legs it replaces.
    ;(map.getSource('route-line') as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: routeWaypoints.slice(0, -1).map((a, i) => {
        const b = routeWaypoints[i + 1]
        return { type: 'Feature' as const, geometry: { type: 'LineString' as const, coordinates: [[a.lng, a.lat], [b.lng, b.lat]] }, properties: { legIndex: i } }
      }),
    })
    ;(map.getSource('route-points') as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: routeWaypoints.map((w, i) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [w.lng, w.lat] },
        properties: {
          seq: i + 1, name: w.name ?? `WP${i + 1}`, endpoint: i === 0 || i === routeWaypoints.length - 1,
          // Checked against the previous point only, so of a close pair the
          // later one (a Direct To's present-position point) yields.
          crowded: i > 0 && i < routeWaypoints.length - 1 && distanceNm(routeWaypoints[i - 1], w) < CROWDED_POINT_NM,
        },
      })),
    })

    // Midpoint handles — one per leg.
    const midFeatures = []
    for (let i = 0; i < routeWaypoints.length - 1; i++) {
      const a = routeWaypoints[i], b = routeWaypoints[i + 1]
      midFeatures.push({
        type: 'Feature' as const,
        geometry: { type: 'Point' as const, coordinates: [(a.lng + b.lng) / 2, (a.lat + b.lat) / 2] },
        properties: { legIndex: i },
      })
    }
    ;(map.getSource('route-midpoints') as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection', features: midFeatures,
    })
  }, [routeWaypoints, mapReady])

  // Sync leg labels (mag heading, distance, time) → the three variant
  // layers; one LineString per leg so the labels are placed along the leg.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const labelFeatures = []
    for (let i = 0; i < routeWaypoints.length - 1; i++) {
      const from = routeWaypoints[i]
      const to   = routeWaypoints[i + 1]
      const v = legLabelVariants({
        magHdgDeg: magneticBearingDeg(from, to),
        distNm:    distanceNm(from, to),
        speedKts:  legOverrides[i]?.speedKts ?? selectedAircraftProfile?.cruiseIas,
        unit:      units.distance,
      })
      labelFeatures.push({
        type: 'Feature' as const,
        geometry: { type: 'LineString' as const, coordinates: [[from.lng, from.lat], [to.lng, to.lat]] },
        properties: { labelFull: v.full, labelMid: v.mid, labelShort: v.short },
      })
    }
    ;(map.getSource('route-leg-labels') as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection', features: labelFeatures,
    })
  }, [routeWaypoints, legOverrides, selectedAircraftProfile, units.distance, mapReady])

  // Sync alternate destination → MapLibre GeoJSON sources.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const dest = routeWaypoints.length >= 1 ? routeWaypoints[routeWaypoints.length - 1] : null
    ;(map.getSource('alternate-line') as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: alternate && dest
        ? [{ type: 'Feature', geometry: { type: 'LineString', coordinates: [[dest.lng, dest.lat], [alternate.lng, alternate.lat]] }, properties: {} }]
        : [],
    })
    ;(map.getSource('alternate-point') as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: alternate
        ? [{ type: 'Feature', geometry: { type: 'Point', coordinates: [alternate.lng, alternate.lat] }, properties: { name: `ALT: ${alternate.icao}` } }]
        : [],
    })
  }, [alternate, routeWaypoints, mapReady])

  // Sync altitude slider → MapLibre filters
  // BUG FIX: mapReady added -- same class of bug as the layer-visibility
  // effect further above (see its comment for the full explanation). A
  // persisted non-default ceilingFt otherwise silently fails to apply on
  // refresh (mapRef.current is null on this effect's initial run; ceilingFt
  // doesn't change again on its own until the pilot moves the slider),
  // leaving every altitude-filtered layer showing as if no filter were
  // active until the slider is touched once.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return

    // Not guarded by map.isStyleLoaded(): that is also false while tiles or sources are
    // loading (which is most of the time when the map is busy), and the one-shot
    // 'styledata' fallback then never fires -> the slider change was silently dropped.
    // setFilter only needs the style object, which exists once mapReady is true.
    const apply = () => applyAltitudeCeiling(map, ceilingFt)
    apply()
    // applyAltitudeCeiling skips a layer that does not exist yet (right after a style swap): run once more when the style
    // data arrives. The listener is removed when the slider moves again or the map goes away.
    if (!map.isStyleLoaded()) {
      map.once('styledata', apply)
      return () => { map.off('styledata', apply) }
    }
  }, [ceilingFt, mapReady])

  // Home country changed in Settings: show it. (Basemap, landuse, relief and
  // contours are per-country sources of every served country -- nothing to swap;
  // aviation data follows the active set, see the scope + GeoJSON effects.)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    if (region === appliedRegionRef.current) return

    // A newly picked country: show it (user action -- never in flight,
    // the picker is locked then).
    const r = EUROPEAN_REGIONS.find((x) => x.code === region)
    if (r && appliedRegionRef.current !== null) {
      const [s, w, n, e] = r.bbox
      map.fitBounds([[w, s], [e, n]], { padding: 40, duration: 800 })
    }
    appliedRegionRef.current = region
  }, [region, mapReady])

  // Aviation GeoJSON sources (airspace, aerodromes, navaids, ...) = the files of
  // every active country merged (all served countries, useCountries): no country
  // has to be picked to see its airspace. The style starts on the home country's
  // file; this replaces it as soon as the map is ready and whenever the list changes.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    let cancelled = false
    // Obstacles, landmarks, taxiways: the safety countries' files only; the other active countries draw them from tiles.
    const heavy = new Set(Object.values(POINT_TILE_SOURCES))
    // Per source: the latest request (an older set's load finishing later must not overwrite the newer one), the
    // collection last handed to the worker (an unchanged one is not sent again), and whether its failure was logged.
    const seq: Record<string, number> = {}
    const sent: Record<string, unknown> = {}
    const warned = new Set<string>()
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    const apply = () => {
      const safety = getSafetyCountries()
      for (const [sourceId, kind] of Object.entries(COUNTRY_GEOJSON_SOURCES)) {
        const countries = heavy.has(sourceId) && safety.length > 0 ? safety : getActiveCountries()
        const n = (seq[sourceId] = (seq[sourceId] ?? 0) + 1)
        loadCountryGeojson(kind, countries)
          .then((fc) => {
            if (cancelled || seq[sourceId] !== n) return
            warned.delete(sourceId)
            if (sent[sourceId] === fc) return
            sent[sourceId] = fc
            ;(map.getSource(sourceId) as GeoJSONSource | undefined)?.setData(fc)
            // the parachuting / model flying symbols stand at their own points, derived from the aerodromes
            if (sourceId === 'ofm-aerodromes') {
              ;(map.getSource(AERODROME_ACTIVITY_SOURCE) as GeoJSONSource | undefined)?.setData(aerodromeActivityPoints(fc as never) as never)
            }
          })
          .catch((err) => {
            // once per source until it loads again (panning while offline re-runs this for every set change)
            if (warned.has(sourceId)) return
            warned.add(sourceId)
            console.warn(`[MapView] ${kind} for ${countries.join(', ')} failed:`, err)
            // every country failed (a short network drop): try again, like native does, not at the next pan
            if (!retryTimer) retryTimer = setTimeout(() => { retryTimer = null; if (!cancelled) schedule() }, COUNTRY_DATA_RETRY_MS)
          })
      }
      try { syncPointTiles(map, getActiveCountries(), safety) } catch (err) { console.warn('[MapView] display tiles not synced:', err) }
      try { syncSummits(map, getActiveCountries(), summitsRef.current.units, summitsRef.current.on) } catch (err) { console.warn('[MapView] summits not added:', err) }
    }
    // The scope sets safety, then active: one pan across a border notified twice. Coalesced into one run.
    let queued = false
    const schedule = () => {
      if (queued) return
      queued = true
      queueMicrotask(() => { queued = false; if (!cancelled) apply() })
    }
    apply()
    const offActive = onActiveCountriesChange(schedule)
    const offSafety = onSafetyCountriesChange(schedule)
    const offManifest = onTileManifestChanged(schedule)   // a newly published tiles file
    const offRetry = onCountryDataRetry(schedule)          // a load that missed a country: again
    return () => { cancelled = true; if (retryTimer) clearTimeout(retryTimer); offActive(); offSafety(); offManifest(); offRetry() }
  }, [mapReady])

  // Sync ruler points → MapLibre ruler sources.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    ;(map.getSource('ruler-line') as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: rulerPoints.length >= 2 ? [{
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: rulerPoints.map(p => [p.lng, p.lat]) },
        properties: {},
      }] : [],
    })
    ;(map.getSource('ruler-points') as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: rulerPoints.map((p, i) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
        properties: { label: i === 0 ? 'A' : 'B' },
      })),
    })
  }, [rulerPoints, mapReady])

  // Sync user waypoints → MapLibre GeoJSON source, filtered by folder visibility.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady) return
    const visible = userWaypoints.filter(w => folderVisibility[w.folder] !== false)
    ;(map.getSource('user-waypoints') as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: visible.map(w => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [w.lng, w.lat] },
        properties: { id: w.id, name: w.name, folder: w.folder },
      })),
    })
  }, [userWaypoints, folderVisibility, mapReady])

  // ── Go Flying effects ────────────────────────────────────────────────────

  // ── Shareable link (?ad=ICAO / ?c=<coord>&z=) — applied once, then the
  // params are stripped via replaceState so a later reload doesn't yank the
  // map back over whatever the user has done since. Never applied while
  // flying (follow mode owns the camera then).
  const mapLinkAppliedRef = useRef(false)
  // For ?route=<id>, which resolves after an await: the route on the map
  // then, and how to load another (set once drawerProps exists, below).
  const routeStateRef = useRef({ waypoints: routeWaypoints, legOverrides, aircraftId: routeAircraftId, activeRouteId })
  routeStateRef.current = { waypoints: routeWaypoints, legOverrides, aircraftId: routeAircraftId, activeRouteId }
  const loadRouteRef = useRef<(wps: RouteWaypoint[], ovr: LegOverride[], aircraftId: string | undefined, id: string) => void>(() => {})
  useEffect(() => {
    const map = mapRef.current
    if (!mapReady || !map || mapLinkAppliedRef.current) return
    mapLinkAppliedRef.current = true
    const link = parseMapLink(window.location.search)
    if (!hasMapLink(link) || flyingModeRef.current !== 'off') return
    // A link is an explicit destination: suppress the one-shot "fly to home
    // airfield on first load" effect, which otherwise races this one (home
    // settings often resolve after mapReady) and yanks the camera away.
    hasInitialCenteredRef.current = true
    window.history.replaceState(window.history.state, '', stripMapLinkParams(window.location.href))

    // ?route=<id>: one of the user's saved routes (e.g. made by their AI
    // assistant). It may still be on its way by sync, so wait a little.
    if (link.route) {
      const id = link.route
      void waitForSavedRoute(id, 20_000).then(async (doc) => {
        // Up to 20 s have passed: a flight started meanwhile keeps its route.
        if (flyingModeRef.current !== 'off') return
        if (!doc) {
          window.alert('That route is not in your saved routes here. Sign in with the account it was saved to, or wait for sync and open the link again.')
          return
        }
        const cur = routeStateRef.current
        if (cur.activeRouteId !== id) {
          const linked = cur.activeRouteId ? await waitForSavedRoute(cur.activeRouteId, 1500) : null
          const dirty = isRouteDirty(
            { waypoints: cur.waypoints, legOverrides: cur.legOverrides, aircraftId: cur.aircraftId },
            linked ? { waypoints: linked.waypoints, legOverrides: linked.legOverrides ?? [], aircraftId: linked.aircraftId ?? '' } : undefined,
          )
          if (dirty && !window.confirm(`Open the saved route "${doc.name}"? The route on the map has unsaved changes and will be replaced.`)) return
        }
        if (flyingModeRef.current !== 'off') return
        loadRouteRef.current(doc.waypoints, doc.legOverrides ?? [], doc.aircraftId || undefined, id)
      }).catch((err) => console.warn('[route link] could not open the saved route:', err))
    }

    if (link.center) {
      map.jumpTo({ center: [link.center.lng, link.center.lat], zoom: link.zoom ?? 11 })
    }
    if (link.ad) {
      const icao = link.ad
      loadCountryGeojson('aerodromes')
        .then(fc => fc as unknown as { features?: { geometry: { coordinates: [number, number] }; properties: Record<string, unknown> }[] })
        .catch(() => null)
        .then((fc) => {
          const feat = fc?.features?.find(f => String(f.properties.icao ?? '').toUpperCase() === icao)
          const m = mapRef.current
          if (!feat || !m) return
          const [lng, lat] = feat.geometry.coordinates
          m.jumpTo({ center: [lng, lat], zoom: link.zoom ?? 12 })
          const el = containerRef.current
          const props = feat.properties as unknown as AerodromeFeatureProps
          setActivePopup({
            kind: 'aerodrome',
            // Raw GeoJSON carries real arrays; parseJsonProp also accepts
            // those, matching the map-click path's normalisation.
            props: {
              ...props,
              frequencies: parseJsonProp(props.frequencies, []),
              fuel:         parseJsonProp(props.fuel, []),
              ppr_remarks:  parseJsonProp(props.ppr_remarks, []),
              contacts:     parseJsonProp(props.contacts, []),
              runways:      parseJsonProp(props.runways, []),
              hours_of_operation:   parseJsonProp(props.hours_of_operation, []),
              handling_facilities:  parseJsonProp(props.handling_facilities, []),
              passenger_facilities: parseJsonProp(props.passenger_facilities, []),
            },
            lng, lat,
            x: el ? el.clientWidth / 2 : 300,
            y: el ? el.clientHeight / 2 : 300,
          })
        })
        .catch(() => { /* offline / missing data: link silently does nothing */ })
    }
  }, [mapReady])

  // Keep stopFlyingRef / teleportRef pointing at the current callbacks.
  useEffect(() => { stopFlyingRef.current    = stopFlying },    [stopFlying])
  useEffect(() => { teleportRef.current      = teleport },      [teleport])
  useEffect(() => { setSimTargetRef.current  = setSimTarget },  [setSimTarget])

  // Sync flyingMode → ref (used in map init closure) + enable/disable follow.
  useEffect(() => {
    flyingModeRef.current = flyingMode
    if (flyingMode !== 'off') {
      setFollowAircraft(true)
      setExtending(false)
      airborneRef.current = false
      autoFitRef.current = false
      stopTrackerRef.current.reset()
      taxiPendingRef.current = false
      setTrackedPoint(null)
    } else {
      setFollowAircraft(false)
      setShowModePicker(false)
      // Clear aircraft layer, glide ring, trajectory, and restore north-up bearing when mode stops.
      const map = mapRef.current
      if (map && mapReady) {
        ;(map.getSource('aircraft-position') as GeoJSONSource | undefined)?.setData({
          type: 'FeatureCollection', features: [],
        })
        ;(map.getSource('glide-range') as GeoJSONSource | undefined)?.setData({
          type: 'FeatureCollection', features: [],
        })
        ;(map.getSource('aircraft-trajectory') as GeoJSONSource | undefined)?.setData({
          type: 'FeatureCollection', features: [],
        })
        ;(map.getSource('extended-centrelines') as GeoJSONSource | undefined)?.setData({
          type: 'FeatureCollection', features: [],
        })
        map.easeTo({ bearing: 0, duration: 500 })
      }
    }
  }, [flyingMode, mapReady])

  // Load runway threshold data once (used for extended centrelines during Go Flying).
  useEffect(() => {
    if (!mapReady) return
    loadCountryGeojson('runwayThresholds')
      .then((fc: GeoJSON.FeatureCollection) => {
        runwayThresholdsRef.current = fc.features
          .filter(f => f.geometry.type === 'Point')
          .map(f => ({
            icao:     (f.properties as Record<string, unknown>).icao as string,
            lat:      (f.geometry as GeoJSON.Point).coordinates[1],
            lng:      (f.geometry as GeoJSON.Point).coordinates[0],
            mag_brg:  (f.properties as Record<string, unknown>).mag_brg as number,
            true_brg: ((f.properties as Record<string, unknown>).true_brg as number | undefined) ?? null,
          }))
      })
      .catch(() => { /* non-fatal */ })
  }, [mapReady, countriesKey])

  // Load towered-aerodrome hours once (used to periodically recolor the
  // 'aerodromes-atc-ring' layer -- see the effect below). Same fetch-once-
  // separately-from-the-map-source pattern as runway thresholds above.
  const [toweredAerodromesLoaded, setToweredAerodromesLoaded] = useState(false)
  useEffect(() => {
    if (!mapReady) return
    loadCountryGeojson('aerodromes')
      .then((fc: GeoJSON.FeatureCollection) => {
        toweredAerodromesRef.current = fc.features
          .filter(f => f.geometry.type === 'Point' && (f.properties as Record<string, unknown>).towered === true)
          .map(f => ({
            icao:  (f.properties as Record<string, unknown>).icao as string,
            lat:   (f.geometry as GeoJSON.Point).coordinates[1],
            lng:   (f.geometry as GeoJSON.Point).coordinates[0],
            hours: ((f.properties as Record<string, unknown>).hours_of_operation as AtcHoursEntry[] | undefined) ?? [],
            hoursRemarks: (f.properties as Record<string, unknown>).hours_remarks,
          }))
      })
      .catch(() => { /* non-fatal -- ring just stays 'unknown' grey for everyone */ })
      .finally(() => setToweredAerodromesLoaded(true))
  }, [mapReady, countriesKey])

  // Recolor 'aerodromes-atc-ring' every 60s from the cached towered-aerodrome
  // list above. AIP-schedule-derived only (see @open-vfr/shared/atcStatus) --
  // deliberately never NOTAM-driven, matching AerodromePopup's same-source
  // badge. A per-ICAO 'match' expression is small (a few dozen towered fields
  // in Sweden today) so this is cheap even every tick.
  useEffect(() => {
    if (!mapReady) return
    const map = mapRef.current
    if (!map) return

    function applyAtcRingColors() {
      if (!map!.getLayer('aerodromes-atc-ring')) return
      const entries = toweredAerodromesRef.current
      if (entries.length === 0) return
      const now = new Date()
      const matchArgs: (string | number)[] = []
      for (const e of entries) {
        const sun = sunriseSunset(e.lat, e.lng, now)
        const { status } = computeAtcStatus(e.hours, sun, now, { remarks: e.hoursRemarks, icao: e.icao })
        const color =
          status === 'open'   ? AERODROME_COLORS.atcOpen :
          status === 'closed' ? AERODROME_COLORS.atcClosed :
                                 AERODROME_COLORS.atcUnknown
        matchArgs.push(e.icao, color)
      }
      const expr: ExpressionSpecification =
        ['match', ['get', 'icao'], ...matchArgs, AERODROME_COLORS.atcUnknown] as unknown as ExpressionSpecification
      map!.setPaintProperty('aerodromes-atc-ring', 'circle-stroke-color', expr)
    }

    // Same-tick NOTAM keyword hint badge ('aerodromes-notam-hint' layer) --
    // one bulk request for every towered airport's active NOTAM texts (see
    // getAerodromeNotamTexts()/GET /api/notam/aerodrome-texts), then applies
    // isNotamAtcRelated/isNotamHoursChangeRelated client-side, same keyword
    // heuristics as AerodromePopup's text-only hint lines. Skipped entirely
    // while signed out (endpoint requires auth, matching /api/notam and
    // /api/notam/regional's own gating) -- badge layer just stays empty.
    async function applyNotamHints() {
      if (!map!.getLayer('aerodromes-notam-hint')) return
      if (!auth.user) {
        map!.setFilter('aerodromes-notam-hint', ['in', ['get', 'icao'], ['literal', []]])
        return
      }
      const towered = new Set(toweredAerodromesRef.current.map((e) => e.icao))
      if (towered.size === 0) return
      let texts: Record<string, string[]>
      try {
        texts = await fetchAerodromeNotamTexts(API_BASE_URL, undefined, undefined, regionsForIcaos(towered))
      } catch {
        return  // transient failure -- leave the previous hint state in place
      }
      const icaos: string[] = []
      const glyphArgs: (string | number)[] = []
      for (const [icao, icaoTexts] of Object.entries(texts)) {
        if (!towered.has(icao)) continue
        const atcHit   = icaoTexts.some((t) => isNotamAtcRelated(t))
        const hoursHit = icaoTexts.some((t) => isNotamHoursChangeRelated(t))
        if (!atcHit && !hoursHit) continue
        icaos.push(icao)
        glyphArgs.push(icao, atcHit && hoursHit ? '⚠⏰' : atcHit ? '⚠' : '⏰')
      }
      map!.setFilter('aerodromes-notam-hint', ['in', ['get', 'icao'], ['literal', icaos]])
      map!.setLayoutProperty(
        'aerodromes-notam-hint', 'text-field',
        icaos.length > 0
          ? (['match', ['get', 'icao'], ...glyphArgs, ''] as unknown as ExpressionSpecification)
          : '',
      )
    }

    applyAtcRingColors()
    void applyNotamHints()
    // The ring follows local schedules (cheap, every minute); the NOTAM texts change on the server every few
    // minutes, so they are asked for at that pace. Nothing runs while the tab is hidden; both catch up on return.
    let lastHintsAt = Date.now()
    const tick = () => {
      if (document.hidden) return
      applyAtcRingColors()
      if (Date.now() - lastHintsAt >= NOTAM_HINT_POLL_MS - 1000) { lastHintsAt = Date.now(); void applyNotamHints() }
    }
    const interval = setInterval(tick, 60_000)
    document.addEventListener('visibilitychange', tick)
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', tick) }
  }, [mapReady, toweredAerodromesLoaded, auth.user])

  // Sync gpsPosition → aircraft layer on map + optional centering.
  // Per-tick GeoJSON setData is expensive (each call re-parses tiles in the
  // worker and forces a repaint): never re-push an already-empty source, and
  // refresh the slow-changing overlays (glide ring, centrelines) at most once
  // per SLOW_OVERLAY_MS.
  const SLOW_OVERLAY_MS = 1000
  // In 3D the scene draws the aircraft itself on every position; its flat symbol and trajectory follow once a second
  // (a tilted view has dozens of tiles, and each one rebuilt draws the whole map again). Just under a second, so that
  // a 1 Hz GPS never misses a turn.
  const FLAT_OWN_SHIP_3D_MS = 900
  const flatOwnShipAtRef = useRef(0)
  const flatOwnShipRef = useRef<{ lat: number; lng: number } | null>(null)
  const flatIn3dRef = useRef(false)
  const glideEmptyRef = useRef(false)
  const trajEmptyRef = useRef(false)
  const slowOverlayAtRef = useRef(0)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !mapReady || !gpsPosition) return
    gpsPositionRef.current = gpsPosition
    const nowMs = performance.now()
    // Standing in 3D: every source written draws the scene again.
    const standing = view3d && standsStill(flatOwnShipRef.current, gpsPosition)
    const slowDue = !standing && nowMs - slowOverlayAtRef.current >= SLOW_OVERLAY_MS
    if (slowDue) slowOverlayAtRef.current = nowMs

    const flatDue = !view3d || (!standing && nowMs - flatOwnShipAtRef.current >= FLAT_OWN_SHIP_3D_MS)
    if (flatDue) { flatOwnShipAtRef.current = nowMs; flatOwnShipRef.current = { lat: gpsPosition.lat, lng: gpsPosition.lng } }

    // Update the aircraft symbol layer.
    if (flatDue) (map.getSource('aircraft-position') as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: [{
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [gpsPosition.lng, gpsPosition.lat] },
        properties: { trackDeg: gpsPosition.trackDeg },
      }],
    })

    // Update glide range ring (only when aircraft profile has glide ratio configured).
    const glideRatio = selectedAircraftProfile?.glideRatio ?? 0
    const glideSource = map.getSource('glide-range') as GeoJSONSource | undefined
    if (glideSource) {
      // Height above the ground under the aircraft when known (from sea level the ring overstated the reach over
      // any land above sea level, and disagreed with the GLIDE tags of Find a destination); else the altitude.
      const groundFt = terrainFtRef.current
      const radiusNm = glideReachNm(gpsPosition.altFt, groundFt != null && Number.isFinite(groundFt) ? Math.max(0, groundFt) : 0, glideRatio)
      if (radiusNm !== null) {
        if (slowDue) {
          glideSource.setData({ type: 'FeatureCollection', features: [makeCirclePolygon(gpsPosition.lat, gpsPosition.lng, radiusNm)] })
          glideEmptyRef.current = false
        }
      } else if (!glideEmptyRef.current) {
        glideSource.setData({ type: 'FeatureCollection', features: [] })
        glideEmptyRef.current = true
      }
    }

    // Update trajectory line: main line + tick marks at 1, 3, 5 min or NM.
    // Hidden while standing or taxiing: below the aircraft's takeoff speed, or slow and provably on the ground (showTrajectoryLine).
    const trajSource = map.getSource('aircraft-trajectory') as GeoJSONSource | undefined
    if (trajSource && flatDue) {
      const spd = gpsPosition.speedKts
      if (showTrajectoryLine(spd, trajectoryThrRef.current, gpsPosition.noAlt ? null : gpsPosition.altFt, terrainFtRef.current)) {
        const mode   = trajectoryModeRef.current
        // Distances in NM for each mark (time mode: minutes-ahead × speed, dist mode: NM directly)
        const marks  = mode === 'time'
          ? [1, 3, 5].map(min => (min / 60) * spd)
          : [1, 3, 5]
        const tip    = advancePosition(gpsPosition.lat, gpsPosition.lng, gpsPosition.trackDeg, marks[2])
        // Perpendicular bearing for tick marks
        const perpBrg = (gpsPosition.trackDeg + 90) % 360
        // Tick half-widths scale with distance so they look proportional at any zoom
        const TICK_WIDTHS_NM = [0.15, 0.2, 0.25]  // 1-min, 3-min, 5-min ticks
        const tickFeatures = marks.map((distNm, i) => {
          const centre = advancePosition(gpsPosition.lat, gpsPosition.lng, gpsPosition.trackDeg, distNm)
          const half   = TICK_WIDTHS_NM[i]
          const left   = advancePosition(centre.lat, centre.lng, (perpBrg + 180) % 360, half)
          const right  = advancePosition(centre.lat, centre.lng, perpBrg, half)
          return {
            type: 'Feature' as const,
            geometry: { type: 'LineString' as const, coordinates: [[left.lng, left.lat], [right.lng, right.lat]] },
            properties: { type: 'tick' },
          }
        })
        trajSource.setData({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              geometry: { type: 'LineString', coordinates: [[gpsPosition.lng, gpsPosition.lat], [tip.lng, tip.lat]] },
              properties: { type: 'line' },
            },
            ...tickFeatures,
          ],
        })
        trajEmptyRef.current = false
      } else if (!trajEmptyRef.current) {
        trajSource.setData({ type: 'FeatureCollection', features: [] })
        trajEmptyRef.current = true
      }
    }


    // Update extended centrelines: show approach paths for airports within 10 NM.
    const centrelineSource = map.getSource('extended-centrelines') as GeoJSONSource | undefined
    if (centrelineSource) {
      if (slowDue && runwayThresholdsRef.current.length > 0) {
        centrelineSource.setData(buildCentrelines(
          runwayThresholdsRef.current,
          gpsPosition.lat, gpsPosition.lng, gpsPosition.trackDeg,
          /* nearDistNm */ 10,
          /* lineNm */     5,
        ))
      }
    }
    // Per flight: stopped -> airborne is the
    // take-off; both it and stopping clear a manual-zoom pause.
    if (gpsPosition.speedKts < 15 && airborneRef.current) {
      airborneRef.current = false
      autoFitRef.current = false
      if (autoZoomPausedRef.current) { autoZoomPausedRef.current = false; setAutoZoomPaused(false) }
    } else if (gpsPosition.speedKts >= AIRBORNE_KTS && !airborneRef.current) {
      airborneRef.current = true
      takeoffPendingRef.current = true
      if (autoZoomPausedRef.current) { autoZoomPausedRef.current = false; setAutoZoomPaused(false) }
    }

    // Optionally pan / rotate to follow. The map moves in steps, not on every
    // position tick: only after the aircraft has moved a meaningful distance
    // across the screen or the map heading is off by 15 deg (recenterNeeded).
    // In 3D the 3D camera follows (useScene3d); the 2D follow would fight it. Without an altitude it cannot: this one does.
    const flatIn3d = view3d && !!gpsPosition.noAlt
    if (flatIn3d && !flatIn3dRef.current) lastFollowRef.current = null // the 3D camera had the map elsewhere: place it at once
    flatIn3dRef.current = flatIn3d
    if (followAircraft && (!view3d || flatIn3d)) {
      const legBearing =
        routeWaypoints.length >= 2 && activeWpIdx > 0 && activeWpIdx < routeWaypoints.length
          ? bearingDeg(routeWaypoints[activeWpIdx - 1], routeWaypoints[activeWpIdx])
          : gpsPosition.trackDeg
      const bearing =
        mapOrientation === 'track'  ? gpsPosition.trackDeg
        : mapOrientation === 'course' ? legBearing
        : 0
      const container = map.getContainer()
      const viewW = container.clientWidth
      const viewH = container.clientHeight
      // Where the aircraft sits: at the bottom edge in
      // track / course up, opposite its track in north up; centred on the
      // ground. easeTo's `offset` is in screen pixels after the rotation.
      const pos = { lat: gpsPosition.lat, lng: gpsPosition.lng }
      const spd = gpsPosition.speedKts
      const offset = followOffset({ orientation: mapOrientation, trackDeg: gpsPosition.trackDeg, viewW, viewH, airborne: airborneRef.current })

      // Auto-zoom: from the cruise scale, zoom in as far as the departure /
      // destination still fits. Once it no longer fits, back to the cruise
      // scale; at take-off with nothing to fit, the cruise scale too.
      // Otherwise the pilot's zoom stays.
      const cruiseZoom = zoomForScale(pos.lat, cruiseMapScaleRef.current)
      let zoom: number | null = null
      let centre: [number, number] = [pos.lng, pos.lat]
      // The tracker sees every fix (parked ones record the departure).
      const focus = autoZoomRef.current ? focusTrackerRef.current.update({
        pos, speedKts: spd, parkedKts: 15,
        route: routeWaypoints,
      }) : null
      if (focus && focus.key !== focusKeyRef.current) {
        focusKeyRef.current = focus.key
        if (autoZoomPausedRef.current) { autoZoomPausedRef.current = false; setAutoZoomPaused(false) }
      }
      if (autoZoomRef.current && !autoZoomPausedRef.current && spd >= 15) {
        const choice = focus ? chooseAutoZoom({
          pos, focus: focus.focus, near: distNm(pos, focus.focus) <= focus.nearNm, bearing, viewW, viewH,
          aheadOffsetDp: offset.y, aheadOffsetXDp: offset.x, preferred: cruiseZoom,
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
      // view, once. Waits for the runway thresholds while still stopped.
      if (stopTrackerRef.current.update({ speedKts: spd, altFt: gpsPosition.noAlt ? null : gpsPosition.altFt, nowMs: Date.now() })) taxiPendingRef.current = true
      if (spd >= STOPPED_KTS) taxiPendingRef.current = false
      if (taxiPendingRef.current && runwayThresholdsRef.current.length > 0) {
        taxiPendingRef.current = false
        if (autoZoomRef.current && map.getZoom() < zoomForScale(pos.lat, AUTO_ZOOM_CLOSEST_SCALE)
            && nearAnyPoint(pos, runwayThresholdsRef.current, AT_AERODROME_NM)) {
          zoom = zoomForScale(pos.lat, TAXI_SCALE)
        }
      }
      // North up: the offset follows the track, so a turn re-places the map
      // like a heading change does in track up.
      const orientKey = mapOrientation === 'north' && airborneRef.current ? gpsPosition.trackDeg : bearing
      const isMid = centre[0] !== pos.lng || centre[1] !== pos.lat
      const curZoom = map.getZoom()
      const zoomChange = zoom != null && Math.abs(zoom - curZoom) > 0.08
      if (zoomChange || recenterNeeded({ last: lastFollowRef.current, pos, targetBearing: orientKey, zoom: curZoom, viewW, viewH })) {
        lastFollowRef.current = { lat: pos.lat, lng: pos.lng, bearing: orientKey }
        map.easeTo({ center: centre, bearing, offset: isMid ? [0, 0] : [offset.x, offset.y], duration: zoomChange ? 1200 : 450, ...(zoomChange ? { zoom: zoom as number } : null) })
      }
    }
  }, [gpsPosition, mapReady, followAircraft, mapOrientation, routeWaypoints, activeWpIdx, selectedAircraftProfile, view3d])
  // Anything that changes where / how the map should sit forces the next move.
  useEffect(() => { lastFollowRef.current = null }, [followAircraft, mapOrientation, activeWpIdx, autoZoom, autoZoomPaused, view3d])

  // Waypoint reminder — fire when activeWpIdx changes while flying.
  const [reminderNote, setReminderNote] = useState<{ text: string; wpName: string } | null>(null)
  // The active leg can switch back and forth near a turning point (ties are
  // broken by track), so each reminder fires once per flight.
  const firedRemindersRef = useRef(new Set<string>())
  useEffect(() => { if (flyingMode !== 'off') firedRemindersRef.current = new Set() }, [flyingMode])
  useEffect(() => {
    if (flyingMode === 'off' || activeLeg < 0) return
    const wp = routeWaypoints[activeWpIdx]
    if (!wp?.note) return
    const key = `${wp.lat.toFixed(5)},${wp.lng.toFixed(5)}:${wp.note}`
    if (firedRemindersRef.current.has(key)) return
    firedRemindersRef.current.add(key)
    setReminderNote({ text: wp.note, wpName: wp.name ?? `WP${activeWpIdx + 1}` })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeWpIdx])

  // A new leg gets a terrain/obstacle-safe altitude; the notice shows in
  // the notification stack (auto-dismissed).
  const [planningNotice, setPlanningNotice] = useState<{ title: string; text: string } | null>(() => crashNotice(crashedWith()))
  // What takes much memory is noted while it is on, to notice a page that died of it (utils/memoryGuard).
  const heavyKey = [
    !satelliteShown && visibility.hillshade && 'hillshade', !satelliteShown && visibility.contours && 'contours',
    !satelliteShown && terrainColoring.enabled && 'terrainColor', view3d && '3d',
  ].filter(Boolean).join(',')
  useEffect(() => watchHeavy(heavyKey ? heavyKey.split(',') as HeavyFeature[] : []), [heavyKey])
  const dismissPlanningNotice = useCallback(() => setPlanningNotice(null), [])
  const autoLevelNotice = useCallback((text: string) => setPlanningNotice({ title: 'Leg altitude raised', text }), [])
  useAutoCruiseLevel({
    waypoints: routeWaypoints,
    legOverrides,
    setLegOverrides,
    defaultAltFt: selectedAircraftProfile?.cruiseAltFt || 3500,
    onNotice: autoLevelNotice,
    enabled: flyingMode === 'off',
  })

  // Memoise activeInfo so its reference only changes when activePopup
  // changes (FeatureCard is memoised on it).
  const activeInfo = useMemo((): ActiveInfo | null => {
    if (!activePopup) return null
    if (activePopup.kind === 'aerodrome')
      return { kind: 'aerodrome' as const, props: activePopup.props, lng: activePopup.lng, lat: activePopup.lat }
    if (activePopup.kind === 'airspace')
      return { kind: 'airspace' as const, features: activePopup.features, regionalNotams: activePopup.regionalNotams, focusKey: activePopup.focusKey, subject: activePopup.subject, at: activePopup.at, routeWp: activePopup.routeWp }
    if (activePopup.kind === 'point')
      return { kind: 'point' as const, feature: activePopup.feature, routeWp: activePopup.routeWp }
    if (activePopup.kind === 'whatshere')
      return { kind: 'whatshere' as const, items: activePopup.items, airspaceFeatures: activePopup.airspaceFeatures, lng: activePopup.lng, lat: activePopup.lat }
    return null
  }, [activePopup])

  // Stable props for the memoised drawer: function props are wrapped so inline
  // closures don't defeat memo; data props change identity only when they change.
  const tafWarnIcaos = useMemo(() => tafChangeIcaos(routeWeatherStations), [routeWeatherStations])
  // Flying with a fix: route actions on features fly there (Direct to).
  const inFlightRoute = flyingNow && !!gpsPosition
  const drawerProps = useStableProps({
    tafWarnIcaos,
    visibility,
    onVisibilityChange: setVisibilityGroup,
    ceilingFt,
    onCeilingChange: setCeilingFt,
    basemapMode,
    onBasemapModeChange: setBasemapMode,
    satelliteLocked,
    units,
    onUnitsChange: setUnits,
    countries: availableCountries,
    selectedCountries: selectedRegions,
    countryChosen,
    homeIcao: homeAirfield?.icao ?? null,
    // the airfield's country is where the pilot flies: the home country follows (changed on its own afterwards if wanted)
    onHomeAirfieldChoose: (e: { id: string; name: string; lng: number; lat: number; cc: string }) => {
      setHomeAirfield({ icao: e.id, name: e.name, lng: e.lng, lat: e.lat })
      if (availableCountries?.some(c => c.code === e.cc) && !selectedRegions.includes(e.cc)) setSelectedRegions([e.cc])
    },
    onHomeAirfieldClear: () => setHomeAirfield(null),
    onSelectedCountriesChange: setSelectedRegions,
    theme,
    onThemeChange: setTheme,
    trajectoryMode,
    onTrajectoryModeChange: setTrajectoryMode,
    airspaceWarnLookahead,
    onAirspaceWarnLookaheadChange: setAirspaceWarnLookahead,
    airspaceWarnVerticalFt,
    onAirspaceWarnVerticalFtChange: setAirspaceWarnVerticalFt,
    terrainColoring,
    onTerrainColoringChange: setTerrainColoring,
    trafficVertFilter,
    onTrafficVertFilterChange: setTrafficVertFilter,
    flyingActive: flyingNow,
    parkTimeout,
    onParkTimeoutChange: setParkTimeout,
    recordSimulatedFlights,
    onRecordSimulatedFlightsChange: setRecordSimulatedFlights,
    autoFlyMode,
    onAutoFlyModeChange: setAutoFlyMode,
    inFlight: flyingMode !== 'off' && (gpsPosition?.speedKts ?? 0) >= 30,
    manifest,
    isOnline,
    checking,
    onRefresh: refreshManifest,
    waypoints: routeWaypoints,
    legOverrides,
    extending,
    // Adding points by clicking the map is a planning tool: not offered in
    // flight (the route menus and Direct To cover changes there).
    onStopExtending: finishExtending,
    selectedLeg,
    onSelectLeg: setSelectedLeg,
    onFindDestination: () => setShowFindDest(true),
    onUndo: routeUndo.undo,
    onRedo: routeUndo.redo,
    canUndo: routeUndo.canUndo,
    canRedo: routeUndo.canRedo,
    // Close the route: off the map and unlinked from its saved copy (which
    // stays in the library). Undoable.
    onClear: () => { setRouteWaypoints([]); setActiveRouteId(''); setExtending(false) },
    onReplace: (wps: RouteWaypoint[]) => {
      const ovr = carryLegOverrides(routeWaypoints, legOverrides, wps)
      setRouteWaypoints(wps)
      setLegOverrides(ovr)
    },
    onLoadRoute: (wps: RouteWaypoint[], ovr: LegOverride[], aircraftId?: string) => {
      loadRouteIntoMap(wps, ovr, aircraftId)
      if (aircraftId) setSelectedAircraftId(aircraftId)
      // Fit the camera to the newly-loaded route's extent -- mirrors
      // native's identical activeRouteId-keyed AviationMap effect.
      // Fired directly here (not from a separate effect watching
      // activeRouteId, unlike native) since this handler already runs
      // exactly once per load/Save-As/GPX-import and already has
      // mapRef in scope -- no cross-screen signal needed the way
      // native's separate Map/Flight-Plan tabs require.
      if (wps.length >= 2 && mapRef.current) {
        const lngs = wps.map((w) => w.lng)
        const lats = wps.map((w) => w.lat)
        mapRef.current.fitBounds(
          [[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]],
          { padding: 80, maxZoom: 13, duration: 800 },
        )
      }
    },
    activeRouteId,
    onActiveRouteIdChange: setActiveRouteId,
    onSetLegOverride: (idx: number, ovr: LegOverride) =>
      setLegOverrides((prev) => {
        const next = [...prev]
        next[idx] = ovr
        return next
      }),
    onSetWaypointNote: (wpIdx: number, note: string) =>
      setRouteWaypoints((prev) => {
        const next = [...prev]
        next[wpIdx] = { ...next[wpIdx], note: note || undefined }
        return next
      }),
    routeWeatherStations,
    onSetWaypointFuelStop: (wpIdx: number, on: boolean) =>
      setRouteWaypoints((prev) => {
        if (!prev[wpIdx]) return prev
        const next = [...prev]
        next[wpIdx] = { ...next[wpIdx], fuelStop: on || undefined }
        return next
      }),
    // Start / extend the route from a popup, search or place: on the ground
    // the new end stays selected, so further map clicks keep extending.
    onAddToRoute: (wp: RouteWaypoint) => {
      setRouteWaypoints(p => [...p, wp])
      if (flyingMode === 'off') { setExtending(true); setActivePopup(null) }
    },
    // Insert after route point `afterIdx` (-1 = at the start). The split leg's
    // overrides carry over to the first half, same as dragging a leg.
    onInsertInRoute: (wp: RouteWaypoint, afterIdx: number) => {
      setRouteWaypoints(p => [...p.slice(0, afterIdx + 1), wp, ...p.slice(afterIdx + 1)])
      setLegOverrides(prev => {
        const next = [...prev]
        next.splice(afterIdx + 1, 0, afterIdx >= 0 ? (prev[afterIdx] ?? {}) : {})
        return next
      })
    },
    selectedAircraftId: selectedAircraftId ?? undefined,
    selectedAircraftProfile,
    onSelectAircraft: setSelectedAircraftId,
    onFlyTo: (r: { lng: number; lat: number; kind?: string }) => mapRef.current?.flyTo({ center: [r.lng, r.lat], zoom: r.kind === 'TN' ? 11 : r.kind === 'LL' ? 12 : 13, speed: 1.4 }),
    selectedLogId,
    onSelectLog: selectLog,
    onClearLog: () => setSelectedLogId(null),
    userWaypoints,
    pendingUserWpCoords,
    folderVisibility,
    onUserWpCoordsConsumed: () => setPendingUserWpCoords(null),
    // Placing a new place takes the next map click, so route extending stops.
    onStartPlaceUserWp: () => { setExtending(false); setPlacingUserWp(true); setPendingUserWpCoords(null) },
    onSaveUserWaypoint: (wp: Parameters<typeof saveUserWaypoint>[0]) => { saveUserWaypoint(wp).catch(console.error) },
    onDeleteUserWaypoint: (id: string) => { deleteUserWaypoint(id).catch(console.error) },
    onRenameUserWaypoint: (id: string, name: string, folder?: string) => { renameUserWaypoint(id, name, folder).catch(console.error) },
    onMoveUserWpFolder: (id: string, folder: string) => { moveUserWpFolder(id, folder).catch(console.error) },
    onFolderVisChange: (folder: string, visible: boolean) => setFolderVisibility(p => ({ ...p, [folder]: visible })),
    onSaveHereUserWaypoint: (name: string, lng: number, lat: number) => {
      // Blank name -> next free "Place N" so saving needs no typing.
      const finalName = name.trim() || nextPlaceName(userWaypoints.map(w => w.name))
      saveUserWaypoint({ name: finalName, lng, lat, folder: '' }).catch(console.error)
    },
    inFlightRoute,
    auth,
    onOpenProfile: () => setProfileOpen(true),
  })
  loadRouteRef.current = (wps, ovr, aircraftId, id) => { drawerProps.onLoadRoute(wps, ovr, aircraftId ?? ''); setActiveRouteId(id) }

  // A feature clicked where the card will cover it: slide the map left so the
  // feature stays in view beside the card (desktop, not while flying).
  useEffect(() => {
    const map = mapRef.current
    const el = containerRef.current
    if (!map || !el || !activePopup || flyingMode !== 'off') return
    // Measured, so this follows FeatureCard.module.css. On narrow screens
    // the card is a full-width bottom sheet: no sideways room to gain.
    const card = el.parentElement?.querySelector<HTMLElement>('[data-feature-card]')
    if (!card) return
    const mapBox = el.getBoundingClientRect()
    const cardBox = card.getBoundingClientRect()
    if (cardBox.left - mapBox.left < 10) return
    const cardLeft = cardBox.left - mapBox.left
    const margin = 40
    if (activePopup.x > cardLeft - margin) map.panBy([activePopup.x - (cardLeft - margin) + 20, 0], { duration: 300 })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePopup])

  // Clicked-feature card beside the map (see FeatureCard). Stable props, so
  // the memoised card skips the per-GPS-tick re-renders of this component.
  const cardProps = useStableProps({
    onClose: () => setActivePopup(null),
    isHome: (icao: string) => homeAirfield?.icao === icao,
    authed: !!auth.user,
    onSetHome: (icao: string, name: string, lng: number, lat: number) =>
      setHomeAirfield(homeAirfield?.icao === icao ? null : { icao, name, lng, lat }),
    onRunwayWind: handleRunwayWind,
    regionalNotams: regionalNotamsAll,
    regionalNotamsUnavailable: regionalNotamsState.unavailable,
    regionalNotamsFetchedAt: regionalNotamsState.fetchedAt,
    onRetryRegionalNotams: regionalNotamsState.retry,
    routeWaypoints,
    maxCrosswindKts: selectedAircraftProfile?.maxCrosswindKts,
    onShowNotamOnMap: handleShowNotamOnMap,
    // The route button on a feature: start / extend the route on the ground
    // (map clicks on features then keep extending it); in flight, fly there.
    routeActionFor: (wp: RouteWaypoint, rejoin: boolean): RouteAction => inFlightRoute
      ? { kind: 'direct', label: directToLabel(wp), short: directToShort(wp), onClick: () => flyDirect(wp, rejoin) }
      : { kind: 'route', label: routeWaypoints.length > 0 ? 'Add to route' : 'Start route here', short: 'Route', onClick: () => drawerProps.onAddToRoute(wp) },
    onSaveHereUserWaypoint: drawerProps.onSaveHereUserWaypoint,
    onTrackPoint: inFlightRoute
      ? (wp: RouteWaypoint, kind: TrackedPoint['kind']) => setTrackedPoint({ lat: wp.lat, lng: wp.lng, name: wp.name ?? 'Point', kind })
      : undefined,
    routeKey: `${routeWaypoints.length}:${activeLeg}:${inFlightRoute}`,
    homeIcao: homeAirfield?.icao ?? null,
  })

  return (
    <div className={css.wrapper}>
      <SideDrawer {...drawerProps} />
      <div className={css.mapArea}>
        {routeUndo.editSessionActive && (
          <RouteEditBanner
            label={flyingMode !== 'off' ? 'Route changed' : 'Editing route'}
            cancelLabel={flyingMode !== 'off' ? 'Revert' : 'Cancel'}
            applyLabel={flyingMode !== 'off' ? 'Keep' : 'Apply'}
            canUndo={routeUndo.canUndo}
            canRedo={routeUndo.canRedo}
            onUndo={routeUndo.undo}
            onRedo={routeUndo.redo}
            onCancel={routeUndo.cancelEditSession}
            onApply={routeUndo.applyEditSession}
          />
        )}
        {activeInfo && <FeatureCard info={activeInfo} {...cardProps} />}
        {extending && (
          <div className={css.extendHint} role="status">
            <span>{coarsePointer
              ? 'Tap to add points. Aerodromes, navaids and reporting points snap; elsewhere the spot itself is added.'
              : 'Click to add points. Aerodromes, navaids and reporting points snap; elsewhere the spot itself is added (Alt+click: never snap).'}</span>
            <button type="button" className={css.extendDone} onClick={() => finishExtending()} title="Stop adding points (Esc)">Done</button>
          </div>
        )}
        {routeHint && !routeUndo.editSessionActive && (
          <div className={css.routeHint} role="status">{routeHint}</div>
        )}
        {autoFly.suggestion && (
          <AutoFlyPrompt kind={autoFly.suggestion} onAccept={autoFly.accept} onDismiss={autoFly.dismiss} />
        )}
        <div ref={containerRef} className={css.map} />
        <UnreviewedBanner />
        <MapDataNotice map={mapReady ? mapRef.current : null} />
        {chartsEnabled && mapReady && <ChartOverlay map={mapRef.current} />}
        {mapReady && <AerodromeDetailsLayer map={mapRef.current} circuitsVisible={visibility['aerodromeCircuits'] ?? true}
          holdingsVisible={visibility['waypointsHold'] ?? true} reportingPointsVisible={visibility['waypointsRP'] ?? false} />}
        {chartsEnabled && <ChartViewer />}
        {toolbarHost && createPortal((() => {
          const flying = flyingMode !== 'off'
          const findItems: ToolItem[] = [
            { id: 'dest',  label: 'Find dest.', description: 'Search aerodromes by name, fuel, surface and runway length, sorted by distance from you or the map centre', icon: <IconSearch {...CTRL_ICON} />, active: showFindDest, onSelect: () => setShowFindDest(m => !m) },
            { id: 'home',  label: homeAirfield ? homeAirfield.icao : 'Home',
              description: homeAirfield ? `Centre the map on your home airfield, ${homeAirfield.icao}` : 'No home airfield set yet. Tap an aerodrome on the map and use its home button.',
              icon: <IconHome {...CTRL_ICON} />, dim: !homeAirfield,
              onSelect: () => { if (homeAirfield) mapRef.current?.flyTo({ center: [homeAirfield.lng, homeAirfield.lat], zoom: 13, speed: 1.4 }) } },
          ]
          const toolItems: ToolItem[] = [
            { id: 'ruler', label: 'Ruler', description: 'Measure distance and bearing: tap two points on the map. Tap again to switch off and clear.', icon: <IconRulerMeasure {...CTRL_ICON} />, active: rulerMode,
              onSelect: () => { if (rulerMode) setRulerPoints([]); else setExtending(false); setRulerMode(!rulerMode) } },
          ]
          if (flying) toolItems.push({ id: 'drop', label: 'Drop point', description: 'Save your current position as a waypoint in the "Dropped in Flight" folder', icon: <IconMapPinPlus {...CTRL_ICON} />, onSelect: dropWaypointHere })
          // Start / stop flying mode lives in the menu: Ask mode already offers a
          // Start prompt once takeoff is detected, and the flying panel has its own
          // STOP. Starting early (before the takeoff roll), the simulator and
          // external feeds still need a manual entry point.
          const flyItems: ToolItem[] = [flying
            ? { id: 'stop', label: 'Stop flying', description: 'End flying mode and close the flight log', icon: <IconPlaneArrival {...CTRL_ICON} />,
                onSelect: () => { stopFlying(); setShowModePicker(false) } }
            : { id: 'go', label: 'Go flying', description: 'Start flying mode with GPS or the keyboard simulator', icon: <IconPlaneDeparture {...CTRL_ICON} />,
                active: showModePicker, onSelect: () => setShowModePicker(m => !m) }]
          // Direct To: the in-flight replanning entry point (also reached from
          // a route point's or leg's menu on the map).
          if (flying) flyItems.push({ id: 'directto', label: 'Direct to',
            description: 'Fly direct from your present position to a nearby aerodrome. Legs already flown stay in the route; Revert undoes it.',
            icon: <IconArrowBigRight {...CTRL_ICON} />, active: showDirectTo, onSelect: () => setShowDirectTo(m => !m) })
          // Auto-zoom while following the aircraft (saved setting, shared with Settings).
          if (flying) flyItems.push({ id: 'autozoom', label: autoZoom && autoZoomPaused ? 'Resume' : 'Auto zoom',
            description: autoZoom && autoZoomPaused
              ? 'Your own zoom paused auto zoom until the next takeoff or landing. Click to resume it.'
              : autoZoom
                ? 'Cruises at your cruise map scale (Settings) and zooms in as far as it can while you and your departure or destination both stay on screen. Zooming yourself pauses it. Click to turn off.'
                : 'The map keeps your zoom level while following you. Click to zoom automatically, keeping your departure or destination in view.',
            icon: <IconZoomScan {...CTRL_ICON} />, active: autoZoom && !autoZoomPaused, keepOpen: true,
            onSelect: () => { if (autoZoom && autoZoomPaused) setAutoZoomPaused(false); else setAutoZoom(!autoZoom) } })
          const groups: ToolGroupDef[] = [
            { id: 'fly',   label: 'Flying', items: flyItems },
            { id: 'find',  label: 'Find & look up', items: findItems },
            { id: 'tools', label: 'Map tools', items: toolItems },
          ]
          // Brief is the most-used lookup, so it stays one tap away on the map.
          const solos: ToolItem[] = [
            { id: 'brief', label: 'Brief', description: 'Frequencies, weather and NOTAMs for the aerodromes near you or the map centre', icon: <IconNews {...CTRL_ICON} />, active: showVicinityBrief, onSelect: () => setShowVicinityBrief(m => !m) },
            { id: '3d', label: view3d ? '2D map' : '3D view', description: view3d ? 'Back to the flat map' : 'Terrain and airspace in 3D, the route at its altitudes; follows you in flight. Not for navigation.', icon: <IconBadge3d {...CTRL_ICON} />, active: view3d, onSelect: () => { setView3dFailed(false); setView3d(v => !v) } },
          ]
          return <MapToolbar groups={groups} solos={solos} />
        })(), toolbarHost)}
        <MapCompass
          map={mapReady ? mapRef.current : null}
          orientation={mapOrientation}
          canToggle={flyingMode !== 'off'}
          canCourse={routeWaypoints.length >= 2}
          onOrientationChange={handleOrientation}
        />
        {view3d && mapReady && (
          <Scene3dView
            map={mapRef.current}
            visibility={visibility}
            ceilingFt={ceilingFt}
            waypoints={routeWaypoints}
            legOverrides={legOverrides}
            defaultAltFt={selectedAircraftProfile?.cruiseAltFt || 3500}
            cruiseKts={selectedAircraftProfile?.cruiseIas || 100}
            flying={flyingMode !== 'off'}
            position={flyingMode !== 'off' ? gpsPosition : null}
            alerts={flyingMode !== 'off' ? airspaceAlerts : NO_ALERTS}
            satellite={satelliteShown}
            traffic={trafficEnabled ? trafficTargets : NO_TRAFFIC}
            log={log3d}
            onExit={exit3d}
            onFailed={failed3d}
          />
        )}
        {view3dFailed && <Scene3dFailed onClose={() => setView3dFailed(false)} />}
        <MapInfoBar map={mapReady ? mapRef.current : null} ceilingFt={ceilingFt} units={units} windLabel={windEnabled ? windOverlay.label : undefined} windSurface={windSurface} onToggleWindSurface={() => setWindSurface((v) => !v)} notamStatus={notamPillStatus} />

      {/* ── Data-update notification banner ──────────────────────────── */}
      {hasUpdate && (
        <div className={css.updateBanner} role="status">
          <span className={css.updateBannerText}>Aviation data updated — reload to apply</span>
          <button
            className={css.updateBannerReload}
            onClick={() => {
              markSeen()
              // The data files are fetched by versioned URL (?v=<content hash>) and not kept by the service worker, so a
              // plain reload fetches the new versions.
              window.location.reload()
            }}
          >
            Reload
          </button>
          <button className={css.updateBannerDismiss} onClick={markSeen} aria-label="Dismiss"><IconX size={14} aria-hidden="true" /></button>
        </div>
      )}

      {/* ── Outdated-AIRAC warning (non-blocking; shown in every mode) ── */}
      {!hasUpdate && outdatedAirac.length > 0 && dismissedAiracKey !== outdatedAiracKey && (
        <div className={`${css.updateBanner} ${css.staleBanner}`} role="status">
          <span className={css.updateBannerText}>
            ⚠ Airspace data outdated —{' '}
            {outdatedAirac.map(o => `${o.country.toUpperCase()} AIRAC ${o.cycle}`).join(', ')}
            {' '}(current {currentAirac}). Verify against official AIP.
          </span>
          <button
            className={css.updateBannerReload}
            onClick={refreshManifest}
            disabled={checking}
          >
            {checking ? 'Checking…' : 'Check for update'}
          </button>
          <button className={css.updateBannerDismiss} onClick={() => setDismissedAiracKey(outdatedAiracKey)} aria-label="Dismiss"><IconX size={14} aria-hidden="true" /></button>
        </div>
      )}

      {snapPicker && (
        <SnapPicker
          candidates={snapPicker.candidates}
          x={snapPicker.x}
          y={snapPicker.y}
          onPick={(wp) => {
            const { insertAt, replaceMode } = snapPicker
            if (insertAt !== undefined && replaceMode) {
              setRouteWaypoints((p) => { const n = [...p]; n[insertAt] = wp; return n })
              dragMoveRef.current = null
            } else if (insertAt !== undefined) {
              setRouteWaypoints((p) => [...p.slice(0, insertAt), wp, ...p.slice(insertAt)])
              setLegOverrides((p) => { const n = [...p]; n.splice(insertAt, 0, p[insertAt - 1] ?? {}); return n })
              dragInsertRef.current = null
            } else {
              setRouteWaypoints((p) => [...p, wp])
            }
            setSnapPicker(null)
          }}
          onClose={() => {
            setSnapPicker(null)
            dragInsertRef.current = null
            dragMoveRef.current   = null
          }}
        />
      )}

      {/* ── Go Flying mode picker ─────────────────────────────────────── */}
      {showModePicker && flyingMode === 'off' && (
        <div className={css.modePicker}>
          <button
            className={css.modePickerGps}
            onClick={() => {
              setShowModePicker(false)
              startGps(() => {
                // GPS failed — re-show picker so user can choose sim
                setShowModePicker(true)
              })
            }}
          >
            📡 GPS
          </button>
          <button
            className={css.modePickerSim}
            onClick={() => {
              setShowModePicker(false)
              {
                // The simulator moves at ground speed: start at the cruise TAS, not the IAS.
                const p = selectedAircraftProfileRef.current
                startSim(undefined, p?.cruiseIas ? iasToTas(p.cruiseIas, p.cruiseAltFt || 3500) : undefined)
              }
            }}
          >
            ▶ Keyboard Sim
          </button>
          <button
            className={css.modePickerCancel}
            onClick={() => setShowModePicker(false)}
          >
            Cancel
          </button>
        </div>
      )}

      {/* ── Consolidated notification stack (top-centre, severity-ordered) */}
      {flyingMode !== 'off' && (
        <NotificationCenter
          airspaceAlerts={airspaceAlerts}
          onDismissAirspace={dismissAlert}
          obstructionAlerts={alertBanners.obstacles ? obstructionAlerts : NO_ALERTS}
          onDismissObstruction={dismissObstruction}
          airfieldAlerts={alertBanners.aerodromes ? airfieldAlerts : NO_ALERTS}
          onDismissAirfield={dismissAirfield}
          airspaceNotifications={alertBanners.airspaceEvents ? airspaceNotifications : NO_ALERTS}
          notamAlerts={notamAlerts}
          onDismissNotam={dismissNotam}
          notamNotifications={alertBanners.airspaceEvents ? notamNotifications : NO_ALERTS}
          ceilingMsg={ceilingEscalatedMsg}
          reminderNote={reminderNote}
          onDismissReminder={() => setReminderNote(null)}
          planningNotice={planningNotice}
          onDismissPlanning={dismissPlanningNotice}
          gpsState={flyingMode === 'gps' ? (gpsLost ? 'lost' : gpsPosition?.noAlt ? 'noAlt' : null) : null}
          missingData={missingAlertData}
        />
      )}
      {/* On the ground only the planning notice is shown. */}
      {flyingMode === 'off' && planningNotice && (
        <NotificationCenter
          airspaceAlerts={[]} onDismissAirspace={noop}
          obstructionAlerts={[]} onDismissObstruction={noop}
          airfieldAlerts={[]} onDismissAirfield={noop}
          airspaceNotifications={[]}
          planningNotice={planningNotice}
          onDismissPlanning={dismissPlanningNotice}
        />
      )}

      {/* ── Airfield Brief panel ──────────────────────────────────────── */}
      {flyingMode !== 'off' && airfieldBrief && airfieldBrief.icao !== briefDismissed && (
        <AirfieldBriefPanel
          brief={airfieldBrief}
          onOpenFull={(props, lat, lng) => {
            const el = containerRef.current
            const cx = el ? el.clientWidth  / 2 : 300
            const cy = el ? el.clientHeight / 2 : 300
            setActivePopup({ kind: 'aerodrome', props, lat, lng, x: cx, y: cy })
          }}
          onClose={() => setBriefDismissed(airfieldBrief.icao || airfieldBrief.name)}
        />
      )}

      {/* ── Live Pilot Log panel ──────────────────────────────────────── */}
      {flyingMode !== 'off' && showPlog && routeWaypoints.length >= 2 && (
        <LivePlogPanel
          waypoints={routeWaypoints}
          activeWpIdx={activeWpIdx}
          plogData={plogData}
          onClose={() => setShowPlog(false)}
        />
      )}

      {/* ── In-flight route point menu (tap / long-press a route point) ── */}
      {wpMenu && flyingMode !== 'off' && (
        <WpActionMenu
          wpIdx={wpMenu.wpIdx}
          waypoints={routeWaypoints}
          activeWpIdx={activeWpIdx}
          x={wpMenu.x}
          y={wpMenu.y}
          canvasW={containerRef.current?.clientWidth  ?? window.innerWidth}
          canvasH={containerRef.current?.clientHeight ?? window.innerHeight}
          onDirectTo={(idx) => { const wp = routeWaypoints[idx]; if (wp) flyDirect(wp) }}
          onRemove={removeWaypointAt}
          onClose={() => setWpMenu(null)}
        />
      )}

      {/* ── Leg menu (long-press a leg; right-click in flight) ─────────── */}
      {legMenu && (
        <LegActionMenu
          lngLat={legMenu.lngLat}
          legIndex={legMenu.legIndex}
          waypointCount={routeWaypoints.length}
          activeWpIdx={flyingMode !== 'off' && activeLeg >= 0 ? activeWpIdx : -1}
          x={legMenu.x}
          y={legMenu.y}
          canvasW={containerRef.current?.clientWidth  ?? window.innerWidth}
          canvasH={containerRef.current?.clientHeight ?? window.innerHeight}
          onInsert={(ll, legIndex) => {
            setRouteWaypoints(prev => [
              ...prev.slice(0, legIndex + 1),
              { lng: ll.lng, lat: ll.lat },
              ...prev.slice(legIndex + 1),
            ])
            setLegOverrides(prev => {
              const next = [...prev]
              const inherited = next[legIndex] ?? {}
              next.splice(legIndex + 1, 0, inherited)
              return next
            })
          }}
          onAppend={(ll) => {
            setRouteWaypoints(prev => [...prev, { lng: ll.lng, lat: ll.lat }])
            setLegOverrides(prev => [...prev, {}])
          }}
          /* Fly to the pressed point, then rejoin the route after that leg. */
          onShortcut={(ll) => flyDirect({ lng: ll.lng, lat: ll.lat }, true)}
          onClose={() => setLegMenu(null)}
        />
      )}

      {/* ── Direct To panel ───────────────────────────────────────────── */}
      {showDirectTo && flyingMode !== 'off' && gpsPosition && (
        <DirectToPanel
          position={gpsPosition}
          homeIcao={homeAirfield?.icao ?? null}
          aircraftProfile={selectedAircraftProfile}
          onDirectTo={(wp) => flyDirect(wp)}
          onClose={() => setShowDirectTo(false)}
        />
      )}

      {/* ── Find a Destination panel ──────────────────────────────────── */}
      {showFindDest && (() => {
        // Use GPS position when airborne, otherwise map centre.
        const mc = mapRef.current?.getCenter()
        const centre = gpsPosition
          ? { lat: gpsPosition.lat, lng: gpsPosition.lng, altFt: gpsPosition.altFt }
          : mc
          ? { lat: mc.lat, lng: mc.lng }
          : { lat: 59.33, lng: 18.07 }  // fallback: Stockholm
        return (
          <FindDestPanel
            center={centre}
            homeIcao={homeAirfield?.icao ?? null}
            aircraftProfile={selectedAircraftProfile}
            onFlyTo={(lat, lng) => {
              mapRef.current?.flyTo({ center: [lng, lat], zoom: 13, speed: 1.4 })
            }}
            routePoints={routeWaypoints}
            onAddToRoute={(wp) => {
              setRouteWaypoints(p => [...p, wp])
              if (flyingMode === 'off') setExtending(true)
            }}
            onClose={() => setShowFindDest(false)}
          />
        )
      })()}

      {/* \u2500\u2500 Airfield Brief panel \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */}
      {showVicinityBrief && (
        <VicinityBriefPanel
          nearbyFreqs={nearbyFreqs}
          position={gpsPosition}
          aerodromes={vicinityAerodromes}
          isHome={(icao) => homeAirfield?.icao === icao}
          authed={!!auth.user}
          onSetHome={(icao, name, lng, lat) =>
            setHomeAirfield(homeAirfield?.icao === icao ? null : { icao, name, lng, lat })
          }
          onRunwayWind={handleRunwayWind}
          regionalNotams={regionalNotamsAll}
          regionalNotamsUnavailable={regionalNotamsState.unavailable}
          regionalNotamsFetchedAt={regionalNotamsState.fetchedAt}
          onRetryRegionalNotams={regionalNotamsState.retry}
          routeWaypoints={routeWaypoints}
          onShowNotamOnMap={handleShowNotamOnMap}
          onClose={() => setShowVicinityBrief(false)}
        />
      )}
      </div>

      {/* Bottom pane: instruments / sim buttons / ruler strip + Virtual Radar.
          The splitter on its top edge sets the chart height. */}
      <div className={css.bottomPane}>
        {(showRulerProfile || (selectedLogId && selectedLogProfile) || routeWaypoints.length >= 2 || flyingMode !== 'off') && <VrResizeGrip />}
        {/* ── In-flight instruments (GoFlyingPanel) — own grid row ──────── */}
        {flyingMode !== 'off' && gpsPosition && (
          <div className={css.gfpRow}>
            <GoFlyingPanel
            mode={flyingMode}
            position={gpsPosition}
            wind={liveWind}
            nextWp={routeWaypoints[activeWpIdx] ?? null}
            remainingWaypoints={routeWaypoints.slice(activeWpIdx)}
            positionReport={nearestFeature}
            onOpenDirectTo={() => setShowDirectTo(true)}
            onDropWaypoint={dropWaypointHere}
            onTrackToggle={() => {
              if (trackedPoint) {
                setTrackedPoint(null)
              } else if (nearestFeature) {
                // Convert NearestFeature to TrackedPoint using current position
                const pos = gpsPositionRef.current
                if (!pos) return
                // Find the geographic coords of the nearest feature from the rendered nearest
                // We store the ICAO/name which is sufficient — pass it as lat/lng approximation
                // by going back via the nearest feature data. For simplicity we compute
                // the projected point from bearing + distance.
                const brg = nearestFeature.bearingTrue * Math.PI / 180
                const d   = nearestFeature.distNm / 3440.065
                const lat1 = pos.lat * Math.PI / 180
                const lng1 = pos.lng * Math.PI / 180
                const lat2 = Math.asin(Math.sin(lat1)*Math.cos(d) + Math.cos(lat1)*Math.sin(d)*Math.cos(brg))
                const lng2 = lng1 + Math.atan2(Math.sin(brg)*Math.sin(d)*Math.cos(lat1), Math.cos(d)-Math.sin(lat1)*Math.sin(lat2))
                setTrackedPoint({
                  lat:  lat2 * 180 / Math.PI,
                  lng:  ((lng2 * 180 / Math.PI) + 540) % 360 - 180,
                  name: nearestFeature.name,
                  kind: nearestFeature.kind,
                })
              }
            }}
            isTracking={trackedPoint !== null}
            onOpenPlog={() => setShowPlog(v => !v)}
            plogOpen={showPlog}
            hideToolbarButtons
            followAircraft={followAircraft}
            onFollow={() => {
              setFollowAircraft(true)
              const pos = gpsPositionRef.current
              const map = mapRef.current
              if (pos && map) {
                map.flyTo({ center: [pos.lng, pos.lat], speed: 2 })
              }
            }}
            onStop={stopFlying}
          />
          </div>
        )}

        {/* VirtualRadar: ruler profile → past-log review → planned route → look-ahead (unplanned flight) */}
        {showRulerProfile ? (
          <div className={css.vrRow}>
            <RulerSummaryStrip
              from={rulerPoints[0]}
              to={rulerPoints[1]}
              units={units}
              aircraftProfile={selectedAircraftProfile}
              onClear={() => { setRulerPoints([]); setRulerMode(false) }}
            />
            <VirtualRadar
              corridorBand={false}
              waypoints={rulerPoints}
              legOverrides={[]}
              units={units}
              airspaceCeilingFt={ceilingFt}
              aircraftProfile={selectedAircraftProfile}
              onHoverDistNm={setProfileCursorNm}
              weatherStations={rulerWeatherStations}
            />
          </div>
        ) : selectedLogId && selectedLogProfile ? (
          // Past-log review: the profile along the flown track (terrain, MSA, airspace,
          // obstacles) with the recorded altitude, even when a planned route exists.
          // The route stays visible on the map but the bottom panel belongs to the flight log.
          <div className={css.vrRow}>
            <VirtualRadar
              corridorBand={false}
              waypoints={selectedLogProfile.path}
              legOverrides={NO_LEG_OVERRIDES}
              flown={selectedLogProfile.points}
              units={units}
              airspaceCeilingFt={ceilingFt}
              aircraftProfile={selectedAircraftProfile}
              onHoverDistNm={setLogCursor}
              onClose={closeSelectedLog}
              jumpToTs={logJumpTs}
              plannedRoute={selectedLogRoute}
            />
          </div>
        ) : routeWaypoints.length >= 2 && !showAheadProfile ? (
          <div className={css.vrRow}>
            <VirtualRadar
              waypoints={routeWaypoints}
              legOverrides={legOverrides}
              units={units}
              airspaceCeilingFt={ceilingFt}
              aircraftProfile={selectedAircraftProfile}
              currentDistNm={aircraftDistNm}
              currentAltFt={flyingMode !== 'off' && !chartPos?.noAlt ? chartPos?.altFt : undefined}
              currentSpeedKts={flyingMode !== 'off' ? chartPos?.speedKts : undefined}
              currentVSpeedFpm={flyingMode !== 'off' ? chartVSpeedFpm ?? undefined : undefined}
              crossTrackNm={crossTrackNm}
              weatherStations={routeWeatherStations}
              traffic={radarTraffic}
              trajectoryMode={trajectoryMode}
              onHoverDistNm={setProfileCursorNm}
              crosshairDistNm={profileCursorNm}
              // Leg levels: every leg on the ground; in flight only the
              // unlocked leg (clicked on the map or on this chart) for LEG_UNLOCK_MS.
              onLegLevelChange={handleLegLevelChange}
              levelEditLeg={flyingMode === 'off' ? undefined : unlockedLeg}
              onLegTap={flyingMode === 'off' ? undefined : (leg) => setUnlockedLeg(leg)}
              headerAction={flyingMode !== 'off' ? (
                <button className={css.vrViewToggle} onClick={() => setShowWholeRoute(false)}
                  title="Show the path ahead of the aircraft">Ahead</button>
              ) : undefined}
            />
          </div>
        ) : showAheadProfile ? (
          // In flight: the path ahead of the aircraft (route ahead while on the
          // route, else straight along the track). A one-line note until the
          // first position gives it a start and a track.
          aheadPath && aheadWaypoints.length >= 2 ? (
            <div className={css.vrRow}>
              <VirtualRadar
                title={aheadPath.onRoute
                  ? `ROUTE AHEAD · TRK ${Math.round(aheadPath.trackDeg)}°`
                  : `${routeWaypoints.length >= 2 ? 'OFF ROUTE · ' : ''}LOOK-AHEAD · TRK ${Math.round(aheadPath.trackDeg)}°`}
                followAircraft={!aheadPath.onRoute}
                corridorBand={aheadPath.onRoute}
                airborneEnds={aheadAirborneEnds}
                waypoints={aheadWaypoints}
                legOverrides={aheadLegOverrides}
                units={units}
                airspaceCeilingFt={ceilingFt}
                aircraftProfile={selectedAircraftProfile}
                currentDistNm={aheadDistNm}
                currentAltFt={chartPos?.noAlt ? undefined : chartPos?.altFt}
                currentSpeedKts={chartPos?.speedKts}
                currentVSpeedFpm={chartVSpeedFpm ?? undefined}
                weatherStations={routeWeatherStations}
                traffic={radarTraffic}
                trajectoryMode={trajectoryMode}
                onHoverDistNm={setProfileCursorNm}
                crosshairDistNm={profileCursorNm}
                headerAction={routeWaypoints.length >= 2 ? (
                  <button className={css.vrViewToggle} onClick={() => setShowWholeRoute(true)}
                    title="Show the whole planned route">Whole route</button>
                ) : undefined}
              />
            </div>
          ) : (
            <div className={css.vrRow}>
              <div className={css.vrWaiting}>LOOK-AHEAD · waiting for a position…</div>
            </div>
          )
        ) : null}

      </div>

      {profileOpen && <ProfilePanel auth={auth} onClose={() => setProfileOpen(false)} />}
    </div>
  )
}

