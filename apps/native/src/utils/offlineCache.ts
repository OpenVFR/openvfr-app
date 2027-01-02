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

import { townsFile } from '@open-vfr/shared/townSearch'
import { AppState, Platform } from 'react-native'
import { File, Directory, Paths, FileMode } from 'expo-file-system'
import { demCountryOf } from '@open-vfr/shared/terrainDem'
import { archiveNames, getCachedTileManifest, levelPrefix, type OfflineDetailLevel } from '@open-vfr/shared/tileManifest'
import { tileFileUrl, tileFileUrlReady, homeCountry } from '../config'
import { countryDatasetFile, countryArchiveFile, countryMefFile, countryTerrainFile, countryDisplayTilesFile, type CountryDataset, type CountryArchive } from '@open-vfr/shared/countryData'
import type { DeviceCountryAviation } from '@open-vfr/shared/deviceAviationData'
import type { CountryOnDevice } from '@open-vfr/shared/offlineReadiness'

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
  return storedFile(storedName(asset.fileName))?.uri ?? remoteUrlForReady(asset.fileName)
}

// One asset list per country: buildAssets(() => cc), file names resolved at every access (getter). OFFLINE_ASSETS below is
// the HOME country's (a getter on homeCountry(), so its call sites follow Settings); assetsFor(cc) is any country's.
// An archive's fileName is the name to DOWNLOAD now (the manifest's, see countryArchiveFile and countryTerrainFile); a copy stored under its
// twin name is found by storedName().
function dataset(c: () => string, key: string, kind: CountryDataset, label: string, required: boolean, without?: string, defaultOn = false): OfflineAsset {
  return { key, label, required, without, defaultOn, get fileName() { return countryDatasetFile(c(), kind) } }
}
function archive(c: () => string, key: string, kind: CountryArchive, label: string, without: string, defaultOn = false): OfflineAsset {
  return { key, label, required: false, without, defaultOn, get fileName() { return countryArchiveFile(c(), kind) } }
}

function buildAssets(c: () => string): OfflineAsset[] {
  return [
  archive(c, 'basemap', 'basemap', 'Basemap (large)',
    'No roads, towns, lakes or coastline under the aviation layers at map zooms; only the coarse Europe overview.', true),
  // Shared Europe-wide low-zoom overview (z0-6) -- small (generalization
  // dominates over area at low zoom, unlike the country-detail basemap
  // above), same file regardless of which country's detail basemap is
  // active. Marked required: without it, offline users see bare gray past
  // the detail basemap's own country bbox/zoom range -- the same visible
  // gap this whole split was built to close, now also true offline.
  { key: 'basemapOverview',   label: 'Basemap overview',      fileName: 'europe-overview.pmtiles',      required: true },
  archive(c, 'landuse', 'landuse', 'Terrain (landuse)',
    'No farmland, built-up or wetland shading on the map.', true),
  // Doubles as the offline elevation model (src/utils/terrainDem.ts): the
  // vertical profile and AGL airspace limits read ground elevation from it
  // when the elevation API is unreachable.
  { key: 'hillshade', label: 'Terrain elevation + hillshade (large)', required: false, defaultOn: true, get fileName() { return countryTerrainFile(c()) },
    without: 'Offline: no terrain or MSA line in the vertical profile, and airspace tops given above ground (AGL) are drawn open or from the coarse terrain grid. Also no relief shading on the map.' },
  archive(c, 'contours', 'contours', 'Contour lines',
    'No elevation contour lines on the map.'),
  // Small (a few MB): highest terrain per ~15" cell, the offline corridor-
  // maximum MSA without the large hillshade DEM above (see mefGrid.ts).
  { key: 'mef', label: 'Terrain maximum grid (MSA)', required: false, defaultOn: true,
    without: 'Offline: the minimum safe altitude only looks at terrain under the route line, not the corridor either side of it, unless the large terrain elevation file is downloaded.',
    get fileName() { return countryMefFile(c()) } },
  dataset(c, 'airspace',         'airspace',         'Airspace',              true),
  dataset(c, 'aerodromes',       'aerodromes',       'Aerodromes',            true),
  dataset(c, 'navaids',          'navaids',          'Navaids',               true),
  dataset(c, 'waypoints',        'waypoints',        'Waypoints',             true),
  dataset(c, 'runways',          'runways',          'Runways',               true),
  dataset(c, 'runwayThresholds', 'runwayThresholds', 'Runway thresholds',     true),
  dataset(c, 'obstacles',        'obstacles',        'Obstacles',             true),
  dataset(c, 'landmarks',        'landmarks',        'Landmarks',             true),
  // Display tiles (<cc>-<kind>.pmtiles from the tile pipeline): the map draws airspace, obstacles, landmarks and taxiways
  // from these, the GeoJSON is for the alerts/MSA/taps. Travel with their dataset; may be absent (not published yet):
  // skipped.
  { key: 'airspaceTiles', label: 'Airspace (map tiles)', required: false, bundledWith: 'airspace',
    get fileName() { return countryDisplayTilesFile(c(), 'airspace') } },
  { key: 'obstaclesTiles', label: 'Obstacles (map tiles)', required: false, bundledWith: 'obstacles',
    get fileName() { return countryDisplayTilesFile(c(), 'obstacles') } },
  { key: 'landmarksTiles', label: 'Landmarks (map tiles)', required: false, bundledWith: 'landmarks',
    get fileName() { return countryDisplayTilesFile(c(), 'landmarks') } },
  { key: 'summitsTiles', label: 'Summits & passes (map tiles)', required: false, bundledWith: 'landmarks',
    get fileName() { return countryDisplayTilesFile(c(), 'summits') } },
  // Cities, towns and villages for the search (a few KB to 300 KB).
  { key: 'towns', label: 'Towns (search)', required: false, bundledWith: 'landmarks',
    get fileName() { return townsFile(c()) } },
  { key: 'aerowaysTiles', label: 'Taxiways (map tiles)', required: false, bundledWith: 'aeroways',
    get fileName() { return countryDisplayTilesFile(c(), 'aeroways') } },
  // Circuits, noise-sensitive areas, holdings and club-map features: drawn by the aerodrome details layer. Always downloaded
  // with the aerodromes (their curated fields are in that file), but may be absent: see `bundledWith`.
  { key: 'aerodromeDetails', label: 'Aerodrome details (circuits, areas)', required: false, bundledWith: 'aerodromes',
    get fileName() { return countryDatasetFile(c(), 'aerodromeDetails') } },
  dataset(c, 'aeroways',         'aeroways',         'Taxiways & aprons',     false,
    'No taxiways or aprons drawn at the aerodromes (runways are unaffected).', true),
  dataset(c, 'lakes',            'lakes',            'Large lakes (glide check)', false, undefined, true),
  ]
}

