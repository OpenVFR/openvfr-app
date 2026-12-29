/**
 * The aviation GeoJSON files (airspace, obstacles, landmarks, ...) of the ACTIVE countries (view + route + position +
 * home, set by MapScreen), loaded per country and merged: loadTileGeoJson(key) / tileDataSource(key).
 *
 * Per country file: the copy stored on the device first when it is the current version (or nothing newer is known), so
 * a downloaded or auto-saved country costs no network and works offline; else the network, with the stored copy as the
 * fallback when that fails. Parsed files are cached per source, and dropped a few minutes after their country left the
 * active and safety sets (each country's files are several MB parsed; a tour over many countries must not keep them all).
 */

import { onTileManifestChanged, waitForTileManifest, getCachedTileManifest } from '@open-vfr/shared/tileManifest'
import { configureDailyUsePlans, invalidateDailyUsePlans } from '@open-vfr/shared/dailyUsePlan'
import { fetchWithRetry } from '@open-vfr/shared/fetchWithRetry'
import { File, Directory, Paths } from 'expo-file-system'
import { joinFeatureCollectionTexts } from '@open-vfr/shared/geojsonText'
import {
  countryDatasetFile, getActiveCountries, getSafetyCountries, mergeFeatureCollections, onActiveCountriesChange,
  onSafetyCountriesChange, type DatasetSource,
} from '@open-vfr/shared/countryData'
import { retainRecentCountries } from '@open-vfr/shared/countryScope'
import { mergePointTables, pointTableOf, type PointTable } from '@open-vfr/shared/pointTable'
import { TILE_BASE, onTileDataChange, tileFileUrl, tileFileUrlReady, type TileKey as ConfigTileKey } from '../config'
import { currentLocalUri, discardStored, downloadWithStallGuard, localUriIfCached, onDeviceDataChange, readLocalJson } from './offlineCache'

/** A per-country GeoJSON dataset: the tile datasets plus the optional aerodrome details (circuits, areas, holdings). */
export type TileKey = ConfigTileKey | 'aerodromeDetails'
/** Datasets with a point per structure of a whole country: read as tables (loadSafetyPoints), never kept as objects. */
export type PointKey = 'obstacles' | 'landmarks'
export type ObjectKey = Exclude<TileKey, PointKey>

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
  for (const source of [..._tables.keys()]) if (!isLocalSource(source) && isOutdatedTileUrl(sourceUrl(source))) _tables.delete(source)
  clearMerged()
})

// ── Per country ──

/** Parsed stored copies, keyed by file URI. Emptied when the device data changes (a save replaces a file in place). */
const _localCache = new Map<string, Promise<GeoJSON.FeatureCollection>>()
// The map files too: a stored copy keeps its URI when an update replaces it, so files made from it are made again.
onDeviceDataChange(() => {
  for (const source of [..._tables.keys()]) {
    // stored copies are read again; a downloaded one goes once its file is on the device (read from there now)
    if (isLocalSource(source) || currentLocalUri(fileNameOf(sourceUrl(source)))) _tables.delete(source)
  }
  for (const url of [..._geoJsonCache.keys()]) if (currentLocalUri(fileNameOf(url))) _geoJsonCache.delete(url)
  clearMerged()
  _localCache.clear(); _onDisk.clear(); _mergedFiles.clear()
})

function isFc(v: unknown): v is GeoJSON.FeatureCollection {
  return !!v && Array.isArray((v as GeoJSON.FeatureCollection).features)
}

async function readLocalFc(fileName: string): Promise<GeoJSON.FeatureCollection> {
  const v = await readLocalJson(fileName)
  if (v == null) throw new Error(`stored ${fileName} could not be read`)
  // parses but is no FeatureCollection: would fail forever, so it goes (fetched again)
  if (!isFc(v)) { discardStored(fileName, 'not a FeatureCollection'); throw new Error(`stored ${fileName} is not a FeatureCollection`) }
  return v
}

function loadLocalOnce(fileName: string, uri: string): Promise<GeoJSON.FeatureCollection> {
  let p = _localCache.get(uri)
  if (!p) {
    p = readLocalFc(fileName)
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
const isLocalSource = (source: string): boolean => source.startsWith('L:')
/** The file URI or URL in a source. */
const sourceUrl = (source: string): string => source.slice(2)
const fileNameOf = (url: string): string => url.split('?')[0]!.split('/').pop()!

/** Datasets a country may not publish (absent = nothing extra drawn there). */
const OPTIONAL_DATASETS: ReadonlySet<TileKey> = new Set<TileKey>(['aerodromeDetails'])
const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] }

