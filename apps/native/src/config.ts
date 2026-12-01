/**
 * Server and tile configuration.
 *
 * In development the React Native Metro server runs on your workstation.
 * The aviation data is served by the web Vite dev server (port 5173).
 */
import { layers, LIGHT } from '@protomaps/basemaps'
import type { StyleSpecification } from '@maplibre/maplibre-gl-style-spec'

import { Platform } from 'react-native'
import { versionedTileUrl, waitForTileManifest, onTileManifestChanged } from '@open-vfr/shared/tileManifest'
import { addTileKey, parseTileKey } from '@open-vfr/shared/tileKey'
import {
  getActiveCountries, countryDatasetFile, countryArchiveFile, onActiveCountriesChange, type CountryDataset,
} from '@open-vfr/shared/countryData'
import { DEFAULT_REGION_CODE } from '@open-vfr/shared/regions'
import { ACTIVE_ENVIRONMENT, STAGING } from './environment'

const devBase =
  Platform.OS === 'android'
    // adb reverse tcp:5200 tcp:5200 (see build:android:device) forwards the
    // device's localhost:5200 to the host workstation — no LAN IP needed,
    // and unlike a hardcoded LAN IP this never goes stale when the
    // workstation reconnects to Wi-Fi and gets a new address.
    ? (process.env.EXPO_PUBLIC_API_BASE_ANDROID ?? 'http://localhost:5200')
    : 'http://localhost:5200'

// Staging (environment.ts) replaces the production/dev bases below when it is
// the active environment. Read once at startup: switching takes effect at the
// next app start.
const isStaging = ACTIVE_ENVIRONMENT === 'staging'

/** Base URL of the open-vfr API server (auth, weather, NOTAM). Override via EXPO_PUBLIC_API_BASE
 *  (EXPO_PUBLIC_STAGING_API_BASE when the staging environment is active). */
export const API_BASE: string = isStaging
  ? STAGING.apiBase
  : (process.env.EXPO_PUBLIC_API_BASE ?? '') || devBase

/** Base URL for static GeoJSON tile files (served by Vite in dev, nginx in prod).
 *  Defaults to `${API_BASE}/tiles` (matches the local Docker/Vite dev
 *  server's /tiles/* route) when unset. Production always sets
 *  EXPO_PUBLIC_TILE_BASE explicitly to the bare object-storage tile
 *  bucket domain (no /tiles suffix -- files sit at the bucket root there).
 *  Override via EXPO_PUBLIC_TILE_BASE. */
export const TILE_BASE: string =
  (isStaging && STAGING.tileBase) ||
  (process.env.EXPO_PUBLIC_TILE_BASE ?? '') || `${API_BASE}/tiles`

/** Optional tile host access key (EXPO_PUBLIC_TILE_KEY). One key, added as `?ovk=`
 *  to the URLs of whichever tile host is active (TILE_BASE: the default one, or
 *  the staging backend's own EXPO_PUBLIC_STAGING_TILE_BASE, which then has to
 *  accept the same key). A tile host that only serves its own apps lets this
 *  app through with it; see @open-vfr/shared/tileKey. Unset = URLs unchanged.
 *  Not a secret (it ships in the app); it can be rolled. A malformed value is
 *  ignored with a warning here, so it is also checked where nobody can miss it:
 *  at build time (app.config.js) and in the screenshot pre-check
 *  (.maestro/check-data-hosts.sh). */
export const TILE_KEY: string = parseTileKey(process.env.EXPO_PUBLIC_TILE_KEY, (m) => console.warn(`[config] ${m}`))

/** Versioned (?v=) and keyed (?ovk=) URL of a file on the tile host. Every
 *  tile URL handed to MapLibre must come from here: MapLibre Native fetches
 *  those itself, so the fetch wrapper (src/tileKeyFetch.ts) never sees them. */
export function tileFileUrl(fileName: string): string {
  return addTileKey(versionedTileUrl(TILE_BASE, fileName), TILE_KEY)
}

/** tileFileUrl() for code about to FETCH the file: waits for the tile manifest first
 *  (bounded, see waitForTileManifest), so the URL is versioned. */
export async function tileFileUrlReady(fileName: string): Promise<string> {
  await waitForTileManifest(TILE_BASE)
  return tileFileUrl(fileName)
}

/** The active country's aerodrome details file (optional: a 404 just means no details). */
export function aerodromeDetailsUrl(country: string = activeCountry()): string {
  return tileFileUrl(`${country}-aerodrome-details.geojson`)
}

/** Optional URL of the operator notices document (planned maintenance,
 *  outages; @open-vfr/shared/systemMessages), hosted apart from the api so it
 *  stays reachable when the api is down. Empty = no notices.
 *  EXPO_PUBLIC_STATUS_URL (EXPO_PUBLIC_STAGING_STATUS_URL on the second backend). */
