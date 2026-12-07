/**
 * offlineCache — downloads and caches static aviation data + basemap tiles
 * so the app remains usable in flight without connectivity.
 *
 * Uses expo-file-system's new sync File/Directory API (SDK 54+) — `exists`,
 * `size`, and `uri` are plain synchronous getters, so callers can check cache
 * state without awaiting anything.
 *
 * Cache layout: <documentDirectory>/ovfr-offline/<name>, per country (<cc>-*)
 *   se-basemap.pmtiles       — Protomaps vector basemap (large, ~600 MB+ for
 *                               a whole country; this is the dominant cost,
 *                               warn the user and require explicit opt-in)
 *   se-airspace.geojson
 *   se-aerodromes.geojson
 *   se-navaids.geojson
 *   se-waypoints.geojson
 *   se-runways.geojson
 *   se-runway-thresholds.geojson
 *   se-obstacles.geojson
 *   se-landmarks.geojson
 *   se-aeroways.geojson (optional — OSM taxiways/aprons drawn under the runways)
 *   se-lakes.geojson (optional — large lakes for the glide-to-land check)
 */

import { File, Directory, Paths, FileMode } from 'expo-file-system'
import { getCachedTileManifest, levelPrefix, type OfflineDetailLevel } from '@open-vfr/shared/tileManifest'
import { tileFileUrl, tileFileUrlReady, activeCountry } from '../config'
import { countryDatasetFile, countryArchiveFile, countryMefFile, countryPointTilesFile, AIRSPACE_TILES_FILE, type CountryDataset, type CountryArchive } from '@open-vfr/shared/countryData'
import type { DeviceCountryAviation } from '@open-vfr/shared/deviceAviationData'

export interface OfflineAsset {
  key:       string
  label:     string
  fileName:  string
  /**
   * true  — flight-safety-critical aviation data. Always downloaded by
   *         downloadAll(); cannot be deselected in the offline-download UI.
   *         "Offline mode" cannot be considered ready unless every required
   *         asset is cached.
   * false — cosmetic/context layer (basemap, terrain, relief). User opts in
   *         per-asset via downloadSelected(); skipped by default to avoid
   *         surprising a mobile user with a multi-hundred-MB download.
   */
  required:  boolean
  /** Optional assets only: what the pilot loses offline without this file.
   *  Shown under the opt-in row in Settings so "optional" is an informed
   *  choice, not a guess from the label. */
  without?:  string
  /** Optional assets only: ticked by default in the download UI. True for what offline
   *  flight safety leans on (terrain model, MSA grid) and small layers; false for the
   *  large cosmetic ones (basemap, landuse, contours). Already-cached ones are ticked too. */
  defaultOn?: boolean
  /**
   * Travels with another asset (its key): downloaded whenever that one is, never offered or required on its own. Such a file
   * may be absent on the server (an optional layer, a country without it): that is skipped, not an error, it never counts
   * against "offline ready", and it is not listed while neither cached nor published.
   */
  bundledWith?: string
}

// BUG FIX: two separate real bugs previously here:
//   1. basemap/landuse/hillshade/contours hardcoded a `/tiles/` URL segment
//      (`${TILE_BASE}/tiles/basemap.pmtiles`) that 404s against real
//      production object storage (flat bucket root, no /tiles/ prefix)
//      -- the exact same bug class already fixed elsewhere in config.ts
//      (see that file's TILE_BASE comment) but missed here.
//   2. Every remoteUrl was a plain unversioned URL, computed once from a
//      module-level TILE_URLS const -- no cache-busting at all, unlike web's
//      equivalent fetches (all go through versionedTileUrl()). remoteUrl is
//      now computed on demand (remoteUrlFor()) so it always reflects the
//      manifest's current content hash at download time, not whatever was
//      cached (or not yet fetched) at app-startup/module-import time.
/** Content-hash-busted (and keyed, see config.ts TILE_KEY) remote URL for a
 *  given tile filename -- see @open-vfr/shared/tileManifest's own doc
 *  comment for why the hash matters. Also handed to MapLibre (resolveUri)
 *  and the native downloader, which bypass the JS fetch wrapper. */
export function remoteUrlFor(fileName: string): string {
  return tileFileUrl(fileName)
}

/** remoteUrlFor() for code about to fetch the file: waits for the tile manifest first (bounded), so the
 *  first fetches after start are versioned too. Only for the remote path: a local copy never waits. */
export function remoteUrlForReady(fileName: string): Promise<string> {
  // Keyed like remoteUrlFor: the native downloader bypasses the JS fetch wrapper.
  return tileFileUrlReady(fileName)
}

/** The cached local file URI when the asset is downloaded (no waiting, works offline), else its versioned
 *  remote URL once the tile manifest is known (see remoteUrlForReady). */
export async function resolveUriReady(asset: OfflineAsset): Promise<string> {
  const f = new File(getCacheDir(), asset.fileName)
  if (f.exists && (f.size ?? 0) > 0) return f.uri
  return remoteUrlForReady(asset.fileName)
}

// Per-country assets resolve their file name from the ACTIVE country at
// every access (getter), so every existing `OFFLINE_ASSETS.find(...)`/
// `asset.fileName` call site follows the Settings country without change.
// Offline data is one country at a time: switching country means the new
// country's files must be downloaded (isOfflineReady() turns false); the
// previous country's files stay on disk until the cache is cleared.
// One asset list per country: buildAssets(() => cc). OFFLINE_ASSETS below is the HOME country's (a getter on
// activeCountry(), so existing call sites follow Settings); assetsFor(cc) is any country's (offline per country).
let cc: () => string = activeCountry
function dataset(key: string, kind: CountryDataset, label: string, required: boolean, without?: string, defaultOn = false): OfflineAsset {
  const c = cc
  return { key, label, required, without, defaultOn, get fileName() { return countryDatasetFile(c(), kind) } }
}
function archive(key: string, kind: CountryArchive, label: string, without: string, defaultOn = false): OfflineAsset {
  const c = cc
  return { key, label, required: false, without, defaultOn, get fileName() { return countryArchiveFile(c(), kind) } }
}