/** One country's file (see the module comment for the order). Waits for the manifest first (bounded). */
export async function loadCountryGeoJson(cc: string, key: ObjectKey): Promise<GeoJSON.FeatureCollection> {
  return (await readCountryFile(cc, key, OBJECT_READER)).data
}

/** How one kind of data (objects, tables) is had from a country's file. */
interface FileReader<T> {
  /** The current stored copy. */
  stored: (fileName: string, uri: string) => Promise<T>
  download: (url: string) => Promise<T>
  /** From a parsed file. */
  make: (fc: GeoJSON.FeatureCollection) => T
  /** What stands for an optional dataset this country does not publish. */
  unpublished?: T
}

const OBJECT_READER: FileReader<GeoJSON.FeatureCollection> = { stored: loadLocalOnce, download: loadGeoJsonOnce, make: fc => fc, unpublished: EMPTY_FC }

/** One country's share of a merge; `outdated`: an older stored copy stood in for a failed download. */
interface CountryPart<T> { data: T; outdated?: boolean }

/** `currentOnly`: fails instead of falling back to an older stored copy (a retry: the caller has that already). */
async function readCountryFile<T>(cc: string, key: TileKey, read: FileReader<T>, currentOnly = false): Promise<CountryPart<T>> {
  await waitForTileManifest(TILE_BASE)
  const fileName = countryDatasetFile(cc, key)
  const local = currentLocalUri(fileName)
  // An unreadable stored copy: the network instead (else the country dropped out of every merge).
  if (local) return { data: await read.stored(fileName, local).catch((err: unknown) => {
    console.warn(`[geoJsonCache] stored ${fileName} unusable, loading it from the network:`, err)
    return read.download(tileFileUrl(fileName))
  }) }
  // An optional dataset the manifest does not list is not published for this country: empty, not a 404 per country.
  const files = getCachedTileManifest()?.files
  if (files && !files[fileName] && OPTIONAL_DATASETS.has(key) && read.unpublished) return { data: read.unpublished }
  try { return { data: await read.download(tileFileUrl(fileName)) } } catch (err) {
    const older = currentOnly ? null : await readLocalJson(fileName)
    if (isFc(older)) {
      // an older version than the server's (currentLocalUri said so): say that the data in use is outdated, and why
      console.warn(`[geoJsonCache] ${fileName}: network failed, using the OLDER stored copy:`, err)
      return { data: read.make(older), outdated: true }
    }
    throw err
  }
}

/** One country's obstacles or landmarks by source (countrySource). The parsed file itself is dropped once the table is made. */
const _tables = new Map<string, Promise<CountryPart<PointTable>>>()

const POINT_READER: FileReader<PointTable> = {
  stored: async fileName => pointTableOf(await readLocalFc(fileName)),
  download: async url => pointTableOf(await fetchGeoJsonRetried(url)),
  make: pointTableOf,
}

async function loadCountryPoints(cc: string, key: PointKey, currentOnly: boolean): Promise<CountryPart<PointTable>> {
  await waitForTileManifest(TILE_BASE)
  const source = countrySource(cc, key)
  const known = _tables.get(source)
  if (known) return known
  const mine = readCountryFile(cc, key, POINT_READER, currentOnly)
  const drop = () => { if (_tables.get(source) === mine) _tables.delete(source) }
  mine.then(({ outdated }) => { if (outdated) drop() }, drop)
  // not a retry's while it runs: a reader that shared it would go without the older copy
  if (currentOnly) mine.then(() => { if (!_tables.has(source)) _tables.set(source, mine) }, () => {})
  else _tables.set(source, mine)
  return mine
}

// ── Merged over countries ──

/** Merged collections by data key, least recently used first; a few per dataset are kept (each holds every feature of
 *  its set): the map's (active set), the route/position readers' (safety set), and one spare while a set changes. */
const _merged = new Map<string, Promise<GeoJSON.FeatureCollection>>()
const _mergedTables = new Map<string, Promise<PointTable>>()
const MERGED_PER_DATASET = 3

