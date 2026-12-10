/**
 * loadGeoJsonOnce: shared load-once cache for the GeoJSON data files
 * (airspace, obstacles, landmarks, ...), keyed by URL.
 */

import { onTileManifestChanged } from '@open-vfr/shared/tileManifest'
import { configureDailyUsePlans, invalidateDailyUsePlans } from '@open-vfr/shared/dailyUsePlan'
import { fetchWithRetry } from '@open-vfr/shared/fetchWithRetry'
import { TILE_BASE, activeCountry, onTileDataChange, tileFileUrl, tileFileUrlReady, tileUrlReady, type TileKey } from '../config'
import { readCachedAssetJson } from './offlineCache'

// ---------------------------------------------------------------------------
// Module-level GeoJSON cache — fetch + JSON.parse each file exactly once per
// app lifetime, not once per component mount (VerticalProfile, the log list's
// events, ...).
//
// Without this, every fresh mount (ruler mode turned on, route planned,
// look-ahead engaged after a route is cleared, etc. — each is a distinct
// branch in MapScreen's render ternary, so switching between them unmounts
// and remounts this component) re-fetched and re-JSON.parsed all the files
// (airspace, obstacles, landmarks) from scratch. `JSON.parse` of a
// several-hundred-KB-to-multi-MB payload runs synchronously on the JS
// thread — with 4 of them in flight together, this stalled the JS thread
// for several seconds, during which every touchable on screen (map controls,
// sheets, etc.) silently ate taps while MapLibre's own native pan/zoom kept
// working fine (it doesn't depend on the JS thread), making the app look
// frozen right after e.g. placing the ruler's second point. Mirrors the
// same load-once module cache pattern already used by
// usePositionAlerts.ts (combined airspace/obstruction/airfield/notification hook).
// ---------------------------------------------------------------------------
const _geoJsonCache = new Map<string, Promise<GeoJSON.FeatureCollection>>()
// Keyed by URL, so a new data version (new ?v=) or another country loads fresh by itself. On a manifest
// change only the entries whose URL is no longer the current one for their file are dropped (an older
// version, or an unversioned fallback URL from a start without the manifest); unchanged files stay parsed.
/** A tile-host URL that is not the current one for its file (an older version, or an unversioned fallback). */
export function isOutdatedTileUrl(url: string): boolean {
  if (!url.startsWith(`${TILE_BASE}/`)) return false
  const fileName = url.slice(TILE_BASE.length + 1).split('?')[0]
  // tileFileUrl, not versionedTileUrl: the URLs in this cache carry the tile host key (?ovk=) when one is configured.
  return tileFileUrl(fileName) !== url
}
onTileManifestChanged(() => {
  for (const url of [..._geoJsonCache.keys()]) if (isOutdatedTileUrl(url)) _geoJsonCache.delete(url)
})

/** One of the active country's data files by its versioned URL (waits for the manifest, see tileUrlReady).
 *  Offline, the downloaded copy (Settings > offline data) is used, see loadTileGeoJsonAt. */
export async function loadTileGeoJson(key: TileKey): Promise<GeoJSON.FeatureCollection> {
  return loadTileGeoJsonAt(key, await tileUrlReady(key))
}

/**
 * `url` (the versioned URL of tile file `key`) from the network, or the downloaded offline copy
 * of that file when the network load fails. Before this the JS-side readers (airspace alerts,
 * the airspace tap lookup, the vertical profile) only ever fetched: in flight without mobile data
 * they had nothing unless the file was fetched before take-off, while the map itself drew from the
 * download. The network still goes first, so a current file wins over an older download.
 */
export function loadTileGeoJsonAt(key: TileKey, url: string): Promise<GeoJSON.FeatureCollection> {
  return loadGeoJsonOnce(url).catch((err: unknown) => {
    const local = readCachedAssetJson(key) as GeoJSON.FeatureCollection | null
    if (local && Array.isArray(local.features)) return local
    throw err
  })
}

/** Per attempt: the server must answer (headers) within this. RN fetch has no timeout of its own: a connected link
 *  that carries no data would hold the load for the OS TCP timeout, and in flight that is no airspace alerts. */
const HEADERS_TIMEOUT_MS = 10_000
/** Per attempt: the whole body (1-3 MB over a slow cell link) must be in within this. Much longer than the headers
 *  limit on purpose: a slow but working link has to be able to finish. */
const BODY_TIMEOUT_MS = 90_000

/** fetch + parse with its own timers per attempt (the headers one is dropped as soon as they arrive). */
async function fetchGeoJsonOnce(url: string): Promise<GeoJSON.FeatureCollection> {
  const ctrl = new AbortController()
  let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => ctrl.abort(), HEADERS_TIMEOUT_MS)
  try {
    const res = await fetch(url, { credentials: 'include', signal: ctrl.signal })
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => ctrl.abort(), BODY_TIMEOUT_MS)
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
    return await res.json() as GeoJSON.FeatureCollection
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export function loadGeoJsonOnce(url: string): Promise<GeoJSON.FeatureCollection> {
  let p = _geoJsonCache.get(url)
  if (!p) {
    // Two attempts, each with its own timers; a failed first one is repeated after a short pause.
    p = fetchGeoJsonOnce(url).catch(async (err) => {
      await new Promise((r) => setTimeout(r, 800))
      return fetchGeoJsonOnce(url).catch(() => { throw err })
    })
    p.catch(() => { if (_geoJsonCache.get(url) === p) _geoJsonCache.delete(url) })   // allow retry on next mount if it failed
    _geoJsonCache.set(url, p)
  }
  return p
}

// Daily Use Plan of the active country (optional file `<cc>-activation.json`: only a 404 means no plan, while transient network /
// server errors reject so loadDailyUsePlans keeps the last good plans). Network only: the plan changes several times a day, an old
// offline copy would be wrong.
configureDailyUsePlans(async () => {
  const url = await tileFileUrlReady(`${activeCountry()}-activation.json`)
  const res = await fetchWithRetry(url, { credentials: 'include' })
  if (res.status === 404) return []
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  return [await res.json() as unknown]
})
onTileDataChange(invalidateDailyUsePlans)
