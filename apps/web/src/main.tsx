// First: creates the Trusted Types policy before any other module touches the DOM.
import './utils/trustedTypes'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import * as maplibregl from 'maplibre-gl'
import { Protocol, PMTiles } from 'pmtiles'
import { loadTileManifest, enableTileManifestPersistence, versionedTileUrl, waitForTileManifest } from '@open-vfr/shared/tileManifest'
import { getActiveCountries, onActiveCountriesChange, countryArchiveFile } from '@open-vfr/shared/countryData'
import { retryPmtiles, warmPmtilesArchives } from './utils/pmtilesRetry'
import { RangeSource } from './utils/rangeSource'
// Imported for their side effect first: they register the caches restored below.
import '@open-vfr/shared/fetchWind'
import '@open-vfr/shared/windForecast'
import { enableCachePersistence } from '@open-vfr/shared/persistedCache'
import { gpsAltitudeIsEllipsoidal } from '@open-vfr/shared/geoid'
import { initGpsAltitudeReference } from '@open-vfr/shared/gpsAltitudeReference'
import { TILES_BASE_URL } from './utils/env'
import './utils/countryData'
import './index.css'
import App from './App.tsx'

// The last manifest is kept in localStorage (a few KB): on a weak or hanging
// connection the app goes on with the stored versions after a short grace
// instead of unversioned URLs (the browser's HTTP cache holds the versioned
// ones). A fresh manifest replaces it on arrival. localStorage can throw on
// access: then no fallback.
try { enableTileManifestPersistence(window.localStorage) } catch { /* no stored fallback */ }
// Earlier versions kept the aviation GeoJSON in a service-worker cache; the web app no longer caches map data (it needs a
// connection for it, see vite.config.ts). Free that storage once; deleting a cache that is not there is a no-op.
if ('caches' in window) void caches.delete('aviation-data').catch(() => undefined)
// Terrain answers with wrong heights (near borders, islands in lakes; see vite.config.ts); now elevation-cache-v3.
if ('caches' in window) for (const old of ['elevation-cache', 'elevation-cache-v2']) void caches.delete(old).catch(() => undefined)
// Fire-and-forget -- fast (a few KB). Fetches that need versioned URLs wait
// for it (bounded) through versionedTileUrlReady / loadCountryGeojson.
void loadTileManifest(TILES_BASE_URL)
// Wind readings survive a reload, so a reload doesn't refetch them from the
// rate-limited Open-Meteo API (see @open-vfr/shared/persistedCache).
// localStorage can throw on access (blocked storage); then caches stay in memory.
try { void enableCachePersistence(window.localStorage) } catch { /* in-memory only */ }
// GPS altitude reference (ellipsoid vs mean sea level): platform default from
// the user agent, verified on the ground and re-checked when the browser
// (user agent) changes -- see @open-vfr/shared/gpsAltitudeReference.
{
  let store: Storage | undefined
  try { store = window.localStorage } catch { /* blocked storage: check per session */ }
  void initGpsAltitudeReference({
    platformDefault: gpsAltitudeIsEllipsoidal({ userAgent: navigator.userAgent }) ? 'ellipsoid' : 'msl',
    environment: navigator.userAgent,
    store,
  })
}
// Suppress the RxDB free-tier promotional log that fires on every DB open.
// The message is printed unconditionally by getRxStorageDexie and is not an error.
const _origLog = console.log
console.log = (...args: unknown[]) => {
  const first = String(args[0] ?? '')
  if (first.includes('RxDB Open Core') || first.includes('rxdb.info/premium')) return
  _origLog.apply(console, args)
}
// Register the PMTiles protocol once at app bootstrap.
// This allows MapLibre to resolve any source URL prefixed with "pmtiles://"
// by reading directly from a .pmtiles archive via HTTP Range requests —
// no tile server required.
const protocol = new Protocol()

// Key extraction mirrors pmtiles' own Protocol.tilev4 (dist/esm/index.js):
// tile requests are "pmtiles://<archiveUrl>/{z}/{x}/{y}", header/style-source
// requests are "pmtiles://<archiveUrl>" verbatim. Must match exactly so we
// evict the same Map key the library used internally.
function pmtilesArchiveKey(url: string): string {
  const tileMatch = url.match(/^pmtiles:\/\/(.+)\/\d+\/\d+\/\d+$/)
  return tileMatch ? tileMatch[1] : url.slice('pmtiles://'.length)
}

// pmtiles' Protocol caches the archive header fetch in a per-URL
// SharedPromiseCache that is only invalidated on an EtagMismatch — a
// transient failure on the very first header fetch (dev-server race, CDN
// blip, the "Wrong magic number" case MapView.tsx already swallows) leaves
// that promise permanently rejected for the lifetime of the page. Every
// subsequent request for that archive fails forever, and the basemap never
// appears until a full reload creates a fresh Protocol/cache. Wrap the
// protocol so a failed request evicts the poisoned PMTiles instance and
// tries again (after 0.4 s, 1.5 s and 4 s: utils/pmtilesRetry.ts), which also
// feeds the "map data is slow / unavailable" notice (MapDataNotice.tsx).
maplibregl.addProtocol('pmtiles', (params, abortController) => {
  const archive = pmtilesArchiveKey(params.url)
  return retryPmtiles(() => {
    // our own source instead of the one the library would make: it checks that an answer is complete (utils/rangeSource.ts)
    if (!protocol.tiles.has(archive)) protocol.add(new PMTiles(new RangeSource(archive)))
    return protocol.tile(params, abortController)
  }, {
    archive,
    signal: abortController.signal,
    evict: () => { protocol.tiles.delete(archive) },
  })
})

// Read the header and root directory of the active countries' vector archives as soon as they are known, so the first
// tile does not wait for them (the basemap is read from object storage, not the edge cache: docs/self-hosting.md).
// Skipped on a metered or offline connection; failures are ignored (the first tile request does the same work).
function warmActiveCountries(): void {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return
  const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData
  if (saveData) return
  const countries = getActiveCountries()
  if (countries.length === 0) return
  void waitForTileManifest(TILES_BASE_URL).then(() => {
    const urls = countries.flatMap(cc =>
      (['basemap', 'landuse'] as const).map(kind => versionedTileUrl(TILES_BASE_URL, countryArchiveFile(cc, kind))))
    return warmPmtilesArchives(protocol, urls, url => new PMTiles(new RangeSource(url)))
  }).catch(() => { /* warm-up is best effort */ })
}
warmActiveCountries()
onActiveCountriesChange(warmActiveCountries)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
