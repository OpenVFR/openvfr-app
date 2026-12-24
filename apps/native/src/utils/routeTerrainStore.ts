/**
 * The terrain along the planned route, kept on the device for route countries whose terrain archive is not downloaded:
 * the archive's tiles within CORRIDOR_NM of the route (a few MB). Without a connection the vertical profile then has its
 * ground line, and heights above ground and AGL limits are right, near the route. Off the strip there is no answer, as
 * without terrain (never a guess).
 *
 * Files: ovfr-offline/route-terrain/<cc>-<sha>-<zoom>-<x>-<y>.tile, and index.json. Every version of an archive has its own
 * tiles: a newer one is collected beside the older, which goes on answering until the newer has all of the route. Tiles not
 * needed for KEEP_MS go, and the oldest beyond MAX_TILES.
 */
import { Directory, File, Paths } from 'expo-file-system'
import { countryTerrainFile } from '@open-vfr/shared/countryData'
import { corridorCountries, corridorTiles, StoredTilesDem, tileKey, type TileXY } from '@open-vfr/shared/corridorTerrain'
import type { LatLngPoint } from '@open-vfr/shared/routeSamples'
import { demRealAbroad, PmtilesDem, type DemBounds, type RangeSource } from '@open-vfr/shared/terrainDem'
import { getCachedTileManifest } from '@open-vfr/shared/tileManifest'
import { downloadWithStallGuard, getCacheDir, isStored, remoteUrlForReady } from './offlineCache'

const KEEP_MS = 30 * 24 * 60 * 60_000
/** About 60 MB. */
const MAX_TILES = 3000
/** One route asks for at most this many tiles of a country (about 900 NM of route). */
const MAX_PER_SAVE = 1000
const PARALLEL = 4
const STALL_MS = 30_000
/** Failures in a row after which a save gives up: the connection is gone, the other tiles would fail the same way. */
const GIVE_UP_AFTER = 4
/** The index is written after every this many new tiles: an app closed during a save loses no more than these. */
const INDEX_EVERY = 20

interface VersionTiles {
  cc: string
  file: string
  sha256: string
  zoom: number
  /** What the archive says it covers: its edge tiles reach past the terrain and only repeat the last height there. */
  bounds: DemBounds
  /** Tile "x/y" -> last needed (ms). */
  tiles: Record<string, number>
}
/** By versionId(). */
type Index = Record<string, VersionTiles>
const versionId = (cc: string, sha256: string): string => `${cc}-${sha256.slice(0, 8)}`

let _index: Index | null = null
let _dems: { key: string; dems: StoredTilesDem[] } | null = null
let _version = 0

const listeners = new Set<() => void>()
/** Called when tiles were stored. Its own channel: the readers of aviation data (onDeviceDataChange) load it all again. */
export function onRouteTerrainChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function dir(): Directory {
  const d = new Directory(getCacheDir(), 'route-terrain')
  if (!d.exists) { d.create({ intermediates: true }); _index = null; _dems = null } // also after "clear all offline data"
  return d
}
const tileName = (id: string, zoom: number, key: string): string => `${id}-${zoom}-${key.replace('/', '-')}.tile`
const tileFile = (id: string, zoom: number, key: string): File => new File(dir(), tileName(id, zoom, key))

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function validEntry(v: unknown): v is VersionTiles {
  if (!isRecord(v) || !isRecord(v.bounds) || !isRecord(v.tiles)) return false
  const { minLon, minLat, maxLon, maxLat } = v.bounds
  return typeof v.cc === 'string' && typeof v.file === 'string' && typeof v.sha256 === 'string' && isNumber(v.zoom)
    && [minLon, minLat, maxLon, maxLat].every(isNumber) && Object.values(v.tiles).every(isNumber)
}

/** The stored index without entries that are not whole; {} when there is none or it cannot be read. */
function loadIndex(d: Directory): Index {
  // persist() removes the old file before it renames the new one: closed in between, only the (complete) new one is there.
  const f = ['index.json', 'index.json.tmp'].map((name) => new File(d, name)).find((x) => x.exists)
  if (!f) return {}
  try {
    const raw: unknown = JSON.parse(f.textSync())
    if (!isRecord(raw)) throw new Error('not an index')
    return Object.fromEntries(Object.entries(raw).filter((e): e is [string, VersionTiles] => validEntry(e[1])))
  } catch (err) {
    console.warn('[routeTerrain] index unreadable, tiles are fetched again:', err)
    return {}
  }
}