/** How often an incomplete merge of these sources was replaced or dropped, by the key without it. */
const _revisions = new Map<string, number>()
/** Merges that lack a country or hold an older copy of one: their key -> the key without the revision. */
const _incomplete = new Map<string, string>()

/** Identifies what loadTileGeoJson(key, countries) returns now: changes when the set, a file version or the local/remote
 *  choice changes, and when a country that had failed has arrived. For caches of derived data (airspace index, ...). */
export function tileDataKey(key: TileKey, countries: readonly string[] = getActiveCountries()): string {
  const sources = `${key}|${countries.map(cc => countrySource(cc, key)).join('|')}`
  const revision = _revisions.get(sources)
  return revision ? `${sources}#${revision}` : sources
}

/** Drops a merge. An incomplete one takes its key with it: else what others derived from it would pass for current. */
function dropMerged(cache: Map<string, unknown>, mergedKey: string): void {
  cache.delete(mergedKey)
  const sources = _incomplete.get(mergedKey)
  if (sources === undefined) return
  _incomplete.delete(mergedKey)
  revise(sources)
}

const revise = (sources: string): void => { _revisions.set(sources, (_revisions.get(sources) ?? 0) + 1) }

function clearMerged(): void {
  for (const cache of [_merged, _mergedTables]) for (const k of [...cache.keys()]) dropMerged(cache, k)
}

/**
 * One dataset for these countries (default: the active set), merged; exact duplicates across countries (a border
 * aerodrome, a shared area in both extracts) dropped. A country whose file fails is skipped with a warning; only when
 * every country fails does it reject. Waits for the manifest first (bounded).
 */
export async function loadTileGeoJson(key: ObjectKey, countries: readonly string[] = getActiveCountries()): Promise<GeoJSON.FeatureCollection> {
  if (countries.length === 0) return { type: 'FeatureCollection', features: [] }
  return loadMerged(key, [...countries], _merged, (cc, currentOnly) => readCountryFile(cc, key, OBJECT_READER, currentOnly), mergeFeatureCollections)
}

async function loadMerged<T extends object>(
  key: TileKey, set: string[], cache: Map<string, Promise<T>>,
  loadOne: (cc: string, currentOnly: boolean) => Promise<CountryPart<T>>, merge: (parts: T[]) => T,
): Promise<T> {
  await waitForTileManifest(TILE_BASE)
  const mergedKey = tileDataKey(key, set)
  const known = cache.get(mergedKey)
  if (known) {
    // Most recently used: move to the end, so a set in use is never the one evicted.
    cache.delete(mergedKey)
    cache.set(mergedKey, known)
    return known
  }

  type Parts = (CountryPart<T> | null)[]
  const join = (parts: Parts): T => {
    const ok = parts.flatMap(p => (p ? [p.data] : []))
    if (ok.length === 0) throw new Error(`No ${key} data could be loaded`)
    const missing = set.filter((_, i) => !parts[i])
    const merged = merge(ok)
    return missing.length > 0 ? { ...merged, missingCountries: missing } : merged
  }
  const keep = (k: string, p: Promise<T>): void => {
    cache.set(k, p)
    // Bound: drop the oldest merged entries of this dataset beyond MERGED_PER_DATASET (Map keeps insertion order).
    const ofKey = [...cache.keys()].filter(c => c.startsWith(`${key}|`))
    for (const old of ofKey.slice(0, Math.max(0, ofKey.length - MERGED_PER_DATASET))) dropMerged(cache, old)
  }
  /** Some country failed or is an older copy: asks for just those again until they are there, then every reader is told. Until
   *  then the merge stays as it is, so nobody works out a profile or an airspace index again for the same data. */
  const completeLater = (k: string, p: Promise<T>, parts: Parts): void => {
    if (parts.every(x => x && !x.outdated)) return
    const sources = k.split('#')[0]!
    // dropped while it was loading, but its readers have it: under a new key they ask again
    if (cache.get(k) !== p) { revise(sources); schedulePartialRetry(); return }
    _incomplete.set(k, sources)
    setTimeout(() => { void (async () => {
      if (cache.get(k) !== p) return
      const used = new Set([...getActiveCountries(), ...getSafetyCountries()])
      if (!set.every(cc => used.has(cc))) { dropMerged(cache, k); return }
      const next = await Promise.all(parts.map((x, i) => (x && !x.outdated ? x : loadOne(set[i]!, true).catch(() => x))))
      if (cache.get(k) !== p) return
      if (next.every((x, i) => x === parts[i])) { completeLater(k, p, parts); return }
      dropMerged(cache, k)
      const better = Promise.resolve(join(next))
      const newKey = tileDataKey(key, set)
      keep(newKey, better)
      completeLater(newKey, better, next)
      tellPartialListeners()
    })() }, PARTIAL_RETRY_MS)
  }

  const loading: Promise<Parts> = Promise.all(set.map(cc => loadOne(cc, false).catch((err: unknown) => {
    console.warn(`[geoJsonCache] ${key} for ${cc} failed:`, err)
    return null
  })))
  const mine = loading.then(join)
  keep(mergedKey, mine)
  mine.then(async () => completeLater(mergedKey, mine, await loading), () => { if (cache.get(mergedKey) === mine) cache.delete(mergedKey) })
  return mine
}

