/**
 * One seamless 3D terrain over every country's DEM archive, for MapLibre GL JS
 * (web map, native app's 3D view).
 *
 * MapLibre takes ONE raster-dem source for 3D terrain, but the DEM is
 * published per country (`<cc>-hillshade.pmtiles`, a bounding rectangle each,
 * overlapping at borders). A custom protocol answers each terrain tile from
 * the first archive that has it: the archive of the country under the tile's
 * centre, then any other covering archive. A tile no archive has is answered
 * with a flat sea-level tile (never an error: an errored DEM tile leaves a
 * hole in the terrain mesh).
 *
 * Reads go through pmtiles' FetchSource (HTTP Range; it refuses a 200 that
 * ignores Range, see AGENTS.md). The caller supplies the archive URLs
 * (versioned, with the tile key where needed) and MapLibre's addProtocol.
 * The same archives answer point lookups for AGL airspace limits
 * (`groundElevationsM`), batched per tile.
 */
import { PMTiles, FetchSource, type Source } from 'pmtiles'
import { PmtilesDem, isDemTileType } from '../terrainDem'
import { countryAt } from '../countryShapes'

/** Finest zoom every DEM archive has (some have z11; z10 is ~100 m/px, plenty for a draped 3D view). */
export const DEM_MAX_ZOOM = 10
/** Zoom for AGL wall heights (~300 m/px at 47°N, finer than the 500 m wall edges; half the tiles of z10). */
export const DEM_SAMPLE_ZOOM = 9
/** Coarsest zoom every DEM archive has. */
export const DEM_MIN_ZOOM = 5

export interface DemArchiveRef { cc: string; url: string }

interface Archive {
  cc: string
  url: string
  pm: PMTiles
  dem: PmtilesDem
  header: Promise<{ minLon: number; minLat: number; maxLon: number; maxLat: number } | null>
}

type AddProtocol = (
  name: string,
  load: (params: { url: string }, abort: AbortController) => Promise<{ data: ArrayBuffer }>,
) => void

export interface DemSourceSpec {
  type: 'raster-dem'; tiles: string[]; tileSize: number; encoding: 'terrarium'; minzoom: number; maxzoom: number; attribution: string
}

function tileCentre(z: number, x: number, y: number): [number, number] {
  const n = 2 ** z
  const lng = ((x + 0.5) / n) * 360 - 180
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n))) * 180) / Math.PI
  return [lng, lat]
}

let flatTile: Promise<ArrayBuffer> | null = null

/** A 256×256 Terrarium PNG at 0 m (RGB 128,0,0). */
function flatPng(): Promise<ArrayBuffer> {
  if (!flatTile) {
    flatTile = (async () => {
      const c = new OffscreenCanvas(256, 256)
      const ctx = c.getContext('2d')!
      ctx.fillStyle = 'rgb(128,0,0)'
      ctx.fillRect(0, 0, 256, 256)
      return (await c.convertToBlob({ type: 'image/png' })).arrayBuffer()
    })()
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
  /** How an archive is read (default: HTTP Range from the browser; the native app reads through its own fetch). */
  makeSource: (url: string) => Source = (url) => new FetchSource(url),
) {
  let cache = new Map<string, Archive>()

  const archiveOf = (ref: DemArchiveRef): Archive => {
    const have = cache.get(ref.cc)
    if (have && have.url === ref.url) return have
    const pm = new PMTiles(makeSource(ref.url))
    const a: Archive = {
      cc: ref.cc, url: ref.url, pm,
      dem: new PmtilesDem(makeSource(ref.url), { cacheSize: 24 }),
      header: pm.getHeader().then(
        (h) => (isDemTileType(h.tileType) ? { minLon: h.minLon, minLat: h.minLat, maxLon: h.maxLon, maxLat: h.maxLat } : null),
        () => null,
      ),
    }
    cache.set(ref.cc, a)
    return a
  }

  /** Archives to try for a point: the country there first, then every other whose rectangle covers it. */
  const candidates = async (lng: number, lat: number): Promise<Archive[]> => {
    const refs = archives()
    const here = countryAt(lat, lng)
    const ordered = [...refs].sort((a, b) => (a.cc === here ? -1 : b.cc === here ? 1 : 0))
    const out: Archive[] = []
    for (const r of ordered) {
      const a = archiveOf(r)
      const h = await a.header
      if (h && lng >= h.minLon && lng <= h.maxLon && lat >= h.minLat && lat <= h.maxLat) out.push(a)
    }
    return out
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
        const [lng, lat] = tileCentre(z, x, y)
        for (const a of await candidates(lng, lat)) {
          if (abort.signal.aborted) throw new DOMException('aborted', 'AbortError')
          try {
            const t = await a.pm.getZxy(z, x, y, abort.signal)
            if (t?.data) return { data: t.data }
          } catch (err) {
            if (abort.signal.aborted) throw err
            // one archive failing (network blip) falls through to the next, then to flat
          }
        }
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

    /**
     * Terrain heights (m AMSL) of many points (lng, lat pairs), NaN where no
     * archive has a value. An archive continues its terrain past the border
     * only as a fade-out, so a point is first asked of the archive of the
     * country it lies in; whatever is left of any archive covering it.
     */
    async groundElevationsM(lngLat: ArrayLike<number>, signal?: AbortSignal): Promise<Float32Array> {
      const n = Math.floor(lngLat.length / 2)
      const out = new Float32Array(n).fill(NaN)
      if (n === 0) return out
      const refs = archives()
      const home = new Array<string | null>(n)
      for (let i = 0; i < n; i++) home[i] = countryAt(lngLat[2 * i + 1]!, lngLat[2 * i]!)
      const ask = async (ref: DemArchiveRef, pick: (i: number) => boolean) => {
        const todo: number[] = []
        const pts: number[] = []
        for (let i = 0; i < n; i++) if (Number.isNaN(out[i]!) && pick(i)) { todo.push(i); pts.push(lngLat[2 * i]!, lngLat[2 * i + 1]!) }
        if (todo.length === 0) return
        const a = archiveOf(ref)
        if (!(await a.header)) return
        const v = await a.dem.elevationsM(pts, { maxZoom: DEM_SAMPLE_ZOOM, concurrency: 6, signal }).catch(() => null)
        if (!v) return
        todo.forEach((i, k) => { const e = v[k]!; if (Number.isFinite(e)) out[i] = e })
      }
      await Promise.all(refs.map((r) => ask(r, (i) => home[i] === r.cc)))
      for (const r of refs) {
        if (signal?.aborted) break
        await ask(r, () => true)
      }
      return out
    },

    /** Drop cached archives (frees memory on leaving 3D). */
    release(): void { cache = new Map() },
  }
}

export type SceneDem = ReturnType<typeof createSceneDem>
