/**
 * One seamless 3D terrain over every country's DEM archive, for MapLibre GL JS.
 *
 * MapLibre takes ONE raster-dem source for 3D terrain, but the DEM is
 * published per country (`<cc>-terrain.pmtiles` or `<cc>-hillshade.pmtiles`,
 * a bounding rectangle each, overlapping at borders). A custom protocol
 * answers each terrain tile: inside one country with that country's tile as it is, at
 * a border with one put together pixel by pixel (./demBorders).
 * A tile no archive has is answered with a flat sea-level tile (an error would
 * leave a hole in the terrain mesh); a tile that could not be READ is an error,
 * so that MapLibre draws the coarser parent and asks again, never sea level.
 *
 * Reads go through a pmtiles Source (HTTP Range; FetchSource refuses a 200
 * that ignores Range, see AGENTS.md). The caller supplies the archive URLs
 * (versioned, with the tile key where needed) and MapLibre's addProtocol.
 * The same archives answer point lookups for AGL airspace limits
 * (`groundElevationsM`) with the same rule, so that what stands on the ground
 * stands on the ground drawn. For drawing only: alerts and the MSA ask
 * demsForPoint, where unknown ground stays unknown.
 */
import { FetchSource, type Source } from 'pmtiles'
import { PmtilesDem, TILE_PX } from '@open-vfr/shared/terrainDem'
import { demMayReach, demOwners, encodeTerrariumPng, mixTiles, tileShares } from './demBorders'

/** Finest zoom every DEM archive has (some have z11; z10 is ~100 m/px, plenty for a draped 3D view). */
export const DEM_MAX_ZOOM = 10
/**
 * Zoom of the heights under AGL limits and curtains (~300 m/px at 47°N; half the tiles of z10). These are the smoothed
 * heights, on purpose: the terrain drawn is smoothed too (z10 at most), and walls must stand on what is drawn; real
 * heights (z11) would mean sixteen times the tiles for one view. Volumes placed with them are marked approximate
 * (airspaceMesh). Nothing that warns a pilot uses them.
 */
export const DEM_SAMPLE_ZOOM = 9
/** Decoded tiles kept per archive (128 KB each, freed by release()): one airspace build needs 25-50 (useAirspaceVolumes: the
 *  wider it reaches, the coarser the zoom). */
const TILE_CACHE = 64
/** Coarsest zoom every DEM archive has. */
export const DEM_MIN_ZOOM = 5

export interface DemArchiveRef { cc: string; url: string }

type AddProtocol = (
  name: string,
  load: (params: { url: string }, abort: AbortController) => Promise<{ data: ArrayBuffer }>,
) => void

export interface DemSourceSpec {
  type: 'raster-dem'; tiles: string[]; tileSize: number; encoding: 'terrarium'; minzoom: number; maxzoom: number; attribution: string
}

/** Position of a point in tile units: whole numbers are tile corners. */
function tileLngLat(z: number, x: number, y: number): [number, number] {
  const n = 2 ** z
  return [(x / n) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI]
}

/** Does the archive reach into the tile? */
async function reaches(dem: PmtilesDem, z: number, x: number, y: number): Promise<boolean> {
  const b = await dem.bounds()
  const [w, n] = tileLngLat(z, x, y), [e, s] = tileLngLat(z, x + 1, y + 1)
  return w < b.maxLon && e > b.minLon && s < b.maxLat && n > b.minLat
}

let flat: ArrayBuffer | null = null
/** A tile at 0 m (a copy: MapLibre hands it to a worker). */
const flatPng = (): ArrayBuffer => (flat ??= encodeTerrariumPng(new Float32Array(TILE_PX * TILE_PX))).slice(0)

/**
 * The terrain service for one map. `archives()` lists the DEM archives to use
 * (called per request, so a new manifest version or country is picked up).
 */