function buildAssets(country: () => string): OfflineAsset[] {
  cc = country
  const c = country
  return [
  archive('basemap', 'basemap', 'Basemap (large)',
    'No roads, towns, lakes or coastline under the aviation layers at map zooms; only the coarse Europe overview.', true),
  // Shared Europe-wide low-zoom overview (z0-6) -- small (generalization
  // dominates over area at low zoom, unlike the country-detail basemap
  // above), same file regardless of which country's detail basemap is
  // active. Marked required: without it, offline users see bare gray past
  // the detail basemap's own country bbox/zoom range -- the same visible
  // gap this whole split was built to close, now also true offline.
  { key: 'basemapOverview',   label: 'Basemap overview',      fileName: 'europe-overview.pmtiles',      required: true },
  archive('landuse', 'landuse', 'Terrain (landuse)',
    'No farmland, built-up or wetland shading on the map.', true),
  // Doubles as the offline elevation model (src/utils/terrainDem.ts): the
  // vertical profile and AGL airspace limits read ground elevation from it
  // when the elevation API is unreachable.
  archive('hillshade', 'hillshade', 'Terrain elevation + hillshade (large)', 'Offline: no terrain or MSA line in the vertical profile, and airspace limits given above ground (AGL) are checked at their raw height, as if the ground were at sea level. Also no relief shading on the map.', true),
  archive('contours', 'contours', 'Contour lines',
    'No elevation contour lines on the map.'),
  // Small (a few MB): highest terrain per ~15" cell, the offline corridor-
  // maximum MSA without the large hillshade DEM above (see mefGrid.ts).
  { key: 'mef', label: 'Terrain maximum grid (MSA)', required: false, defaultOn: true,
    without: 'Offline: the minimum safe altitude only looks at terrain under the route line, not the corridor either side of it, unless the large terrain elevation file is downloaded.',
    get fileName() { return countryMefFile(c()) } },
  dataset('airspace',         'airspace',         'Airspace',              true),
  dataset('aerodromes',       'aerodromes',       'Aerodromes',            true),
  dataset('navaids',          'navaids',          'Navaids',               true),
  dataset('waypoints',        'waypoints',        'Waypoints',             true),
  dataset('runways',          'runways',          'Runways',               true),
  dataset('runwayThresholds', 'runwayThresholds', 'Runway thresholds',     true),
  dataset('obstacles',        'obstacles',        'Obstacles',             true),
  dataset('landmarks',        'landmarks',        'Landmarks',             true),
  // Circuits, noise-sensitive areas, holdings and club-map features: drawn by the aerodrome details layer. Always downloaded
  // with the aerodromes (their curated fields are in that file), but may be absent: see `bundledWith`.
  // Display tiles of the heavy datasets (pipeline point_tiles.py): the map draws obstacles, landmarks and taxiways from
  // these, the GeoJSON is for the alerts/MSA. Travel with their dataset; may be absent (not published yet): skipped.
  // The airspace display tiles of ALL served countries in one file (pipeline airspace_tiles.py, ~7 MB): the map draws
  // airspace from it; travels with any country's airspace (SHARED_KEYS: removed with the last country only).
  { key: 'airspaceTiles', label: 'Airspace (map tiles, all countries)', required: false, bundledWith: 'airspace',
    fileName: AIRSPACE_TILES_FILE },
  { key: 'obstaclesTiles', label: 'Obstacles (map tiles)', required: false, bundledWith: 'obstacles',
    get fileName() { return countryPointTilesFile(c(), 'obstacles') } },
  { key: 'landmarksTiles', label: 'Landmarks (map tiles)', required: false, bundledWith: 'landmarks',
    get fileName() { return countryPointTilesFile(c(), 'landmarks') } },
  { key: 'aerowaysTiles', label: 'Taxiways (map tiles)', required: false, bundledWith: 'aeroways',
    get fileName() { return countryPointTilesFile(c(), 'aeroways') } },
  { key: 'aerodromeDetails', label: 'Aerodrome details (circuits, areas)', required: false, bundledWith: 'aerodromes',
    get fileName() { return countryDatasetFile(c(), 'aerodromeDetails') } },
  dataset('aeroways',         'aeroways',         'Taxiways & aprons',     false,
    'No taxiways or aprons drawn at the aerodromes (runways are unaffected).', true),
  dataset('lakes',            'lakes',            'Large lakes (glide check)', false, undefined, true),
  ]
}

export const OFFLINE_ASSETS: OfflineAsset[] = buildAssets(activeCountry)

const _assetsByCountry = new Map<string, OfflineAsset[]>()
/** The offline asset list of any country (fixed file names). */
export function assetsFor(country: string): OfflineAsset[] {
  let a = _assetsByCountry.get(country)
  if (!a) { a = buildAssets(() => country); _assetsByCountry.set(country, a) }
  return a
}

/** Optional assets to tick in the download UI: the defaults plus whatever is already cached
 *  (so a re-download refreshes what the pilot has rather than silently dropping it). */
export function defaultOptionalSelection(): Set<string> {
  return new Set(OPTIONAL_ASSETS.filter(a => a.defaultOn || isCached(a)).map(a => a.key))
}

