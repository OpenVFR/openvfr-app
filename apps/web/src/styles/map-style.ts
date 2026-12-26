import { badgeLayers, GROUP_BADGE_FILTER, hazardFilter, hazardPaint, LANDMARK_NAME_FILTER, LANDMARK_SYMBOL_FILTER, OBSTACLE_AREA_FILTER, OBSTACLE_AREA_PAINT, OBSTACLE_LABEL_MINZOOM, OBSTACLE_LABEL_SORT_KEY, OBSTACLE_SYMBOL_FILTER, obstacleMapLabel } from '@open-vfr/shared/pointSymbolStyle'
import type { StyleSpecification, FilterSpecification, ExpressionSpecification, CircleLayerSpecification } from 'maplibre-gl'
import { layers, LIGHT } from '@protomaps/basemaps'
import { COPERNICUS_GLO30_NOTICE } from '@open-vfr/shared/attributionSources'
import { AIRSPACE_COLORS as AC, CONTROLLED_LAYER_CLASSES, ZONE_TYPES, controlledStyle } from '@open-vfr/shared/airspaceColors'
import {
  AIRSPACE_LABEL_TEXT_FIELD as SHARED_AIRSPACE_LABEL_TEXT_FIELD, AIRSPACE_RESTRICTED_LABEL_TEXT_FIELD as SHARED_RESTRICTED_LABEL_TEXT_FIELD,
  DANGER_FILTER as SHARED_DANGER_FILTER, RESTRICTED_FILTER as SHARED_RESTRICTED_FILTER, RESTRICTED_ONLY_FILTER as SHARED_RESTRICTED_ONLY_FILTER,
  TEMPORARY_RESERVED_FILTER, controlledFilter as sharedControlledFilter, type ControlledKind,
} from '@open-vfr/shared/airspaceMapExpressions'
import { AERODROME_COLORS, NAVAID_COLORS, WAYPOINT_COLORS, OBSTACLE_COLORS, LANDMARK_COLORS, LANDMARK_DEFAULT_COLOR, RUNWAY_COLORS, kindColorExpression } from '@open-vfr/shared/featureColors'
import { AERODROME_LETTER_LAYER, PARA_ZONE_SYMBOL_LAYER, AERODROME_ACTIVITY_LAYERS, AERODROME_ACTIVITY_SOURCE, OSM_HELIPAD_LAYER, OSM_MODEL_FIELD_LAYER, WINDSOCK_LAYER, aerodromeIconImage, aerodromeIconRotate, aerodromeIconSize } from '@open-vfr/shared/aerodromeSymbol'
import {
  RUNWAY_LABEL_DEFAULT_SIZE,
  RUNWAY_LABEL_DEFAULT_OPACITY,
  RUNWAY_LABEL_DEFAULT_COLOR,
  RUNWAY_LABEL_DEFAULT_HALO,
} from '@open-vfr/shared/runwayWind'
import { TILES_BASE_URL } from '../utils/env'
import { CIRCUIT_LAYER_IDS, HOLDING_ORBIT_LAYER, REPORTING_POINT_LAYER_IDS, LABEL_ANCHORS } from '@open-vfr/shared/aerodromeDetailsStyle'
import { archiveMaxzoom, versionedTileUrl } from '@open-vfr/shared/tileManifest'
import { DEFAULT_REGION_CODE } from '@open-vfr/shared/regions'
import { CONTOUR_LABEL_FILTER, CONTOUR_LABEL_TEXT, CONTOUR_LINE_OPACITY, CONTOUR_LINE_WIDTH } from '@open-vfr/shared/contourStyle'
import { SUMMIT_LAYER_IDS } from '@open-vfr/shared/summitLayers'
import { countryDatasetFile, countryArchiveFile, countryTerrainFile, type CountryDataset } from '@open-vfr/shared/countryData'
import { BASEMAP_TOGGLE_LAYERS, basemapStack, basemapSourceId, hillshadeWaterCover, interleaveStacks, landuseSourceId } from './basemapStack'

// Airspace on-map label text — class/type short code + altitude range, placed
// along the boundary line (symbol-placement: 'line') so it repeats around the
// perimeter and stays visible even when the polygon's centre is off-screen.
// Built from our own class/type/lower/upper GeoJSON properties via a style
// expression (shared with native), rather than a precomputed label property.
const AIRSPACE_LABEL_TEXT_FIELD = SHARED_AIRSPACE_LABEL_TEXT_FIELD as unknown as ExpressionSpecification

// RMZ / ATZ / TMZ zones are named by their type (the data files them under class G).
const AIRSPACE_ZONE_LABEL_TEXT_FIELD = [
  'concat',
  ['get', 'type'],
  ' ',
  ['get', 'lower'],
  '-',
  ['get', 'upper'],
] as unknown as ExpressionSpecification

// Restricted areas (R), TRAs and TSAs already have a unique, self-describing
// designator in their 'name' property (e.g. 'ESR1 ESRANGE', 'ESTRA80') —
// showing that is far more useful than the generic 'R'/'TRA' class code.
// A TSA adds its type (shared with native).
const AIRSPACE_RESTRICTED_LABEL_TEXT_FIELD = SHARED_RESTRICTED_LABEL_TEXT_FIELD as unknown as ExpressionSpecification

// Static per-country landuse PMTiles source spec (object storage, tiled by
// tippecanoe -- see docs/self-hosting.md). Replaces the old Martin-backed
// getLanduseUrl(). Exported so
// MapView.tsx can rebuild this source on region change (full removeSource/
// addSource swap -- PMTiles url-based vector sources have no setTiles()).
// Per-country Protomaps detail basemap (z7-12), <cc>-basemap.pmtiles.
// Swapped with the active country like landuse/hillshade/contours.
export function getBasemapSource(country: string) {
  return {
    type: 'vector' as const,
    url: `pmtiles://${versionedTileUrl(TILES_BASE_URL, countryArchiveFile(country, 'basemap'))}`,
    // Tiles extracted at minzoom=7/maxzoom=12 (country-bbox detail only
    // -- see docs/self-hosting.md). z0-6 is deliberately NOT in this
    // archive; that range is covered by 'protomaps-overview' so every
    // per-country detail file doesn't re-embed an identical copy of the
    // whole-continent low-zoom data. MapLibre overzooms vector data
    // automatically so roads/labels stay visible past z12.
    maxzoom: 12,
    attribution:
      '\u00a9 <a href="https://openstreetmap.org">OpenStreetMap</a> contributors (ODbL)',
  }
}

/**
 * GeoJSON sources whose data is one per-country file: source id -> dataset.
 * MapView points them at the active country's file (setData) when the
 * country changes.
 */
export const COUNTRY_GEOJSON_SOURCES: Readonly<Record<string, CountryDataset>> = {
  'ofm':                   'airspace',
  'ofm-aerodromes':        'aerodromes',
  'ofm-navaids':           'navaids',
  'ofm-waypoints':         'waypoints',
  'ofm-runways':           'runways',
  'ofm-runway-thresholds': 'runwayThresholds',
  'openaip-obstacles':     'obstacles',
  'osm-landmarks':         'landmarks',
  'osm-aeroways':          'aeroways',
}

/** URL of one country's GeoJSON dataset (manifest-versioned). */
export function countryGeojsonUrl(country: string, kind: CountryDataset): string {
  return versionedTileUrl(TILES_BASE_URL, countryDatasetFile(country, kind))
}

export function getLanduseSource(country: string) {
  return {
    type: 'vector' as const,
    url: `pmtiles://${versionedTileUrl(TILES_BASE_URL, countryArchiveFile(country, 'landuse'))}`,
    // Tiled at -Z0 -z12 (scripts/prepare-tiles.sh). MapLibre overzooms
    // vector data automatically so the layer renders at any zoom level.
    maxzoom: 12,
    attribution:
      '© <a href="https://openstreetmap.org">OpenStreetMap</a> contributors (ODbL)',
  }
}

// Static per-country hillshade PMTiles source spec (raster-dem, R2).
// Generated by scripts/hillshade_to_pmtiles.sh from Copernicus GLO-30 DEM
// (open, no API key) via `gdaldem hillshade` + `gdal2tiles.py` + `pmtiles convert`.
// Terrarium PNG encoding — same as the AWS Terrain Tiles public bucket, so
// this source can be pointed at that bucket directly for prototyping by
// swapping the url below (not done by default: keeps the static-file,
// no-external-runtime-dependency architecture consistent with every other layer).
// Mirrors getLanduseSource()'s region-swap wiring 1:1 — see MapView.tsx.
// Static per-country contour-line PMTiles source spec (vector, R2).
// Generated by scripts/contours_to_pmtiles.sh from the same Copernicus
// GLO-30 DEM mosaic as getHillshadeSource() (scripts/dem_mosaic.sh caches
// the download so it's shared, not fetched twice). Vector features carry
// an `elev_m` numeric property. Mirrors getLanduseSource()'s region-swap
// wiring 1:1 — see MapView.tsx.
export function getContoursSource(country: string) {
  return {
    type: 'vector' as const,
    url: `pmtiles://${versionedTileUrl(TILES_BASE_URL, `${country}-contours.pmtiles`)}`,
    // Tiled at -Z6 -z12 (scripts/contours_to_pmtiles.sh) — contours only
    // matter at closer-in VFR planning zooms, unlike landuse/basemap. Must
    // match the script's real -z value exactly (was wrongly declared 14
    // here while the script actually caps at 12 -- same class of bug as
    // getHillshadeSource()'s maxzoom mismatch above, see its comment for
    // the full explanation). Vector sources degrade less catastrophically
    // than raster-dem for a too-high declared maxzoom (a fetch to a
    // non-existent tile just 404s/empty-tiles rather than hanging forever),
    // which is exactly why this bug presented as "intermittent, sometimes
    // works after panning" instead of hillshade's total, deterministic
    // failure -- panning happens to change which zoom/tile is requested,
    // occasionally landing within the real 6-12 range.
    // The depth comes from the manifest; 12 is what archives had before it was listed.
    minzoom: 6,
    maxzoom: archiveMaxzoom(countryArchiveFile(country, 'contours'), 12),
    attribution:
      `Copernicus DEM GLO-30, ${COPERNICUS_GLO30_NOTICE}`,
  }
}

export function getHillshadeSource(country: string) {
  return {
    type: 'raster-dem' as const,
    url: `pmtiles://${versionedTileUrl(TILES_BASE_URL, countryTerrainFile(country))}`,
    encoding: 'terrarium' as const,
    // Must match the archive's REAL base zoom, not a desired one. GDAL's
    // MBTiles driver (scripts/hillshade_to_pmtiles.sh) auto-picks the base
    // (finest) zoom from dem_mosaic.sh's downsampled ~90m/px input raster --
    // that resolution lands at z10, confirmed via the archive's own PMTiles
    // header (`maxZoom: 10`). gdaladdo's overview pyramid only ever produces
    // COARSER zooms below the base, never finer ones -- there is no z11/z12
    // data in this file. A mismatched (too-high) declared maxzoom here isn't
    // just cosmetic: MapLibre trusts it and requests tiles up to that zoom
    // believing they exist; when pmtiles.js's raster-dem tile resolution hits
    // a zoom beyond the archive's real ceiling, it doesn't error or overzoom
    // -- the tile hangs in 'loading' state forever (confirmed via MapLibre's
    // internal tileManagers['osm-hillshade']._inViewTiles state, all stuck
    // 'loading' indefinitely, zero underlying network requests). Declaring
    // the TRUE maxzoom instead lets MapLibre's normal overzoom path kick in
    // above z10 (reuse + upscale the z10 tile), which works fine -- the bug
    // is only ever hit by requesting UP TO a maxzoom that isn't backed by
    // real tile data, not by exceeding a correctly-declared one.
    maxzoom: 10,
    // Copernicus DEM license (free, open, commercial use permitted) requires
    // its notice for adapted data (COPERNICUS_GLO30_NOTICE); the DOI (https://doi.org/10.5270/ESA-c5d3d65) is for citing in publications. See
    // docs/architecture.md licensing table.
    attribution:
      `Copernicus DEM GLO-30, ${COPERNICUS_GLO30_NOTICE}`,
  }
}

// ── Satellite basemap ─────────────────────────────────────────────────────
// ESRI World Imagery — free XYZ tiles, no API key required.
// Note: ESRI's tile path order is {z}/{y}/{x} (row/col), not {z}/{x}/{y}.
export const SATELLITE_TILES = [
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
]

/** Runtime overlays (official chart, curated aerodrome details) are drawn under the first of these that exists: aviation data stays on top. */
export const OVERLAY_BELOW_LAYERS: readonly string[] = ['airspace-fill-g', 'navaids-vor-icon', 'aerodromes-atc-ring']


