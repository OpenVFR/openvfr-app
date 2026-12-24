/**
 * The terrain along the planned route, kept on the device for route countries whose terrain archive is not downloaded:
 * the archive's tiles within CORRIDOR_NM of the route (a few MB). Without a connection the vertical profile then has its
 * ground line, and heights above ground and AGL limits are right, near the route. Off the strip there is no answer, as
 * without terrain (never a guess).
 *
 * Files: ovfr-offline/route-terrain/<cc>-<zoom>-<x>-<y>.tile, and index.json (which version of the archive the tiles are
 * from, when each was last needed). Tiles not needed for KEEP_MS go, and the oldest beyond MAX_TILES.
 */
import { Directory, File, Paths } from 'expo-file-system'
import { countryTerrainFile } from '@open-vfr/shared/countryData'
import { corridorTiles, StoredTilesDem, tileKey, type TileXY } from '@open-vfr/shared/corridorTerrain'
import type { LatLngPoint } from '@open-vfr/shared/routeSamples'
import { demRealAbroad, PmtilesDem, type RangeSource } from '@open-vfr/shared/terrainDem'
import { getCachedTileManifest } from '@open-vfr/shared/tileManifest'
import { downloadWithStallGuard, getCacheDir, isStored, notifyDeviceData, remoteUrlForReady } from './offlineCache'

const KEEP_MS = 30 * 24 * 60 * 60_000
/** About 60 MB. */
const MAX_TILES = 3000
/** One route asks for at most this many tiles of a country (about 900 NM of route). */
const MAX_PER_SAVE = 1000
const PARALLEL = 4
const STALL_MS = 30_000

interface CountryTiles {
  file: string
  sha256: string
  zoom: number
  /** Tile "x/y" -> last needed (ms). */
  tiles: Record<string, number>
}
type Index = Record<string, CountryTiles>

let _index: Index | null = null
let _dems: { key: string; dems: StoredTilesDem[] } | null = null
let _version = 0

function dir(): Directory {
  const d = new Directory(getCacheDir(), 'route-terrain')
  if (!d.exists) { d.create({ intermediates: true }); _index = null; _dems = null } // also after "clear all offline data"
  return d
}
const tileFile = (cc: string, zoom: number, key: string): File => new File(dir(), `${cc}-${zoom}-${key.replace('/', '-')}.tile`)

function readIndex(): Index {
  const d = dir()
  if (_index) return _index
  _index = {}
  const f = new File(d, 'index.json')
  if (f.exists) {
    try { _index = JSON.parse(f.textSync()) as Index } catch (err) { console.warn('[routeTerrain] index unreadable, tiles are fetched again:', err) }
  }
  return _index
}

function writeIndex(ix: Index): void {
  _index = ix
  _dems = null
  _version++
  try {
    const tmp = new File(dir(), 'index.json.tmp'), f = new File(dir(), 'index.json')
    tmp.writeSync(JSON.stringify(ix))
    if (f.exists) f.delete()
    tmp.moveSync(f)
  } catch (err) { console.warn('[routeTerrain] index not written:', err) }
}

/** Range reads over the network through a file: a server that ignores Range must not end up in memory (the whole archive). */
function remoteRanges(url: string): RangeSource {
  let n = 0
  return {
    getKey: () => url,
    async getBytes(offset, length) {
      const tmp = new File(Paths.cache, `route-terrain-${Date.now()}-${n++}.part`)
      try {
        await downloadWithStallGuard(url, tmp, { stallMs: STALL_MS, label: 'route terrain', headers: { Range: `bytes=${offset}-${offset + length - 1}` } })
        const size = tmp.size ?? 0
        if (size === 0 || size > length) throw new Error(`route terrain: asked for ${length} bytes, got ${size}`)
        const b = await tmp.bytes()
        return { data: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) }
      } finally {
        try { if (tmp.exists) tmp.delete() } catch { /* the cache directory is the system's to clean */ }
      }
    },
  }
}

const dropCountry = (cc: string, c: CountryTiles): void => {
  for (const key of Object.keys(c.tiles)) { const f = tileFile(cc, c.zoom, key); if (f.exists) f.delete() }
}

