/**
 * The aviation GeoJSON files (airspace, obstacles, landmarks, ...) of the ACTIVE countries (view + route + position +
 * home, set by MapScreen), loaded per country and merged: loadTileGeoJson(key) / tileDataSource(key).
 *
 * Per country file: the copy stored on the device first when it is the current version (or nothing newer is known), so
 * a downloaded or auto-saved country costs no network and works offline; else the network, with the stored copy as the
 * fallback when that fails. Parsed files are cached per source, and dropped a few minutes after their country left the
 * active and safety sets (each country's files are several MB parsed; a tour over many countries must not keep them all).
 */

import { onTileManifestChanged, waitForTileManifest } from '@open-vfr/shared/tileManifest'
import { configureDailyUsePlans, invalidateDailyUsePlans } from '@open-vfr/shared/dailyUsePlan'
import { fetchWithRetry } from '@open-vfr/shared/fetchWithRetry'
import {
  countryDatasetFile, getActiveCountries, getSafetyCountries, mergeFeatureCollections, onActiveCountriesChange,
  onSafetyCountriesChange, type DatasetSource,
} from '@open-vfr/shared/countryData'
import { retainRecentCountries } from '@open-vfr/shared/countryScope'
import { TILE_BASE, onTileDataChange, tileFileUrl, tileFileUrlReady, type TileKey as ConfigTileKey } from '../config'

/** A per-country GeoJSON dataset: the tile datasets plus the optional aerodrome details (circuits, areas, holdings). */
export type TileKey = ConfigTileKey | 'aerodromeDetails'
import { currentLocalUri, onDeviceDataChange, readLocalJson } from './offlineCache'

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
  _merged.clear()
})

// ── Per country ──

/** Parsed stored copies, keyed by file URI. Emptied when the device data changes (a save replaces a file in place). */
const _localCache = new Map<string, Promise<GeoJSON.FeatureCollection>>()
onDeviceDataChange(() => { _localCache.clear(); _merged.clear() })

function isFc(v: unknown): v is GeoJSON.FeatureCollection {
  return !!v && Array.isArray((v as GeoJSON.FeatureCollection).features)
}

function loadLocalOnce(fileName: string, uri: string): Promise<GeoJSON.FeatureCollection> {
  let p = _localCache.get(uri)
  if (!p) {
    p = readLocalJson(fileName).then((v) => {
      if (!isFc(v)) throw new Error(`stored ${fileName} is not a FeatureCollection`)
      return v
    })
    p.catch(() => { if (_localCache.get(uri) === p) _localCache.delete(uri) })
    _localCache.set(uri, p)
  }
  return p
}

/** Where one country's file is read from right now: the current stored copy ('L:' + URI) or the network ('R:' + URL). */
function countrySource(cc: string, key: TileKey): string {
  const fileName = countryDatasetFile(cc, key)
  const local = currentLocalUri(fileName)
  return local ? `L:${local}` : `R:${tileFileUrl(fileName)}`
}

/** One country's file (see the module comment for the order). Waits for the manifest first (bounded). */
export async function loadCountryGeoJson(cc: string, key: TileKey): Promise<GeoJSON.FeatureCollection> {
  await waitForTileManifest(TILE_BASE)
  const fileName = countryDatasetFile(cc, key)
  const local = currentLocalUri(fileName)
  if (local) return loadLocalOnce(fileName, local)
  return loadGeoJsonOnce(tileFileUrl(fileName)).catch(async (err: unknown) => {
    const stored = await readLocalJson(fileName)
    if (isFc(stored)) return stored
    throw err
  })
}

// ── Merged over countries ──

/** Merged collections by data key, least recently used first; a few per dataset are kept (each holds every feature of
 *  its set): the map's (active set), the route/position readers' (safety set), and one spare while a set changes. */
const _merged = new Map<string, Promise<GeoJSON.FeatureCollection>>()
const MERGED_PER_DATASET = 3

/** Identifies what loadTileGeoJson(key, countries) returns now: changes when the set, a file version or the local/remote
 *  choice changes. For caches of derived data (airspace index, station list, ...). */
export function tileDataKey(key: TileKey, countries: readonly string[] = getActiveCountries()): string {
  return `${key}|${countries.map(cc => countrySource(cc, key)).join('|')}`
}

/**
 * One dataset for these countries (default: the active set), merged; exact duplicates across countries (a border
 * aerodrome, a shared area in both extracts) dropped. A country whose file fails is skipped with a warning; only when
 * every country fails does it reject. Waits for the manifest first (bounded).
 */