// The data's class 'D' mixes ICAO Class D with danger areas (type 'D'); danger
// areas are drawn with the red restricted layers instead.
const DANGER = SHARED_DANGER_FILTER
const RED_STYLE = ['any', ['==', ['get', 'class'], 'R'], DANGER] as unknown as ExpressionSpecification
// Glider areas (glider sites and the federation's soaring sectors) and model-flying areas: two layers, two switches.
const GLIDER_FILTER = ['==', ['get', 'class'], 'GLDR'] as unknown as FilterSpecification
const MODEL_FILTER = ['==', ['get', 'class'], 'MODEL'] as unknown as FilterSpecification
// Parachute drop zones (PARA): a hazard, so their own switch, ON by default.
const PARA_FILTER = ['==', ['get', 'class'], 'PARA'] as unknown as FilterSpecification
// Nature reserves (NRA, Germany: keep 2000 ft AGL) and military low-flying areas (LFA): advisory areas, a switch each.
const NRA_FILTER = ['==', ['get', 'class'], 'NRA'] as unknown as FilterSpecification
const LFA_FILTER = ['==', ['get', 'class'], 'LFA'] as unknown as FilterSpecification
// R, TRA and TSA (temporary segregated areas: drawn exactly like a TRA)
const RESTRICTED_ONLY_FILTER = SHARED_RESTRICTED_ONLY_FILTER as unknown as FilterSpecification
const DANGER_FILTER = DANGER as unknown as FilterSpecification
const RESTRICTED_FILTER = SHARED_RESTRICTED_FILTER as unknown as FilterSpecification
// TRA / TSA colour condition (a plain `in`, one condition)
const TRA_OR_TSA = TEMPORARY_RESERVED_FILTER as unknown as ExpressionSpecification

// Controlled airspace (ICAO classes A-F, and controlled airspace whose class
// the source does not give: class = its type, CTR/TMA/CTA): one layer set per
// KIND, whatever the class. 'ctr' = CTR, 'tma' = every other polygon (TMA,
// CTA, ...). Colours are picked per class from the shared palette
// (controlledStyle; unknown class = neutral grey). Class G is the default
// airspace everywhere and is never drawn; RMZ/ATZ/TMZ have their own zone
// layers, danger areas the restricted layers. Ids:
// airspace-{fill,inset,border,label}-<kind>.
const controlledFilter = (k: CKind): FilterSpecification => sharedControlledFilter(k) as unknown as FilterSpecification
type CKind = ControlledKind
const ZONE_FILTER = ['in', ['get', 'type'], ['literal', [...ZONE_TYPES]]] as unknown as FilterSpecification

/** data-driven colour: one value per class, resolved for this kind */
function byClass(k: CKind, field: 'border' | 'fill' | 'mapFill' | 'band' | 'width'): ExpressionSpecification {
  const type = k === 'ctr' ? 'CTR' : 'TMA'
  const out: unknown[] = ['match', ['get', 'class']]
  for (const c of CONTROLLED_LAYER_CLASSES) out.push(c, controlledStyle(c, type)[field])
  out.push(field === 'band' ? 0 : field === 'width' ? 1 : AC.transparent)
  return out as unknown as ExpressionSpecification
}

function controlledLayers(k: CKind): StyleSpecification['layers'] {
  const f = controlledFilter(k)
  const tma = k === 'tma'
  return [
    {
      id: `airspace-fill-${k}`, type: 'fill', source: 'ofm', filter: f,
      // CTR fill fades out when zoomed in (you are navigating inside it); the outline stays.
      paint: { 'fill-color': byClass(k, 'mapFill'), 'fill-outline-color': AC.transparent, ...(tma ? {} : { 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 10, 1, 12, 0.15] as unknown as ExpressionSpecification }) },
    },
    // Inset shading band — wide, translucent, offset INTO the polygon via a
    // positive line-offset (winding-order-independent for Polygon geometry, per
    // the style spec), showing which side of the boundary the airspace is on.
    {
      id: `airspace-inset-${k}`, type: 'line', source: 'ofm', filter: f,
      paint: { 'line-color': byClass(k, 'border'), 'line-width': tma ? 10 : 6, 'line-offset': tma ? 5 : 3, 'line-opacity': ['*', tma ? 0.28 : 0.22, byClass(k, 'band')] as unknown as ExpressionSpecification },
    },
    {
      id: `airspace-border-${k}`, type: 'line', source: 'ofm', filter: f,
      paint: { 'line-color': byClass(k, 'border'), 'line-width': ['*', tma ? 1.4 : 2.0, byClass(k, 'width')] as unknown as ExpressionSpecification },
    },
    {
      id: `airspace-label-${k}`, type: 'symbol', source: 'ofm', filter: f,
      layout: {
        'symbol-placement': 'line',
        'text-offset': [0, 1],
        'text-field': AIRSPACE_LABEL_TEXT_FIELD,
        'text-size': 10,
        'text-justify': 'center',
        'symbol-spacing': 200,
        'text-font': ['Noto Sans Regular'],
      },
      paint: { 'text-color': byClass(k, 'border'), 'text-halo-color': '#ffffff', 'text-halo-width': 1.2 },
    },
  ] as StyleSpecification['layers']
}

/** The four layers (fill, inset band, border, label) of one activity class: `id` is the group (glider | model), `filter` its class
 *  (GLIDER_FILTER / MODEL_FILTER, the same one AIRSPACE_BASE_FILTERS adds the altitude ceiling to). */
function activityLayers(id: string, filter: FilterSpecification, fill: string, border: string): StyleSpecification['layers'] {
  return [
    { id: `airspace-fill-${id}`, type: 'fill', source: 'ofm', filter, layout: { visibility: 'none' },
      paint: { 'fill-color': fill, 'fill-outline-color': AC.transparent } },
    { id: `airspace-inset-${id}`, type: 'line', source: 'ofm', filter, layout: { visibility: 'none' },
      paint: { 'line-color': border, 'line-width': 5, 'line-offset': 2.5, 'line-opacity': 0.16 } },
    { id: `airspace-border-${id}`, type: 'line', source: 'ofm', filter, layout: { visibility: 'none' },
      paint: { 'line-color': border, 'line-width': 1.0, 'line-dasharray': [3, 2] } },
    { id: `airspace-label-${id}`, type: 'symbol', source: 'ofm', filter,
      layout: {
        visibility: 'none', 'symbol-placement': 'line', 'text-offset': [0, 1], 'text-field': AIRSPACE_LABEL_TEXT_FIELD, 'text-size': 9,
        'text-justify': 'center', 'symbol-spacing': 200, 'text-font': ['Noto Sans Regular'],
      },
      paint: { 'text-color': border, 'text-halo-color': '#ffffff', 'text-halo-width': 1.2 } },
  ] as StyleSpecification['layers']
}

// Airspace border layers with default (vector) and boosted (satellite) line-widths.
// In satellite mode widths are increased so class boundaries remain legible over imagery.
export const AIRSPACE_BORDER_WIDTHS: { id: string; vector: number | ExpressionSpecification; sat: number }[] = [
  { id: 'airspace-border-ctr',        vector: 2.0,  sat: 2.5 },
  { id: 'airspace-border-tma',        vector: 1.4,  sat: 2.5 },
  { id: 'airspace-border-g',          vector: 1.0,  sat: 1.5 },
  { id: 'airspace-border-restricted', vector: ['case', RED_STYLE, 1.8, 1.2], sat: 2.5 },
  { id: 'airspace-border-danger',     vector: 1.8,  sat: 2.5 },
  { id: 'airspace-border-glider',     vector: 1.0,  sat: 1.5 },
  { id: 'airspace-border-model',      vector: 1.0,  sat: 1.5 },
  { id: 'airspace-border-para',       vector: 1.6,  sat: 2.5 },
  { id: 'airspace-border-nra',        vector: 1.0,  sat: 1.5 },
  { id: 'airspace-border-lfa',        vector: 1.0,  sat: 1.5 },
]

// Aviation label layers whose text-halo is boosted for readability over satellite imagery.
// Waypoints named "HOLDING …": VFR holding points, published as reporting points (OFMX type RP).
const IS_HOLDING: ExpressionSpecification =
  ['==', ['slice', ['upcase', ['coalesce', ['get', 'name'], '']], 0, 8], 'HOLDING ']


/** The count badge 9 px right of and above the symbol's centre: the shoulder of the 28 px pictures at the sizes they have while grouped. */
const BADGE = badgeLayers(9)

export const AVIATION_LABEL_LAYERS = [
  'aerodromes-label',
  'navaids-vor-label',
  'navaids-ndb-label',
  'waypoints-mrp-label',
  'waypoints-rp-label',
  'waypoints-hold-label',
  'obstacles-label',
  'landmarks-label',
  'user-waypoints-label',
  'airspace-label-ctr',
  'airspace-label-tma',
  'airspace-label-g',
  'airspace-label-restricted',
  'airspace-label-glider',
  'airspace-label-model',
  'airspace-label-para',
  'airspace-label-nra',
  'airspace-label-lfa',
] as const

// Runway wind-highlight defaults/builder now live in
// @open-vfr/shared/runwayWind (buildRunwayWindHighlight, RUNWAY_LABEL_DEFAULT_*,
// RUNWAY_FAVORED_*) so native's AviationMap.tsx can share the exact same
// favored-end styling instead of maintaining a second copy.

// ── Layer group definitions ─────────────────────────────────────────────────
// Each entry maps one toggle in the UI to one or more MapLibre layer IDs.
// Visibility is controlled via map.setLayoutProperty(id, 'visibility', ...).
// `section` is the heading shown above the first group with that value.
export interface LayerGroup {
  id: string
  label: string
  hint?: string     // tooltip: what the layer is (falls back to the label)
  cssClass: string  // CSS module class name (e.g. 'groupControlled')
  layerIds: string[]
  defaultOn: boolean
  section: string   // Section heading — groups with same value share one header
}

// ── Altitude filter ─────────────────────────────────────────────────────────
// Base filters per layer — mirrors the filter set on each layer in getMapStyle().
// Stored here so MapView can rebuild combined filters without relying on
// map.getFilter() timing (which varies with styledata/load event ordering).
export const AIRSPACE_BASE_FILTERS: Readonly<Record<string, FilterSpecification>> = {
  'airspace-fill-ctr':          controlledFilter('ctr'),
  'airspace-inset-ctr':         controlledFilter('ctr'),
  'airspace-border-ctr':        controlledFilter('ctr'),
  'airspace-label-ctr':         controlledFilter('ctr'),
  'airspace-fill-tma':          controlledFilter('tma'),
  'airspace-inset-tma':         controlledFilter('tma'),
  'airspace-border-tma':        controlledFilter('tma'),
  'airspace-label-tma':         controlledFilter('tma'),
  'airspace-fill-g':            ZONE_FILTER,
  'airspace-border-g':          ZONE_FILTER,
  'airspace-label-g':           ZONE_FILTER,
  'airspace-fill-restricted':   RESTRICTED_FILTER,
  'airspace-inset-restricted':  RESTRICTED_FILTER,
  'airspace-border-restricted': RESTRICTED_ONLY_FILTER,
  'airspace-border-danger':     DANGER_FILTER,
  'airspace-label-restricted':  RESTRICTED_FILTER,
  'airspace-fill-glider': GLIDER_FILTER,
  'airspace-inset-glider': GLIDER_FILTER,
  'airspace-border-glider': GLIDER_FILTER,
  'airspace-label-glider': GLIDER_FILTER,
  'airspace-fill-para': PARA_FILTER,
  'airspace-symbol-para': PARA_FILTER,
  'airspace-inset-para': PARA_FILTER,
  'airspace-border-para': PARA_FILTER,
  'airspace-label-para': PARA_FILTER,
  'airspace-fill-model': MODEL_FILTER,
  'airspace-inset-model': MODEL_FILTER,
  'airspace-border-model': MODEL_FILTER,
  'airspace-label-model': MODEL_FILTER,
  'airspace-fill-nra': NRA_FILTER,
  'airspace-inset-nra': NRA_FILTER,
  'airspace-border-nra': NRA_FILTER,
  'airspace-label-nra': NRA_FILTER,
  'airspace-fill-lfa': LFA_FILTER,
  'airspace-inset-lfa': LFA_FILTER,
  'airspace-border-lfa': LFA_FILTER,
  'airspace-label-lfa': LFA_FILTER,
}

// Default ceiling in feet. FL095 (9500 ft) sits below most CTA lower limits,
// giving a sensible out-of-the-box view for VFR en-route flight.
export const DEFAULT_CEILING_FT = 9500

// Single source of truth for the initial region shown before any user
// region-selection UI exists (Phase 2). Used both as MapView's initial
// `region` state default AND as the hardcoded country passed to
// getLanduseSource()/getHillshadeSource() inside the static getMapStyle()
// sources object below — keeping these in one place avoids the two spots
// silently drifting out of sync.
export const DEFAULT_REGION = DEFAULT_REGION_CODE

// Build a MapLibre filter: show only features whose lower limit ≤ ceilingFt.
export function buildAltitudeFilter(
  baseFilter: FilterSpecification,
  ceilingFt: number,
): FilterSpecification {
  return ['all', baseFilter, ['<=', ['get', 'lower_ft'], ceilingFt]] as FilterSpecification
}