function readIndex(): Index {
  const d = dir()
  if (_index) return _index
  _index = loadIndex(d)
  // Tiles no index names (the app was closed during a save) would never be used nor removed.
  const known = new Set(Object.entries(_index).flatMap(([id, v]) => Object.keys(v.tiles).map((key) => tileName(id, v.zoom, key))))
  for (const e of d.list()) if (e instanceof File && e.name.endsWith('.tile') && !known.has(e.name)) { try { e.delete() } catch { /* next start */ } }
  return _index
}

function persist(ix: Index): void {
  try {
    const tmp = new File(dir(), 'index.json.tmp'), f = new File(dir(), 'index.json')
    tmp.writeSync(JSON.stringify(ix))
    if (f.exists) f.delete()
    tmp.moveSync(f)
  } catch (err) { console.warn('[routeTerrain] index not written:', err) }
}

/** Makes `ix` the index the lookups use. */
function writeIndex(ix: Index): void {
  _index = ix
  _dems = null
  _version++
  persist(ix)
}

/** Range reads over the network through a file: a server that ignores Range must not end up in memory, nor be downloaded
 *  whole for every tile (`maxBytes`). */
function remoteRanges(url: string, signal?: AbortSignal): RangeSource {
  let n = 0
  return {
    getKey: () => url,
    async getBytes(offset, length) {
      const tmp = new File(Paths.cache, `route-terrain-${Date.now()}-${n++}.part`)
      try {
        await downloadWithStallGuard(url, tmp, { stallMs: STALL_MS, label: 'route terrain', maxBytes: length, signal, headers: { Range: `bytes=${offset}-${offset + length - 1}` } })
        const size = tmp.size ?? 0
        // Only the first read (header and root directory, a fixed 16 KB) may reach past the end of a small archive.
        if (size === 0 || size > length || (size < length && offset > 0)) throw new Error(`route terrain: asked for ${length} bytes, got ${size}`)
        const b = await tmp.bytes()
        return { data: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) }
      } finally {
        try { if (tmp.exists) tmp.delete() } catch { /* the cache directory is the system's to clean */ }
      }
    },
  }
}

function dropTiles(id: string, v: VersionTiles, keys: readonly string[]): void {
  for (const key of keys) {
    try {
      const f = tileFile(id, v.zoom, key)
      if (f.exists) f.delete()
      delete v.tiles[key]
    } catch (err) { console.warn('[routeTerrain] tile not removed, tried again with the next save:', err) }
  }
}

/** Removes what is no longer needed: countries whose archive is on the device now, tiles unused for long, the oldest beyond the cap. */
function prune(ix: Index, now: number): void {
  for (const [id, v] of Object.entries(ix)) if (isStored(countryTerrainFile(v.cc))) dropTiles(id, v, Object.keys(v.tiles))
  const all = Object.entries(ix).flatMap(([id, v]) => Object.entries(v.tiles).map(([key, at]) => ({ id, key, at }))).sort((a, b) => b.at - a.at)
  all.forEach(({ id, key, at }, i) => { if (i >= MAX_TILES || now - at >= KEEP_MS) dropTiles(id, ix[id]!, [key]) })
  for (const id of Object.keys(ix)) if (Object.keys(ix[id]!.tiles).length === 0) delete ix[id]
}

let running: Promise<unknown> = Promise.resolve()

/**
 * Stores the missing terrain tiles along the route (online only; the caller checks). `keepVersion`: in flight a newer
 * version of the archive is not started under the pilot; gaps are filled when the stored version is still the current one.
 * Runs one at a time; aborted, it ends at once and resolves. Rejects when some could not be fetched. What was fetched is
 * kept either way, and the next save goes on from there.
 */
