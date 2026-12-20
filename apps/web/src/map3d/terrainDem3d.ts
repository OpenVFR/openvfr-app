/**
 * One seamless 3D terrain over every served country's DEM archive.
 *
 * MapLibre takes ONE raster-dem source for 3D terrain, but the DEM is
 * published per country (`<cc>-hillshade.pmtiles`, a bounding rectangle each,
 * overlapping at borders). The `ovfr-dem://` protocol answers each terrain
 * tile from the first archive that has it: the archive of the country under
 * the tile's centre, then any other covering archive. A tile no archive has
 * is answered with a flat sea-level tile (never an error: an errored DEM tile
 * leaves a hole in the terrain mesh).
 *
 * Reads go through pmtiles' FetchSource (HTTP Range; it refuses a 200 that
 * ignores Range, see AGENTS.md) with the same versioned URLs as the 2D map.
 * The same archives answer point lookups for AGL airspace limits
 * (`groundElevationsM`), batched per tile.
 */
import * as maplibregl from 'maplibre-gl'
import { PMTiles, FetchSource } from 'pmtiles'
import { PmtilesDem } from '@open-vfr/shared/terrainDem'
import { versionedTileUrl, getCachedTileManifest } from '@open-vfr/shared/tileManifest'
import { countryArchiveFile, getServedCountries } from '@open-vfr/shared/countryData'
import { countryAt } from '@open-vfr/shared/countryShapes'
import { TILES_BASE_URL } from '../utils/env'

export const DEM_PROTOCOL = 'ovfr-dem'
export const DEM_SOURCE_ID = 'scene3d-dem'
/** Finest zoom every DEM archive has (some have z11; z10 is ~100 m/px, plenty for a draped 3D view). */
export const DEM_MAX_ZOOM = 10
/** Zoom for AGL wall heights (~300 m/px at 47°N, finer than the 500 m wall edges; half the tiles of z10). */
export const DEM_SAMPLE_ZOOM = 9
/** Coarsest zoom every DEM archive has. */
export const DEM_MIN_ZOOM = 5

interface Archive {
  cc: string
  url: string
  pm: PMTiles
  dem: PmtilesDem
  header: Promise<{ minLon: number; minLat: number; maxLon: number; maxLat: number } | null>
}

let archives = new Map<string, Archive>()

/** Countries that publish a DEM (per the tile manifest; all served ones before it has loaded). */
export function demCountries(): string[] {
  const files = getCachedTileManifest()?.files
  return getServedCountries().filter((cc) => !files || !!files[countryArchiveFile(cc, 'hillshade')])
}

function archiveOf(cc: string): Archive {
  const url = versionedTileUrl(TILES_BASE_URL, countryArchiveFile(cc, 'hillshade'))
  const have = archives.get(cc)
  if (have && have.url === url) return have
  const pm = new PMTiles(new FetchSource(url))
  const a: Archive = {
    cc, url, pm,
    dem: new PmtilesDem(new FetchSource(url), { cacheSize: 24 }),
    header: pm.getHeader().then(
      (h) => (h.tileType === 2 ? { minLon: h.minLon, minLat: h.minLat, maxLon: h.maxLon, maxLat: h.maxLat } : null),
      () => null,
    ),
  }
  archives.set(cc, a)
  return a
}

function tileCentre(z: number, x: number, y: number): [number, number] {
  const n = 2 ** z
  const lng = ((x + 0.5) / n) * 360 - 180
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n))) * 180) / Math.PI
  return [lng, lat]
}

/** Archives to try for a point: the country there first, then every other whose rectangle covers it. */
async function candidates(lng: number, lat: number): Promise<Archive[]> {
  const ccs = demCountries()
  const here = countryAt(lat, lng)
  const ordered = here && ccs.includes(here) ? [here, ...ccs.filter((c) => c !== here)] : ccs
  const out: Archive[] = []
  for (const cc of ordered) {
    const a = archiveOf(cc)
    const h = await a.header
    if (h && lng >= h.minLon && lng <= h.maxLon && lat >= h.minLat && lat <= h.maxLat) out.push(a)
  }
  return out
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

let registered = false

/** Register the `ovfr-dem://` protocol once. */
export function registerDemProtocol(): void {
  if (registered) return
  registered = true
  maplibregl.addProtocol(DEM_PROTOCOL, async (params, abort) => {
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
}

/** raster-dem source spec for the seamless terrain. */
export function demSourceSpec(): maplibregl.RasterDEMSourceSpecification {
  return {
    type: 'raster-dem',
    tiles: [`${DEM_PROTOCOL}://{z}/{x}/{y}`],
    tileSize: 256,
    encoding: 'terrarium',
    // Below the coarsest zoom some archive lacks, a tile would come back flat and show as a cliff in the distance:
    // MapLibre uses the minzoom tiles there instead.
    minzoom: DEM_MIN_ZOOM,
    maxzoom: DEM_MAX_ZOOM,
    attribution: 'Copernicus DEM GLO-30',
  }
}

/**
 * Terrain heights (m AMSL) of many points (lng, lat pairs), NaN where no
 * archive has a value. Each point is asked of the archives that cover it, in
 * the same order as the terrain tiles.
 */
export async function groundElevationsM(lngLat: ArrayLike<number>, signal?: AbortSignal): Promise<Float32Array> {
  const n = Math.floor(lngLat.length / 2)
  const out = new Float32Array(n).fill(NaN)
  if (n === 0) return out
  const ccs = demCountries()
  // An archive continues its terrain past the border only as a fade-out, so a point is first asked of the archive of
  // the country it lies in; whatever is left (sea, a country without a DEM) of any archive covering it.
  const home = new Array<string | null>(n)
  for (let i = 0; i < n; i++) home[i] = countryAt(lngLat[2 * i + 1]!, lngLat[2 * i]!)
  const ask = async (cc: string, pick: (i: number) => boolean) => {
    const todo: number[] = []
    const pts: number[] = []
    for (let i = 0; i < n; i++) if (Number.isNaN(out[i]!) && pick(i)) { todo.push(i); pts.push(lngLat[2 * i]!, lngLat[2 * i + 1]!) }
    if (todo.length === 0) return
    const a = archiveOf(cc)
    if (!(await a.header)) return
    const v = await a.dem.elevationsM(pts, { maxZoom: DEM_SAMPLE_ZOOM, concurrency: 6, signal }).catch(() => null)
    if (!v) return
    todo.forEach((i, k) => { const e = v[k]!; if (Number.isFinite(e)) out[i] = e })
  }
  await Promise.all(ccs.map((cc) => ask(cc, (i) => home[i] === cc)))
  for (const cc of ccs) {
    if (signal?.aborted) break
    await ask(cc, () => true)
  }
  return out
}

/** Drop cached archives (a new manifest version gives new URLs anyway; this frees memory on leaving 3D). */
export function releaseDemArchives(): void {
  archives = new Map()
}