export const LAYER_GROUPS: LayerGroup[] = [
  {
    id: 'classCtr',
    // Control zones (type CTR), every ICAO class.
    label: 'CTR',
    cssClass: 'groupClassCtr',
    layerIds: ['airspace-fill-ctr', 'airspace-inset-ctr', 'airspace-border-ctr', 'airspace-label-ctr'],
    defaultOn: true,
    section: 'Airspace',
  },
  {
    id: 'classCtma',
    // Terminal / control areas — every other controlled polygon (TMA, CTA, ...), every ICAO class.
    label: 'TMA / CTA',
    cssClass: 'groupClassTma',
    layerIds: ['airspace-fill-tma', 'airspace-inset-tma', 'airspace-border-tma', 'airspace-label-tma'],
    defaultOn: true,
    section: 'Airspace',
  },
  {
    id: 'classG',
    // RMZ (Radio Mandatory Zone), ATZ (Aerodrome Traffic Zone) and TMZ inside
    // uncontrolled airspace. Class G itself (the default airspace) is never drawn.
    label: 'RMZ / ATZ / TMZ',
    cssClass: 'groupClassG',
    layerIds: ['airspace-fill-g', 'airspace-border-g', 'airspace-label-g'],
    defaultOn: true,
    section: 'Airspace',
  },
  {
    id: 'restricted',
    // R = Restricted / Danger / Prohibited areas, TRA = Temporary Reserved Areas, TSA = Temporary Segregated Areas (drawn like TRA)
    label: 'Restricted / danger / TRA / TSA',
    cssClass: 'groupRestricted',
    layerIds: ['airspace-fill-restricted', 'airspace-inset-restricted', 'airspace-border-restricted', 'airspace-border-danger', 'airspace-label-restricted', 'dup-active-airspace-fill', 'dup-active-airspace-border'],
    defaultOn: true,
    section: 'Airspace',
  },
  {
    id: 'glider',
    // GLDR = glider sites (winch and field areas) and the soaring sectors a gliding federation agrees with the ATS
    label: 'Glider areas / sectors',
    cssClass: 'groupGlider',
    layerIds: ['airspace-fill-glider', 'airspace-inset-glider', 'airspace-border-glider', 'airspace-label-glider'],
    defaultOn: false,
    section: 'Airspace',
  },
  {
    id: 'para',
    // PARA = parachute drop zones (Denmark: PARA-<place>): a hazard, shown by default
    label: 'Parachute drop zones',
    hint: 'Parachute drop zones: areas where parachutists jump and descend under canopy. Check the activity (NOTAM, the club) before entering.',
    cssClass: 'groupPara',
    layerIds: ['airspace-fill-para', 'airspace-inset-para', 'airspace-border-para', 'airspace-label-para', 'airspace-symbol-para'],
    defaultOn: true,
    section: 'Airspace',
  },
  {
    id: 'model',
    // MODEL = model aircraft / UAS flying areas
    label: 'Model flying areas',
    cssClass: 'groupModel',
    // + model-field-osm: OSM model flying fields (aeroways source) where the aviation data has no model areas
    layerIds: ['airspace-fill-model', 'airspace-inset-model', 'airspace-border-model', 'airspace-label-model', 'model-field-osm'],
    defaultOn: false,
    section: 'Airspace',
  },
  {
    id: 'nra',
    // NRA = nature reserves with a minimum height to keep (Germany: 2000 ft AGL)
    label: 'Nature reserves',
    hint: 'Nature reserves (NRA): advisory areas where you are asked to stay above a published height to spare wildlife (Germany: 2000 ft above ground). Not a prohibition. Off by default.',
    cssClass: 'groupNra',
    layerIds: ['airspace-fill-nra', 'airspace-inset-nra', 'airspace-border-nra', 'airspace-label-nra'],
    defaultOn: false,
    section: 'Airspace',
  },
  {
    id: 'lfa',
    // LFA = military low-flying areas
    label: 'Low-flying areas',
    hint: 'Military low-flying areas (LFA): low-level training areas where military aircraft may fly fast and low (Germany: 250 to 500 ft above ground). Advisory, keep a good lookout. Off by default.',
    cssClass: 'groupLfa',
    layerIds: ['airspace-fill-lfa', 'airspace-inset-lfa', 'airspace-border-lfa', 'airspace-label-lfa'],
    defaultOn: false,
    section: 'Airspace',
  },
  {
    id: 'notamCircles',
    // Ad-hoc circles for FIR-wide NOTAMs (restricted/danger areas, navaid
    // outages, military exercise notices) that carry their own
    // coordinates+radius but don't correspond to any charted airspace
    // polygon in the ofm source -- e.g. temporary restricted areas
    // established mid-AIRAC-cycle via AIP supplement. See
    // apps/api/src/notam.ts's getRegionalNotams() and useRegionalNotams.ts.
    label: 'Regional NOTAMs',
    cssClass: 'groupNotamCircles',
    layerIds: ['notam-circles-fill', 'notam-circles-border', 'notam-polygons-fill', 'notam-polygons-border', 'notam-polygons-border-approx', 'notam-matched-airspace-fill', 'notam-matched-airspace-border', 'notam-points-cluster', 'notam-points-cluster-count', 'notam-points-unclustered', 'notam-points-label', 'notam-obstacles-unclustered'],
    defaultOn: true,
    section: 'Airspace',
  },
  {
    id: 'aerodromes',
    label: 'Aerodromes',
    cssClass: 'groupAerodromes',
    // helipad-osm: OSM helipads (aeroways source), not official heliports
    layerIds: ['aerodromes-icon', 'aerodromes-letter', 'aerodromes-label', 'aerodromes-atc-ring', 'aerodromes-notam-hint', 'helipad-osm',
      'aerodromes-parachuting', 'aerodromes-model-flying'],
    defaultOn: true,
    section: 'Aerodromes',
  },
  {
    id: 'runways',
    // OFM runway centre-lines with width-accurate rendering + threshold labels.
    // Also includes OSM taxiways/aprons and windsocks (static per-country GeoJSON / display tiles).
    label: 'Runways & taxiways',
    cssClass: 'groupRunways',
    layerIds: [
      'taxiway-line',
      'runways-outline',
      'runways-line',
      'runway-threshold-label',
      'taxiway-label',
      'windsock',
    ],
    defaultOn: true,
    section: 'Aerodromes',
  },
  // Traffic circuits (experimental aerodrome details): drawn circuit legs and turn arrows. The layers are added at
  // runtime, so AerodromeDetailsLayer applies this switch itself when it adds them.
  {
    id: 'aerodromeCircuits',
    label: 'Traffic circuits',
    cssClass: 'groupAerodromeCircuits',
    layerIds: [...CIRCUIT_LAYER_IDS],
    defaultOn: true,
    section: 'Aerodromes' as const,
  },
  {
    id: 'navaidsVOR',
    // VOR (and DVOR) navaids — OFM OFMX source. 24 points across Sweden.
    // Shows the 3-letter identifier + frequency from zoom 8+.
    label: 'VOR',
    cssClass: 'groupNavaidsVOR',
    layerIds: ['navaids-vor-icon', 'navaids-vor-label'],
    defaultOn: true,
    section: 'Navigation',
  },
  {
    id: 'navaidsNDB',
    // NDB (Non-Directional Beacon) navaids — OFM OFMX source. 66 points.
    label: 'NDB',
    cssClass: 'groupNavaidsNDB',
    layerIds: ['navaids-ndb-icon', 'navaids-ndb-label'],
    defaultOn: true,
    section: 'Navigation',
  },
  {
    id: 'waypointsMRP',
    // VFR Mandatory Reporting Points (MRP) — OFM OFMX source. 188 points.
    // These are compulsory position reports when entering a CTR/TMA.
    label: 'Mandatory reporting points',
    cssClass: 'groupWaypointsMRP',
    layerIds: ['waypoints-mrp-icon', 'waypoints-mrp-label'],
    defaultOn: true,
    section: 'Navigation',
  },
  {
    id: 'waypointsRP',
    // VFR Reporting Points (RP) — non-mandatory. 104 points.
    label: 'VFR reporting points',
    cssClass: 'groupWaypointsRP',
    // + the reporting points of club maps and charts from the aerodrome details (added at runtime by AerodromeDetailsLayer)
    layerIds: ['waypoints-rp-icon', 'waypoints-rp-label', ...REPORTING_POINT_LAYER_IDS],
    defaultOn: false,
    section: 'Navigation',
  },
  {
    id: 'waypointsHold',
    // VFR holding points ("HOLDING WEST"): where ATC sends VFR traffic to wait outside a CTR. Published as
    // ordinary reporting points, but needed as much as the MRPs, so on by default and drawn as an orbit.
    label: 'Holding points',
    cssClass: 'groupWaypointsHold',
    // + the orbit direction from the experimental aerodrome details (added at runtime by AerodromeDetailsLayer)
    layerIds: ['waypoints-hold-icon', 'waypoints-hold-label', HOLDING_ORBIT_LAYER],
    defaultOn: true,
    section: 'Navigation',
  },
  {
    id: 'obstacles',
    // Aviation obstacles: wind turbines, towers, chimneys, tall buildings.
    // Source: OpenAIP (CC BY-NC 4.0). 3 667 features across Sweden.
    // Wind turbines dominate (2 500+). From zoom 8, a crowd as one symbol; every one by itself from zoom 12.
    label: 'Obstacles',
    cssClass: 'groupObstacles',
    layerIds: ['obstacles-area', 'obstacles-hazard', 'obstacles-circle', 'obstacles-label', 'obstacles-badge', 'obstacles-badge-count'],
    defaultOn: true,
    section: 'Navigation',
  },
  {
    id: 'landmarks',
    // VFR ground landmarks for dead-reckoning: churches, masts, windmills,
    // water towers, chimneys. Source: OpenStreetMap (ODbL) via Overpass API.
    // Deduplicated against OpenAIP obstacles at data-prep time.
    // On by default: visual reporting aids a VFR pilot navigates by.
    label: 'Landmarks',
    cssClass: 'groupLandmarks',
    layerIds: ['landmarks-icon', 'landmarks-label', 'landmarks-badge', 'landmarks-badge-count'],
    defaultOn: true,
    section: 'Navigation',
  },
  {
    id: 'summits',
    // Summits and mountain passes with their height (OpenStreetMap), one archive per country added at runtime
    // (utils/summitTiles). In the Navigation section: also useful on the satellite image, which hides the Terrain ones.
    label: 'Summits & passes',
    cssClass: 'groupSummits',
    layerIds: [...SUMMIT_LAYER_IDS],
    defaultOn: true,
    section: 'Navigation',
  },
  {
    id: 'userWaypoints',
    // User-defined custom waypoints persisted in RxDB (IndexedDB).
    // Organised in folders; each folder's visibility is toggled independently.
    // Also appear as snap targets in route planning mode.
    label: 'Places',
    cssClass: 'groupUserWaypoints',
    layerIds: ['user-waypoints-circle', 'user-waypoints-label'],
    defaultOn: true,
    section: 'Navigation',
  },
  {
    id: 'terrain',
    // OSM landuse polygons (static per-country PMTiles).
    // Farmland (cream), wetland (pale blue), residential/commercial/industrial.
    // Fills the gap left by Protomaps landcover which fades out at z11+.
    label: 'Land use',
    cssClass: 'groupTerrain',
    layerIds: ['landuse-fill'],
    defaultOn: true,
    section: 'Terrain',
  },
  {
    id: 'power',
    // Overhead power lines from the basemap (source-layer 'power'): a VFR
    // landmark and a wire hazard. Chart style: one thin dark-grey line with
    // upright pylon marks (basemapStack.ts).
    label: 'Power lines',
    cssClass: 'groupTerrain',
    layerIds: [...BASEMAP_TOGGLE_LAYERS.power],
    defaultOn: true,
    section: 'Terrain',
  },
  {
    id: 'aerialways',
    // Aerial cableways and lifts from the basemap (source-layer 'aerialway'): cable cars, gondolas, chair lifts, goods
    // ropeways, zip lines from z10-11, drag lifts z13. A wire hazard across valleys. Near-black line with dots.
    label: 'Cableways & lifts',
    cssClass: 'groupTerrain',
    layerIds: [...BASEMAP_TOGGLE_LAYERS.aerialways],
    defaultOn: true,
    section: 'Terrain',
  },
  {
    id: 'hillshade',
    // Relief shading from Copernicus GLO-30 DEM, raster-dem (Terrarium encoding).
    // Off by default: cosmetic/context layer, not flight-safety-critical, and
    // the heaviest optional tile archive (raster, not vector) — pilots opt in.
    // Redundant with satellite imagery, so also force-hidden in satellite mode
    // (see MapView.tsx basemapMode effect).
    label: 'Hillshade',
    cssClass: 'groupHillshade',
    layerIds: ['hillshade', 'hillshade-water-cover'],
    defaultOn: false,
    section: 'Terrain',
  },
  {
    id: 'contours',
    // Vector elevation isolines from the same Copernicus GLO-30 DEM as
    // hillshade, generated by scripts/contours_to_pmtiles.sh. Off by
    // default: cosmetic/context layer, not flight-safety-critical.
    // Complements hillshade (relief "feel") with actual readable altitude
    // values — aviation-relevant for terrain-rise awareness near a route.
    label: 'Contour lines',
    cssClass: 'groupContours',
    layerIds: ['contour-line', 'contour-label'],
    defaultOn: false,
    section: 'Terrain',
  },
  {
    id: 'traffic',
    // ADS-B/MLAT traffic from OpenSky Network (server-side poll, SSE broadcast).
    // Off by default: requires OPENSKY_CLIENT_ID + OPENSKY_CLIENT_SECRET on server.
    // Dead-reckoned client-side at 1 s between 65 s server polls.
    label: 'Air traffic',
    cssClass: 'groupTraffic',
    layerIds: ['traffic-urgency-ring', 'traffic-symbols'],
    defaultOn: false,
    section: 'Live',
  },
  {
    id: 'wind',
    // Ambient wind-direction/strength arrows sampled across the viewport via
    // Open-Meteo (see @open-vfr/shared/windGrid + useWindGrid.ts), distinct
    // from AerodromePopup's per-runway favored-end highlight (that one is METAR-driven, single
    // airport; this one is a live grid sample, whole viewport). Off by
    // default: opts the user into extra live fetches on every pan/zoom.
    label: 'Wind arrows',
    cssClass: 'groupWind',
    layerIds: ['wind-arrows-icon'],
    defaultOn: false,
    section: 'Live',
  },
]