export function saveRouteTerrain(route: readonly LatLngPoint[], served: readonly string[], keepVersion: boolean, signal?: AbortSignal): Promise<void> {
  const run = running.then(() => save(route, served, keepVersion, signal))
  running = run.catch(() => undefined)
  return run
}

async function save(route: readonly LatLngPoint[], served: readonly string[], keepVersion: boolean, signal?: AbortSignal): Promise<void> {
  const files = getCachedTileManifest()?.files
  if (!files || route.length < 2) return
  const now = Date.now()
  const ix: Index = JSON.parse(JSON.stringify(readIndex())) as Index
  let stored = 0, missing = 0, inARow = 0
  let firstError: unknown = null
  const failed = (err: unknown): void => { if (signal?.aborted) return; missing++; inARow++; firstError ??= err }
  const giveUp = (): boolean => !!signal?.aborted || inARow >= GIVE_UP_AFTER
  for (const cc of corridorCountries(route)) {
    if (giveUp()) break
    const file = countryTerrainFile(cc)
    const sha256 = files[file]?.sha256
    if (!served.includes(cc) || !sha256 || isStored(file)) continue
    const id = versionId(cc, sha256)
    const older = Object.entries(ix).filter(([other, v]) => v.cc === cc && other !== id)
    if (keepVersion && older.length > 0 && !ix[id]) continue
    try {
      const dem = new PmtilesDem(remoteRanges(await remoteUrlForReady(file), signal), { country: cc })
      const v = (ix[id] ??= { cc, file, sha256, zoom: await dem.maxZoom(), bounds: await dem.bounds(), tiles: {} })
      const before = missing
      const queue = (corridorTiles(route, v.zoom).get(cc) ?? []).slice(0, MAX_PER_SAVE).filter((t) => {
        const key = tileKey(t)
        if (!(key in v.tiles)) return true
        if (!tileFile(id, v.zoom, key).exists) { delete v.tiles[key]; return true }
        v.tiles[key] = now
        return false
      })
      const worker = async (): Promise<void> => {
        for (let t = queue.shift(); t && !giveUp(); t = queue.shift()) {
          try {
            const data = await dem.rawTile(v.zoom, t.x, t.y)
            inARow = 0
            if (!data) continue // outside the archive (open sea, another country)
            const f = tileFile(id, v.zoom, tileKey(t))
            if (f.exists) f.delete()
            f.writeSync(new Uint8Array(data))
            v.tiles[tileKey(t)] = now
            if (++stored % INDEX_EVERY === 0) persist(ix)
          } catch (err) { failed(err) }
        }
      }
      await Promise.all(Array.from({ length: PARALLEL }, worker))
      // The newer version has all of this route: the older ones' tiles go where it has its own; elsewhere they stay until
      // they are fetched again or unused for long.
      if (missing === before && !giveUp()) {
        for (const [other, o] of older) dropTiles(other, o, o.zoom === v.zoom ? Object.keys(o.tiles).filter((key) => key in v.tiles) : [])
      }
    } catch (err) { failed(err) }
  }
  prune(ix, now)
  writeIndex(ix)
  if (stored > 0) listeners.forEach((l) => { try { l() } catch { /* a listener's problem */ } })
  if (missing > 0) throw new Error(`route terrain: ${missing} not stored${inARow >= GIVE_UP_AFTER ? ', given up' : ''}`, { cause: firstError })
}

/** Heights from the stored route tiles, per country and version (current archive first), and a key that changes with them. */
export function routeTerrainDems(): { key: string; dems: StoredTilesDem[] } {
  const ix = readIndex()
  if (_dems) return _dems
  const files = getCachedTileManifest()?.files
  const current = (v: VersionTiles) => Number(files?.[v.file]?.sha256 === v.sha256)
  const dems = Object.entries(ix).sort(([, a], [, b]) => current(b) - current(a)).map(([id, v]) => new StoredTilesDem({
    country: v.cc, realAbroad: demRealAbroad(v.file), zoom: v.zoom, bounds: v.bounds,
    has: (t: TileXY) => tileKey(t) in v.tiles,
    read: async (t) => tileFile(id, v.zoom, tileKey(t)).bytes(),
  }))
  return (_dems = { key: dems.length ? `route-terrain-${_version}` : '', dems })
}