/** Removes what is no longer needed: countries whose archive is on the device now, tiles unused for long, the oldest beyond the cap. */
function prune(ix: Index, now: number): void {
  for (const [cc, c] of Object.entries(ix)) if (isStored(countryTerrainFile(cc))) { dropCountry(cc, c); delete ix[cc] }
  const all = Object.entries(ix).flatMap(([cc, c]) => Object.entries(c.tiles).map(([key, at]) => ({ cc, key, at }))).sort((a, b) => b.at - a.at)
  all.forEach(({ cc, key, at }, i) => {
    if (i < MAX_TILES && now - at < KEEP_MS) return
    const f = tileFile(cc, ix[cc]!.zoom, key)
    if (f.exists) f.delete()
    delete ix[cc]!.tiles[key]
  })
  for (const cc of Object.keys(ix)) if (Object.keys(ix[cc]!.tiles).length === 0) delete ix[cc]
}

let running: Promise<unknown> = Promise.resolve()

/**
 * Stores the missing terrain tiles along the route (online only; the caller checks). `keepVersion`: in flight, tiles of an
 * older archive are not replaced under the pilot, only gaps are filled when the version is the same. Runs one at a time.
 * Rejects when some could not be fetched; what was fetched is kept.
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
  let changed = false, failed = 0
  let firstError: unknown = null
  for (const cc of new Set(corridorTiles(route, 5).keys())) {
    const file = countryTerrainFile(cc)
    const sha256 = files[file]?.sha256
    if (!served.includes(cc) || !sha256 || isStored(file)) continue
    const have = ix[cc]
    const outdated = !!have && (have.file !== file || have.sha256 !== sha256)
    if (outdated && keepVersion) continue
    try {
      const dem = new PmtilesDem(remoteRanges(await remoteUrlForReady(file)), { country: cc })
      const zoom = have && !outdated ? have.zoom : await dem.maxZoom()
      // A newer version is collected beside the stored one, which stays in use until the new one is complete.
      const c: CountryTiles = have && !outdated ? have : { file, sha256, zoom, tiles: {} }
      const queue = (corridorTiles(route, zoom).get(cc) ?? []).slice(0, MAX_PER_SAVE).filter((t) => {
        const key = tileKey(t)
        if (!(key in c.tiles)) return true
        if (!tileFile(cc, zoom, key).exists) { delete c.tiles[key]; return true }
        c.tiles[key] = now
        return false
      })
      let missing = 0
      const worker = async (): Promise<void> => {
        for (let t = queue.shift(); t && !signal?.aborted; t = queue.shift()) {
          try {
            const data = await dem.rawTile(zoom, t.x, t.y)
            if (!data) continue // outside the archive (open sea, another country)
            const f = tileFile(cc, zoom, tileKey(t))
            if (f.exists) f.delete()
            f.writeSync(new Uint8Array(data))
            c.tiles[tileKey(t)] = now
            changed = true
          } catch (err) { missing++; firstError ??= err }
        }
      }
      await Promise.all(Array.from({ length: PARALLEL }, worker))
      failed += missing
      if (!outdated || !have) { ix[cc] = c; continue }
      const complete = missing === 0 && !signal?.aborted
      const [keep, drop] = complete ? [c, have] : [have, c]
      for (const key of Object.keys(drop.tiles)) {
        if (drop.zoom === keep.zoom && key in keep.tiles) continue
        const f = tileFile(cc, drop.zoom, key)
        if (f.exists) f.delete()
      }
      ix[cc] = keep
    } catch (err) { failed++; firstError ??= err }
  }
  prune(ix, now)
  writeIndex(ix)
  if (changed) notifyDeviceData()
  if (failed > 0) throw new Error(`route terrain: ${failed} not stored`, { cause: firstError })
}

/** Heights from the stored route tiles, one per country, and a key that changes with them. */
export function routeTerrainDems(): { key: string; dems: StoredTilesDem[] } {
  const ix = readIndex()
  if (_dems) return _dems
  const dems = Object.entries(ix).map(([cc, c]) => new StoredTilesDem({
    country: cc, realAbroad: demRealAbroad(c.file), zoom: c.zoom,
    has: (t: TileXY) => tileKey(t) in c.tiles,
    read: async (t) => tileFile(cc, c.zoom, tileKey(t)).bytes(),
  }))
  return (_dems = { key: dems.length ? `route-terrain-${_version}` : '', dems })
}