// Tiles are served from /public/tiles/ by Vite (dev) and nginx (prod).
// GeoJSON is served as a static file — no PMTiles protocol needed for airspace.
// /tiles/<file> resolves to the current origin so both environments work.

/** Initial style for `country` (the active country; see useCountries). */
/** AIP SUP area whose validity has not begun (`active_from` is "YYYY-MM-DDTHH:MMZ", so ISO strings compare as text).
 *  Judged when the style is built: a long session keeps the state of its start. Such an area stays visible
 *  (planning ahead) but is drawn dimmer than the ones in force. */
function supNotStarted(nowMs: number = Date.now()): ExpressionSpecification {
  const nowIso = new Date(nowMs).toISOString().slice(0, 16) + 'Z'
  return ['all',
    ['==', ['get', 'source'], 'sup'],
    ['has', 'active_from'],
    ['>', ['string', ['get', 'active_from']], nowIso],
  ] as unknown as ExpressionSpecification
}

/** The shared Europe-wide overview layers (ids 'ov-*'; all but background/earth/water stop at z7). */
function overviewLayers(): StyleSpecification['layers'] {
  return (layers('protomaps-overview', LIGHT, { lang: 'en' }) as StyleSpecification['layers']).map(
    (l) => ((['background', 'earth', 'water'] as string[]).includes(l.id) ? { ...l, id: `ov-${l.id}` } : { ...l, id: `ov-${l.id}`, maxzoom: 7 }),
  )
}

/**
 * @param country      the active country (aviation data, hillshade, contours)
 * @param mapCountries every country whose basemap + landuse archives are drawn
 *                     (all served countries; see basemapStack.ts). Each archive
 *                     is cut at its country's border, so they meet without overlap.
 */