export const STATUS_URL: string = isStaging
  ? STAGING.statusUrl
  : (process.env.EXPO_PUBLIC_STATUS_URL ?? '').trim()

/** Optional public site origin hosting the privacy policy (`/privacy`) and
 *  terms (`/terms`), linked from the login screen footer. When unset the
 *  footer links are hidden. Set via EXPO_PUBLIC_SITE_BASE (no trailing slash). */
export const SITE_BASE: string = (process.env.EXPO_PUBLIC_SITE_BASE ?? '').replace(/\/+$/, '')

/**
 * Base URL for the OpenSky traffic endpoints (/api/traffic/*).
 *
 * Defaults to API_BASE, but you should override this explicitly in most
 * self-hosted setups: the traffic poller typically runs against a single
 * OpenSky account with a tight daily credit quota (see apps/api/src/traffic.ts).
 * Running a second independent poller from local dev would silently
 * double-burn that account's quota using the same OpenSky credentials.
 * Local dev should read live traffic from an already-running poller
 * instead of starting its own, unless you've configured a separate OpenSky
 * account for the local docker-compose `api` service.
 * Override via EXPO_PUBLIC_TRAFFIC_BASE.
 */
export const TRAFFIC_BASE: string = isStaging
  ? STAGING.trafficBase || API_BASE
  : (process.env.EXPO_PUBLIC_TRAFFIC_BASE ?? '') || API_BASE

/**
 * GeoJSON tile URLs — same files served by the web project.
 *
 * TILE_BASE is expected to be the *complete* base (including any path
 * segment the host needs), same convention as web's TILES_BASE_URL --
 * no extra path segment is appended here. Local dev's default TILE_BASE
 * (devBase, below) already includes the trailing /tiles it needs; in
 * production TILE_BASE should be set to the bare object-storage tile
 * bucket domain (files live at its bucket root, no /tiles/ prefix -- see
 * docs/self-hosting.md). A hardcoded /tiles/ segment here used to
 * silently 404 every tile fetch against a real production tile bucket,
 * since it only ever got exercised against local dev hosts that happen to
 * route /tiles/* themselves.
 */
const TILE_DATASETS = [
  'airspace', 'aerodromes', 'navaids', 'waypoints', 'runways',
  'runwayThresholds', 'obstacles', 'landmarks', 'lakes', 'aeroways',
] as const satisfies readonly CountryDataset[]
export type TileKey = typeof TILE_DATASETS[number]

/** The active country (Settings; one at a time -- see hooks/useCountries.ts). */
export function activeCountry(): string {
  return getActiveCountries()[0] ?? DEFAULT_REGION_CODE
}

/** Per-country file names for the active country, e.g. airspace -> 'no-airspace.geojson'. */
export function tileFilenames(country: string = activeCountry()): Record<TileKey, string> {
  const out = {} as Record<TileKey, string>
  for (const k of TILE_DATASETS) out[k] = countryDatasetFile(country, k)
  return out
}

/**
 * BUG FIX: this used to be a plain top-level const object of unversioned
 * URLs, computed once at module import time -- meaning even after adding
 * loadTileManifest()/versionedTileUrl() support below, a const object would
 * have permanently frozen in whatever it resolved to at first import
 * (almost always before the manifest fetch in index.js resolves). Web's
 * equivalent (map-style.ts) avoids this because getMapStyle() is already a
 * function called lazily at map-mount time, well after main.tsx kicks off
 * loadTileManifest(). TILE_URLS is now a function for the same reason --
 * call sites (AviationMap.tsx's getResolvedTileUrls(), offlineCache.ts)
 * call it at component-mount/download time instead of import time, by
 * which point the manifest has almost always already resolved. Falls back
 * to a plain unversioned URL gracefully if it hasn't (see versionedTileUrl's
 * own doc comment) -- never breaks a fetch, just risks a stale CDN cache
 * entry in that narrow first-launch window, exactly like web.
 *
 * BUG FOUND LIVE (device): with no versioning at all, a stale CDN/OkHttp
 * cache entry for se-obstacles.geojson kept serving pre-fix obstacle
 * classification data indefinitely after the pipeline's classifier was
 * fixed and the file was re-uploaded to R2 -- web (already versioned)
 * picked up the fix immediately, native did not, despite fetching the exact
 * same underlying R2 object.
 */
export function getTileUrls(): Record<TileKey, string> {
  const names = tileFilenames()
  const out = {} as Record<TileKey, string>
  for (const k of TILE_DATASETS) out[k] = tileFileUrl(names[k])
  return out
}