// ── Retrying what came back incomplete ──

/** What missed a country is loaded again after this: a merge by itself (loadMerged), a map file by its reader. */
const PARTIAL_RETRY_MS = 20_000
const _partialListeners = new Set<() => void>()
let _partialTimer: ReturnType<typeof setTimeout> | null = null

function schedulePartialRetry(): void {
  if (_partialTimer) return
  _partialTimer = setTimeout(() => { _partialTimer = null; tellPartialListeners() }, PARTIAL_RETRY_MS)
}

function tellPartialListeners(): void {
  _partialListeners.forEach(l => { try { l() } catch { /* a listener's problem */ } })
}

/** Called when a merge got a country it lacked, and when a map file is due to be asked for again (useTileDataTick ticks on it). */
export function onPartialDataRetry(listener: () => void): () => void {
  _partialListeners.add(listener)
  return () => { _partialListeners.delete(listener) }
}

/** Countries a merged result lacks because their file failed (empty when complete). */
export function missingCountriesOf(fc: object): string[] {
  const m = (fc as { missingCountries?: unknown }).missingCountries
  return Array.isArray(m) ? m as string[] : []
}

/**
 * One dataset for the SAFETY set (route + position + home, never the view): for readers about the flight -- alerts, the
 * vertical profile, MSA, the pre-flight check. Panning the map does not change it, so their heavy derived work (profile,
 * MSA) is not redone for a set change that does not concern the route. The home country stands in while the set is not
 * known yet (first moments after start).
 */
export function loadSafetyGeoJson(key: ObjectKey): Promise<GeoJSON.FeatureCollection> {
  return loadTileGeoJson(key, safetyOrActive())
}

const safetyOrActive = (): readonly string[] => {
  const safety = getSafetyCountries()
  return safety.length > 0 ? safety : getActiveCountries()
}

/** The obstacles or landmarks of the safety set as one table (pointTable): as objects they held ~250 MB for DE + DK + SE. */
export async function loadSafetyPoints(key: PointKey): Promise<PointTable> {
  const set = [...safetyOrActive()]
  if (set.length === 0) return pointTableOf(EMPTY_FC)
  return loadMerged(key, set, _mergedTables, (cc, currentOnly) => loadCountryPoints(cc, key, currentOnly), mergePointTables)
}

/** A key + loader pair for the shared modules that keep a derived cache (airspace query/index, full rings, stations). */
export function tileDataSource(key: ObjectKey, countries: readonly string[] = getActiveCountries()): DatasetSource {
  const set = [...countries]
  return { key: tileDataKey(key, set), load: () => loadTileGeoJson(key, set) }
}

/** tileDataSource after the manifest wait, so the key names the versioned URLs (use for cache keys built once). */
export async function tileDataSourceReady(key: ObjectKey, countries?: readonly string[]): Promise<DatasetSource> {
  await waitForTileManifest(TILE_BASE)
  return tileDataSource(key, countries)
}

// ── Map sources: files, not objects ──
// MapLibre's GeoJSONSource stringifies an object `data` in JS and passes the string as a prop: the object, the string
// (kept in React's props), the native copies of the prop and MapLibre's own parse all stay in memory -- a release build
// measured 1.0 GB at start and 2.0 GB over four countries with objects, against 0.58 / 1.16 GB when the map read files.
// So the map gets a file URI: one country's file as it is (the current stored copy, else a copy downloaded by the native
// downloader, else an older stored copy), several countries' files joined as text into one cached file
// (@open-vfr/shared/geojsonText: nothing parsed, no object built).