export function createSceneDem(
  protocol: string,
  archives: () => readonly DemArchiveRef[],
  /** How an archive is read (default: plain HTTP Range; the web app adds its retries, tests a file in memory). */
  makeSource: (url: string) => Source = (url) => new FetchSource(url),
) {
  let cache = new Map<string, { url: string; dem: PmtilesDem }>()

  const demOf = (ref: DemArchiveRef): PmtilesDem => {
    const have = cache.get(ref.cc)
    if (have?.url === ref.url) return have.dem
    // Never `realAbroad` here: that holds for a terrain archive's deepest zoom only, and DEM_SAMPLE_ZOOM is above it.
    const dem = new PmtilesDem(makeSource(ref.url), { cacheSize: TILE_CACHE, country: ref.cc })
    cache.set(ref.cc, { url: ref.url, dem })
    return dem
  }

  let registered = false

  return {
    /** Register the protocol with MapLibre once. */
    register(addProtocol: AddProtocol): void {
      if (registered) return
      registered = true
      addProtocol(protocol, async (params, abort) => {
        const m = params.url.match(/(\d+)\/(\d+)\/(\d+)$/)
        if (!m) throw new Error(`bad dem url ${params.url}`)
        const z = Number(m[1]), x = Number(m[2]), y = Number(m[3])
        const dems = archives().map(demOf)
        let failure: unknown = null
        const read = async (dem: PmtilesDem): Promise<ArrayBuffer | null> => {
          if (abort.signal.aborted) throw new DOMException('aborted', 'AbortError')
          return (await reaches(dem, z, x, y)) ? dem.rawTile(z, x, y, abort.signal) : null
        }
        // A country's own terrain that could not be read is an error: a neighbour only has made-up heights for it.
        // Where it only goes on past its border, a country that cannot be read is left out: its share is made up anyway.
        const { shares, owners } = tileShares(dems.map((d) => d.country!), z, x, y)
        const parts = (await Promise.all(dems.map(async (dem) => {
          const share = shares.get(dem.country!)
          const bytes = share === undefined ? null : await read(dem).catch((err: unknown) => {
            if (abort.signal.aborted || owners.has(dem.country!)) throw err
            failure ??= err
            return null
          })
          return bytes && share !== undefined ? { bytes, share } : null
        }))).filter((p) => p !== null)
        // An archive that answers but has no tile here has no heights here, and no other archive knows better: the neighbour's
        // continuation is what there is (never flat, see the test). One that could not be read has thrown above.
        if (parts.length === 1) return { data: parts[0]!.bytes }
        if (parts.length > 1) return { data: mixTiles(parts.map((p) => ({ bytes: p.bytes, share: p.share! }))) }
        // None of them has it: any other archive that does.
        for (const dem of dems) {
          if (shares.has(dem.country!)) continue
          try {
            const data = await read(dem)
            if (data) return { data }
          } catch (err) {
            if (abort.signal.aborted) throw err
            failure ??= err
          }
        }
        if (failure) throw failure
        return { data: flatPng() }
      })
    },

    /** raster-dem source spec for the seamless terrain. */
    sourceSpec(): DemSourceSpec {
      return {
        type: 'raster-dem',
        tiles: [`${protocol}://{z}/{x}/{y}`],
        tileSize: 256,
        encoding: 'terrarium',
        // Below the coarsest zoom some archive lacks, a tile would come back flat and show as a cliff in the
        // distance: MapLibre uses the minzoom tiles there instead.
        minzoom: DEM_MIN_ZOOM,
        maxzoom: DEM_MAX_ZOOM,
        attribution: 'Copernicus DEM GLO-30',
      }
    },

    /** Heights (m AMSL, smoothed: see DEM_SAMPLE_ZOOM) of the terrain DRAWN at many points (lng, lat pairs), NaN where it is
     *  drawn flat because no archive reaches there. Like the tiles above: the country's own archive, else any that covers
     *  the point (past a border into a country without one the drawn ground is the neighbour's continuation, and what
     *  stands on it must not sink into it). `onError`: some terrain could not be read (NaN there); worth another try.
     *  `maxZoom`: a coarser one than DEM_SAMPLE_ZOOM for points over a wide area. */
    async groundElevationsM(lngLat: ArrayLike<number>, signal?: AbortSignal, onError?: (err: unknown) => void, maxZoom = DEM_SAMPLE_ZOOM): Promise<Float32Array> {
      const dems = archives().map(demOf)
      let failure: unknown = null
      const out = new Float32Array(Math.floor(lngLat.length / 2)).fill(NaN)
      /** Points whose terrain could not be read: unknown, never filled from another archive. */
      const unread = new Uint8Array(out.length)
      const ask = async (dem: PmtilesDem, idx: number[]) => {
        if (idx.length === 0) return
        let failed: unknown = null
        const onReadError = (err: unknown) => { failed ??= err ?? new Error('terrain not readable') }
        // an archive that cannot be read (its header: the call rejects) leaves its points unknown
        const v = await dem.elevationsM(idx.flatMap((i) => [lngLat[2 * i]!, lngLat[2 * i + 1]!]), { maxZoom, concurrency: 6, signal, onError: onReadError })
          .catch((err) => { onReadError(err); return null })
        if (v) idx.forEach((i, k) => { out[i] = v[k]! })
        if (!failed) return
        failure ??= failed
        for (const i of idx) if (!Number.isFinite(out[i]!)) unread[i] = 1
      }
      const owner = demOwners(dems.map((d) => d.country!))
      const byOwner = new Map<string | undefined, number[]>()
      for (let i = 0; i < out.length; i++) {
        const cc = owner(lngLat[2 * i]!, lngLat[2 * i + 1]!), list = byOwner.get(cc)
        if (list) list.push(i); else byOwner.set(cc, [i])
      }
      await Promise.all(dems.map((dem) => ask(dem, byOwner.get(dem.country) ?? [])))
      for (const dem of dems) {
        if (signal?.aborted) break
        // Only what the archive can hold: a far country's that cannot be read is no reason to try again.
        const open: number[] = []
        for (let i = 0; i < out.length; i++) {
          if (!Number.isFinite(out[i]!) && !unread[i] && demMayReach(dem.country!, lngLat[2 * i]!, lngLat[2 * i + 1]!)) open.push(i)
        }
        await ask(dem, open)
      }
      if (failure && !signal?.aborted) onError?.(failure)
      return out
    },

    /** Drop cached archives (frees memory on leaving 3D). */
    release(): void { cache = new Map() },
  }
}

export type SceneDem = ReturnType<typeof createSceneDem>