export const REQUIRED_ASSETS: OfflineAsset[] = OFFLINE_ASSETS.filter(a => a.required)
export const OPTIONAL_ASSETS: OfflineAsset[] = OFFLINE_ASSETS.filter(a => !a.required && !a.bundledWith)

// The "offline data outdated" warning covers the aviation files of every country on the device (deviceAviation():
// update available or AIRAC expired); optional layers (basemap, terrain, contours) only get their own per-row badge --
// a cosmetic update is no reason to warn before a flight.

/** True once every required (flight-safety-critical) asset is cached — the
 *  minimum bar for "Offline mode" to be considered usable. Optional/cosmetic
 *  assets (basemap, landuse, hillshade) are not part of this check. */
export function isOfflineReady(): boolean {
  return REQUIRED_ASSETS.every(isCached)
}

let _migrated = false

function getCacheDir(): Directory {
  const dir = new Directory(Paths.document, 'ovfr-offline')
  if (!dir.exists) dir.create({ intermediates: true })
  if (!_migrated) {
    _migrated = true
    // One-time: early (internal test) builds cached the Swedish basemap as
    // the unprefixed 'basemap.pmtiles'. Rename it so it isn't left behind as
    // an orphaned ~640 MB file; the server no longer serves that name.
    try {
      const legacy = new File(dir, 'basemap.pmtiles')
      const target = new File(dir, countryArchiveFile('se', 'basemap'))
      if (legacy.exists && !target.exists) legacy.move(target)
    } catch (e) {
      console.warn('[offlineCache] legacy basemap rename failed:', e)
    }
    // One-time: the glide check now reads the small lakes file; an earlier build's ~24 MB water file is never read again.
    try {
      for (const item of dir.list()) {
        // `.part` = a download the app was closed during (see downloadAssets); nothing is downloading at start.
        if (item instanceof File && (/-water\.geojson$/.test(item.name) || /\.part$/.test(item.name))) item.delete()
      }
    } catch (e) {
      console.warn('[offlineCache] old water file cleanup failed:', e)
    }
  }
  return dir
}

/** Local file:// URI an asset would live at, regardless of whether it's downloaded yet. */
export function localUriFor(asset: OfflineAsset): string {
  return new File(getCacheDir(), asset.fileName).uri
}

/** True if this asset has already been downloaded, is on disk, and is non-empty.
 *  A 0-byte/partial file (interrupted download, backgrounded app, network
 *  drop mid-transfer) must NOT count as cached -- MapLibre Native throws a
 *  "pmtiles magic number exception" trying to parse an empty/truncated
 *  pmtiles file, and a corrupt GeoJSON fails to parse. `.exists` alone can't
 *  tell a good file from a wrecked one. */
export function isCached(asset: OfflineAsset): boolean {
  const f = new File(getCacheDir(), asset.fileName)
  return f.exists && (f.size ?? 0) > 0
}

/** A file by name: the downloaded copy (file:// URI) when cached, else its versioned remote URL. For per-country files
 *  of countries other than the active one (the map draws every served country's basemap, landuse, relief, contours). */
export function resolveFileUri(fileName: string): string {
  const f = new File(getCacheDir(), fileName)
  return f.exists && (f.size ?? 0) > 0 ? f.uri : remoteUrlFor(fileName)
}

/** Returns the cached local URI if present and non-empty, else the (versioned)
 *  remote URL — safe default for any consumer. A stale 0-byte/partial local
 *  file must fall through to the remote URL, not be handed to the map
 *  renderer as-is (see isCached doc comment). */
export function resolveUri(asset: OfflineAsset): string {
  const f = new File(getCacheDir(), asset.fileName)
  return f.exists && (f.size ?? 0) > 0 ? f.uri : remoteUrlFor(asset.fileName)
}

/** Same lookup, keyed by TILE_URLS-style name, for call sites that don't want to import OFFLINE_ASSETS directly. */
export function resolveUriByKey(key: string): string {
  const asset = OFFLINE_ASSETS.find(a => a.key === key)
  if (!asset) throw new Error(`offlineCache: unknown asset key "${key}"`)
  return resolveUri(asset)
}

export interface CacheStatus {
  key:      string
  label:    string
  cached:   boolean
  sizeMb:   number | null
  /** true = a newer version of this file exists on the server than what's
   *  cached on disk (see isStale() doc comment). Only meaningful when cached. */
  stale:    boolean
}

/** A bundled file the server does not publish (per the loaded manifest) and that is not on disk: nothing to show or fetch. */
function isAbsentBundled(asset: OfflineAsset): boolean {
  if (!asset.bundledWith || isCached(asset)) return false
  const manifest = getCachedTileManifest()
  return !!manifest?.files && !manifest.files[asset.fileName]
}

export function getCacheStatus(): CacheStatus[] {
  return OFFLINE_ASSETS.filter(a => !isAbsentBundled(a)).map(a => {
    const f = new File(getCacheDir(), a.fileName)
    const cached = f.exists && (f.size ?? 0) > 0
    return {
      key:    a.key,
      label:  a.label,
      cached,
      sizeMb: cached && f.size != null ? Math.round((f.size / (1024 * 1024)) * 10) / 10 : null,
      stale:  cached && isStale(a),
    }
  })
}

export function getTotalCacheSizeMb(): number {
  const statuses = getCacheStatus()
  const bytes = statuses.reduce((sum, s) => sum + (s.sizeMb ?? 0), 0)
  return Math.round(bytes * 10) / 10
}

export interface DownloadProgress {
  assetKey:    string
  assetLabel:  string
  assetIndex:  number   // 1-based
  assetCount:  number
  bytesWritten: number
  totalBytes:   number
}

