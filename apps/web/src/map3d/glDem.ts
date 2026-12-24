/**
 * One seamless 3D terrain over every country's DEM archive, for MapLibre GL JS.
 *
 * MapLibre takes ONE raster-dem source for 3D terrain, but the DEM is
 * published per country (`<cc>-terrain.pmtiles` or `<cc>-hillshade.pmtiles`,
 * a bounding rectangle each, overlapping at borders). A custom protocol
 * answers each terrain tile from the first archive that has it: the archive of
 * the country under the tile's centre, then the others that hold the centre (their
 * made-up fill past the border: smooth, which is all a drawn landscape needs),
 * then those that only reach into the tile (a coarse tile is wider than a country).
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
import { PmtilesDem, elevationsByCountryM } from '@open-vfr/shared/terrainDem'
import { countryAt } from '@open-vfr/shared/countryShapes'

/** Finest zoom every DEM archive has (some have z11; z10 is ~100 m/px, plenty for a draped 3D view). */
export const DEM_MAX_ZOOM = 10
/**
 * Zoom of the heights under AGL limits and curtains (~300 m/px at 47°N; half the tiles of z10). These are the smoothed
 * heights, on purpose: the terrain drawn is smoothed too (z10 at most), and walls must stand on what is drawn; real
 * heights (z11) would mean sixteen times the tiles for one view. Volumes placed with them are marked approximate
 * (airspaceMesh). Nothing that warns a pilot uses them.
 */
export const DEM_SAMPLE_ZOOM = 9
/** Decoded tiles kept per archive (128 KB each, freed by release()): one airspace build needs 25-50. */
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

/** How well an archive fits a tile: 2 = its bounds hold the tile's centre, 1 = they only overlap the tile, 0 = not at all. */
async function tileFit(dem: PmtilesDem, z: number, x: number, y: number): Promise<0 | 1 | 2> {
  const b = await dem.bounds()
  const [w, n] = tileLngLat(z, x, y), [e, s] = tileLngLat(z, x + 1, y + 1), [lng, lat] = tileLngLat(z, x + 0.5, y + 0.5)
  if (lng >= b.minLon && lng <= b.maxLon && lat >= b.minLat && lat <= b.maxLat) return 2
  return w < b.maxLon && e > b.minLon && s < b.maxLat && n > b.minLat ? 1 : 0
}

let flatTile: Promise<ArrayBuffer> | null = null

/** A 256×256 Terrarium PNG at 0 m (RGB 128,0,0). */
function flatPng(): Promise<ArrayBuffer> {
  if (!flatTile) {
    const mine = (async () => {
      const c = new OffscreenCanvas(256, 256)
      const ctx = c.getContext('2d')!
      ctx.fillStyle = 'rgb(128,0,0)'
      ctx.fillRect(0, 0, 256, 256)
      return (await c.convertToBlob({ type: 'image/png' })).arrayBuffer()
    })()
    flatTile = mine
    mine.catch(() => { if (flatTile === mine) flatTile = null }) // not remembered: the next tile tries again
  }
  return flatTile
}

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
        const [lng, lat] = tileLngLat(z, x + 0.5, y + 0.5)
        const here = countryAt(lat, lng)
        const dems = archives().map(demOf).sort((a, b) => Number(b.country === here) - Number(a.country === here))
        let failure: unknown = null
        const partly: PmtilesDem[] = []
        const read = async (dem: PmtilesDem, always: boolean): Promise<ArrayBuffer | null> => {
          if (abort.signal.aborted) throw new DOMException('aborted', 'AbortError')
          try {
            const fit = always ? 2 : await tileFit(dem, z, x, y)
            if (fit === 1) partly.push(dem)
            return fit === 2 ? await dem.rawTile(z, x, y, abort.signal) : null
          } catch (err) {
            if (abort.signal.aborted) throw err
            failure ??= err
            return null
          }
        }
        for (const dem of dems) {
          const data = await read(dem, false)
          if (data) return { data }
          // The country's own terrain could not be read: a neighbour only has made-up heights for it.
          if (failure && dem.country === here) throw failure
        }
        for (const dem of partly) {
          const data = await read(dem, true)
          if (data) return { data }
        }
        if (failure) throw failure
        return { data: await flatPng() }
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
     *  stands on it must not sink into it). `onError`: some terrain could not be read (NaN there); worth another try. */
    async groundElevationsM(lngLat: ArrayLike<number>, signal?: AbortSignal, onError?: (err: unknown) => void): Promise<Float32Array> {
      const dems = archives().map(demOf)
      let failure: unknown = null
      const opts = { maxZoom: DEM_SAMPLE_ZOOM, concurrency: 6, signal, onError: (err: unknown) => { failure ??= err ?? new Error('terrain not readable') } }
      const out = await elevationsByCountryM(dems, lngLat, opts)
      for (const dem of dems) {
        const open: number[] = []
        for (let i = 0; i < out.length; i++) if (!Number.isFinite(out[i]!)) open.push(i)
        if (open.length === 0 || failure || signal?.aborted) break
        // an archive that cannot be read (its header: the call rejects) leaves its points unknown
        const v = await dem.elevationsM(open.flatMap((i) => [lngLat[2 * i]!, lngLat[2 * i + 1]!]), opts).catch((err) => { opts.onError(err); return null })
        if (v) open.forEach((i, k) => { out[i] = v[k]! })
      }
      if (failure && !signal?.aborted) onError?.(failure)
      return out
    },

    /** Drop cached archives (frees memory on leaving 3D). */
    release(): void { cache = new Map() },
  }
}

export type SceneDem = ReturnType<typeof createSceneDem>
