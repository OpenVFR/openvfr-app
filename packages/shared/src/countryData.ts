/**
 * Per-country aviation data, merged across the active countries.
 *
 * The data pipeline publishes one file per country and dataset
 * (`<cc>-airspace.geojson`, `<cc>-aerodromes.geojson`, ...). Every consumer
 * that used to fetch Sweden's file now calls loadCountryGeojson(kind),
 * which fetches that dataset for every active country and merges the
 * features into one FeatureCollection, so map layers, lookups, warnings and
 * search work across all selected countries without each caller looping
 * over countries itself.
 *
 * Shared by web and native. Each platform calls configureCountryData() once
 * at startup with how to turn a file name into a URL (manifest-versioned
 * remote URL, or a cached local file on native) and keeps the active list
 * current with setActiveCountries() (from the Settings selection).
 */
import type { Feature, FeatureCollection } from 'geojson'
import { DEFAULT_REGION_CODES } from './regions'
import { getCachedTileManifest } from './tileManifest'

export type CountryDataset =
  | 'airspace' | 'aerodromes' | 'navaids' | 'waypoints' | 'runways'
  | 'runwayThresholds' | 'obstacles' | 'landmarks' | 'water' | 'lakes' | 'aeroways' | 'aerodromeDetails'
  | 'aerodromesPreview' | 'aerodromeDetailsPreview' | 'charts' | 'chartsPreview'

const SUFFIX: Record<CountryDataset, string> = {
  airspace:         'airspace.geojson',
  aerodromes:       'aerodromes.geojson',
  navaids:          'navaids.geojson',
  waypoints:        'waypoints.geojson',
  runways:          'runways.geojson',
  runwayThresholds: 'runway-thresholds.geojson',
  obstacles:        'obstacles.geojson',
  landmarks:        'landmarks.geojson',
  water:            'water.geojson',   // every lake: no app reads it (admin dataset status, older native builds' offline download)
  // Large lakes only, simplified (a few hundred KB): what the glide check needs, instead of `water`.
  lakes:            'lakes.geojson',
  aeroways:         'aeroways.geojson',
  // Circuits, noise-sensitive areas, holdings and club-map features (experimental, may be absent): see aerodromeDetails.ts.
  aerodromeDetails: 'aerodrome-details.geojson',
  // The same two files with every airfield's unreviewed curated values too (marked). Only admins can switch them on (the app's
  // Settings); never the core map behaviour reads them, only the informational layer.
  aerodromesPreview: 'aerodromes.preview.geojson',
  aerodromeDetailsPreview: 'aerodrome-details.preview.geojson',
  // The official-charts indexes (not GeoJSON: read with the charts loader, not loadCountryGeojson). `charts` = the released airfields'
  // charts, what every user reads; `chartsPreview` = every airfield's, read by an admin session that switched on unreviewed data.
  // Like the preview GeoJSON files it is published on the tile host, so anyone who knows the URL can read it: the switch is a view
  // choice and the chart document endpoint only serves unreleased charts to admins; it is not secrecy. (Renamed from `charts.json`:
  // a deployment still publishing the old name has no charts until it publishes these two.)
  charts: 'charts.public.json',
  chartsPreview: 'charts.preview.json',
}

export type CountryArchive = 'basemap' | 'landuse' | 'hillshade' | 'contours'

/** File name of one country's dataset, e.g. ('se', 'runwayThresholds') -> 'se-runway-thresholds.geojson'. */
export function countryDatasetFile(country: string, kind: CountryDataset): string {
  return `${country}-${SUFFIX[kind]}`
}

/**
 * TEMPORARY, until the multi-country app reaches production (`release`): the archives the multi-country pipeline builds
 * differently under the SAME name -- basemap and landuse cut at the border partition, hillshade whose relief fades inside a
 * served neighbour -- are published as `next-<cc>-<kind>.pmtiles`, so the production single-country app (same tile host)
 * keeps the files it was made for while `main` (staging) tests the new ones. Read when the manifest lists one, else the
 * plain name (not published yet). At the release: set the prefix to '' here and in openvfr-infra
 * scripts/published_names.py (+ NEXT_PREFIX in its shell scripts), and publish the next- files under the plain names.
 */
export const NEXT_ARCHIVE_PREFIX = 'next-'
const NEXT_ARCHIVES: ReadonlySet<CountryArchive> = new Set<CountryArchive>(['basemap', 'landuse', 'hillshade'])