/**
 * Downloads a specific list of assets sequentially (not parallel — the
 * basemap/hillshade alone can be hundreds of MB, no reason to contend for
 * bandwidth with the small GeoJSON files at the same time). Existing files
 * are overwritten (idempotent) so this doubles as an "update offline data"
 * action for whichever assets are passed in.
 */
// Every download runs after the previous one (one queue for the app): two runs writing the same `<file>.part` -- the
// automatic save started twice (a remount, a development double mount), or it and the Offline screen -- deleted each
// other's file mid-transfer, and one download then never finished (seen on device), holding up every later save.
let _downloadQueue: Promise<unknown> = Promise.resolve()

/** A transfer with no progress for this long is cancelled (a stalled connection must not hold the queue forever). */
const DOWNLOAD_STALL_MS = 45_000

export function downloadAssets(
  assets: OfflineAsset[],
  onProgress?: (p: DownloadProgress) => void,
  /** Detail level for the archives that can be cut (LEVELED_KEYS): only the prefix holding zoom <= the level's
   *  maxzoom is downloaded (one Range request), then the file's header max zoom is set to it. Default high (whole). */
  level: OfflineDetailLevel = 'high',
): Promise<void> {
  const run = _downloadQueue.then(() => downloadAssetsNow(assets, onProgress, level))
  _downloadQueue = run.catch(() => undefined)
  return run
}

async function downloadAssetsNow(
  assets: OfflineAsset[],
  onProgress: ((p: DownloadProgress) => void) | undefined,
  level: OfflineDetailLevel,
): Promise<void> {
  const dir = getCacheDir()
  // Files that travel with a chosen asset (the aerodrome details with the aerodromes) come along -- the SAME country's
  // (keys repeat across countries: looking them up in the home country's list fetched the home country's details).
  const list = [...assets]
  for (const a of assets) {
    const cc = countryOfFile(a.fileName)
    for (const b of cc ? assetsFor(cc) : OFFLINE_ASSETS) {
      if (b.bundledWith === a.key && !list.some(x => x.fileName === b.fileName)) list.push(b)
    }
  }
  assets = list.filter(a => !isAbsentBundled(a))
  // Readers of stored files (geoJsonCache, map sources) are told once at the end, also when a later file failed.
  let changed = false
  try {
  for (let i = 0; i < assets.length; i++) {
    const asset = assets[i]
    const final = new File(dir, asset.fileName)
    // Downloaded beside the good copy and swapped in once complete: an interrupted update (network drop, app
    // closed, disk full) used to leave no offline data for the asset at all, the basemap's 600+ MB included.
    const dest  = new File(dir, `${asset.fileName}.part`)
    if (dest.exists) dest.delete()
    let announcedBytes = 0
    const entry = getCachedTileManifest()?.files?.[asset.fileName]
    const prefix = LEVELED_KEYS.has(asset.key) ? levelPrefix(entry, level) : null
    let lastProgress = Date.now()
    let stalled = false
    const task = File.createDownloadTask(await remoteUrlForReady(asset.fileName), dest, {
      ...(prefix ? { headers: { Range: `bytes=0-${prefix.bytes - 1}` } } : {}),
      onProgress: ({ bytesWritten, totalBytes }) => {
        lastProgress = Date.now()
        if (totalBytes > 0) announcedBytes = totalBytes
        onProgress?.({
          assetKey: asset.key, assetLabel: asset.label,
          assetIndex: i + 1, assetCount: assets.length,
          bytesWritten, totalBytes,
        })
      },
    })
    // Stall watchdog: no progress for DOWNLOAD_STALL_MS -> cancel (downloadAsync then rejects; the catch below cleans up).
    lastProgress = Date.now()
    const watchdog = setInterval(() => {
      if (Date.now() - lastProgress > DOWNLOAD_STALL_MS) { stalled = true; try { task.cancel() } catch { /* already over */ } }
    }, 5_000)
    try {
      try { await task.downloadAsync() } finally { clearInterval(watchdog) }
      if (stalled) throw new Error(`offlineCache: download of "${asset.fileName}" stalled`)
      // Interrupted/failed downloads (network drop, app backgrounded, disk
      // full) can still leave a 0-byte or truncated file on disk even though
      // downloadAsync() didn't throw. Never leave that behind as a fake
      // "cached" asset -- delete it so isCached()/resolveUri() correctly
      // fall back to the remote URL (or the next retry starts clean).
      if (!dest.exists || (dest.size ?? 0) === 0) {
        if (dest.exists) dest.delete()
        throw new Error(`offlineCache: download of "${asset.fileName}" produced an empty/missing file`)
      }
      // A truncated file (connection dropped after some bytes) is non-empty
      // and would pass isCached(), then fail inside MapLibre with a "pmtiles
      // magic number exception". When the manifest publishes the expected
      // size, require an exact match; otherwise fall back to the size the
      // server announced for this transfer.
      // A level download is complete at the prefix length; a server that ignored the Range sent the whole file,
      // which is fine too (it is just High).
      const fullBytes = entry?.bytes ?? announcedBytes
      const gotWhole = !!prefix && !!fullBytes && dest.size === fullBytes
      const expectedBytes = prefix && !gotWhole ? prefix.bytes : fullBytes
      if (expectedBytes && dest.size !== expectedBytes) {
        const got = dest.size
        dest.delete()
        throw new Error(`offlineCache: "${asset.fileName}" is incomplete (${got} of ${expectedBytes} bytes)`)
      }
      // Record the server-side content hash this download fetched, so a
      // later isStale() check has something to compare against once the
      // manifest moves on. Best-effort: if the manifest wasn't loaded yet
      // (offline first launch, race with index.js's bootstrap fetch), this
      // asset just isn't tracked for staleness until the next successful
      // download -- never blocks or fails the download itself.
      // Complete and checked: only now does it replace the copy that was there.
      if (prefix && !gotWhole) patchMaxZoom(dest, prefix.maxzoom)
      if (final.exists) final.delete()
      dest.move(final)
      changed = true
      setLocalMaxzoom(asset.fileName, prefix && !gotWhole ? prefix.maxzoom : null)
      const serverHash = getCachedTileManifest()?.files?.[asset.fileName]?.sha256
      if (serverHash) {
        const sidecar = readSidecar()
        sidecar[asset.fileName] = serverHash
        writeSidecar(sidecar)
      }
      // The AIRAC cycle the stored airspace belongs to: lets the app tell an expired copy by the date alone, offline.
      const cc = countryOfFile(asset.fileName)
      if (cc && asset.key === 'airspace') {
        const cycle = getCachedTileManifest()?.countries?.[cc]?.['airspace']?.airac_cycle ?? null
        updateDeviceState(s => { if (cycle) s.airac[cc] = cycle; else delete s.airac[cc] })
      }
    } catch (err) {
      if (dest.exists) dest.delete()
      if (asset.bundledWith) { console.warn(`[offlineCache] ${asset.fileName} not downloaded (optional, skipped):`, err); continue }
      throw err
    }
  }
  } finally {
    if (changed) notifyDeviceData()
  }
}

