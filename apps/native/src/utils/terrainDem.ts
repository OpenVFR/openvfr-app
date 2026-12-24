/**
 * terrainDem (native) — offline ground-elevation lookup from the cached
 * terrain archive (`<cc>-terrain.pmtiles`, or the older `<cc>-hillshade.pmtiles`) of EVERY
 * downloaded country (Copernicus GLO-30, Terrarium; one CompositeDem over them, so a route across a border has
 * terrain on both sides). Used as the
 * fallback for the OpenTopoData elevation API by the vertical profile
 * (terrain, MSA, AGL airspace bands) and the live AGL / AGL-limit lookup.
 *
 * Reads ONLY from the local offline-cache file through `File.open()` ranged
 * reads -- never over the network. React Native's `fetch()` buffers whole
 * response bodies in the Java heap, which is exactly how the earlier PMTiles
 * OutOfMemoryErrors happened (see AGENTS.md), so an un-cached archive simply
 * means "no offline terrain" here. Each read is one directory slice or one
 * ~130 KB tile; decoded tiles live in a 6-entry LRU inside PmtilesDem.
 */

import { File } from 'expo-file-system'
import { CompositeDem, PmtilesDem, demCountryOf, demRealAbroad, type ElevationLookup, type RangeSource } from '@open-vfr/shared/terrainDem'
import { cachedCountryFiles } from './offlineCache'
import { routeTerrainDems } from './routeTerrainStore'

// One PmtilesDem per archive file (keyed by uri + size + mtime, so a re-download starts a fresh reader with an empty
// tile cache), and the composite over the current set.
const _perFile = new Map<string, PmtilesDem>()
let _dems: OfflineDems | null = null

function fileRangeSource(file: File): RangeSource {
  return {
    getKey: () => file.uri,
    async getBytes(offset, length) {
      const size = file.size ?? 0
      if (offset >= size) return { data: new ArrayBuffer(0) }
      const handle = file.open()
      try {
        handle.offset = offset
        const bytes = await handle.readBytes(Math.min(length, size - offset))
        return { data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }
      } finally {
        handle.close()
      }
    },
  }
}

interface OfflineDems {
  /** The files behind them. */
  key: string
  /** Downloaded archives and the strips along routes. */
  all: ElevationLookup | null
  /** Downloaded archives only. */
  downloaded: ElevationLookup | null
}

/** Terrain stored along routes is an extra: an index that cannot be used must not take the downloaded archives with it. */
function alongRoutes(): ReturnType<typeof routeTerrainDems> {
  try { return routeTerrainDems() } catch (err) {
    console.warn('[terrainDem] terrain along the route not usable:', err)
    return { key: '', dems: [] }
  }
}

function offlineDems(): OfflineDems {
  const files = cachedCountryFiles('terrain').map(uri => new File(uri))
  const along = alongRoutes()
  const keys = files.map(f => `${f.uri}|${f.size ?? 0}|${f.modificationTime ?? 0}`)
  const key = [...keys, along.key].join(',')
  if (_dems?.key === key) return _dems
  for (const k of [..._perFile.keys()]) if (!keys.includes(k)) _perFile.delete(k)
  const dems = files.map((f, i) => {
    let d = _perFile.get(keys[i]!)
    if (!d) { d = new PmtilesDem(fileRangeSource(f), { country: demCountryOf(f.uri), realAbroad: demRealAbroad(f.uri) }); _perFile.set(keys[i]!, d) }
    return d
  })
  // One archive too: past its own border its heights are made up (demsForPoint), so it is never asked directly.
  // Whole archives first: for the same country they hold everything the route's tiles do.
  const all = [...dems, ...along.dems]
  return (_dems = { key, all: all.length > 0 ? new CompositeDem(all) : null, downloaded: dems.length > 0 ? new CompositeDem(dems) : null })
}

/** The offline DEM over the DOWNLOADED terrain archives only, without the strips along routes: for "is this country's terrain
 *  on the device". null: none downloaded. */
export const getDownloadedDem = (): ElevationLookup | null => offlineDems().downloaded

/** The offline DEM over every downloaded country's terrain archive and the terrain stored along the route
 *  (routeTerrainStore), else null (neither). Re-created when the stored files change. */
export const getOfflineDem = (): ElevationLookup | null => offlineDems().all