let _mapDirReady = false
function mapCacheDir(): Directory {
  const d = new Directory(Paths.cache, 'ovfr-map')
  if (!d.exists) d.create({ intermediates: true })
  if (!_mapDirReady) {
    _mapDirReady = true
    // `.part` files of a run the app was closed during: nothing is being written at start
    for (const e of d.list()) if (e instanceof File && e.name.endsWith('.part')) { try { e.delete() } catch { /* next start */ } }
  }
  return d
}

/** A unique `.part` file beside `name`: two runs for the same file (a data change while one is writing) must never
 *  write, move or delete each other's -- that handed MapLibre a file deleted under it ("The document is empty"). */
function partFile(dir: Directory, name: string): File {
  return new File(dir, `.${name}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.part`)
}

/** Moves a finished `.part` into place unless another run already put a complete file there (then it is kept). */
function settle(part: File, dest: File): void {
  if (dest.exists && (dest.size ?? 0) > 0) { part.delete(); return }
  if (dest.exists) dest.delete()
  part.moveSync(dest)
}

/** One country's file for a map source: its URI (null when there is none) and whether getting the current one failed
 *  (then the older stored copy at most, and a retry is due). */
interface OnDisk { uri: string | null; failed: boolean }
const _onDisk = new Map<string, Promise<OnDisk>>()

/** A map-cache download with no progress for this long is cancelled (a stalled link must not hang the source). */
const MAP_FILE_STALL_MS = 30_000

const downloadMapFile = (url: string, dest: File): Promise<void> => downloadWithStallGuard(url, dest, { stallMs: MAP_FILE_STALL_MS, label: 'map file download' })

/** Deletes this file's other versions in the map cache, never the ones named in `keep`. */
function dropOtherVersions(dir: Directory, fileName: string, keep: readonly string[]): void {
  for (const e of dir.list()) {
    if (e instanceof File && e.name.endsWith(`-${fileName}`) && !keep.includes(e.name)) {
      try { e.delete() } catch { /* in use: next time */ }
    }
  }
}

/**
 * A stored copy as a map file named by its version (size + modification time): a stored copy keeps its URI when an
 * update replaces it, so MapLibre (and the joined files) would never see the update under the same name.
 */
async function versionedCopy(uri: string, fileName: string): Promise<string> {
  const src = new File(uri)
  const name = `L${textHash(`${src.size ?? 0}:${src.modificationTime ?? 0}`)}-${fileName}`
  const dir = mapCacheDir()
  const dest = new File(dir, name)
  if (dest.exists && (dest.size ?? 0) > 0) return dest.uri
  const part = partFile(dir, name)
  try {
    src.copySync(part)
    settle(part, dest)
  } catch (err) {
    if (part.exists) part.delete()
    throw err
  }
  const sha = getCachedTileManifest()?.files?.[fileName]?.sha256?.slice(0, 12)
  dropOtherVersions(dir, fileName, [name, ...(sha ? [`${sha}-${fileName}`] : [])])
  return dest.uri
}