export async function loadTileGeoJson(key: TileKey, countries: readonly string[] = getActiveCountries()): Promise<GeoJSON.FeatureCollection> {
  const set = [...countries]
  if (set.length === 0) return { type: 'FeatureCollection', features: [] }
  await waitForTileManifest(TILE_BASE)
  const mergedKey = tileDataKey(key, set)
  let p = _merged.get(mergedKey)
  if (p) {
    // Most recently used: move to the end, so a set in use is never the one evicted.
    _merged.delete(mergedKey)
    _merged.set(mergedKey, p)
  } else {
    p = Promise.allSettled(set.map(cc => loadCountryGeoJson(cc, key))).then((results) => {
      const ok: GeoJSON.FeatureCollection[] = []
      results.forEach((r, i) => {
        if (r.status === 'fulfilled') ok.push(r.value)
        else console.warn(`[geoJsonCache] ${key} for ${set[i]} failed:`, r.reason)
      })
      if (ok.length === 0) throw new Error(`No ${key} data could be loaded`)
      return mergeFeatureCollections(ok)
    })
    p.catch(() => { if (_merged.get(mergedKey) === p) _merged.delete(mergedKey) })
    _merged.set(mergedKey, p)
    // Bound: drop the oldest merged entries of this dataset beyond MERGED_PER_DATASET (Map keeps insertion order).
    const ofKey = [..._merged.keys()].filter(k => k.startsWith(`${key}|`))
    for (const old of ofKey.slice(0, Math.max(0, ofKey.length - MERGED_PER_DATASET))) _merged.delete(old)
  }
  return p
}

/**
 * One dataset for the SAFETY set (route + position + home, never the view): for readers about the flight -- alerts, the
 * vertical profile, MSA, the pre-flight check. Panning the map does not change it, so their heavy derived work (profile,
 * MSA) is not redone for a set change that does not concern the route. The home country stands in while the set is not
 * known yet (first moments after start).
 */
export function loadSafetyGeoJson(key: TileKey): Promise<GeoJSON.FeatureCollection> {
  const safety = getSafetyCountries()
  return loadTileGeoJson(key, safety.length > 0 ? safety : getActiveCountries())
}

/** A key + loader pair for the shared modules that keep a derived cache (airspace query/index, full rings, stations). */
export function tileDataSource(key: TileKey, countries: readonly string[] = getActiveCountries()): DatasetSource {
  const set = [...countries]
  return { key: tileDataKey(key, set), load: () => loadTileGeoJson(key, set) }
}

/** tileDataSource after the manifest wait, so the key names the versioned URLs (use for cache keys built once). */
export async function tileDataSourceReady(key: TileKey, countries?: readonly string[]): Promise<DatasetSource> {
  await waitForTileManifest(TILE_BASE)
  return tileDataSource(key, countries)
}

// ── Releasing countries no longer in use ──

let _lastSeen: Record<string, number> = {}
const COUNTRY_IN_URL = /\/([a-z]{2})-[^/?]*\.geojson(\?|$)/

/** Country code of a country file URL/URI, or null. */
export function countryOfFileUrl(url: string): string | null {
  return COUNTRY_IN_URL.exec(url)?.[1] ?? null
}

function pruneCountryCaches(): void {
  const r = retainRecentCountries(_lastSeen, [...new Set([...getActiveCountries(), ...getSafetyCountries()])], Date.now())
  _lastSeen = r.lastSeen
  const keep = new Set(r.countries)
  for (const cache of [_geoJsonCache, _localCache]) {
    for (const k of [...cache.keys()]) {
      const cc = countryOfFileUrl(k)
      if (cc && !keep.has(cc)) cache.delete(k)
    }
  }
}
onActiveCountriesChange(pruneCountryCaches)
onSafetyCountriesChange(pruneCountryCaches)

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

// Daily Use Plan of each active country (optional file `<cc>-activation.json`: only a 404 means no plan, while transient network /
// server errors reject so loadDailyUsePlans keeps the last good plans). Network only: the plan changes several times a day, an old
// offline copy would be wrong.
configureDailyUsePlans(async () => {
  const files = await Promise.all(getActiveCountries().map(async (cc) => {
    const url = await tileFileUrlReady(`${cc}-activation.json`)
    const res = await fetchWithRetry(url, { credentials: 'include' })
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
    return await res.json() as unknown
  }))
  return files.filter((f): f is NonNullable<typeof f> => f != null)
})
// onTileDataChange covers both triggers: the active-country set changed, or the tile manifest changed.
onTileDataChange(invalidateDailyUsePlans)