/** File name of one country's PMTiles archive, e.g. ('se', 'basemap') -> 'se-basemap.pmtiles' (or its next- twin, above). */
export function countryArchiveFile(country: string, kind: CountryArchive): string {
  const plain = `${country}-${kind}.pmtiles`
  if (!NEXT_ARCHIVE_PREFIX || !NEXT_ARCHIVES.has(kind)) return plain
  const next = `${NEXT_ARCHIVE_PREFIX}${plain}`
  return getCachedTileManifest()?.files?.[next] ? next : plain
}

/** The heavy point/line datasets also published as PMTiles for display (pipeline point_tiles.py; source layer = kind). */
export type CountryPointTiles = 'obstacles' | 'landmarks' | 'aeroways'

/**
 * Every per-country display archive of a dataset (source layer = kind): the heavy point/line datasets above and the
 * airspace (pipeline airspace_tiles.py, z4-10; an airspace several countries publish is in ONE of their archives -- the
 * first in alphabetical order -- so it is never drawn twice). The GeoJSON files stay for alerts, profile and taps.
 */
export type CountryDisplayTiles = CountryPointTiles | 'airspace'

/** File name of one country's display tiles of a dataset, e.g. ('de', 'obstacles') -> 'de-obstacles.pmtiles'. */
export function countryPointTilesFile(country: string, kind: CountryDisplayTiles): string {
  return `${country}-${kind}.pmtiles`
}

/** File name of one country's grid-maximum-elevation file, e.g. 'se' -> 'se-mef.mef' (see infra scripts/mef_format.py). */
export function countryMefFile(country: string): string {
  return `${country}-mef.mef`
}

/**
 * The files the curation publish step uploads: preview aerodromes, public and preview
 * details, public and preview charts. (The public aerodromes file is the normal `aerodromes` dataset.) They have no
 * data_loads row or refresh job, so the admin's file table must list them as expected.
 */
export function countryCuratedFiles(country: string): string[] {
  return [
    `${country}-aerodrome-details.geojson`, `${country}-aerodrome-details.preview.geojson`,
    `${country}-aerodromes.preview.geojson`,
    `${country}-charts.public.json`, `${country}-charts.preview.json`,
  ]
}

export interface CountryDataConfig {
  /** File name -> URL to fetch (e.g. manifest-versioned tile URL, or a local file URI). */
  resolveUrl: (fileName: string) => string
  /** Optional fetch override (tests, platform quirks). Defaults to global fetch + json(). */
  fetchJson?: (url: string) => Promise<unknown>
  /**
   * Resolves once resolveUrl() returns final URLs (web: the tile manifest has loaded, or its bounded wait ran out). Awaited
   * before every load, so no file is fetched from an unversioned URL just because the manifest was still on its way. Must
   * never reject or hang without bound.
   */
  whenReady?: () => Promise<void>
}

let _config: CountryDataConfig | null = null
let _active: string[] = [...DEFAULT_REGION_CODES]
const _listeners = new Set<(countries: string[]) => void>()
const _cache = new Map<string, Promise<FeatureCollection>>()
/** One entry per file URL: a file is fetched once, whatever set of countries it is merged into (panning across a border
 *  loads only the newly visible country). */
const _fileCache = new Map<string, Promise<FeatureCollection | null>>()
let _served: string[] = [...DEFAULT_REGION_CODES]
const _servedListeners = new Set<(countries: string[]) => void>()

export function configureCountryData(config: CountryDataConfig): void {
  _config = config
  _cache.clear()
  _fileCache.clear()
}

/**
 * Every country the deployment serves (no country picker: the active set is derived from what the map shows, the route
 * and the own position, see ./countryScope). Search-like features (find an aerodrome, flight logs) load all of these.
 */
export function getServedCountries(): string[] {
  return _served
}

export function setServedCountries(countries: readonly string[]): void {
  const next = [...new Set(countries.map(c => c.toLowerCase()))].sort()
  if (next.length === 0 || next.join(',') === _served.join(',')) return
  _served = next
  _servedListeners.forEach(l => l(next))
}

export function onServedCountriesChange(listener: (countries: string[]) => void): () => void {
  _servedListeners.add(listener)
  return () => { _servedListeners.delete(listener) }
}

/** Countries whose data is loaded and shown. Sorted, de-duplicated. */
export function getActiveCountries(): string[] {
  return _active
}

/** Stable string for the active set, for React deps / cache keys. */
export function activeCountriesKey(): string {
  return _active.join(',')
}

export function setActiveCountries(countries: readonly string[]): void {
  const next = [...new Set(countries)].sort()
  if (next.join(',') === _active.join(',')) return
  _active = next
  _listeners.forEach(l => l(next))
}

export function onActiveCountriesChange(listener: (countries: string[]) => void): () => void {
  _listeners.add(listener)
  return () => { _listeners.delete(listener) }
}