/** A file URI holding one country's dataset (see OnDisk). */
function countryFileOnDisk(cc: string, key: TileKey): Promise<OnDisk> {
  const fileName = countryDatasetFile(cc, key)
  const local = currentLocalUri(fileName)
  const sha = getCachedTileManifest()?.files?.[fileName]?.sha256?.slice(0, 12)
  const name = local ? `local:${local}` : sha ? `${sha}-${fileName}` : `old:${fileName}`
  let p = _onDisk.get(name)
  if (p) return p
  p = (async (): Promise<OnDisk> => {
    if (local) return { uri: await versionedCopy(local, fileName), failed: false }
    if (!sha) {
      // not published (an optional file): an old stored copy at most
      const old = localUriIfCached(fileName)
      return { uri: old ? await versionedCopy(old, fileName) : null, failed: false }
    }
    const dir = mapCacheDir()
    const dest = new File(dir, name)
    if (dest.exists && (dest.size ?? 0) > 0) return { uri: dest.uri, failed: false }
    const part = partFile(dir, name)
    try {
      await downloadMapFile(tileFileUrl(fileName), part)
      if (!part.exists || (part.size ?? 0) === 0) throw new Error('empty download')
      settle(part, dest)
      // older versions go -- not the one the manifest names NOW (it may have moved on during this download)
      const now = getCachedTileManifest()?.files?.[fileName]?.sha256?.slice(0, 12)
      dropOtherVersions(dir, fileName, [name, ...(now ? [`${now}-${fileName}`] : [])])
      return { uri: dest.uri, failed: false }
    } catch (err) {
      if (part.exists) part.delete()
      const old = localUriIfCached(fileName)
      console.warn(`[geoJsonCache] ${fileName} not downloaded for the map${old ? ' (using the older stored copy)' : ''}:`, err)
      return { uri: old ? await versionedCopy(old, fileName).catch(() => null) : null, failed: true }
    }
  })()
  // a failure is not kept (the retry loads again); a success until the version or the stored copy changes
  p.then((v) => { if (v.failed && _onDisk.get(name) === p) _onDisk.delete(name) }, () => { if (_onDisk.get(name) === p) _onDisk.delete(name) })
  _onDisk.set(name, p)
  return p
}

function textHash(s: string): string {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

const _mergedFiles = new Map<string, Promise<string | null>>()

/**
 * A file URI with one dataset of these countries for a map source; null when none of them has the file. One country: its
 * file (a versioned name, so an update is a new URI); several: a cached joined file named by the joined files (which
 * carry their versions), written beside and moved into place. When some country's current file could not be had, what
 * there is is returned and a retry announced (onPartialDataRetry). The newest few joined files per dataset are kept.
 */
export async function mapDataUri(key: TileKey, countries: readonly string[]): Promise<string | null> {
  await waitForTileManifest(TILE_BASE)
  const results = await Promise.all(countries.map(cc => countryFileOnDisk(cc, key).catch((err): OnDisk => {
    console.warn(`[geoJsonCache] ${key} for ${cc}: no map file:`, err)
    return { uri: null, failed: true }
  })))
  if (results.some(r => r.failed)) schedulePartialRetry()
  const files = results.map(r => r.uri).filter((u): u is string => !!u)
  if (files.length <= 1) return files[0] ?? null
  const name = `merged-${key}-${textHash(files.join('|'))}.geojson`
  let p = _mergedFiles.get(name)
  if (!p) {
    p = (async () => {
      const dir = mapCacheDir()
      const out = new File(dir, name)
      if (!out.exists || (out.size ?? 0) === 0) {
        const texts = await Promise.all(files.map(u => new File(u).text()))
        // beside, then moved: a write cut short (disk full, app killed) must not leave a truncated file that is trusted
        const part = partFile(dir, name)
        try {
          part.writeSync(joinFeatureCollectionTexts(texts))
          settle(part, out)
        } catch (err) {
          if (part.exists) part.delete()
          throw err
        }
        const old = dir.list()
          .filter((e): e is File => e instanceof File && e.name.startsWith(`merged-${key}-`) && e.name !== name)
          .sort((a, b) => (b.modificationTime ?? 0) - (a.modificationTime ?? 0))
        for (const e of old.slice(2)) {
          try { e.delete(); _mergedFiles.delete(e.name) } catch { /* in use: next time */ }     // its entry goes with it: a cached request must not name a deleted file
        }
      }
      return out.uri
    })()
    p.catch(() => { if (_mergedFiles.get(name) === p) _mergedFiles.delete(name) })
    _mergedFiles.set(name, p)
  }
  return p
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
  for (const cache of [_geoJsonCache, _localCache, _tables]) {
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
    const fc: unknown = await res.json()
    if (!isFc(fc)) throw new Error(`${url} is not a FeatureCollection`)
    return fc
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** Two attempts, each with its own timers; a failed first one is repeated after a short pause. */
async function fetchGeoJsonRetried(url: string): Promise<GeoJSON.FeatureCollection> {
  return fetchGeoJsonOnce(url).catch(async (err) => {
    await new Promise((r) => setTimeout(r, 800))
    return fetchGeoJsonOnce(url).catch(() => { throw err })
  })
}

export function loadGeoJsonOnce(url: string): Promise<GeoJSON.FeatureCollection> {
  let p = _geoJsonCache.get(url)
  if (!p) {
    p = fetchGeoJsonRetried(url)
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