export function getMapStyle(country: string = DEFAULT_REGION, mapCountries: readonly string[] = [country]): StyleSpecification {
  const notStarted = supNotStarted()
  const basemapCountries = [...new Set([country, ...mapCountries].map((c) => c.toLowerCase()))]
  return ({
    version: 8,
    // Hosted glyphs/sprites -- via jsDelivr's GitHub CDN mirror rather than
    // raw protomaps.github.io (GitHub Pages) directly. BUG FIX: confirmed
    // live on native (MapLibre Native console error: "Unable to resolve host
    // protomaps.github.io: No address associated with hostname") that raw
    // GitHub Pages hit a transient DNS failure, breaking glyph loading mid-
    // session (garbled/missing map text). jsDelivr serves the identical files
    // from the same open-license repo over a proper global CDN with better
    // DNS/edge reliability. Kept in sync with native's config.ts.
    // TODO: bundle offline copies for Phase 3 (offline-first PWA), and/or
    // fully self-host on tiles.<domain> matching basemap.pmtiles/landuse/
    // hillshade/contours' existing no-external-runtime-dependency pattern.
    glyphs:
      'https://cdn.jsdelivr.net/gh/protomaps/basemaps-assets@main/fonts/{fontstack}/{range}.pbf',
    sprite:
      'https://cdn.jsdelivr.net/gh/protomaps/basemaps-assets@main/sprites/v4/light',
    sources: {
      // Layer 1 — per-country basemap archives (terrain, roads, water, towns,
      // power lines), z7-12, each cut at its country's border: drawn together
      // they meet without gap or overlap (basemapStack.ts). MapLibre overzooms
      // past z12.
      ...Object.fromEntries(basemapCountries.map((cc) => [basemapSourceId(cc), getBasemapSource(cc)])),

      // Shared low-zoom (z0-6) Europe-wide overview — single file, built
      // once, NOT country-specific. Fills the gap outside 'protomaps'
      // detail source's country bbox (previously bare gray canvas past the
      // Sweden extract's edge — regional NOTAM pins render at any distance,
      // independent of basemap coverage, so this closes a real visible gap,
      // not just a cosmetic one). Always mounted, never swapped per-country.
      'protomaps-overview': {
        type: 'vector',
        url: `pmtiles://${versionedTileUrl(TILES_BASE_URL, 'europe-overview.pmtiles')}`,
        maxzoom: 6,
        attribution:
          '© <a href="https://openstreetmap.org">OpenStreetMap</a> contributors (ODbL)',
      },

      // Layer 2 — OFM airspace polygons (all loaded countries)
      // Retired from Martin/PostGIS -- served as a static file from R2
      // (the tile host), same pattern as openaip-obstacles below.
      // Generated by: scripts/ofmx_to_geojson.py, refreshed by scripts/cron_ofmx.py
      //
      // Properties on each feature:
      //   class  — display class: C D E G R TRA GLDR MODEL PARA
      //   type   — raw OFMX codeType (CTR, TMA, CTA, D, R…)
      //   name   — airspace name (e.g. "STOCKHOLM TMA")
      //   upper  — upper limit string (e.g. "FL095", "3000ft MSL")
      //   lower  — lower limit string (e.g. "SFC", "1500ft AGL")
      //   upper_ft / lower_ft — numeric feet for altitude slider filter
      ofm: {
        type: 'geojson',
        data: countryGeojsonUrl(country, 'airspace'),
        attribution:
          '© <a href="https://openflightmaps.org">OpenFlightMaps</a> (ODbL)',
      },

      // Layer 3 — OFM aerodrome / heliport points
      // Properties: icao, name, type (AD/HP/AH), elevation_ft, frequencies,
      //             fuel, ppr, ppr_remarks, contacts, runways, towered,
      //             hours_of_operation, handling_facilities,
      //             passenger_facilities (JSONB as text)
      'ofm-aerodromes': {
        type: 'geojson',
        data: countryGeojsonUrl(country, 'aerodromes'),
        attribution:
          '© <a href="https://openflightmaps.org">OpenFlightMaps</a> (ODbL)',
      },

      // Parachuting / model flying symbol points, derived from the aerodromes (MapView sets them with the aerodromes)
      [AERODROME_ACTIVITY_SOURCE]: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },

      // Layer 4 — OFM navaids (VOR + NDB)
      // Properties: kind, id, name, navaid_type, freq, freq_str, has_dme, elevation_ft
      'ofm-navaids': {
        type: 'geojson',
        data: countryGeojsonUrl(country, 'navaids'),
        attribution:
          '© <a href="https://openflightmaps.org">OpenFlightMaps</a> (ODbL)',
      },

      // Layer 5 — OFM VFR waypoints (MRP / RP / ENR)
      // Properties: id, name, wp_type, aerodrome
      'ofm-waypoints': {
        type: 'geojson',
        data: countryGeojsonUrl(country, 'waypoints'),
        attribution:
          '© <a href="https://openflightmaps.org">OpenFlightMaps</a> (ODbL)',
      },

      // Layer 6 — Runway centre-line LineStrings
      // Properties: icao, designator, length_m, width_m, surface, mag_brg
      'ofm-runways': {
        type: 'geojson',
        data: countryGeojsonUrl(country, 'runways'),
        attribution:
          '© <a href="https://openflightmaps.org">OpenFlightMaps</a> (ODbL)',
      },

      // Layer 6b — Runway threshold Points (one per runway end)
      // Properties: id (designator e.g. '01L'), icao, mag_brg, true_brg, surface
      'ofm-runway-thresholds': {
        type: 'geojson',
        data: countryGeojsonUrl(country, 'runwayThresholds'),
        attribution:
          '© <a href="https://openflightmaps.org">OpenFlightMaps</a> (ODbL)',
      },

      // Layer 7 — OpenAIP obstacles (wind turbines, towers, chimneys, buildings)
      // Properties: kind, name, elevation_m, height_m, elevation_ft
      //   kind = wind_turbine | tower | chimney | building | other
      // Retired from Martin/PostGIS -- served as a static file from object
      // storage instead. Small enough (~660 KB for Sweden) that a plain
      // client-side geojson source works fine (unlike landuse, which is too
      // large for this without tiling first). See docs/self-hosting.md.
      'openaip-obstacles': {
        type: 'geojson',
        data: countryGeojsonUrl(country, 'obstacles'),
        attribution:
          '© <a href="https://www.openaip.net">openAIP</a> (CC BY-NC 4.0)' +
          ' · <a href="https://vbk.lansstyrelsen.se/">Länsstyrelserna</a> (Vindbrukskollen, CC0)' +
          ' · <a href="https://ens.dk/analyser-og-statistik/data-oversigt-over-energisektoren">Energistyrelsen</a> (Stamdataregister)' +
          ' · <a href="https://www.marktstammdatenregister.de/">Bundesnetzagentur</a> (Marktstammdatenregister, dl-de/by-2-0)' +
          ' · <a href="https://www.lfv.se">LFV</a> (CC BY 4.0)' +
          ' · <a href="https://aip.dfs.de/datasets/">DFS</a> (CC BY 4.0)' +
          ' · <a href="https://www.noe.gv.at/">Land Niederösterreich</a> (CC BY 4.0)' +
          ' · <a href="https://www.data.gv.at/katalog/datasets/e0993e81-595f-446a-8660-6277d7d67fed">Land Steiermark</a> (CC BY 4.0)' +
          ' · <a href="https://www.data.gv.at/katalog/datasets/c101098d-c726-4cab-8f05-c4a09ccb2ccb">Land Vorarlberg</a> (CC BY 4.0)' +
          ' · <a href="https://www.austrocontrol.at/en/pilots/pre-flight_preparation/aim_products/obstacle_data_set_icao">Austro Control</a>',
      },

      // Layer 8 — OSM visual landmarks (churches, masts, windmills, water towers, chimneys)
      // Source: OpenStreetMap via Overpass API — ODbL
      // Generated by: scripts/osm_landmarks_to_geojson.py
      //
      // Properties: kind, name, height_m
      //   kind = church | mast | windmill | water_tower | chimney | lighthouse
      // Note: masts/chimneys and windmills within dedup radii of OpenAIP obstacles
      // are suppressed at data-prep time to avoid double-rendering.
      'osm-landmarks': {
        type: 'geojson',
        data: countryGeojsonUrl(country, 'landmarks'),
        attribution:
          '© <a href="https://openstreetmap.org">OpenStreetMap</a> contributors (ODbL)',
      },

      // Layer 9 — OSM landuse vector tiles (farmland, residential, commercial, industrial)
      // Retired from Postgres/Martin -- static per-country PMTiles from
      // object storage, same pattern as protomaps/basemap.pmtiles above.
      // Raw GeoJSON is ~390 MB (unlike every other retired layer, which is
      // under a few MB), too large for a plain client-side geojson source --
      // tiled with tippecanoe so MapLibre uses HTTP Range Requests instead
      // of one giant download. See docs/self-hosting.md.
      //
      // The Protomaps basemap drops landcover at z11+, leaving farmland and
      // city areas invisible at VFR planning zooms.  This layer fills that gap.
      //
      // Region is swapped at runtime via a full removeSource/addSource swap
      // (MapView.tsx) when the user changes region -- PMTiles vector sources
      // (url-based, not tiles[]-based) have no setTiles() equivalent, unlike
      // the old Martin-backed vector source.
      //
      // Source-layer name: 'landuse'  (matches tippecanoe's -l landuse flag)
      // Properties: kind (farmland|residential|commercial|industrial), country
      ...Object.fromEntries(basemapCountries.map((cc) => [landuseSourceId(cc), getLanduseSource(cc)])),
      // relief + contours per country, like the basemap (each archive is masked to its country)
      ...Object.fromEntries(basemapCountries.map((cc) => [`osm-hillshade@${cc}`, getHillshadeSource(cc)])),
      ...Object.fromEntries(basemapCountries.map((cc) => [`osm-contours@${cc}`, getContoursSource(cc)])),

      // Layer 10 — OSM aeroway lines (taxiways, aprons, OSM runways)
      // Retired from Postgres/Martin -- static per-country GeoJSON from
      // object storage. See docs/self-hosting.md.
      //
      // Taxiways are thin lines that appear at high zoom (z13+) inside aerodromes.
      // They complement the OFM runway centre-lines which only cover labelled runways.
      //
      // Properties: kind (taxiway|apron|runway), name
      'osm-aeroways': {
        type: 'geojson',
        data: countryGeojsonUrl(country, 'aeroways'),
        attribution:
          '© <a href="https://openstreetmap.org">OpenStreetMap</a> contributors (ODbL)',
      },

      // Layer 11 — Live ADS-B traffic (updated via useTraffic SSE hook).
      // Empty FeatureCollection on init; MapView updates it via setData() every 1 s.
      // Each feature: Point, properties: { icao24, callsign, altFt, speedKts, trackDeg, vertFpm, onGround }
      'traffic': {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      },

      // Layer 11b — Ambient wind-arrows overlay (updated via useWindGrid hook).
      // Empty FeatureCollection on init; MapView pushes a coarse grid of
      // Open-Meteo wind samples (see @open-vfr/shared/windGrid) via setData()
      // on moveend while the 'wind' layer group is enabled. Each feature:
      // Point, properties: { dirDeg, speedKts }.
      'wind-grid': {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      },

      // Satellite basemap raster — ESRI World Imagery.
      // Hidden by default; shown when the user switches to satellite mode via the
      // runtime API (map.setLayoutProperty).  No style reload needed.
      'satellite-basemap': {
        type: 'raster',
        tiles: SATELLITE_TILES,
        tileSize: 256,
        maxzoom: 19,
        // "Powered by Esri" attribution is required by Esri whenever an ArcGIS
        // service/tile endpoint is used, in addition to the data-source credit
        // below. See https://developers.arcgis.com/documentation/glossary/esri-attribution/
        attribution:
          'Powered by Esri &mdash; Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community',
      },
    },
    layers: [
      // ── Satellite raster (bottom of stack, hidden by default) ────────────
      // Revealed by MapView when basemapMode === 'satellite'.
      // Must be first so all vector aviation layers render on top.
      {
        id: 'satellite-raster',
        type: 'raster',
        source: 'satellite-basemap',
        layout: { visibility: 'none' },
      },

      // Layer 0: shared Europe-wide low-zoom overview (z0-6).
      // Painted BELOW the country-detail Protomaps layers below (array order
      // = paint order, earlier = bottom) so it only ever shows through where
      // the detail source has no data (past the country bbox) or below the
      // detail source's own z7 floor.
      // 'ov-' id prefix avoids collisions with the detail layer ids below --
      // two vector sources can't share layer ids in one MapLibre style.
      // maxzoom:7 on every layer here stops MapLibre painting this set once
      // the detail source's z7+ tiles take over (avoids double-paint/blur).
      // background/earth/water stay on at EVERY zoom: they are what shows
      // where no country archive has tiles (open sea beyond the 12 nm
      // territorial sea, a country we do not serve past the 50 km border strip).
      // Its LABELS (symbol layers) are not here: below the country stacks' fills
      // (landcover/landuse at 0.85) they were washed out at z5-7. They are
      // inserted above the country fills instead, see overviewLabels below.
      ...overviewLayers().filter((l) => l.type !== 'symbol'),

      // ── Layer 1: Protomaps basemap ───────────────────────────────────────
      // Pass lang:'sv' so the label layers (places_locality, roads_labels_major,
      // water_label_lakes, etc.) are included.  Without a lang the entire label
      // set is silently omitted by @protomaps/basemaps.
      //
      // Override the built-in landcover layer: the default fades farmland /
      // urban_area / grassland colours from opacity 1→0 between zoom 5–7,
      // leaving a bare earth tone at every zoom level pilots actually use.
      //
      // We keep landcover visible at 0.85 from zoom 7 onwards so that
      // farmland (pale yellow-green) and urban_area (light grey) remain
      // readable at all VFR planning zoom levels.  Forest/park areas are
      // re-rendered on top by the landuse_park layer (which fades in at
      // z6–11) so double-rendering of forest is fine and intentional.
      // No detailed landuse replacement layer exists for farmland in the
      // Protomaps LIGHT theme, so we must never fade landcover to 0.
      // ── Layer 1: Protomaps basemap + OSM landuse fill (interleaved) ─────
      // Build the Protomaps layer list, then split it at the first line or
      // symbol layer (boundary between polygon fills and roads/labels).
      // Our landuse-fill is inserted at that split point.
      // Protomaps landcover.farmland color is also patched to ICAO cream here
      // so the z10→z11 handoff from landcover to our OSM layer is seamless.
      ...(() => {
        // ICAO VFR colour conventions:
        //   farmland    → pale cream/yellow  #F2EDC8 — ICAO 1:500k chart standard
        //   residential → warm light grey    rgba(221,214,204)
        //   commercial  → dusty purple-grey  rgba(205,197,222)
        //   industrial  → dusty blue-grey    rgba(184,206,213)
        //   forest/wood → handled by Protomaps landuse_park (#9cd3b4 / #a0d9a0)
        //
        // Yellow on aviation maps = terrain proximity WARNING (dynamic, not landuse).
        // Farmland cream is distinct from forest greens and from terrain-alert amber.
        //
        // residential/commercial/industrial were originally near-white greys
        // (rgba(230,230,230)/(222,220,230)/(209,221,225)) deliberately matched to
        // Protomaps' own urban_area grey for a seamless z10 blend -- but Protomaps
        // drops landcover entirely past z11 (flat grey "void", see landcover
        // fill-opacity interpolation below), and those three colors are also
        // nearly identical to EACH OTHER. Result: toggling this whole layer
        // visually only ever seemed to affect farmland, because residential/
        // commercial/industrial fills were rendering exactly as coded but were
        // indistinguishable from the void and from one another to the eye.
        // Bumped saturation/hue-separation on all three below while keeping them
        // pastel/subtle (aviation-chart-appropriate, not garish).
        // Every map country's basemap stack (theme + towns + landuse fill +
        // railway/power/village chart layers), interleaved layer by layer so
        // the theme's paint order holds across countries (basemapStack.ts).
        const withLanduse = interleaveStacks(basemapCountries.map((cc) => basemapStack(cc))) as StyleSpecification['layers']

        // ── Runway/taxiway lines: interleave BEFORE basemap symbol layers ──────
        // so basemap text stays on top of them.
        const firstSymbolIdx = withLanduse.findIndex((l: { type?: string }) => l.type === 'symbol')
        const runwayInsertAt = firstSymbolIdx !== -1 ? firstSymbolIdx : withLanduse.length
        const overviewLabels = overviewLayers().filter((l) => l.type === 'symbol')
        return [
          ...withLanduse.slice(0, runwayInsertAt),
          // Overview labels (z<7): above every country fill, below the country labels
          ...overviewLabels,
          // ── Taxiways / aprons (OSM, static GeoJSON from R2) ──
          {
            id: 'taxiway-line',
            type: 'line',
            source: 'osm-aeroways',
            minzoom: 13,
            filter: ['in', ['get', 'kind'], ['literal', ['taxiway', 'apron', 'runway']]],
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
              'line-color': ['match', ['get', 'kind'],
                'taxiway', '#d4cc8a',
                'apron',   '#c8c8b0',
                '#b0b8c0',
              ],
              'line-width': [
                'interpolate', ['linear'], ['zoom'],
                13, ['match', ['get', 'kind'], 'taxiway', 1, 'apron', 1, 2],
                16, ['match', ['get', 'kind'], 'taxiway', 6, 'apron', 4, 10],
              ],
              'line-opacity': ['interpolate', ['linear'], ['zoom'], 13, 0, 14, 0.85],
            },
          },
          // ── OFM runway centre-lines: grey outline + surface-tinted fill ──
          {
            id: 'runways-outline',
            type: 'line',
            source: 'ofm-runways',
            minzoom: 11,
            layout: { 'line-cap': 'butt' },
            paint: {
              'line-color': RUNWAY_COLORS.outline,
              'line-width': [
                'interpolate', ['exponential', 2], ['zoom'],
                11, ['*', ['/', ['coalesce', ['get', 'width_m'], 30], 30], 1.5],
                14, ['*', ['/', ['coalesce', ['get', 'width_m'], 30], 30], 7],
                17, ['*', ['/', ['coalesce', ['get', 'width_m'], 30], 30], 32],
              ],
              'line-opacity': ['interpolate', ['linear'], ['zoom'], 11, 0, 12, 0.9],
            },
          },
          {
            id: 'runways-line',
            type: 'line',
            source: 'ofm-runways',
            minzoom: 11,
            layout: { 'line-cap': 'butt' },
            paint: {
              'line-color': [
                'match', ['get', 'surface'],
                'ASPH', RUNWAY_COLORS.asphalt,
                'CONC', RUNWAY_COLORS.concrete,
                RUNWAY_COLORS.grass,
              ],
              'line-width': [
                'interpolate', ['exponential', 2], ['zoom'],
                11, ['*', ['/', ['coalesce', ['get', 'width_m'], 30], 30], 1],
                14, ['*', ['/', ['coalesce', ['get', 'width_m'], 30], 30], 5],
                17, ['*', ['/', ['coalesce', ['get', 'width_m'], 30], 30], 24],
              ],
              'line-opacity': ['interpolate', ['linear'], ['zoom'], 11, 0, 12, 1],
            },
          },
          ...withLanduse.slice(runwayInsertAt),
        ] as StyleSpecification['layers']
      })(),

      // ── Relief shading (hillshade) ───────────────────────────────
      // BUG FIX (verified live): originally sat BELOW Protomaps/OSM fills
      // (the 'sits below basemap so translucent fills blend over it' design
      // borrowed from MapTiler Outdoor / OSM hillshade conventions), but
      // landcover/landuse-fill's 0.85 fill-opacity left at most ~15% of
      // this layer's own color reaching the screen — a live A/B test
      // (toggle on vs off, identical screenshots) over genuinely steep,
      // snow-capped Kiruna-area fjell terrain confirmed ZERO visible
      // difference despite tiles loading correctly (real ~126KB Terrarium
      // PNG payloads). Since 'hillshade-exaggeration' is capped at 1.0 by
      // the MapLibre style spec (a first attempt at 2.5 failed the ENTIRE
      // style validation and blanked the whole map — caught immediately
      // via console error during local testing), paint-property tuning
      // alone could not compensate for an 85%-opaque layer on top. Moved
      // here instead — same position as 'contour-line' below, i.e. above
      // ALL basemap fills/roads/labels — which a live test confirmed
      // renders cleanly (contour lines stay fully legible over roads/
      // labels/water at this position, so hillshade does too).
      // Off by default (see LAYER_GROUPS 'hillshade'); toggled via setLayoutProperty.
      // BUG FIX (data pipeline, not style-side anymore): the DEM mosaic used
      // to extend past a country's real border into neighbouring countries/
      // the sea, rendering a stark artificial straight-line rectangle cutoff
      // in hillshade instead of fading out at the actual border. Originally
      // patched here with a hand-generated GeoJSON overlay mask layer for
      // Sweden specifically -- didn't scale to the ~38 countries in REGIONS,
      // each of which would have needed its own manually-generated mask.
      // Fixed properly at the source instead: scripts/dem_mosaic.sh now
      // auto-clips the DEM itself to each country's real border (via
      // scripts/country_mask.sh, Natural Earth boundaries, keyed off the
      // same COUNTRY_CODE the pipeline already has) before hillshade/contours
      // are ever generated -- no style-side masking layer needed at all.
      // BUG FIX (overzoom blockiness at the border, reported live): source
      // real maxzoom is 10 (~90m/px, see getHillshadeSource()'s comment) --
      // MapLibre correctly overzooms (upscales) the z10 tile above that, but
      // each real data pixel then covers more and more screen pixels the
      // further in you zoom, most visible as a hard, blocky/stairstepped
      // dark band tracing the country-border alpha cutoff (fine, smooth
      // real coastline in the source data -- see country_mask.sh's 10m
      // admin-0 dataset -- rendered as a chunky staircase once magnified
      // several zoom levels past the archive's real resolution, not a data
      // bug). A layer-level `maxzoom` stops MapLibre from *rendering* this
      // layer at all beyond that zoom (distinct from the source `maxzoom`
      // above, which only bounds which tile is fetched/overzoomed) -- low-
      // res 90m/px relief isn't meaningfully useful this close in anyway.
      ...basemapCountries.map((cc) => ({
        id: `hillshade@${cc}`,
        type: 'hillshade',
        source: `osm-hillshade@${cc}`,
        maxzoom: 11,
        layout: { visibility: 'none' },
        // BUG FIX (confirmed live + against the raw Copernicus source, not
        // assumed): Sweden's granite skerries genuinely rise near-vertically
        // out of the sea, and Copernicus GLO-30 flattens all water to a near-
        // constant plane -- real elevation drops from land height to that
        // plane within 1-2 raw pixels along most of the coast, rendering as a
        // strong, near-uniform dark ring around every skerry/coastline (real
        // terrain, but right at the resolution limit of a 90m/px product).
        // hillshade_to_pmtiles.sh now also softens the small-scale elevation
        // transition itself (see smooth_elevation_for_shading.py).
        // BUG FIX (regression, caught live by user review after the coastal-
        // rim fix above shipped): the first attempt at taming the coastal
        // ring ALSO dropped exaggeration/shadow-accent opacity uniformly
        // (0.5->0.3, 0.75/0.5->0.45/0.3) -- this crushed ordinary, non-
        // mountainous Swedish relief to near-invisibility (confirmed live:
        // toggling the layer on/off over rolling Sveg/Harjedalen terrain
        // showed almost no visible difference, only steep real elevation
        // near the Norway border still read as shaded) while the sharp
        // country-border data-edge gradient -- already disproportionately
        // large before any scaling -- survived the uniform scale-down
        // relatively better, so the border edge became MORE dominant
        // relative to everything else, not less. A flat opacity/exaggeration
        // cut doesn't fix relative contrast, it just crushes the weak signal
        // (gentle real relief) along with the strong one (the border cliff)
        // this was never meant to touch. Checked against a mature reference
        // hillshade dataset at the exact same Skane coordinates used to
        // report this regression: real, clearly-visible textured relief
        // exists there (Linderodsasen ridge terrain) and its coastline/water
        // edge fades smoothly with no dark rim -- proof that visible general
        // relief and a clean coastal edge are not actually in tension, so
        // the uniform-scale-down approach was solving the coastal-rim
        // problem with the wrong lever. Exaggeration raised back up and
        // shadow/accent opacity increased to restore real terrain
        // visibility; the actual coastal/border cliff fix stays in the data
        // pipeline (masked elevation smoothing + border-buffer width, not a
        // style-side opacity knob) -- see hillshade_to_pmtiles.sh.
        paint: {
          'hillshade-exaggeration': 0.7,
          'hillshade-shadow-color': 'rgba(60,45,30,0.6)',
          'hillshade-highlight-color': 'rgba(255,255,255,0.85)',
          'hillshade-accent-color': 'rgba(60,45,30,0.4)',
        },
      } as StyleSpecification['layers'][number])),
      // Water cover for hillshade. The DEM shipped to the client has NO
      // alpha and NO NoData: both maplibre-gl and maplibre-native discard
      // DEM alpha in the hillshade shader (`data.a = -1.0`) and decode any
      // transparent pixel as -32768 m, so every alpha/NoData edge became a
      // cliff traced along the coast/border. The pipeline now continues
      // real terrain smoothly out across the sea instead (see infra's
      // extend_elevation_for_shading.py) -- so a coastal hill shades right
      // up to and across the shoreline with no rim. This fill simply paints
      // basemap water back on top so that continuation is never visible on
      // the water itself. Same source-layer/filter/colour as the Protomaps
      // 'water' layer; toggled together with 'hillshade' (LAYER_GROUPS).
      ...basemapCountries.map((cc) => hillshadeWaterCover(cc) as StyleSpecification['layers'][number]),

      // ── Elevation contour lines (Copernicus GLO-30 DEM, vector) ────────
      // Rendered above basemap fills/labels (so isolines aren't buried under
      // farmland/urban colours) but below all aviation overlays (airspace,
      // aerodromes, etc.) so terrain context never competes with flight data.
      // Off by default (see LAYER_GROUPS 'contours'); toggled via setLayoutProperty.
      // BUG FIX (verified live): the original 0.6–1.4px width at 0.55
      // opacity was effectively invisible in practice — real-world test
      // over Kiruna-area fjell terrain (steep, dense real contour data
      // confirmed via direct PMTiles/MVT tile decode: layer 'contours',
      // real elev_m-tagged features) showed no visible lines at any zoom
      // from 0.1 NM to 5 NM. Widened + darkened + upped opacity so lines
      // read clearly against the app's pale/pastel basemap palette.
      ...basemapCountries.map((cc) => ({
        id: `contour-line@${cc}`,
        type: 'line',
        source: `osm-contours@${cc}`,
        'source-layer': 'contours',
        minzoom: 8,
        layout: { visibility: 'none', 'line-join': 'round' },
        paint: {
          'line-color': 'rgba(120,80,35,0.85)',
          'line-width': CONTOUR_LINE_WIDTH,
          'line-opacity': CONTOUR_LINE_OPACITY,
        },
      } as StyleSpecification['layers'][number])),
      ...basemapCountries.map((cc) => ({
        id: `contour-label@${cc}`,
        type: 'symbol',
        source: `osm-contours@${cc}`,
        'source-layer': 'contours',
        minzoom: 10,
        filter: CONTOUR_LABEL_FILTER,
        layout: {
          visibility: 'none',
          'symbol-placement': 'line',
          'text-field': CONTOUR_LABEL_TEXT,
          'text-font': ['Noto Sans Regular'],
          'text-size': 10,
        },
        paint: {
          'text-color': 'rgba(120,85,40,0.9)',
          'text-halo-color': 'rgba(255,255,255,0.8)',
          'text-halo-width': 1,
        },
      } as unknown as StyleSpecification['layers'][number])),
      
      // ── Layers 2-5: controlled airspace (CTR, TMA/CTA) and RMZ/ATZ/TMZ zones ──
      // Separate layer sets per kind so each has its own toggle
      // (LAYER_GROUPS classCtr / classCtma) and per-class colour.
      ...controlledLayers('tma'),
      ...controlledLayers('ctr'),
      // RMZ / ATZ / TMZ: zones inside uncontrolled airspace. Near-clear fill
      // (hit-testable for tap-to-inspect), thin dashed grey outline.
      {
        id: 'airspace-fill-g', type: 'fill', source: 'ofm', filter: ZONE_FILTER,
        paint: { 'fill-color': 'rgba(120, 120, 120, 0.01)', 'fill-outline-color': AC.transparent },
      },
      {
        id: 'airspace-border-g', type: 'line', source: 'ofm', filter: ZONE_FILTER,
        paint: { 'line-color': AC.gBorder, 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 1.2, 10, 1.8, 13, 2.4], 'line-dasharray': [3, 2] },
      },
      {
        id: 'airspace-label-g', type: 'symbol', source: 'ofm', filter: ZONE_FILTER,
        layout: {
          'symbol-placement': 'line', 'text-offset': [0, 1], 'text-field': AIRSPACE_ZONE_LABEL_TEXT_FIELD,
          'text-size': 10.5, 'text-justify': 'center', 'symbol-spacing': 250, 'text-font': ['Noto Sans Medium'],
        },
        paint: { 'text-color': AC.gLabel, 'text-halo-color': 'rgba(255,255,255,0.95)', 'text-halo-width': 2 },
      },

      // ── Layer 6: Restricted (R / TRA / TSA) ──────────────────────────────────
      {
        id: 'airspace-fill-restricted',
        type: 'fill',
        source: 'ofm',
        filter: RESTRICTED_FILTER,
        paint: {
          'fill-color': ['case', RED_STYLE, AC.rFill, TRA_OR_TSA, AC.traFill, AC.transparent],
          'fill-outline-color': AC.transparent,
          'fill-opacity': ['case', notStarted, 0.35, 1],
        },
      },
      {
        id: 'airspace-inset-restricted',
        type: 'line',
        source: 'ofm',
        filter: RESTRICTED_FILTER,
        paint: {
          'line-color': ['case', RED_STYLE, AC.rBorder, TRA_OR_TSA, AC.traBorder, AC.traBorder],
          'line-width': 6,
          'line-offset': 3,
          'line-opacity': ['case', notStarted, 0.1, 0.24],
        },
      },
      {
        id: 'airspace-border-restricted',
        type: 'line',
        source: 'ofm',
        filter: RESTRICTED_ONLY_FILTER,
        paint: {
          'line-color': ['case', RED_STYLE, AC.rBorder, TRA_OR_TSA, AC.traBorder, AC.traBorder],
          'line-width': ['case', RED_STYLE, 1.8, 1.2],
          'line-opacity': ['case', notStarted, 0.45, 1],
        },
      },
      {
        // Danger areas: same red as restricted, dashed border (line-dasharray is not
        // data-driven, so they need their own layer).
        id: 'airspace-border-danger',
        type: 'line',
        source: 'ofm',
        filter: DANGER_FILTER,
        paint: { 'line-color': AC.rBorder, 'line-width': 1.8, 'line-dasharray': [4, 3], 'line-opacity': ['case', notStarted, 0.45, 1] },
      },
      {
        id: 'airspace-label-restricted',
        type: 'symbol',
        source: 'ofm',
        filter: RESTRICTED_FILTER,
        layout: {
          'symbol-placement': 'line',
          'text-offset': [0, 1],
          'text-field': AIRSPACE_RESTRICTED_LABEL_TEXT_FIELD,
          'text-size': 10,
          'text-justify': 'center',
          'symbol-spacing': 200,
          'text-font': ['Noto Sans Regular'],
        },
        paint: {
          'text-color': ['case', RED_STYLE, AC.rBorder, TRA_OR_TSA, AC.traBorder, AC.traBorder],
          'text-halo-color': '#ffffff',
          'text-halo-width': 1.2,
          'text-opacity': ['case', notStarted, 0.5, 1],
        },
      },

      // ── Layer 7: Glider areas (GLDR) and model flying areas (MODEL), one switch each — default off ──────────
      ...activityLayers('glider', GLIDER_FILTER, AC.gldrFill, AC.gldrBorder),
      ...activityLayers('para', PARA_FILTER, AC.paraFill, AC.paraBorder),
      { ...PARA_ZONE_SYMBOL_LAYER, source: 'ofm', layout: { ...PARA_ZONE_SYMBOL_LAYER.layout, visibility: 'none' } } as unknown as StyleSpecification['layers'][number],
      ...activityLayers('model', MODEL_FILTER, AC.modelFill, AC.modelBorder),
      ...activityLayers('nra', NRA_FILTER, AC.nraFill, AC.nraBorder),
      ...activityLayers('lfa', LFA_FILTER, AC.lfaFill, AC.lfaBorder),

      // Landmarks (14, 14b) are defined here, below the navaids, reporting points, aerodromes and obstacles: a church that is also a reporting
      // point must not cover its triangle.
      // Where the obstacles are that a group's symbol stands for (see pointSymbolStyle).
      // Down here so that it never tints an aerodrome, a reporting point or a landmark.
      {
        id: 'obstacles-area',
        type: 'circle',
        source: 'openaip-obstacles',
        minzoom: 8,
        filter: OBSTACLE_AREA_FILTER as FilterSpecification,
        paint: OBSTACLE_AREA_PAINT as CircleLayerSpecification['paint'],
      },

      // ── Layer 14b: OSM landmark name labels (zoom 13+) ─────────────────────
      // Only shown for features that have a non-empty OSM name tag.
      {
        id: 'landmarks-label',
        type: 'symbol',
        source: 'osm-landmarks',
        minzoom: 13,
        filter: LANDMARK_NAME_FILTER as FilterSpecification,
        layout: {
          visibility: 'none',
          'text-field': ['get', 'name'],
          'text-font': ['Noto Sans Regular'],
          'text-size': [
            'interpolate', ['linear'], ['zoom'],
            13, 9,
            16, 11,
          ],
          // looks for room round the symbol (below, above, beside) instead of giving up when the first spot is taken
          'text-variable-anchor': LABEL_ANCHORS,
          // clear of the landmark's own picture and both collision paddings, else the picture pushes its own name away
          'text-radial-offset': ['interpolate', ['linear'], ['zoom'], 13, 1.9, 16, 1.8],
          'text-justify': 'auto',
          'text-allow-overlap': false,
          'text-optional': true,
        },
        paint: {
          'text-color': kindColorExpression(LANDMARK_COLORS, LANDMARK_DEFAULT_COLOR) as ExpressionSpecification,
          'text-halo-color': '#ffffff',
          'text-halo-width': 1.5,
        },
      },

      // ── Layer 14: OSM landmark icons (churches, masts, windmills…) ─────────
      // Symbol layer using canvas-drawn icons registered by registerLandmarkImages()
      // in MapView's styledata handler. Off by default — toggled via LayerPanel.
      //
      // Image IDs (defined in src/utils/landmarkIcons.ts):
      //   lmk-church  lmk-mast  lmk-windmill  lmk-water-tower  lmk-chimney  lmk-lighthouse
      // One symbol per crowd (see pointSymbolStyle).
      {
        id: 'landmarks-icon',
        type: 'symbol',
        source: 'osm-landmarks',
        minzoom: 8,
        filter: LANDMARK_SYMBOL_FILTER as FilterSpecification,
        layout: {
          visibility: 'none',
          'icon-image': [
            'match', ['get', 'kind'],
            'church',      'lmk-church',
            'mast',        'lmk-mast',
            'windmill',    'lmk-windmill',
            'water_tower', 'lmk-water-tower',
            'chimney',     'lmk-chimney',
            'lighthouse',  'lmk-lighthouse',
                           'lmk-church',  // fallback (should not occur)
          ],
          // Big enough to be read as a church or mast at once: the groups leave room for it.
          'icon-size': ['interpolate', ['linear'], ['zoom'], 8, 0.5, 10, 0.6, 14, 0.8, 16, 1],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'icon-anchor': 'center',
        },
      },

      // How many a symbol stands for.
      {
        id: 'landmarks-badge',
        type: 'circle',
        source: 'osm-landmarks',
        minzoom: 8,
        filter: GROUP_BADGE_FILTER as FilterSpecification,
        layout: { visibility: 'none' },
        paint: BADGE.circle as CircleLayerSpecification['paint'],
      },
      {
        id: 'landmarks-badge-count',
        type: 'symbol',
        source: 'osm-landmarks',
        minzoom: 8,
        filter: GROUP_BADGE_FILTER as FilterSpecification,
        layout: { visibility: 'none', ...BADGE.text.layout },
        paint: BADGE.text.paint,
      },

      // ── Layer 8: VOR navaids ─────────────────────────────────────────────
      // VOR symbol layer — canvas-drawn hexagon compass-rose (nav-vor).
      // Image registered by registerNavaidImages() in MapView's styledata handler.
      {
        id: 'navaids-vor-icon',
        type: 'symbol',
        source: 'ofm-navaids',
        minzoom: 6,
        filter: ['==', ['get', 'kind'], 'VOR'],
        layout: {
          'icon-image': 'nav-vor',
          'icon-size': [
            'interpolate', ['linear'], ['zoom'],
            6, 0.55, 9, 0.75, 13, 1.0,
          ],
          'icon-allow-overlap': true,
          'icon-ignore-placement': false,
        },
      },
      {
        id: 'navaids-vor-label',
        type: 'symbol',
        source: 'ofm-navaids',
        minzoom: 7,
        filter: ['==', ['get', 'kind'], 'VOR'],
        layout: {
          'text-field': [
            'step', ['zoom'],
            ['get', 'id'],            // zoom 7–9: just the identifier
            9, ['concat', ['get', 'id'], '\n', ['get', 'freq_str']],  // zoom 9+: id + freq
          ],
          'text-font': ['Noto Sans Medium'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 7, 9, 12, 11],
          'text-anchor': 'top',
          'text-offset': [0, 1.0],
          'text-allow-overlap': false,
          'text-line-height': 1.2,
        },
        paint: {
          'text-color': NAVAID_COLORS.vorText,
          'text-halo-color': NAVAID_COLORS.halo,
          'text-halo-width': 1.5,
        },
      },

      // ── Layer 9: NDB navaids ─────────────────────────────────────────────
      // NDB symbol layer — canvas-drawn double-circle (nav-ndb).
      {
        id: 'navaids-ndb-icon',
        type: 'symbol',
        source: 'ofm-navaids',
        minzoom: 6,
        filter: ['==', ['get', 'kind'], 'NDB'],
        layout: {
          'icon-image': 'nav-ndb',
          'icon-size': [
            'interpolate', ['linear'], ['zoom'],
            6, 0.50, 9, 0.70, 13, 0.90,
          ],
          'icon-allow-overlap': true,
          'icon-ignore-placement': false,
        },
      },
      {
        id: 'navaids-ndb-label',
        type: 'symbol',
        source: 'ofm-navaids',
        minzoom: 8,
        filter: ['==', ['get', 'kind'], 'NDB'],
        layout: {
          'text-field': [
            'step', ['zoom'],
            ['get', 'id'],
            9, ['concat', ['get', 'id'], '\n', ['get', 'freq_str']],
          ],
          'text-font': ['Noto Sans Regular'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 8, 9, 12, 11],
          'text-anchor': 'top',
          'text-offset': [0, 0.9],
          'text-allow-overlap': false,
          'text-line-height': 1.2,
        },
        paint: {
          'text-color': NAVAID_COLORS.ndbText,
          'text-halo-color': NAVAID_COLORS.halo,
          'text-halo-width': 1.5,
        },
      },

      // ── Layer 10: VFR MRP (Mandatory Reporting Points) ───────────────────
      // MRP symbol layer — canvas-drawn filled triangle (wp-mrp).
      {
        id: 'waypoints-mrp-icon',
        type: 'symbol',
        source: 'ofm-waypoints',
        minzoom: 8,
        filter: ['all', ['==', ['get', 'wp_type'], 'MRP'], ['!', IS_HOLDING]],
        layout: {
          'icon-image': 'wp-mrp',
          'icon-size': [
            'interpolate', ['linear'], ['zoom'],
            8, 0.50, 12, 0.75,
          ],
          'icon-allow-overlap': true,
          'icon-ignore-placement': false,
        },
      },
      {
        id: 'waypoints-mrp-label',
        type: 'symbol',
        source: 'ofm-waypoints',
        minzoom: 9,
        filter: ['all', ['==', ['get', 'wp_type'], 'MRP'], ['!', IS_HOLDING]],
        layout: {
          'text-field': ['get', 'id'],
          'text-font': ['Noto Sans Regular'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 9, 9, 12, 11],
          'text-anchor': 'top',
          'text-offset': [0, 0.9],
          'text-allow-overlap': false,
        },
        paint: {
          'text-color': WAYPOINT_COLORS.mrpText,
          'text-halo-color': WAYPOINT_COLORS.halo,
          'text-halo-width': 1.5,
        },
      },

      // ── Layer 10b: VFR holding points ────────────────────────────────────
      // Any waypoint named "HOLDING …" (whatever its type): orbit symbol, label "HOLD WEST".
      {
        id: 'waypoints-hold-icon',
        type: 'symbol',
        source: 'ofm-waypoints',
        minzoom: 8,
        filter: IS_HOLDING,
        layout: {
          'icon-image': 'wp-hold',
          'icon-size': ['interpolate', ['linear'], ['zoom'], 8, 0.55, 12, 0.85],
          'icon-allow-overlap': true,
          'icon-ignore-placement': false,
        },
      },
      {
        id: 'waypoints-hold-label',
        type: 'symbol',
        source: 'ofm-waypoints',
        minzoom: 9,
        filter: IS_HOLDING,
        layout: {
          'text-field': ['concat', 'HOLD ', ['slice', ['get', 'name'], 8]],
          'text-font': ['Noto Sans Regular'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 9, 9, 12, 11],
          'text-anchor': 'top',
          'text-offset': [0, 0.9],
          'text-allow-overlap': false,
        },
        paint: {
          'text-color': WAYPOINT_COLORS.mrpText,
          'text-halo-color': WAYPOINT_COLORS.halo,
          'text-halo-width': 1.5,
        },
      },

      // ── Layer 11: VFR RP (Reporting Points) — default off ────────────────
      // RP symbol layer — canvas-drawn outline triangle (wp-rp).
      {
        id: 'waypoints-rp-icon',
        type: 'symbol',
        source: 'ofm-waypoints',
        minzoom: 9,
        filter: ['all', ['in', ['get', 'wp_type'], ['literal', ['RP', 'ENR', 'ICAO']]], ['!', IS_HOLDING]],
        layout: {
          visibility: 'none',
          'icon-image': 'wp-rp',
          'icon-size': [
            'interpolate', ['linear'], ['zoom'],
            9, 0.45, 12, 0.70,
          ],
          'icon-allow-overlap': true,
          'icon-ignore-placement': false,
        },
      },
      {
        id: 'waypoints-rp-label',
        type: 'symbol',
        source: 'ofm-waypoints',
        minzoom: 10,
        filter: ['all', ['in', ['get', 'wp_type'], ['literal', ['RP', 'ENR', 'ICAO']]], ['!', IS_HOLDING]],
        layout: {
          visibility: 'none',
          'text-field': ['get', 'id'],
          'text-font': ['Noto Sans Regular'],
          'text-size': 9,
          'text-anchor': 'top',
          'text-offset': [0, 0.9],
          'text-allow-overlap': false,
        },
        paint: {
          'text-color': WAYPOINT_COLORS.rpText,
          'text-halo-color': WAYPOINT_COLORS.halo,
          'text-halo-width': 1.5,
        },
      },

      // ── Runway threshold designator labels ────────────────────────────────
      // One symbol per runway end.  Text is the individual designator ("01L").
      // Rotated by mag_brg so it aligns with (and reads along) the runway heading.
      // Offset pushes the label onto the painted surface rather than on top of the
      // threshold point (which sits at the very end of the runway).
      {
        id: 'runway-threshold-label',
        type: 'symbol',
        source: 'ofm-runway-thresholds',
        minzoom: 12,
        layout: {
          'text-field': ['get', 'id'],
          'text-font': ['Noto Sans Medium'],
          'text-size': RUNWAY_LABEL_DEFAULT_SIZE as ExpressionSpecification,
          // mag_brg is a "not yet computed" placeholder `0` for a large
          // fraction of thresholds in the source data (true_brg is always
          // populated) -- coalesce alone doesn't catch that (only null/undefined
          // substitute), so this falls back to true_brg whenever mag_brg is
          // exactly 0. See @open-vfr/shared/runwayWind's effectiveMagBrg,
          // which every JS-side reader of this same field goes through.
          'text-rotate': [
            'case',
            ['==', ['coalesce', ['get', 'mag_brg'], 0], 0],
            ['coalesce', ['get', 'true_brg'], 0],
            ['get', 'mag_brg'],
          ] as unknown as ExpressionSpecification,
          'text-rotation-alignment': 'map',
          'text-pitch-alignment': 'map',
          'text-allow-overlap': true,
          'text-ignore-placement': true,
        },
        paint: {
          'text-color': RUNWAY_LABEL_DEFAULT_COLOR,
          'text-halo-color': RUNWAY_LABEL_DEFAULT_HALO,
          'text-halo-width': 2.5,
          'text-opacity': RUNWAY_LABEL_DEFAULT_OPACITY as ExpressionSpecification,
        },
      },

      // ── Taxiway designator letters (OSM name tag: "A", "Bravo", etc.) ──────
      // Placed repeating along the line (symbol-placement:'line') now that the
      // source is the raw static LineString GeoJSON rather than a server-
      // precomputed centroid-point MVT layer -- same technique as the airspace
      // on-map class/altitude labels (see AGENTS.md gotcha for symbol-placement
      // on line/polygon geometry). Only shown when the OSM feature has a
      // non-empty name.
      {
        id: 'taxiway-label',
        type: 'symbol',
        source: 'osm-aeroways',
        minzoom: 14,
        filter: ['all', ['==', ['get', 'kind'], 'taxiway'], ['!=', ['get', 'name'], '']],
        layout: {
          'symbol-placement': 'line',
          'text-field': ['get', 'name'],
          'text-font': ['Noto Sans Medium'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 14, 11, 16, 14, 18, 18],
          'text-allow-overlap': true,
          'text-ignore-placement': true,
        },
        paint: {
          'text-color': '#4a3f10',
          'text-halo-color': '#fffce0',
          'text-halo-width': 2,
        },
      },

      // ── OSM windsocks at the aerodromes (shared spec, same switch as the taxiways) ──
      { ...WINDSOCK_LAYER, source: 'osm-aeroways' } as unknown as StyleSpecification['layers'][number],
      // ── OSM helipads (shared spec, under the Aerodromes switch) ──
      { ...OSM_HELIPAD_LAYER, source: 'osm-aeroways' } as unknown as StyleSpecification['layers'][number],
      // ── OSM model flying fields (shared spec, under the Model flying areas switch, off by default) ──
      { ...OSM_MODEL_FIELD_LAYER, source: 'osm-aeroways', layout: { ...OSM_MODEL_FIELD_LAYER.layout, visibility: 'none' } } as unknown as StyleSpecification['layers'][number],

      // ── Layer 11b: Towered-airport ATC status ring ────────────────────────
      // Drawn UNDER the icon symbol layer (declared before it) so the icon
      // paints on top and the ring reads as a halo around it. Only towered
      // airports get a ring at all (filter below) — untowered/AFIS fields are
      // unaffected. Color is a per-ICAO 'match' expression kept in sync by
      // MapView's 60s-interval effect (recomputed from
      // AIP-schedule hours_of_operation, see @open-vfr/shared/atcStatus) via
      // setPaintProperty — never baked in statically here, since open/closed
      // is time-varying and this static style object is not. Starts as the
      // 'unknown' (grey) color for everyone until the first computation runs.
      {
        id: 'aerodromes-atc-ring',
        type: 'circle',
        source: 'ofm-aerodromes',
        filter: ['==', ['get', 'towered'], true],
        paint: {
          'circle-radius': [
            'interpolate', ['linear'], ['zoom'],
            6, 7,
            10, 10,
            13, 13,
          ],
          'circle-color': 'rgba(0,0,0,0)',
          'circle-stroke-width': 2,
          'circle-stroke-color': AERODROME_COLORS.atcUnknown,
        },
      },

      // ── Layer 12: Aerodrome symbols ───────────────────────────────────────
      // Symbol layer using canvas-drawn icons registered by registerAerodromeImages()
      // in MapView's styledata handler.  Icons drawn at 2× for HiDPI.
      //
      // Chart symbol: circle + main runway turned to its true bearing,
      // filled/open = controlled/uncontrolled, red = military, red ring =
      // joint, faint = private/ultralight/glider (@open-vfr/shared/aerodromeSymbol,
      // images in src/utils/aerodromeIcons.ts).
      {
        id: 'aerodromes-icon',
        type: 'symbol',
        source: 'ofm-aerodromes',
        layout: {
          'icon-image': aerodromeIconImage as ExpressionSpecification,
          'icon-rotate': aerodromeIconRotate as ExpressionSpecification,
          'icon-rotation-alignment': 'map',
          'icon-size': aerodromeIconSize([[6, 0.55], [10, 0.8], [13, 1]]) as ExpressionSpecification,
          'icon-allow-overlap': true,
          'icon-ignore-placement': false,
        },
      },

      // upright G / M over the glider and ultralight symbols
      { ...AERODROME_LETTER_LAYER, source: 'ofm-aerodromes' } as unknown as StyleSpecification['layers'][number],

      // ── Layer 12a: parachuting / model flying symbols near the aerodrome (shared spec, own positions) ──
      ...AERODROME_ACTIVITY_LAYERS.map((l) => ({ ...l, source: AERODROME_ACTIVITY_SOURCE }) as unknown as StyleSpecification['layers'][number]),

      // ── Layer 12b: Aerodrome ICAO labels ──────────────────────────────────
      {
        id: 'aerodromes-label',
        type: 'symbol',
        source: 'ofm-aerodromes',
        minzoom: 8,
        layout: {
          'text-field': ['coalesce', ['get', 'icao'], ['get', 'local_id']],
          'text-font': ['Noto Sans Medium'],
          'text-size': [
            'interpolate', ['linear'], ['zoom'],
            8, 9, 12, 12,
          ],
          'text-anchor': 'top',
          'text-offset': [0, 1.0],
          'text-allow-overlap': false,
          'text-ignore-placement': false,
        },
        paint: {
          'text-color': AERODROME_COLORS.label,
          'text-halo-color': AERODROME_COLORS.halo,
          'text-halo-width': 1.5,
        },
      },

      // ── Layer 12c: Towered-airport NOTAM hint badge ────────────────────────
      // Small glyph badge (⚠ ATC/tower-related, ⏰ hours-changed, or both)
      // next to a towered airport's icon when an active NOTAM's free text
      // matches a conservative keyword heuristic (see
      // @open-vfr/shared/atcStatus's isNotamAtcRelated/
      // isNotamHoursChangeRelated). Text-only signal, same as the popup's
      // equivalent hint lines -- NEVER affects 'aerodromes-atc-ring's color.
      // filter/text-field kept empty until MapView's periodic effect
      // populates them from GET /api/notam/aerodrome-texts (auth-gated,
      // skipped entirely while signed out).
      {
        id: 'aerodromes-notam-hint',
        type: 'symbol',
        source: 'ofm-aerodromes',
        minzoom: 7,
        filter: ['in', ['get', 'icao'], ['literal', []]],
        layout: {
          'text-field': '',
          'text-font': ['Noto Sans Medium'],
          'text-size': 13,
          'text-anchor': 'bottom-left',
          'text-offset': [0.6, -0.6],
          'text-allow-overlap': true,
          'text-ignore-placement': true,
        },
        paint: {
          'text-halo-color': '#ffffff',
          'text-halo-width': 1.5,
        },
      },

      // ── Layer 13b: Obstacle altitude labels (zoom 10+) ────────────────────
      // Zoomed out the top AMSL rounded up to 100 ft, for a group the highest of all its members; from zoom 13 a single obstacle's
      // exact top and height above ground, each only when known (see obstacleMapLabel).
      {
        id: 'obstacles-label',
        type: 'symbol',
        source: 'openaip-obstacles',
        minzoom: OBSTACLE_LABEL_MINZOOM,
        filter: OBSTACLE_SYMBOL_FILTER as FilterSpecification,
        layout: {
          'text-field': obstacleMapLabel() as ExpressionSpecification,
          'symbol-sort-key': OBSTACLE_LABEL_SORT_KEY as ExpressionSpecification,
          'text-font': ['Noto Sans Regular'],
          'text-size': 11,
          // Beside the picture, on the first side with room. The picture is 28 px * icon-size and gets its place first: the gap must
          // clear it and both collision paddings (measured: about 5 px more than half the picture), else it pushes its own label away.
          'text-variable-anchor': ['top', 'bottom', 'right', 'left'],
          'text-radial-offset': ['interpolate', ['linear'], ['zoom'], 12, 1.4, 13, 1.55, 15, 1.8],
          'text-justify': 'auto',
          'text-allow-overlap': false,
        },
        paint: {
          'text-color': OBSTACLE_COLORS.label,
          'text-halo-color': '#ffffff',
          'text-halo-width': 1.5,
        },
      },

      // In flight: red / amber behind the obstacles near the own altitude (MapView sets the altitude).
      {
        id: 'obstacles-hazard',
        type: 'circle',
        source: 'openaip-obstacles',
        minzoom: 8,
        filter: hazardFilter(null) as FilterSpecification,
        paint: hazardPaint(null) as CircleLayerSpecification['paint'],
      },

      // ── Layer 13: Obstacles (wind turbines, towers, chimneys) ─────────────
      // Symbol layer using canvas-drawn icons registered by registerObstacleImages()
      // in MapView's styledata handler. Icons are rendered at 2× for HiDPI.
      // Which ones show at which zoom, grouped: OBSTACLE_SYMBOL_FILTER. An obstacle with an UNKNOWN height (height_m 0) is never
      // left out: a pilot must not read "not shown" as "small".
      //
      // Image IDs (defined in src/utils/obstacleIcons.ts):
      //   obs-wind-turbine  obs-tower  obs-chimney  obs-building  obs-water-tower  obs-other
      // One symbol per crowd (see pointSymbolStyle).
      {
        id: 'obstacles-circle',
        type: 'symbol',
        source: 'openaip-obstacles',
        minzoom: 8,
        filter: OBSTACLE_SYMBOL_FILTER as FilterSpecification,
        layout: {
          'icon-image': [
            'match', ['get', 'kind'],
            'wind_turbine', 'obs-wind-turbine',
            'tower',        'obs-tower',
            'chimney',      'obs-chimney',
            'building',     'obs-building',
            'water_tower',  'obs-water-tower',
                            'obs-other',
          ],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 8, 0.55, 10.5, 0.68, 13, 0.8, 15, 1],
          'icon-allow-overlap': true,
          'icon-ignore-placement': false,   // labels keep clear of obstacles; landmarks give way to place names
          'icon-padding': 0,
          'icon-anchor': 'center',
        },
      },

      // How many a symbol stands for.
      {
        id: 'obstacles-badge',
        type: 'circle',
        source: 'openaip-obstacles',
        minzoom: 8,
        filter: GROUP_BADGE_FILTER as FilterSpecification,
        paint: BADGE.circle as CircleLayerSpecification['paint'],
      },
      {
        id: 'obstacles-badge-count',
        type: 'symbol',
        source: 'openaip-obstacles',
        minzoom: 8,
        filter: GROUP_BADGE_FILTER as FilterSpecification,
        layout: { ...BADGE.text.layout },
        paint: BADGE.text.paint,
      },

      // ── Traffic urgency ring (coloured backdrop per proximity level) ────
      // urgency=0 white/distant, 1=green/close, 2=yellow/nearby, 3=red/proximate
      {
        id: 'traffic-urgency-ring',
        type: 'circle',
        source: 'traffic',
        filter: ['!=', ['get', 'onGround'], true],
        layout: { visibility: 'none' },
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 7, 9, 9, 13, 11],
          'circle-color': [
            'match', ['get', 'urgency'],
            1, '#22c55e',   // green  — close   (< 3 NM / < 3000 ft)
            2, '#eab308',   // yellow — nearby  (< 2 NM / < 1000 ft)
            3, '#ef4444',   // red    — proximate (< 1 NM / < 500 ft)
            'transparent',  // 0 = distant
          ],
          'circle-opacity': [
            'match', ['get', 'urgency'],
            0, 0,
            0.35,
          ],
          'circle-stroke-color': [
            'match', ['get', 'urgency'],
            1, '#22c55e',
            2, '#eab308',
            3, '#ef4444',
            'transparent',
          ],
          'circle-stroke-width': 1.5,
          'circle-stroke-opacity': [
            'match', ['get', 'urgency'],
            0, 0,
            0.8,
          ],
        },
      },

      // ── Traffic symbols (ADS-B / MLAT via OpenSky) ──────────────────────
      // Data updated every 1 s by useTraffic dead-reckoning loop in MapView.
      // Off by default — turned on via LayerPanel toggle.
      // Icon 'traffic-chevron' is registered in MapView styledata handler.
      {
        id: 'traffic-symbols',
        type: 'symbol',
        source: 'traffic',
        filter: ['!=', ['get', 'onGround'], true],
        layout: {
          visibility: 'none',
          // iconId is pre-computed in MapView using selectTrafficIcon()
          // (category + speed → specific silhouette). Falls back to a0.
          'icon-image': ['coalesce', ['get', 'iconId'], 'traffic-icon-a0'],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 5, 0.6, 9, 0.8, 13, 1],
          'icon-rotate': ['get', 'trackDeg'],
          'icon-rotation-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'text-field': [
            'concat',
            ['coalesce', ['get', 'callsign'], ['get', 'icao24']],
            // Flying with a fix: altitude relative to you (+1.5 = 1,500 ft above).
            // Otherwise (relAltFt absent): the target's own altitude, flight-radar style.
            ['case',
              ['!', ['has', 'relAltFt']],
              ['case',
                ['==', ['typeof', ['get', 'altFt']], 'number'],
                ['concat', '\n', ['to-string', ['*', ['round', ['/', ['get', 'altFt'], 100]], 100]], ' ft'],
                '',
              ],
              ['>', ['get', 'relAltFt'], 0],
              ['concat', '\n+', ['to-string', ['/', ['round', ['/', ['get', 'relAltFt'], 100]], 10]]],
              ['concat', '\n', ['to-string', ['/', ['round', ['/', ['get', 'relAltFt'], 100]], 10]]],
            ],
          ],
          'text-font': ['Noto Sans Medium'],
          'text-size': 10,
          'text-anchor': 'left',
          'text-offset': [1.2, 0],
          'text-allow-overlap': true,
          'text-ignore-placement': true,
          'text-optional': true,
        },
        paint: {
          'icon-opacity': 0.9,
          'text-color': '#ffffff',
          'text-halo-color': '#1e293b',
          'text-halo-width': 1.5,
        },
      },

      // ── Ambient wind-arrows overlay ────────────────────────────────
      // Synoptic-chart-style wind barbs sampled across the
      // viewport (see useWindGrid.ts). Off by default (LAYER_GROUPS 'wind') --
      // opt-in since it drives extra live Open-Meteo fetches on every pan/zoom.
      // Icons 'wind-barb-{0,5,10,...,100}' registered on demand by
      // registerWindBarbIcon() (MapView styleimagemissing handler); the id
      // expression below rounds speedKts to the nearest 5kt bucket that
      // registration function knows about (@open-vfr/shared/windBarb).
      //
      // Rotation: dirDeg is the meteorological "wind FROM" bearing. Unlike
      // the in-flight wind gauge's arrow (which rotates by dirDeg+180 to
      // point where the air is going), a wind barb's shaft points in the
      // FROM direction by international convention -- pilots already read
      // synoptic-chart barbs this way, so rotating by dirDeg directly (no
      // +180) keeps map barbs consistent with that standard, not the gauge.
      {
        id: 'wind-arrows-icon',
        type: 'symbol',
        source: 'wind-grid',
        // Calm (below 3 kt rounds to the 0 kt barb, a ring): nothing to read, so nothing is drawn.
        filter: ['>=', ['get', 'speedKts'], 3],
        layout: {
          visibility: 'none',
          'icon-image': [
            'concat', 'wind-barb-',
            ['to-string', ['max', 0, ['min', 100,
              ['*', ['round', ['/', ['get', 'speedKts'], 5]], 5],
            ]]],
          ],
          'icon-rotate': ['get', 'dirDeg'],
          'icon-rotation-alignment': 'map',
          'icon-anchor': 'bottom',
          // 2026-09-13 UX feedback shrunk this to 0.4-0.8/opacity 0.55 to
          // stop barbs dominating the map -- overcorrected, they became
          // nearly invisible (only the numeric label, with its own white
          // halo, stayed legible). Restored to a readable size; the "don't
          // dominate" goal is now handled by speed-tiered colour
          // (windBarbColorForSpeed: blue/green/amber) rather than by
          // making every barb equally hard to see regardless of strength.
          'icon-size': ['interpolate', ['linear'], ['zoom'], 5, 0.55, 10, 0.85, 14, 1.1],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
        paint: {
          'icon-opacity': 0.9,
        },
      },
      // Deliberately no permanent "Nkt" text layer alongside the barb icon
      // (there used to be one, 'wind-arrows-label') -- the barb shape itself
      // (notch count + speed-tiered colour) already carries the at-a-glance
      // strength read, and a permanent small text label was flagged as hard
      // to read against a varying basemap in a pre-release pass. Exact
      // dir/speed is available on demand instead (tap the icon), not always
      // rendered -- matches the researched convention of a mature
      // synoptic-style wind overlay (feather encodes everything at a
      // glance, exact number is opt-in), not a homegrown choice.
    ],
  }) as unknown as StyleSpecification
}