/**
 * The remote URL of one of the active country's data files, for code about
 * to FETCH it. getTileUrls() is synchronous and returns the bare,
 * unversioned URL until manifest.json has loaded, and most data hooks fetch
 * right at mount, i.e. before it has: a cache that kept those unversioned
 * responses served weeks-old data. This waits for the manifest first
 * (bounded: waitForTileManifest's timeout, so a slow or failed manifest
 * never blocks) and then returns the versioned URL, or the unversioned one
 * as the fallback. Use this (or fetchTile) for every tile fetch.
 */
export async function tileUrlReady(key: TileKey): Promise<string> {
  await waitForTileManifest(TILE_BASE)
  return getTileUrls()[key]
}

/** fetch() of one of the active country's data files by its versioned URL (see tileUrlReady). */
export async function fetchTile(key: TileKey, init?: RequestInit): Promise<Response> {
  return fetch(await tileUrlReady(key), init)
}

/**
 * Runs `reset` whenever data loaded earlier may be outdated: the active
 * country changed, or the tile manifest changed (new data, or the first
 * manifest after a start that had to go on with unversioned URLs). Hooks use
 * it as a reload trigger (utils/tileDerived useTileDataTick); caches keyed by
 * versioned URL then reload only the files whose URL changed. Returns an
 * unsubscribe function.
 */
export function onTileDataChange(reset: () => void): () => void {
  const offCountry = onActiveCountriesChange(() => reset())
  const offManifest = onTileManifestChanged(reset)
  return () => { offCountry(); offManifest() }
}

/**
 * Landuse PMTiles URL — retired from Postgres/Martin (was
 * a Martin MVT endpoint, `/martin/landuse_tiles/{z}/{x}/{y}?country=SE`), now a static
 * per-country .pmtiles file from object storage, same pattern as
 * `createProtomapsStyle`'s basemap.pmtiles below. See
 * apps/web/src/styles/map-style.ts `getLanduseSource()` and
 * docs/self-hosting.md.
 *
 * MapLibre Native 11+'s <VectorSource> accepts a `url` prop directly
 * (TileJSON/pmtiles), same as the `tiles` array it replaces here — no
 * separate protocol registration needed beyond what basemap.pmtiles already
 * requires.
 */
export function getLandusePmtilesUrl(): string {
  return `pmtiles://${tileFileUrl(countryArchiveFile(activeCountry(), 'landuse'))}`
}

/**
 * Relief hillshade raster-dem PMTiles (Terrarium encoding), same static file
 * generated by scripts/hillshade_to_pmtiles.sh and shipped alongside
 * basemap.pmtiles / se-landuse.pmtiles. Wired into AviationMap.tsx via
 * <RasterDEMSource>/<Layer type="hillshade"> (toggle: MapDisplaySheet's
 * Terrain section, LayerState.hillshade) and offlineCache.ts's optional
 * asset list. Verified supported on both platforms at the native binary
 * level, not just the JS type declarations — see AGENTS.md MapLibre RN
 * gotchas.
 */
export function getHillshadePmtilesUrl(): string {
  return `pmtiles://${tileFileUrl(countryArchiveFile(activeCountry(), 'hillshade'))}`
}

/**
 * Vector contour-line PMTiles (source-layer 'contours', `elev_m` property),
 * same static file generated by scripts/contours_to_pmtiles.sh. Unlike
 * HILLSHADE_PMTILES_URL above, actual <VectorSource>/<Layer type="line">
 * + <Layer type="symbol"> wiring in the native map component is NOT yet
 * done — config wired for offline caching only so far.
 */
export function getContoursPmtilesUrl(): string {
  return `pmtiles://${tileFileUrl(countryArchiveFile(activeCountry(), 'contours'))}`
}

/** ESRI World Imagery — free XYZ satellite tiles, no API key. */
export const SATELLITE_STYLE = {
  version: 8 as const,
  // Aviation overlays (airspace labels, aerodrome names, symbol text) need glyphs and the sprite on every basemap. Without
  // them the style has no font URL, MapLibre logs "Unable to parse resourceUrl" and those symbol layers draw nothing.
  glyphs: 'https://cdn.jsdelivr.net/gh/protomaps/basemaps-assets@main/fonts/{fontstack}/{range}.pbf',
  sprite: 'https://cdn.jsdelivr.net/gh/protomaps/basemaps-assets@main/sprites/v4/light',
  sources: {
    satellite: {
      type: 'raster' as const,
      tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
      tileSize: 256,
      maxzoom: 18,
      attribution: 'Tiles © Esri',
    },
  },
  layers: [{ id: 'satellite', type: 'raster' as const, source: 'satellite' }],
  // No fade/transition: see getProtomapsStyle in AviationMap.tsx.
  transition: { duration: 0, delay: 0 },
}