/**
 * A cached JSON asset's content (local file first, so it works offline), else fetched from the server; null when neither is
 * available. For files the map needs parsed in JS (the aerodrome details), not handed to the renderer as a URI.
 */
export async function loadAssetJson(key: string): Promise<unknown | null> {
  const asset = OFFLINE_ASSETS.find(a => a.key === key)
  if (!asset) return null
  const local = readCachedAssetJson(key)
  if (local != null) return local
  try {
    const r = await fetch(await remoteUrlForReady(asset.fileName))
    return r.ok ? await r.json() : null
  } catch { return null }
}

/** The downloaded copy of a JSON asset (offline download), parsed; null when there is none. Local only, no network. */
export function readCachedAssetJson(key: string): unknown | null {
  const asset = OFFLINE_ASSETS.find(a => a.key === key)
  if (!asset) return null
  const f = new File(getCacheDir(), asset.fileName)
  if (!f.exists || (f.size ?? 0) === 0) return null
  try { return JSON.parse(f.textSync()) } catch {
    // A damaged copy must not stay: isCached() would keep calling it complete and it would never be downloaded again.
    try { f.delete() } catch { /* nothing more to do */ }
    return null
  }
}

/** Downloads every asset (required + optional) — original all-in behaviour, kept for back-compat call sites. */
export async function downloadAll(onProgress?: (p: DownloadProgress) => void): Promise<void> {
  await downloadAssets(OFFLINE_ASSETS, onProgress)
}

/** Downloads only the flight-safety-critical required assets — minimum viable "offline mode" download. */
export async function downloadRequired(onProgress?: (p: DownloadProgress) => void): Promise<void> {
  await downloadAssets(REQUIRED_ASSETS, onProgress)
}

/** Downloads a user-selected subset by key (e.g. required + whichever optional layers they checked). */
export async function downloadSelected(
  keys: string[],
  onProgress?: (p: DownloadProgress) => void,
): Promise<void> {
  const selected = OFFLINE_ASSETS.filter(a => keys.includes(a.key))
  await downloadAssets(selected, onProgress)
}

// ── Offline-copy staleness ───────────────────────────────────────────────
// downloadAssets() overwrites files in place with no record of WHICH
// server content (sha256) is now sitting on disk. Without that, a pilot
// who downloaded required (flight-safety-critical) data before a flight has
// no way to know a newer AIRAC cycle / obstacle update has since shipped to
// R2 while they were offline -- the Settings screen's cache list only shows
// "downloaded, N MB", never "outdated". Fixed by writing a small sidecar
// JSON of {fileName: sha256} next to the cached files at download time, and
// comparing it against the in-memory manifest (index.js's loadTileManifest()
// bootstrap fetch, or a Settings-triggered refreshTileManifest()) whenever
// asked.
const MANIFEST_SIDECAR_NAME = 'downloaded-manifest.json'

// Kept in memory once read: the multi-country data loader asks for every country's file versions on each data change.
let _sidecar: Record<string, string> | null = null

function readSidecar(): Record<string, string> {
  if (_sidecar) return _sidecar
  const f = new File(getCacheDir(), MANIFEST_SIDECAR_NAME)
  try {
    _sidecar = f.exists ? JSON.parse(f.textSync()) as Record<string, string> : {}
  } catch {
    _sidecar = {}
  }
  return _sidecar
}

function writeSidecar(hashes: Record<string, string>): void {
  writeSmallJson(MANIFEST_SIDECAR_NAME, hashes)
  _sidecar = hashes
}

/**
 * True if this cached asset's on-disk content hash no longer matches the
 * server manifest's current sha256 for that filename -- i.e. a newer
 * version has been uploaded to R2 since this asset was last downloaded.
 * Returns false (not stale) whenever either side is unavailable (manifest
 * not loaded yet / offline, or this asset was downloaded before this
 * sidecar existed) -- never claims staleness without evidence.
 */
/** Download size (MB) of an asset per the server manifest, or null before the
 *  manifest has loaded. Lets the opt-in UI say what "large" means. */
