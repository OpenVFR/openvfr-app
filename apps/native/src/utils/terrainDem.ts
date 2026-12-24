/**
 * terrainDem (native) — offline ground-elevation lookup from the cached
 * `<cc>-hillshade.pmtiles` of EVERY downloaded country (Copernicus GLO-30,
 * Terrarium PNG; one CompositeDem over them, so a route across a border has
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
let _dem: { key: string; dem: ElevationLookup } | null = null
let _whole: ElevationLookup | null = null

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

/** The offline DEM over the DOWNLOADED terrain archives only, without the strips along routes: for "is this country's terrain
 *  on the device". null: none downloaded. */
export function getDownloadedDem(): ElevationLookup | null {
  getOfflineDem()
  return _whole
}

/** The offline DEM over every downloaded country's terrain archive and the terrain stored along the route
 *  (routeTerrainStore), else null (neither). Re-created when the stored files change. */
export function getOfflineDem(): ElevationLookup | null {
  const files = cachedCountryFiles('hillshade').map(uri => new File(uri))
  const along = routeTerrainDems()
  if (files.length === 0 && along.dems.length === 0) { _dem = null; _whole = null; _perFile.clear(); return null }
  const keys = files.map(f => `${f.uri}|${f.size ?? 0}|${f.modificationTime ?? 0}`)
  const key = [...keys, along.key].join(',')
  if (_dem?.key !== key) {
    for (const k of [..._perFile.keys()]) if (!keys.includes(k)) _perFile.delete(k)
    const dems = files.map((f, i) => {
      let d = _perFile.get(keys[i]!)
      if (!d) { d = new PmtilesDem(fileRangeSource(f), { country: demCountryOf(f.uri), realAbroad: demRealAbroad(f.uri) }); _perFile.set(keys[i]!, d) }
      return d
    })
    // One archive too: past its own border its heights are made up (demsForPoint), so it is never asked directly.
    // Whole archives first: for the same country they hold everything the route's tiles do.
    _dem = { key, dem: new CompositeDem([...dems, ...along.dems]) }
    _whole = dems.length > 0 ? new CompositeDem(dems) : null
  }
  return _dem.dem
}