export const OFFLINE_ASSETS: OfflineAsset[] = buildAssets(homeCountry)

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

export function getCacheDir(): Directory {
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
      if (legacy.exists && !target.exists) legacy.moveSync(target)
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

// ── Stored files ──

/** The stored file of that name when it is on the device and non-empty, else null. */
function storedFile(fileName: string): File | null {
  const f = new File(getCacheDir(), fileName)
  return f.exists && (f.size ?? 0) > 0 ? f : null
}

/** The other names a country archive is or was published under (archiveNames), newest first; empty for other files. */
const archiveTwins = (fileName: string): string[] => archiveNames(fileName).filter(n => n !== fileName)

/**
 * The name a file is stored under: the name itself when stored, else its archive twin when THAT is stored (a basemap
 * downloaded before the manifest started -- or stopped -- listing the next- name), else the name. Every "is it on the
 * device" question goes through this, so such a copy is still used and found by removal.
 */
export function storedName(fileName: string): string {
  if (storedFile(fileName)) return fileName
  return archiveTwins(fileName).find(n => storedFile(n)) ?? fileName
}

/** On the device (under its name or its archive twin's). */
export function isStored(fileName: string): boolean {
  return !!storedFile(storedName(fileName))
}

/** Deletes a stored file and its archive twin, with their bookkeeping. */
function deleteStored(fileName: string): void {
  for (const n of [fileName, ...archiveTwins(fileName)]) {
    const f = new File(getCacheDir(), n)
    if (f.exists) { try { f.delete() } catch (err) { console.warn(`[offlineCache] ${n} not deleted:`, err) } }
    setLocalLevel(n, null)
  }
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
  return isStored(asset.fileName)
}

/** A file by name: the downloaded copy (file:// URI) when cached, else its versioned remote URL. For per-country files
 *  of countries other than the active one (the map draws every served country's basemap, landuse, relief, contours). */
export function resolveFileUri(fileName: string): string {
  return storedFile(storedName(fileName))?.uri ?? remoteUrlFor(fileName)
}

/** Returns the cached local URI if present and non-empty, else the (versioned)
 *  remote URL — safe default for any consumer. A stale 0-byte/partial local
 *  file must fall through to the remote URL, not be handed to the map
 *  renderer as-is (see isCached doc comment). */
export function resolveUri(asset: OfflineAsset): string {
  return resolveFileUri(asset.fileName)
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

/** An optional file (bundled or not) the server does not publish (per the loaded manifest) and that is not on disk:
 *  nothing to show or fetch (a 404 body must never be stored as the file). */
function isAbsentOptional(asset: OfflineAsset): boolean {
  if (asset.required || isCached(asset)) return false
  const manifest = getCachedTileManifest()
  return !!manifest?.files && !manifest.files[asset.fileName]
}

export function getCacheStatus(): CacheStatus[] {
  return OFFLINE_ASSETS.filter(a => !isAbsentOptional(a)).map(a => {
    const f = storedFile(storedName(a.fileName))
    const cached = !!f
    return {
      key:    a.key,
      label:  a.label,
      cached,
      sizeMb: f && f.size != null ? Math.round((f.size / (1024 * 1024)) * 10) / 10 : null,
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
  // Required files first: an optional one (terrain grid, lakes, display tiles) must not hold them up or, failing, abort them.
  assets = list.filter(a => !isAbsentOptional(a)).sort((a, b) => Number(b.required) - Number(a.required))
  // Readers of stored files (geoJsonCache, map sources) are told once at the end, also when a later file failed.
  let changed = false
  const optionalFailed: string[] = []
  try {
  for (let i = 0; i < assets.length; i++) {
    const asset = assets[i]
    const final = new File(dir, asset.fileName)
    // Downloaded beside the good copy and swapped in once complete: an interrupted update (network drop, app
    // closed, disk full) used to leave no offline data for the asset at all, the basemap's 600+ MB included.
    const dest  = new File(dir, `${asset.fileName}.part`)
    if (dest.exists) dest.delete()
    let announcedBytes = 0
    // The URL first: it waits for the manifest, and the entry (level prefix, expected size) must come from it.
    const url = await remoteUrlForReady(asset.fileName)
    const entry = getCachedTileManifest()?.files?.[asset.fileName]
    // What this download fetches, from the SAME manifest as its URL: a manifest refreshed during a long transfer
    // describes a newer file than the bytes arriving, and recording its hash marked an old copy as current.
    const cc = countryOfFile(asset.fileName)
    const cycleAtStart = cc && asset.key === 'airspace'
      ? getCachedTileManifest()?.countries?.[cc]?.['airspace']?.airac_cycle ?? null
      : null
    const prefix = LEVELED_KEYS.has(asset.key) ? levelPrefix(entry, level) : null
    try {
      await downloadWithStallGuard(url, dest, {
        stallMs: DOWNLOAD_STALL_MS, label: `offlineCache: download of "${asset.fileName}"`,
        ...(prefix ? { headers: { Range: `bytes=0-${prefix.bytes - 1}` } } : {}),
        onProgress: ({ bytesWritten, totalBytes }) => {
          if (totalBytes > 0) announcedBytes = totalBytes
          onProgress?.({
            assetKey: asset.key, assetLabel: asset.label,
            assetIndex: i + 1, assetCount: assets.length,
            bytesWritten, totalBytes,
          })
        },
      })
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
      dest.moveSync(final)
      changed = true
      setLocalLevel(asset.fileName, prefix && !gotWhole ? { maxzoom: prefix.maxzoom, level } : null)
      // A copy of this archive under another of its names (next- vs plain, hillshade vs terrain) is replaced by this one.
      for (const twin of archiveTwins(asset.fileName)) { const t = new File(dir, twin); if (t.exists) t.delete(); setLocalLevel(twin, null) }
      // No hash known for these bytes: any earlier record is dropped (it described the replaced file).
      const sidecar = { ...readSidecar() }
      if (entry?.sha256) sidecar[asset.fileName] = entry.sha256
      else delete sidecar[asset.fileName]
      writeSidecar(sidecar)
      // The AIRAC cycle the stored airspace belongs to: lets the app tell an expired copy by the date alone, offline.
      if (cc && asset.key === 'airspace') {
        updateDeviceState(s => { if (cycleAtStart) s.airac[cc] = cycleAtStart; else delete s.airac[cc] })
      }
    } catch (err) {
      if (dest.exists) dest.delete()
      if (!asset.required) {
        // Not stopping the others; reported at the end (a listed file the map needs, so the caller retries).
        console.warn(`[offlineCache] ${asset.fileName} not downloaded (optional):`, err)
        optionalFailed.push(asset.fileName)
        continue
      }
      throw err
    }
  }
  } finally {
    if (changed) notifyDeviceData()
  }
  if (optionalFailed.length > 0) throw new IncompleteDownloadError(optionalFailed)
}

/** Asking again would bring the same answer: an HTTP 4xx, or a server that sends more than asked for. */
class DownloadRefusedError extends Error {}

interface DownloadOptions {
  stallMs: number
  label: string
  headers?: Record<string, string>
  /** Cancel (and do not try again) when more than this arrives or is announced: a server that ignored the Range. */
  maxBytes?: number
  /** Cancels the transfer, a wait for the foreground and further attempts; the call then rejects. */
  signal?: AbortSignal
  onProgress?: (p: { bytesWritten: number; totalBytes: number }) => void
}

/**
 * Downloads `url` to `dest` and cancels it when no progress comes for `stallMs` (a stalled link must not hang the caller):
 * rejects with "<label> stalled (no progress for N s)". The caller checks and moves the finished file.
 */
export async function downloadWithStallGuard(url: string, dest: File, opts: DownloadOptions): Promise<void> {
  // The OS suspends or kills the transfer while the app is in the background (switching apps): wait for the app to be
  // active again and retry, instead of failing the whole download.
  const MAX_ATTEMPTS = 4
  for (let attempt = 1; ; attempt++) {
    try {
      await waitForForeground(opts.signal)
      if (opts.signal?.aborted) throw new Error(`${opts.label} cancelled`)
      await downloadOnce(url, dest, opts)
      return
    } catch (err) {
      if (attempt >= MAX_ATTEMPTS || err instanceof DownloadRefusedError || opts.signal?.aborted) throw err
      try { if (dest.exists) dest.delete() } catch { /* ignore */ }
      console.warn(`[offlineCache] ${opts.label} interrupted (attempt ${attempt}), retrying:`, err)
      await new Promise(r => setTimeout(r, 1_000))
    }
  }
}

/** Resolves when the app is active, or `signal` is aborted (the caller checks). */
function waitForForeground(signal?: AbortSignal): Promise<void> {
  if (AppState.currentState === 'active' || signal?.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const done = () => { sub.remove(); signal?.removeEventListener('abort', done); resolve() }
    const sub = AppState.addEventListener('change', s => { if (s === 'active') done() })
    signal?.addEventListener('abort', done)
  })
}

async function downloadOnce(url: string, dest: File, opts: DownloadOptions): Promise<void> {
  let last = Date.now()
  let stalled = false
  let paused = false
  let tooMuch = false
  // A ranged download (a Low / Medium map level) cannot be resumed: the native side adds its own Range header to ours, and
  // the tile host answers 400 to two. It is cancelled in the background and started again on return.
  const ranged = Object.keys(opts.headers ?? {}).some(h => h.toLowerCase() === 'range')
  let restart = false
  // Timers are frozen in the background: on return the idle time would look like a stall. Start counting afresh.
  // Android kills the transfer's network in the background: pause it (keeps the bytes so far) and resume on return.
  // iOS keeps a native background session running, nothing to do there.
  const appSub = AppState.addEventListener('change', s => {
    if (s === 'active') last = Date.now()
    else if (Platform.OS === 'android' && ranged) { paused = true; restart = true; try { task.cancel() } catch { /* already over */ } }
    else if (Platform.OS === 'android') { paused = true; try { task.pause() } catch { /* not active */ } }
  })
  const task = File.createDownloadTask(url, dest, {
    ...(opts.headers ? { headers: opts.headers } : {}),
    onProgress: (p) => {
      last = Date.now()
      if (opts.maxBytes != null && Math.max(p.bytesWritten, p.totalBytes) > opts.maxBytes) { tooMuch = true; try { task.cancel() } catch { /* already over */ } }
      opts.onProgress?.(p)
    },
  })
  const onAbort = () => { try { task.cancel() } catch { /* already over */ } }
  opts.signal?.addEventListener('abort', onAbort)
  const watchdog = setInterval(() => {
    if (!paused && Date.now() - last > opts.stallMs) { stalled = true; try { task.cancel() } catch { /* already over */ } }
  }, 5_000)
  const stalledError = (cause?: unknown) => new Error(`${opts.label} stalled (no progress for ${opts.stallMs / 1000} s)`, cause ? { cause } : undefined)
  // HTTP status of the latest response (expo-file-system 59 DownloadTask.response): null before one arrived or when the
  // platform reports none. A 4xx/5xx body may be written to `dest` without downloadAsync() rejecting, which used to
  // surface only as a size mismatch ("incomplete") further down.
  const httpStatus = (): number | null => {
    try { return task.response?.status ?? null } catch { return null }
  }
  const tooMuchError = (cause?: unknown) => new DownloadRefusedError(`${opts.label}: the server sends more than asked for`, cause ? { cause } : undefined)
  const httpError = (status: number, cause?: unknown) => new (status >= 400 && status < 500 ? DownloadRefusedError : Error)(`${opts.label} failed: HTTP ${status}`, cause ? { cause } : undefined)
  const cancelledError = () => new Error(`${opts.label} cancelled`)
  const startAgain = async (): Promise<void> => {
    await waitForForeground(opts.signal)
    if (opts.signal?.aborted) throw cancelledError()
    try { if (dest.exists) dest.delete() } catch { /* the new task overwrites it */ }
    return downloadOnce(url, dest, opts)
  }
  try {
    let res = await task.downloadAsync()
    // null: paused (app in the background). Continue from the bytes already received once it is active again.
    while (res === null && !restart) {
      await waitForForeground(opts.signal)
      if (opts.signal?.aborted) throw cancelledError()
      last = Date.now()
      paused = false
      res = await task.resumeAsync()
    }
  } catch (err) {
    if (opts.signal?.aborted) throw cancelledError()
    if (restart) return await startAgain()
    // the watchdog's cancel makes downloadAsync reject: say so, not just "cancelled"
    if (tooMuch) throw tooMuchError(err)
    if (stalled) throw stalledError(err)
    const status = httpStatus()
    if (status != null && (status < 200 || status >= 300)) throw httpError(status, err)
    throw err
  } finally {
    clearInterval(watchdog)
    opts.signal?.removeEventListener('abort', onAbort)
    appSub.remove()
  }
  if (opts.signal?.aborted) throw cancelledError()
  if (restart && httpStatus() === null) return startAgain()
  if (tooMuch) throw tooMuchError()
  if (stalled) throw stalledError()
  const status = httpStatus()
  if (status != null && (status < 200 || status >= 300)) throw httpError(status)
}

/** Every required file was stored, but these optional ones (listed by the server) were not: retry later. */
export class IncompleteDownloadError extends Error {
  constructor(readonly files: string[]) {
    super(`offlineCache: not downloaded: ${files.join(', ')}`)
    this.name = 'IncompleteDownloadError'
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
  const raw = readSmallJson(MANIFEST_SIDECAR_NAME)
  _sidecar = raw && typeof raw === 'object' ? raw as Record<string, string> : {}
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
  // Stored under its archive twin's name: outdated unless it is known to be the very file published now (the tile host
  // renamed it; downloading hundreds of MB again would change nothing).
  const name = storedName(asset.fileName)
  const localHash = readSidecar()[name]
  if (!localHash) return name !== asset.fileName
  return localHash !== serverHash
}

export function clearCache(): void {
  const dir = getCacheDir()
  for (const entry of dir.list()) entry.delete()
  _deviceState = null
  _sidecar = null
  _levels = null
  notifyDeviceData()
}


// ── Offline per country + detail levels ────────────────────────────────────
// Each served country can be downloaded on its own, at Low (zoom <= 10) /
// Medium (<= 11) / High (whole file) for the archives below: a level is the
// first part of the SAME file on the tile host (manifest files[name].levels, see docs/self-hosting.md), so nothing extra
// is published. The
// downloaded copy's header max zoom is set to the level, and its max zoom is
// recorded here: the map gives the source that maxzoom, so MapLibre overzooms
// instead of asking the file for tiles it does not have.

export type { OfflineDetailLevel }
export const LEVELED_KEYS: ReadonlySet<string> = new Set(['basemap', 'landuse', 'contours'])
export const DETAIL_LEVELS: readonly OfflineDetailLevel[] = ['low', 'medium', 'high']

const LEVELS_SIDECAR_NAME = 'downloaded-levels.json'

/** A file cut to a level: its max zoom and the level chosen. (Older entries are a bare max zoom.) */
interface StoredLevel { maxzoom: number; level?: OfflineDetailLevel }

// Kept in memory once read (like _sidecar): the map asks for every archive's level on data changes.
let _levels: Record<string, StoredLevel> | null = null

function readLevels(): Record<string, StoredLevel> {
  if (_levels) return _levels
  const raw = readSmallJson(LEVELS_SIDECAR_NAME)
  const out: Record<string, StoredLevel> = {}
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === 'number') out[k] = { maxzoom: v }
      else if (v && typeof v === 'object' && typeof (v as StoredLevel).maxzoom === 'number') out[k] = v as StoredLevel
    }
  }
  return (_levels = out)
}

function setLocalLevel(fileName: string, level: StoredLevel | null): void {
  const levels = { ...readLevels() }
  if (!level && !(fileName in levels)) return
  if (level == null) delete levels[fileName]; else levels[fileName] = level
  _levels = levels
  writeSmallJson(LEVELS_SIDECAR_NAME, levels)
}

/**
 * Writes one of the small bookkeeping files. File.write overwrites an existing file by itself (it creates the file only
 * when missing); deleting it first, as before, ended in "Unable to create file or directory: it already exists" on device
 * once these files were written often (the automatic save). Never throws: bookkeeping must not break a download or a
 * render; a failed write is logged and the in-memory state stays right for this session.
 */
function writeSmallJson(name: string, value: unknown): void {
  // Written beside and moved over the file: a kill mid-write must not leave invalid JSON (readSmallJson falls back to
  // the .tmp when the move did not happen).
  const dir = getCacheDir()
  const tmp = new File(dir, `${name}.tmp`)
  try {
    tmp.writeSync(JSON.stringify(value))
    const target = new File(dir, name)
    if (target.exists) target.delete()
    tmp.moveSync(target)
  } catch (err) {
    console.warn(`[offlineCache] ${name} not written:`, err)
  }
}

/** One of the small bookkeeping files, parsed: undefined when absent, null when unreadable (logged). */
function readSmallJson(name: string): unknown | null | undefined {
  const dir = getCacheDir()
  for (const n of [name, `${name}.tmp`]) {
    const f = new File(dir, n)
    if (!f.exists) continue
    try { return JSON.parse(f.textSync()) } catch (err) {
      console.warn(`[offlineCache] ${n} unreadable:`, err)
      if (n === name) continue
      return null
    }
  }
  return new File(dir, name).exists ? null : undefined
}

/** Max zoom of a downloaded archive cut to a detail level; undefined for a whole file or one not downloaded. */
export function localMaxzoom(fileName: string): number | undefined {
  const name = storedName(fileName)
  if (!storedFile(name)) return undefined
  return readLevels()[name]?.maxzoom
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
  const file = storedName(countryArchiveFile(country, 'basemap'))
  if (!storedFile(file)) return null
  const stored = readLevels()[file]
  if (!stored) return 'high'
  if (stored.level) return stored.level
  // An entry from before the level was recorded: match its max zoom with the manifest's levels for the file.
  const entry = getCachedTileManifest()?.files?.[countryArchiveFile(country, 'basemap')]
  if (levelPrefix(entry, 'low')?.maxzoom === stored.maxzoom) return 'low'
  if (levelPrefix(entry, 'medium')?.maxzoom === stored.maxzoom) return 'medium'
  return stored.maxzoom <= 10 ? 'low' : 'medium'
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
  /** A layer the pilot asked for (the map, terrain ...) is not on the device: the download was interrupted. Update finishes it. */
  incomplete: boolean
}

/** Optional files of a downloaded country that should be on the device but are not. Without a record of what was asked for
 *  (a download by an older version) the map archive is expected: a download that stopped after the required files looked
 *  complete ("300 MB") but had no map. */
function missingWanted(country: string): OfflineAsset[] {
  const wanted = readDeviceState().wanted[country]
  return assetsFor(country).filter(a => {
    if (a.required || a.key === 'basemapOverview' || isCached(a) || isAbsentOptional(a)) return false
    return wanted ? wanted.includes(a.key) || (!!a.bundledWith && wanted.includes(a.bundledWith)) : a.key === 'basemap'
  })
}

export function countryStatus(country: string): CountryOfflineStatus {
  const assets = assetsFor(country).filter(a => a.key !== 'basemapOverview')
  let bytes = 0
  for (const a of assets) bytes += storedFile(storedName(a.fileName))?.size ?? 0
  return {
    country,
    // Downloaded by the pilot: an automatic save of the aviation files alone is not a download (no basemap level).
    downloaded: readDeviceState().user.includes(country) && assets.filter(a => a.required).every(isCached),
    level: countryLevel(country),
    sizeMb: Math.round(bytes / (1024 * 1024) * 10) / 10,
    stale: assets.filter(a => a.required).some(isStale),
    incomplete: readDeviceState().user.includes(country) && missingWanted(country).length > 0,
  }
}

/** Download size (bytes) of a country at a level with the given optional keys, from the manifest; null before it loaded. */
export function countryDownloadBytes(country: string, optionalKeys: ReadonlySet<string>, level: OfflineDetailLevel): number | null {
  const files = getCachedTileManifest()?.files
  if (!files) return null
  let bytes = 0
  for (const a of assetsFor(country)) {
    if (a.key === 'basemapOverview') continue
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
  const record = () => updateDeviceState(s => {
    if (!s.user.includes(country)) s.user.push(country)
    delete s.autoSeen[country]
  })
  // What was asked for, written BEFORE the transfer: if the app is stopped half way, the country shows as incomplete (and
  // Update finishes it) instead of as a finished download of whatever was there.
  updateDeviceState(s => { s.wanted[country] = assets.filter(a => !a.required).map(a => a.key); if (!s.user.includes(country)) s.user.push(country) })
  try {
    await downloadAssets(assets, onProgress, level)
  } catch (err) {
    // The required files are there: it is the pilot's download, only some optional file is missing (said by the caller).
    if (err instanceof IncompleteDownloadError) record()
    throw err
  }
  record()
}

/** Remove one country's files (the shared overview stays while another country is downloaded). */
export function clearCountry(country: string): void {
  const keepOverview = downloadedCountries().some(c => c !== country)
  // Both names of an archive (next- and plain): a copy under the other one must not stay behind (hundreds of MB).
  for (const a of assetsFor(country)) {
    if (a.key === 'basemapOverview' && keepOverview) continue
    deleteStored(a.fileName)
  }
  updateDeviceState(s => {
    s.user = s.user.filter(c => c !== country)
    delete s.autoSeen[country]
    delete s.airac[country]
    delete s.wanted[country]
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
  /** Country -> the optional layers (asset keys) the pilot asked for in the last download: what "complete" means for it. */
  wanted: Record<string, string[]>
}

const COUNTRY_FILE_RE = /^([a-z]{2})-/

function countryOfFile(fileName: string): string | null {
  return COUNTRY_FILE_RE.exec(fileName)?.[1] ?? null
}

let _deviceState: DeviceState | null = null

function readDeviceState(): DeviceState {
  if (_deviceState) return _deviceState
  const raw = readSmallJson(DEVICE_STATE_NAME)
  const s = raw && typeof raw === 'object' ? raw as Partial<DeviceState> : null
  _deviceState = {
    // No list (first run of this version, or an unreadable file, logged by readSmallJson): every country whose files are
    // complete counts as a download by the pilot. The cost of a wrong guess is an auto-saved country kept longer; the other
    // way the pilot's own downloads would show as not downloaded and be removed as auto-saved.
    user: Array.isArray(s?.user) ? s!.user : legacyDownloadedCountries(),
    autoSeen: s?.autoSeen && typeof s.autoSeen === 'object' ? s.autoSeen : {},
    airac: s?.airac && typeof s.airac === 'object' ? s.airac : {},
    lastCheck: typeof s?.lastCheck === 'number' ? s.lastCheck : null,
    wanted: s?.wanted && typeof s.wanted === 'object' ? s.wanted : {},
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

/** A country's stored airspace file name -> its country (the marker that a country's aviation files are there). */
const AIRSPACE_FILE_RE = /^([a-z]{2})-airspace\.geojson$/

function legacyDownloadedCountries(): string[] {
  const out = new Set<string>()
  for (const e of getCacheDir().list()) {
    const m = AIRSPACE_FILE_RE.exec(e.name)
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
export function cachedCountryFiles(kind: 'terrain' | 'mef'): string[] {
  // terrain may be stored under an older name (archiveNames): one per country, the one storedName picks
  const countryOf = (name: string) => (kind === 'mef' ? /^([a-z]{2})-mef\.mef$/.exec(name)?.[1] : demCountryOf(name))
  const home = homeCountry()
  const byCc = new Map<string, string>()
  for (const e of getCacheDir().list()) {
    const cc = countryOf(e.name)
    if (!cc || !(e instanceof File) || (e.size ?? 0) === 0) continue
    if (!byCc.has(cc) || kind === 'mef' || e.name === storedName(countryTerrainFile(cc))) byCc.set(cc, e.uri)
  }
  const out = [...byCc].map(([cc, uri]) => ({ cc, uri }))
  return out.sort((a, b) => (a.cc === home ? -1 : b.cc === home ? 1 : a.cc.localeCompare(b.cc))).map(x => x.uri)
}

/**
 * The country's aviation data is complete on the device (user download or automatic save): the required datasets, and
 * the display tiles the server publishes for it -- the map draws airspace, obstacles, landmarks and taxiways from those
 * instead of the GeoJSON, so without them that country's airspace was missing from the map offline although its files
 * were "complete", and the automatic save never fetched them again.
 */
export function hasAviationOnDevice(country: string): boolean {
  const files = getCachedTileManifest()?.files
  const assets = assetsFor(country)
  // a display tile archive comes with its dataset: only expected when that dataset is required or stored (a download
  // without the optional taxiways has no taxiway tiles)
  const parentWanted = (a: OfflineAsset) => {
    const parent = assets.find(x => x.key === a.bundledWith)
    return !parent || parent.required || isCached(parent)
  }
  return assets.every(a =>
    a.key === 'basemapOverview' ? true
      : a.required ? isCached(a)
      : DISPLAY_TILE_KEYS.has(a.key) && files?.[a.fileName] && parentWanted(a) ? isCached(a)
      : true)
}

const DISPLAY_TILE_KEYS: ReadonlySet<string> = new Set(['airspaceTiles', 'obstaclesTiles', 'landmarksTiles', 'aerowaysTiles'])

/** What of a country is on the device for flying without a connection (@open-vfr/shared/offlineReadiness). File checks
 *  only (a dozen stats): call on route / data changes, not per frame. */
export function countryOnDevice(country: string): CountryOnDevice {
  return {
    country,
    aviation: hasAviationOnDevice(country),
    map: countryLevel(country),
    terrain: isStored(countryTerrainFile(country)),
  }
}

/** Every country with aviation files on the device, with completeness, update and AIRAC state (manifest as known now). */
export function deviceAviation(): DeviceCountryAviation[] {
  const s = readDeviceState()
  const out: DeviceCountryAviation[] = []
  for (const e of getCacheDir().list()) {
    const m = AIRSPACE_FILE_RE.exec(e.name)
    if (!m) continue
    const cc = m[1]!
    out.push({
      country: cc,
      onDevice: hasAviationOnDevice(cc),
      updateAvailable: aviationAssets(cc).some(isStale),
      cycle: s.airac[cc] ?? derivedAirac(cc),
    })
  }
  return out.sort((a, b) => a.country.localeCompare(b.country))
}

/**
 * The AIRAC cycle of a stored airspace file from before the cycle was recorded (a device upgraded with downloads): when its
 * recorded hash is the manifest's, it is that manifest's cycle, so an expired copy is told by the date offline. Pure;
 * recordManifestCheck persists it.
 */
function derivedAirac(cc: string): string | null {
  const fileName = countryDatasetFile(cc, 'airspace')
  const manifest = getCachedTileManifest()
  const hash = manifest?.files?.[fileName]?.sha256
  const cycle = manifest?.countries?.[cc]?.['airspace']?.airac_cycle
  if (!hash || !cycle || readSidecar()[fileName] !== hash) return null
  return cycle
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
  for (const a of aviationAssets(country)) deleteStored(a.fileName)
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
  // with the manifest just fetched: the cycles of stored airspace files that have none recorded yet (derivedAirac)
  const found: Record<string, string> = {}
  for (const e of getCacheDir().list()) {
    const m = AIRSPACE_FILE_RE.exec(e.name)
    const cycle = m && !readDeviceState().airac[m[1]!] ? derivedAirac(m[1]!) : null
    if (m && cycle) found[m[1]!] = cycle
  }
  updateDeviceState(s => { s.lastCheck = at; Object.assign(s.airac, found) })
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
  const f = storedFile(fileName)
  if (!f) return null
  const serverHash = getCachedTileManifest()?.files?.[fileName]?.sha256
  if (!serverHash) return f.uri
  return readSidecar()[fileName] === serverHash ? f.uri : null
}

/** The stored copy of a file whatever its version (fallback when the network fails), or null. */
export function localUriIfCached(fileName: string): string | null {
  return storedFile(storedName(fileName))?.uri ?? null
}

/**
 * The downloaded copy of a JSON file, parsed off the synchronous path; null when there is none or it cannot be used.
 * Only a copy that was read completely and does not parse is deleted (so it is fetched again); a READ failure (memory
 * pressure, the file being swapped by a save) leaves it alone. Both are logged: the pilot's offline airspace must not
 * disappear without a trace.
 */
export async function readLocalJson(fileName: string): Promise<unknown | null> {
  const f = storedFile(fileName)
  if (!f) return null
  let text: string
  try { text = await f.text() } catch (err) {
    console.warn(`[offlineCache] stored ${fileName} not readable (kept):`, err)
    return null
  }
  try { return JSON.parse(text) } catch (err) {
    console.warn(`[offlineCache] stored ${fileName} (${f.size ?? 0} bytes, read ${text.length} chars) does not parse, deleted:`, err)
    if (text.length > 0 && text.length >= (f.size ?? 0) * 0.5) deleteStored(fileName)
    return null
  }
}

/** Deletes a stored copy that turned out unusable (parses, but is not what it should be), so it is fetched again. */
export function discardStored(fileName: string, why: string): void {
  console.warn(`[offlineCache] stored ${fileName} discarded: ${why}`)
  deleteStored(fileName)
  notifyDeviceData()
}