export function remoteSizeMb(asset: OfflineAsset): number | null {
  const bytes = getCachedTileManifest()?.files?.[asset.fileName]?.bytes
  return bytes != null && bytes > 0 ? Math.round(bytes / (1024 * 1024)) : null
}

export function isStale(asset: OfflineAsset): boolean {
  if (!isCached(asset)) return false
  const manifest = getCachedTileManifest()
  const serverHash = manifest?.files?.[asset.fileName]?.sha256
  if (!serverHash) return false
  const sidecar = readSidecar()
  const localHash = sidecar[asset.fileName]
  if (!localHash) return false
  return localHash !== serverHash
}

export function clearCache(): void {
  const dir = getCacheDir()
  for (const entry of dir.list()) entry.delete()
  _deviceState = null
  _sidecar = null
  notifyDeviceData()
}


// ── Offline per country + detail levels ────────────────────────────────────
// Each served country can be downloaded on its own, at Low (zoom <= 10) /
// Medium (<= 11) / High (whole file) for the archives below: a level is the
// first part of the SAME file on the tile host (manifest files[name].levels,
// infra scripts/pmtiles_levels.py), so nothing extra is stored on R2. The
// downloaded copy's header max zoom is set to the level, and its max zoom is
// recorded here: the map gives the source that maxzoom, so MapLibre overzooms
// instead of asking the file for tiles it does not have.

export type { OfflineDetailLevel }
export const LEVELED_KEYS: ReadonlySet<string> = new Set(['basemap', 'landuse', 'contours'])
export const DETAIL_LEVELS: readonly OfflineDetailLevel[] = ['low', 'medium', 'high']

const LEVELS_SIDECAR_NAME = 'downloaded-levels.json'

function readLevels(): Record<string, number> {
  const f = new File(getCacheDir(), LEVELS_SIDECAR_NAME)
  if (!f.exists) return {}
  try { return JSON.parse(f.textSync()) as Record<string, number> } catch { return {} }
}

function setLocalMaxzoom(fileName: string, maxzoom: number | null): void {
  const levels = readLevels()
  if (maxzoom == null) delete levels[fileName]; else levels[fileName] = maxzoom
  writeSmallJson(LEVELS_SIDECAR_NAME, levels)
}

/**
 * Writes one of the small bookkeeping files. File.write overwrites an existing file by itself (it creates the file only
 * when missing); deleting it first, as before, ended in "Unable to create file or directory: it already exists" on device
 * once these files were written often (the automatic save). Never throws: bookkeeping must not break a download or a
 * render; a failed write is logged and the in-memory state stays right for this session.
 */
function writeSmallJson(name: string, value: unknown): void {
  try {
    new File(getCacheDir(), name).write(JSON.stringify(value))
  } catch (err) {
    console.warn(`[offlineCache] ${name} not written:`, err)
  }
}

/** Max zoom of a downloaded archive cut to a detail level; undefined for a whole file or one not downloaded. */
export function localMaxzoom(fileName: string): number | undefined {
  const f = new File(getCacheDir(), fileName)
  if (!f.exists || (f.size ?? 0) === 0) return undefined
  return readLevels()[fileName]
}

/** PMTiles v3 header byte 101 = max zoom. */
function patchMaxZoom(file: File, maxzoom: number): void {
  const h = file.open(FileMode.ReadWrite)
  try {
    h.offset = 101
    h.writeBytesSync(new Uint8Array([maxzoom]))
  } finally {
    h.close()
  }
}

/** The level a country's basemap was downloaded at (null: not downloaded). */
export function countryLevel(country: string): OfflineDetailLevel | null {
  const file = countryArchiveFile(country, 'basemap')
  const f = new File(getCacheDir(), file)
  if (!f.exists || (f.size ?? 0) === 0) return null
  const z = readLevels()[file]
  return z == null ? 'high' : z <= 10 ? 'low' : 'medium'
}

/** Countries the PILOT downloaded (Offline data screen) whose aviation data is complete, sorted. Countries whose aviation
 *  files were only saved automatically (safety set, see saveAviation) are not listed: they have no basemap level. */
export function downloadedCountries(): string[] {
  return readDeviceState().user.filter(hasAviationOnDevice).sort()
}

export interface CountryOfflineStatus {
  country: string
  downloaded: boolean
  level: OfflineDetailLevel | null
  sizeMb: number
  /** Required data has a newer version on the server. */
  stale: boolean
}

export function countryStatus(country: string): CountryOfflineStatus {
  const assets = assetsFor(country).filter(a => a.key !== 'basemapOverview' && !SHARED_KEYS.has(a.key))
  let bytes = 0
  for (const a of assets) {
    const f = new File(getCacheDir(), a.fileName)
    if (f.exists) bytes += f.size ?? 0
  }
  return {
    country,
    // Downloaded by the pilot: an automatic save of the aviation files alone is not a download (no basemap level).
    downloaded: readDeviceState().user.includes(country) && assets.filter(a => a.required).every(isCached),
    level: countryLevel(country),
    sizeMb: Math.round(bytes / (1024 * 1024) * 10) / 10,
    stale: assets.filter(a => a.required).some(isStale),
  }
}

/** Download size (bytes) of a country at a level with the given optional keys, from the manifest; null before it loaded. */
export function countryDownloadBytes(country: string, optionalKeys: ReadonlySet<string>, level: OfflineDetailLevel): number | null {
  const files = getCachedTileManifest()?.files
  if (!files) return null
  let bytes = 0
  for (const a of assetsFor(country)) {
    if (a.key === 'basemapOverview' || SHARED_KEYS.has(a.key)) continue
    if (!a.required && !optionalKeys.has(a.key) && !(a.bundledWith && optionalKeys.has(a.bundledWith))) continue
    const e = files[a.fileName]
    if (!e) continue
    bytes += (LEVELED_KEYS.has(a.key) ? levelPrefix(e, level)?.bytes : undefined) ?? e.bytes
  }
  return bytes
}