// The SAFETY set: the countries of the own position, the route and the home country (never the view). A subset of the
// active set. What has to work without a connection: native keeps these countries' aviation files on the device, and
// the pre-flight check looks at them. It changes rarely (a new route, crossing a border), unlike the view.
let _safety: string[] = []
const _safetyListeners = new Set<(countries: string[]) => void>()

export function getSafetyCountries(): string[] {
  return _safety
}

export function setSafetyCountries(countries: readonly string[]): void {
  const next = [...new Set(countries.map(c => c.toLowerCase()))].sort()
  if (next.join(',') === _safety.join(',')) return
  _safety = next
  _safetyListeners.forEach(l => l(next))
}

export function onSafetyCountriesChange(listener: (countries: string[]) => void): () => void {
  _safetyListeners.add(listener)
  return () => { _safetyListeners.delete(listener) }
}

/**
 * One dataset for the safety set (route + position + home), for readers about the flight (profile, MSA, obstacle and
 * airspace warnings): panning the map neither reloads it nor pulls in the countries in view (a view touching Germany
 * pulled its 20 MB of obstacles and landmarks into every such reader). The active set stands in while no safety set is
 * known yet (the first moments after start).
 */
export function loadSafetyCountryGeojson(kind: CountryDataset): Promise<FeatureCollection> {
  return loadCountryGeojson(kind, _safety.length > 0 ? _safety : _active)
}

/**
 * Drops the cached datasets loaded from a URL that is no longer the current one for its file (an older version, or an
 * unversioned fallback from a start without the manifest), so the next load fetches them again; unchanged files stay
 * cached. The platform wiring calls it when the tile manifest changes.
 */
export function invalidateCountryData(): void {
  if (!_config) { _cache.clear(); _fileCache.clear(); return }
  for (const u of [..._fileCache.keys()]) {
    const file = (u.split('?')[0] ?? '').split('/').pop() ?? ''
    if (countryFileUrl(file) !== u) _fileCache.delete(u)
  }
  for (const key of [..._cache.keys()]) {
    const urls = key.split('|').slice(1)
    const fileOf = (u: string) => (u.split('?')[0] ?? '').split('/').pop() ?? ''
    if (urls.some(u => countryFileUrl(fileOf(u)) !== u)) _cache.delete(key)
  }
}

/** URL of one country file via the configured resolver. Synchronous: may not be final yet; fetch with countryFileUrlReady(). */
export function countryFileUrl(fileName: string): string {
  if (!_config) throw new Error('configureCountryData() has not been called')
  return _config.resolveUrl(fileName)
}

/** Waits until the configured URLs are final (see CountryDataConfig.whenReady). Rejects only when configureCountryData()
 *  has not been called (a setup error, like countryFileUrl's throw); a whenReady failure never rejects. */
export function countryDataReady(): Promise<void> {
  if (!_config) return Promise.reject(new Error('configureCountryData() has not been called'))
  return _config.whenReady ? _config.whenReady().catch(() => undefined) : Promise.resolve()
}

/** URL of one country file for fetching it: waits for final URLs first (see CountryDataConfig.whenReady). */
export async function countryFileUrlReady(fileName: string): Promise<string> {
  await countryDataReady()
  return countryFileUrl(fileName)
}

async function fetchJson(url: string): Promise<unknown> {
  if (_config?.fetchJson) return _config.fetchJson(url)
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  return res.json()
}

// Countries' extracts can overlap at borders (shared airspace, border
// aerodromes). Same geometry + same identifying property = same feature.
// The cheap part (id + limits + the geometry's first position) is compared first; the geometry is serialised only when
// that collides, which is rare (serialising every airspace polygon of every country on each merge cost the JS thread for
// nothing). The first position matters: obstacles and landmarks mostly have no id and share names ("Wind turbine"), so
// without it tens of thousands of them fell into a few keys and each was compared with all the others -- DE + DK + SE
// obstacles (48k) froze the native JS thread for minutes.
function cheapKey(f: Feature): string {
  const p = (f.properties ?? {}) as Record<string, unknown>
  const id = p['icao'] ?? p['id'] ?? p['name'] ?? ''
  return `${String(id)}|${p['lower_ft'] ?? ''}|${p['upper_ft'] ?? ''}|${f.geometry?.type ?? ''}|${firstPosition(f.geometry)}`
}

function firstPosition(g: Feature['geometry'] | null | undefined): string {
  if (!g || g.type === 'GeometryCollection') return ''
  let c: unknown = g.coordinates
  while (Array.isArray(c) && Array.isArray(c[0])) c = c[0]
  return Array.isArray(c) ? `${c[0]},${c[1]}` : ''
}