/**
 * Protomaps basemap style — identical to the web PWA.
 * Tiles are served from the Vite dev server (same PMTiles file).
 * In production, TILE_BASE points to the hosted server.
 *
 * MapLibre Native 11+ supports pmtiles:// natively.
 * URL format: pmtiles://<http(s)-url-of-pmtiles-file>
 */
export function createProtomapsStyle(pmtilesOverrideUrl?: string, overviewOverrideUrl?: string): StyleSpecification {
  const pmtilesUrl = `pmtiles://${pmtilesOverrideUrl ?? tileFileUrl(countryArchiveFile(activeCountry(), 'basemap'))}`
  // Shared low-zoom (z0-6) Europe-wide overview -- single file, built once,
  // NOT country-specific (unlike basemap.pmtiles, now country-bbox z7-12
  // detail only -- see docs/self-hosting.md). Never affected by
  // pmtilesOverrideUrl (dev-server local-file override applies only to the
  // detail archive). Kept in sync with apps/web/src/styles/map-style.ts's
  // identical split -- see that file's own comment for the full rationale
  // (previously bare gray canvas past the country bbox edge, with regional
  // NOTAM pins still rendering there independent of basemap coverage).
  const overviewUrl = `pmtiles://${overviewOverrideUrl ?? tileFileUrl('europe-overview.pmtiles')}`
  return {
    version: 8,
    // BUG FIX (found live on device): raw protomaps.github.io (GitHub Pages)
    // hit a transient DNS resolution failure ("Unable to resolve host
    // protomaps.github.io: No address associated with hostname", confirmed
    // via MapLibre Native's own console error), causing glyph ranges to fail
    // loading mid-session -- symbol text with missing glyphs renders garbled/
    // partially blank, which looked like something drawing over map labels.
    // jsDelivr's GitHub CDN mirror serves the identical files (same repo,
    // verified byte-identical response) over a proper global CDN with much
    // better DNS/edge reliability than GitHub Pages directly. Same content,
    // same license (protomaps/basemaps-assets is open). Matches web's
    // map-style.ts (kept in sync -- see that file's own comment).
    // TODO(pipeline): fully self-host fonts+sprites on the tile host
    // instead, matching basemap.pmtiles/landuse/hillshade/contours' existing
    // no-external-runtime-dependency pattern -- this mirror swap is a stopgap.
    glyphs:  'https://cdn.jsdelivr.net/gh/protomaps/basemaps-assets@main/fonts/{fontstack}/{range}.pbf',
    sprite:  'https://cdn.jsdelivr.net/gh/protomaps/basemaps-assets@main/sprites/v4/light',
    sources: {
      protomaps: {
        type:        'vector',
        url:         pmtilesUrl,
        attribution: '<a href="https://protomaps.com">Protomaps</a> © <a href="https://openstreetmap.org">OpenStreetMap</a>',
      } as StyleSpecification['sources'][string],
      'protomaps-overview': {
        type:        'vector',
        url:         overviewUrl,
        maxzoom:     6,
        attribution: '<a href="https://protomaps.com">Protomaps</a> © <a href="https://openstreetmap.org">OpenStreetMap</a>',
      } as StyleSpecification['sources'][string],
    },
    layers: [
      // Painted first (bottom) so it only shows through past the detail
      // source's country bbox / below its z7 floor. 'ov-' id prefix avoids
      // collisions -- two vector sources can't share layer ids in one style.
      ...(layers('protomaps-overview', LIGHT, { lang: 'sv' }) as StyleSpecification['layers']).map(
        (l) => ({ ...l, id: `ov-${l.id}`, maxzoom: 7 }),
      ),
      // BUG FIX: the detail layer set's own unprefixed 'background' layer
      // (type:'background', no zoom restriction by default) paints a flat
      // opaque colour across the ENTIRE viewport unconditionally at every
      // zoom -- confirmed live on web (identical style construction) that
      // it silently painted solid grey over all correctly-rendering 'ov-'
      // overview layers underneath it, despite those genuinely having real
      // features (queryRenderedFeatures confirmed non-empty). minzoom:7
      // matches the detail source's own real data floor -- 'ov-background'
      // (maxzoom:7) already covers the base background role below that.
      ...(layers('protomaps', LIGHT, { lang: 'sv' }) as StyleSpecification['layers']).map(
        (l) => (l.id === 'background' ? { ...l, minzoom: 7 } : l),
      ),
    ],
  }
}

/** Default map centre — Sweden */
export const DEFAULT_CENTER: [number, number] = [17.0, 62.0]  // [lng, lat]
export const DEFAULT_ZOOM = 5

/** Airspace ceiling default (FL095 = 9,500 ft) */
export const DEFAULT_AIRSPACE_CEILING_FT = 9_500