/** Download one country: its required data, the chosen optional layers (archives at `level`), and the shared overview. */
export async function downloadCountry(
  country: string,
  optionalKeys: ReadonlySet<string>,
  level: OfflineDetailLevel,
  onProgress?: (p: DownloadProgress) => void,
): Promise<void> {
  const assets = assetsFor(country).filter(a => a.required || optionalKeys.has(a.key))
  await downloadAssets(assets, onProgress, level)
  updateDeviceState(s => {
    if (!s.user.includes(country)) s.user.push(country)
    delete s.autoSeen[country]
  })
}

/** Files of every country in one (not the overview, which has its own rule): kept while another country's aviation
 *  data is on the device, not counted in a country's size. */
const SHARED_KEYS: ReadonlySet<string> = new Set(['airspaceTiles'])

function othersHaveAviation(country: string): boolean {
  return deviceAviation().some(d => d.country !== country)
}

/** Remove one country's files (the shared overview stays while another country is downloaded). */
export function clearCountry(country: string): void {
  const keepOverview = downloadedCountries().some(c => c !== country)
  const keepShared = othersHaveAviation(country)
  for (const a of assetsFor(country)) {
    if (a.key === 'basemapOverview' && keepOverview) continue
    if (SHARED_KEYS.has(a.key) && keepShared) continue
    const f = new File(getCacheDir(), a.fileName)
    if (f.exists) f.delete()
    setLocalMaxzoom(a.fileName, null)
  }
  updateDeviceState(s => {
    s.user = s.user.filter(c => c !== country)
    delete s.autoSeen[country]
    delete s.airac[country]
  })
  notifyDeviceData()
}


// ── Aviation data per country on the device (user downloads + automatic saves) ──
// The pilot downloads few countries (often only the home one at a low level) and streams the rest online. What must not
// depend on the connection is the aviation data of the SAFETY set (own position, route, home): those files are small
// (a few MB per country) and are saved automatically while online (MapScreen's auto-save, rules in
// @open-vfr/shared/deviceAviationData). The state below records who put a country there, when an auto-saved one was
// last needed, the AIRAC cycle of each stored airspace file, and when the manifest was last fetched.

const DEVICE_STATE_NAME = 'device-countries.json'

interface DeviceState {
  /** Countries the pilot downloaded. */
  user: string[]
  /** Auto-saved countries -> last time they were in the safety set (ms). */
  autoSeen: Record<string, number>
  /** Country -> AIRAC cycle of the stored airspace file. */
  airac: Record<string, string>
  /** Last time a manifest was fetched from the network (ms), null if never. */
  lastCheck: number | null
}

const COUNTRY_FILE_RE = /^([a-z]{2})-/

function countryOfFile(fileName: string): string | null {
  return COUNTRY_FILE_RE.exec(fileName)?.[1] ?? null
}

let _deviceState: DeviceState | null = null

function readDeviceState(): DeviceState {
  if (_deviceState) return _deviceState
  const f = new File(getCacheDir(), DEVICE_STATE_NAME)
  let s: Partial<DeviceState> | null = null
  if (f.exists) { try { s = JSON.parse(f.textSync()) as Partial<DeviceState> } catch { s = null } }
  _deviceState = {
    // First run of this version: every country whose files were complete was a download by the pilot (nothing was
    // saved automatically before), with the shared overview as the old completeness rule required.
    user: Array.isArray(s?.user) ? s!.user : legacyDownloadedCountries(),
    autoSeen: s?.autoSeen && typeof s.autoSeen === 'object' ? s.autoSeen : {},
    airac: s?.airac && typeof s.airac === 'object' ? s.airac : {},
    lastCheck: typeof s?.lastCheck === 'number' ? s.lastCheck : null,
  }
  if (!s) writeDeviceState(_deviceState)
  return _deviceState
}

function writeDeviceState(s: DeviceState): void {
  writeSmallJson(DEVICE_STATE_NAME, s)
}

/** Bookkeeping only; readers are not told (see notifyDeviceData: only stored FILES changing matters to them). */
function updateDeviceState(change: (s: DeviceState) => void): void {
  const s = readDeviceState()
  change(s)
  writeDeviceState(s)
}

function notifyDeviceData(): void {
  deviceListeners.forEach(l => { try { l() } catch { /* a listener's problem */ } })
}

const deviceListeners = new Set<() => void>()
/** Called whenever stored files change (a download or automatic save completed, a country or the cache removed). */
export function onDeviceDataChange(listener: () => void): () => void {
  deviceListeners.add(listener)
  return () => { deviceListeners.delete(listener) }
}

function legacyDownloadedCountries(): string[] {
  const out = new Set<string>()
  for (const e of getCacheDir().list()) {
    const m = /^([a-z]{2})-airspace\.geojson$/.exec(e.name)
    if (m && assetsFor(m[1]!).filter(a => a.required).every(isCached)) out.add(m[1]!)
  }
  return [...out].sort()
}

/** The aviation files of a country that are saved automatically: the required datasets (not the shared overview), the
 *  files bundled with them (aerodrome details), the large-lakes file the glide check reads and the terrain maximum grid
 *  (MSA over the corridor, a few MB). No map archives. */
export function aviationAssets(country: string): OfflineAsset[] {
  return assetsFor(country).filter(a => (a.required && a.key !== 'basemapOverview') || !!a.bundledWith || a.key === 'lakes' || a.key === 'mef')
}