/** Concatenate FeatureCollections, dropping exact duplicates (same id/name, limits and geometry). */
export function mergeFeatureCollections(collections: readonly FeatureCollection[]): FeatureCollection {
  if (collections.length === 1) return collections[0]!
  // cheap key -> features kept with it, and their serialised geometry once needed
  const seen = new Map<string, { f: Feature; geom?: string }[]>()
  const features: Feature[] = []
  for (const fc of collections) {
    for (const f of fc.features) {
      const k = cheapKey(f)
      const same = seen.get(k)
      if (!same) { seen.set(k, [{ f }]); features.push(f); continue }
      const geom = JSON.stringify(f.geometry)
      if (same.some(s => (s.geom ??= JSON.stringify(s.f.geometry)) === geom)) continue
      same.push({ f, geom })
      features.push(f)
    }
  }
  return { type: 'FeatureCollection', features }
}

/**
 * One dataset for the given countries (default: the active ones), merged.
 * Waits for final URLs first (CountryDataConfig.whenReady), so the very
 * first loads after start use the manifest-versioned URLs too. Cached per
 * resolved URL set, so a data update (new manifest version) or a different
 * country selection loads fresh data; invalidateCountryData() empties the
 * cache when the manifest changes. A country whose file
 * fails to load is skipped (logged); only if every country fails does the
 * promise reject.
 */
export async function loadCountryGeojson(
  kind: CountryDataset,
  countries: readonly string[] = _active,
): Promise<FeatureCollection> {
  const snapshot = [...countries]
  await countryDataReady()
  return loadResolved(kind, snapshot)
}

/** One file, cached by URL; a failed or malformed load is not cached (the next call retries). */
function loadFile(url: string): Promise<FeatureCollection | null> {
  let p = _fileCache.get(url)
  if (!p) {
    p = fetchJson(url).then(v => (v && Array.isArray((v as FeatureCollection).features) ? (v as FeatureCollection) : null))
    p.then(v => { if (v === null && _fileCache.get(url) === p) _fileCache.delete(url) },
      () => { if (_fileCache.get(url) === p) _fileCache.delete(url) })
    _fileCache.set(url, p)
  }
  return p
}

/**
 * Fetches these countries' files of these datasets into the per-file cache without merging or showing them, so a later
 * loadCountryGeojson that includes them only merges (the map prefetches the countries near the view). Never rejects: a
 * failed file is not cached and the real load retries it.
 */
export async function prefetchCountryFiles(countries: readonly string[], kinds: readonly CountryDataset[]): Promise<void> {
  if (countries.length === 0 || kinds.length === 0) return
  try { await countryDataReady() } catch { return }
  await Promise.allSettled(countries.flatMap(c => kinds.map(k => loadFile(countryFileUrl(countryDatasetFile(c, k))))))
}

function loadResolved(kind: CountryDataset, countries: readonly string[]): Promise<FeatureCollection> {
  const urls = countries.map(c => countryFileUrl(countryDatasetFile(c, kind)))
  const key = `${kind}|${urls.join('|')}`
  let p = _cache.get(key)
  if (!p) {
    p = Promise.allSettled(urls.map(u => loadFile(u))).then((results) => {
      const ok: FeatureCollection[] = []
      results.forEach((r, i) => {
        if (r.status === 'fulfilled' && r.value) {
          ok.push(r.value)
        } else {
          console.warn(`[countryData] ${kind} for ${countries[i]} failed to load:`, r.status === 'rejected' ? r.reason : 'not a FeatureCollection')
        }
      })
      if (ok.length === 0 && urls.length > 0) throw new Error(`No ${kind} data could be loaded`)
      return ok.length === 0 ? { type: 'FeatureCollection', features: [] } : mergeFeatureCollections(ok)
    })
    // A failed load must not stick: next call retries.
    p.catch(() => { if (_cache.get(key) === p) _cache.delete(key) })
    _cache.set(key, p)
  }
  return p
}

/**
 * A cache-key + loader pair for modules that keep their own derived cache
 * (e.g. airspaceQuery): the key changes whenever the merged data would.
 */
export interface DatasetSource {
  key: string
  load: () => Promise<FeatureCollection>
}

/** The key is built from the URLs known now (it may still be unversioned right after start); load() waits for final URLs, and the
 *  key changes once they are known, so a derived cache built from an early load is rebuilt then. */
export function countryDatasetSource(kind: CountryDataset, countries: readonly string[] = _active): DatasetSource {
  const snapshot = [...countries]
  const urls = snapshot.map(c => countryFileUrl(countryDatasetFile(c, kind)))
  return { key: `${kind}|${urls.join('|')}`, load: () => loadCountryGeojson(kind, snapshot) }
}