/** URIs of one kind of per-country file on the device (non-empty), every country, the home country's first. */
export function cachedCountryFiles(kind: 'hillshade' | 'mef'): string[] {
  // a hillshade may be the temporary next- twin (countryData NEXT_ARCHIVE_PREFIX): one per country, the current name's
  const re = kind === 'mef' ? /^([a-z]{2})-mef\.mef$/ : /^(?:next-)?([a-z]{2})-hillshade\.pmtiles$/
  const home = activeCountry()
  const byCc = new Map<string, string>()
  for (const e of getCacheDir().list()) {
    const m = re.exec(e.name)
    if (!m || !(e instanceof File) || (e.size ?? 0) === 0) continue
    const cc = m[1]!
    if (!byCc.has(cc) || kind === 'mef' || e.name === countryArchiveFile(cc, 'hillshade')) byCc.set(cc, e.uri)
  }
  const out = [...byCc].map(([cc, uri]) => ({ cc, uri }))
  return out.sort((a, b) => (a.cc === home ? -1 : b.cc === home ? 1 : a.cc.localeCompare(b.cc))).map(x => x.uri)
}

/** The country's required aviation datasets are all on the device (user download or automatic save). */
export function hasAviationOnDevice(country: string): boolean {
  return assetsFor(country).filter(a => a.required && a.key !== 'basemapOverview').every(isCached)
}

/** Every country with aviation files on the device, with completeness, update and AIRAC state (manifest as known now). */
export function deviceAviation(): DeviceCountryAviation[] {
  const s = readDeviceState()
  const out: DeviceCountryAviation[] = []
  for (const e of getCacheDir().list()) {
    const m = /^([a-z]{2})-airspace\.geojson$/.exec(e.name)
    if (!m) continue
    const cc = m[1]!
    out.push({
      country: cc,
      onDevice: hasAviationOnDevice(cc),
      updateAvailable: aviationAssets(cc).some(isStale),
      cycle: s.airac[cc] ?? null,
    })
  }
  return out.sort((a, b) => a.country.localeCompare(b.country))
}

/** Countries whose aviation files were saved automatically (not downloaded by the pilot). */
export function autoSavedCountries(): string[] {
  const user = new Set(readDeviceState().user)
  return deviceAviation().map(d => d.country).filter(c => !user.has(c))
}

/**
 * Saves (or brings up to date) a country's aviation files on the device: the missing and the outdated ones. Called
 * online only. A country the pilot did not download is recorded as auto-saved, last needed now.
 */
export async function saveAviation(country: string): Promise<void> {
  const todo = aviationAssets(country).filter(a => !isCached(a) || isStale(a))
  if (todo.length > 0) await downloadAssets(todo)
  updateDeviceState(s => { if (!s.user.includes(country)) s.autoSeen[country] = Date.now() })
}

/** Removes an auto-saved country's aviation files (never a country the pilot downloaded). */
export function removeAutoSaved(country: string): void {
  if (readDeviceState().user.includes(country)) return
  const keepShared = othersHaveAviation(country)
  for (const a of aviationAssets(country)) {
    if (SHARED_KEYS.has(a.key) && keepShared) continue
    const f = new File(getCacheDir(), a.fileName)
    if (f.exists) f.delete()
  }
  updateDeviceState(s => { delete s.autoSeen[country]; delete s.airac[country] })
  notifyDeviceData()
}

/** Last-needed times of the auto-saved countries, and a way to store the pruned map (see pruneAutoSaved). */
export function autoSavedLastSeen(): Record<string, number> {
  return { ...readDeviceState().autoSeen }
}
export function setAutoSavedLastSeen(lastSeen: Record<string, number>): void {
  updateDeviceState(s => { s.autoSeen = { ...lastSeen } })
}

/** The pilot's own downloads (for the auto-save rules). */
export function userDownloadedCountries(): string[] {
  return [...readDeviceState().user]
}

/** Records that a manifest was just fetched from the network ("last checked" in the freshness notice). */
export function recordManifestCheck(at: number = Date.now()): void {
  updateDeviceState(s => { s.lastCheck = at })
}

/** When a manifest was last fetched from the network (ms), null if never. */
export function lastManifestCheck(): number | null {
  return readDeviceState().lastCheck
}

/**
 * The downloaded copy of a file when it may be used instead of the network: on the device, and either no manifest entry
 * to compare with (offline start without a stored manifest, a file the server dropped) or its recorded hash equals the
 * manifest's. null otherwise (not stored, or the server has another version: fetch, and fall back to the copy only if
 * that fails).
 */
export function currentLocalUri(fileName: string): string | null {
  const f = new File(getCacheDir(), fileName)
  if (!f.exists || (f.size ?? 0) === 0) return null
  const serverHash = getCachedTileManifest()?.files?.[fileName]?.sha256
  if (!serverHash) return f.uri
  return readSidecar()[fileName] === serverHash ? f.uri : null
}

/** The stored copy of a file whatever its version (fallback when the network fails), or null. */
export function localUriIfCached(fileName: string): string | null {
  const f = new File(getCacheDir(), fileName)
  return f.exists && (f.size ?? 0) > 0 ? f.uri : null
}

/** The downloaded copy of a JSON file, parsed off the synchronous path; null when there is none or it is damaged (then
 *  deleted, so it is fetched again). */
export async function readLocalJson(fileName: string): Promise<unknown | null> {
  const f = new File(getCacheDir(), fileName)
  if (!f.exists || (f.size ?? 0) === 0) return null
  try { return JSON.parse(await f.text()) } catch {
    try { f.delete() } catch { /* nothing more to do */ }
    return null
  }
}
