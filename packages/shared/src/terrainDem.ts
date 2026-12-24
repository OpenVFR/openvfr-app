/**
 * terrainDem — ground elevation from the self-hosted terrain archive
 * (`se-terrain.pmtiles`, or the older `se-hillshade.pmtiles`; Copernicus GLO-30,
 * Terrarium-encoded WebP or PNG raster-dem tiles), as an offline fallback for the OpenTopoData elevation API used by
 * the vertical profile (terrain line, MSA, AGL airspace bands) and the live
 * AGL readout / AGL airspace limits.
 *
 * Memory contract (this app has crashed from oversized tile reads before;
 * see the PMTiles/OOM gotchas in AGENTS.md):
 *  - Only ranged reads ever happen: header + directories (a few KB) and one
 *    256x256 tile (10-130 KB) at a time. The archive itself is never read
 *    whole. Callers supply a `RangeSource`; on native that is a local
 *    `file://` handle, never the network.
 *  - Decoded tiles are stored as Int16 metres (128 KB each) in a small LRU
 *    (TILE_CACHE_SIZE), so the steady-state footprint is well under 1 MB.
 *    PNG bytes and the inflated RGB plane are transient and dropped at once.
 *  - WebP: lossless only (./webpLossless). The PNG decoder below is deliberately minimal: 8-bit RGB/RGBA,
 *    non-interlaced, which is what the pipeline produces (gdal_translate
 *    -co TILE_FORMAT=PNG, nearest resampling). Anything else returns null
 *    rather than attempting a general decode.
 *
 * Resolution: always the archive's deepest zoom. A terrain archive has real
 * heights there (z11, 35-50 m per pixel, area means); its shallower zooms are
 * smoothed for relief shading and must not be used for heights. The older
 * hillshade archive is smoothed at every zoom: summits and ridges read
 * 300-1,000 ft too low, narrow valleys too high. Either way a summit between
 * samples is missed, so a height shown to the pilot goes through mefGrid
 * cautiousGroundFt / raiseGroundLine.
 *
 * Terrarium: elevation_m = R * 256 + G + B / 256 - 32768.
 */

import { PMTiles, EtagMismatch, type Source, type RangeResponse } from 'pmtiles'
import { unzlibSync } from 'fflate'
import { countriesWithin, countryAt } from './countryShapes'
import { decodeWebpLossless, isWebp } from './webpLossless'

export type RangeSource = Source
export interface DemBounds { minLon: number; minLat: number; maxLon: number; maxLat: number }
export type { RangeResponse }
/** Thrown by a RangeSource when the archive changed under it (pmtiles re-reads the header once). */
export { EtagMismatch }

export const TILE_CACHE_SIZE = 6
export const TILE_PX = 256
const FT_PER_M = 3.28084

/** Elevation lookup shared by the API path and the DEM path. */
export type ElevationLookup = {
  /** Ground elevation in feet AMSL, or null when unknown / outside coverage. */
  elevationFt(lat: number, lng: number): Promise<number | null>
}

// ── Minimal PNG → Int16 metres ──────────────────────────────────────────────

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}

/**
 * Decode a Terrarium PNG tile to Int16 metres (row-major, TILE_PX²).
 * Returns null for anything but 8-bit RGB/RGBA non-interlaced 256x256.
 */
export function decodeTerrariumPng(png: Uint8Array): Int16Array | null {
  if (png.length < 33) return null
  const sig = [137, 80, 78, 71, 13, 10, 26, 10]
  for (let i = 0; i < 8; i++) if (png[i] !== sig[i]) return null
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength)
  const width = dv.getUint32(16), height = dv.getUint32(20)
  const bitDepth = png[24], colorType = png[25], interlace = png[28]
  if (width !== TILE_PX || height !== TILE_PX || bitDepth !== 8 || interlace !== 0) return null
  const channels = colorType === 2 ? 3 : colorType === 6 ? 4 : 0
  if (channels === 0) return null

  // Concatenate IDAT chunks.
  const idat: Uint8Array[] = []
  let total = 0
  let pos = 8
  while (pos + 8 <= png.length) {
    const len = dv.getUint32(pos)
    const type = String.fromCharCode(png[pos + 4]!, png[pos + 5]!, png[pos + 6]!, png[pos + 7]!)
    const start = pos + 8
    if (type === 'IDAT') { idat.push(png.subarray(start, start + len)); total += len }
    if (type === 'IEND') break
    pos = start + len + 4
  }
  if (total === 0) return null
  let zdata: Uint8Array
  if (idat.length === 1) zdata = idat[0]!
  else {
    zdata = new Uint8Array(total)
    let o = 0
    for (const c of idat) { zdata.set(c, o); o += c.length }
  }

  const stride = width * channels
  const raw = unzlibSync(zdata)
  if (raw.length < (stride + 1) * height) return null

  // Un-filter in place into `prev`/`cur` rows, emitting elevation as we go so
  // the full RGB plane never needs a second copy.
  const out = new Int16Array(width * height)
  let prev = new Uint8Array(stride)
  let cur = new Uint8Array(stride)
  let rp = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[rp++]
    for (let x = 0; x < stride; x++) {
      const v = raw[rp++]!
      const a = x >= channels ? cur[x - channels]! : 0
      const b = prev[x]!
      const c = x >= channels ? prev[x - channels]! : 0
      let r: number
      switch (filter) {
        case 0: r = v; break
        case 1: r = v + a; break
        case 2: r = v + b; break
        case 3: r = v + ((a + b) >> 1); break
        case 4: r = v + paeth(a, b, c); break
        default: return null
      }
      cur[x] = r & 0xff
    }
    const rowOff = y * width
    for (let x = 0, px = 0; x < width; x++, px += channels) {
      const m = cur[px]! * 256 + cur[px + 1]! + cur[px + 2]! / 256 - 32768
      out[rowOff + x] = Math.max(-32768, Math.min(32767, Math.round(m)))
    }
    const t = prev; prev = cur; cur = t
  }
  return out
}

/** Decode a Terrarium tile, PNG or lossless WebP, to Int16 metres (row-major, TILE_PX²); null for anything else. */
export function decodeTerrariumTile(bytes: Uint8Array): Int16Array | null {
  if (!isWebp(bytes)) return decodeTerrariumPng(bytes)
  const img = decodeWebpLossless(bytes, TILE_PX)
  if (!img || img.width !== TILE_PX || img.height !== TILE_PX) return null
  const out = new Int16Array(TILE_PX * TILE_PX)
  for (let i = 0; i < out.length; i++) {
    const p = img.argb[i]!
    const m = ((p >> 8) & 0xffff) + (p & 255) / 256 - 32768
    out[i] = Math.min(32767, Math.round(m))
  }
  return out
}

/** PMTiles tile types a terrain archive may have: 2 = PNG, 4 = WebP. */
export const isDemTileType = (tileType: number): boolean => tileType === 2 || tileType === 4

// ── Tile maths ──────────────────────────────────────────────────────────────

/** Web-Mercator tile + pixel for a coordinate at zoom z. */
export function latLngToTilePixel(lat: number, lng: number, z: number): { x: number; y: number; px: number; py: number } {
  const n = 2 ** z
  const latR = lat * Math.PI / 180
  const fx = (lng + 180) / 360 * n
  const fy = (1 - Math.log(Math.tan(latR) + 1 / Math.cos(latR)) / Math.PI) / 2 * n
  const x = Math.floor(fx), y = Math.floor(fy)
  return {
    x, y,
    px: Math.min(TILE_PX - 1, Math.max(0, Math.floor((fx - x) * TILE_PX))),
    py: Math.min(TILE_PX - 1, Math.max(0, Math.floor((fy - y) * TILE_PX))),
  }
}

// ── DEM reader ──────────────────────────────────────────────────────────────

export class PmtilesDem implements ElevationLookup {
  private pm: PMTiles
  private readonly source: RangeSource
  private header: Promise<{ minLon: number; minLat: number; maxLon: number; maxLat: number; maxZoom: number; tileType: number }> | null = null
  private readonly cache = new Map<string, Int16Array | null>()
  private readonly pending = new Map<string, Promise<Int16Array | null>>()
  private readonly cacheSize: number

  /** Whose archive this is (lower-case code): its heights are only real inside that country, see demsForPoint. */
  readonly country: string | undefined
  /** Real heights past that country's border too (demRealAbroad). */
  readonly realAbroad: boolean

  /** `cacheSize`: decoded tiles kept (128 KB each). Apps keep the small default;
   *  the API server, answering many users, passes a larger one. */
  constructor(source: RangeSource, opts?: { cacheSize?: number; country?: string; realAbroad?: boolean }) {
    this.source = source
    this.country = opts?.country
    this.realAbroad = opts?.realAbroad ?? false
    this.pm = new PMTiles(source)
    this.cacheSize = Math.max(1, opts?.cacheSize ?? TILE_CACHE_SIZE)
  }

  /** True when the point lies inside the archive's bounds (a PNG or WebP raster-dem archive). */
  async covers(lat: number, lng: number): Promise<boolean> {
    const h = await this.getHeader()
    return isDemTileType(h.tileType) && lng >= h.minLon && lng <= h.maxLon && lat >= h.minLat && lat <= h.maxLat
  }

  private getHeader() {
    if (!this.header) {
      const h = this.pm.getHeader()
      this.header = h
      // A failed read (network blip, file not there yet) is not remembered:
      // the next lookup tries again instead of the DEM staying dead. pmtiles
      // keeps the rejected header in its own cache, so start a fresh instance.
      h.catch(() => {
        if (this.header !== h) return
        this.header = null
        this.pm = new PMTiles(this.source)
      })
    }
    return this.header
  }

  /** Resolves once the archive header could be read; rejects when it can't. */
  async ready(): Promise<void> {
    await this.getHeader()
  }

  /** One read through the archive. pmtiles keeps a failed header or directory read for good, so after a failure the next
   *  read starts with a fresh instance. */
  private async read(z: number, x: number, y: number, signal?: AbortSignal): Promise<ArrayBuffer | null> {
    const pm = this.pm
    try {
      return (await pm.getZxy(z, x, y, signal))?.data ?? null
    } catch (err) {
      if (!signal?.aborted && this.pm === pm) this.pm = new PMTiles(this.source)
      throw err
    }
  }

  /** What the archive says it covers. */
  async bounds(): Promise<DemBounds> {
    const h = await this.getHeader()
    return { minLon: h.minLon, minLat: h.minLat, maxLon: h.maxLon, maxLat: h.maxLat }
  }

  /** The deepest zoom: the one heights are read from. */
  async maxZoom(): Promise<number> { return (await this.getHeader()).maxZoom }

  /** The tile as stored (PNG / WebP), for a map that decodes it itself; null when the archive has none there. */
  async rawTile(z: number, x: number, y: number, signal?: AbortSignal): Promise<ArrayBuffer | null> {
    return isDemTileType((await this.getHeader()).tileType) ? this.read(z, x, y, signal) : null
  }

  private async tile(z: number, x: number, y: number): Promise<Int16Array | null> {
    const key = `${z}/${x}/${y}`
    const hit = this.cache.get(key)
    if (hit !== undefined) {
      // Refresh LRU position.
      this.cache.delete(key); this.cache.set(key, hit)
      return hit
    }
    const inflight = this.pending.get(key)
    if (inflight) return inflight
    const p = (async () => {
      try {
        const data = await this.read(z, x, y)
        const dem = data ? decodeTerrariumTile(new Uint8Array(data)) : null
        this.cache.set(key, dem)
        while (this.cache.size > this.cacheSize) {
          const oldest = this.cache.keys().next().value
          if (oldest === undefined) break
          this.cache.delete(oldest)
        }
        return dem
      } finally {
        this.pending.delete(key)
      }
    })()
    this.pending.set(key, p)
    return p
  }

  /** Ground elevation in metres, or null outside coverage / on decode failure. */
  async elevationM(lat: number, lng: number): Promise<number | null> {
    const h = await this.getHeader()
    if (!isDemTileType(h.tileType)) return null
    if (lng < h.minLon || lng > h.maxLon || lat < h.minLat || lat > h.maxLat) return null
    const { x, y, px, py } = latLngToTilePixel(lat, lng, h.maxZoom)
    const dem = await this.tile(h.maxZoom, x, y)
    if (!dem) return null
    return dem[py * TILE_PX + px] ?? null
  }

  async elevationFt(lat: number, lng: number): Promise<number | null> {
    const m = await this.elevationM(lat, lng)
    return m == null ? null : Math.round(m * FT_PER_M)
  }

  /**
   * Ground elevation (m) of many points at once: `lngLat` holds lng, lat pairs; the result has one value per pair,
   * NaN outside coverage / on a failed read. Points are grouped by DEM tile, so every tile is read and decoded once
   * however many points fall in it (the per-point lookup would thrash the small LRU for a long airspace outline).
   * `maxZoom` caps the zoom read (coarser = fewer tiles); `concurrency` tiles are in flight at once.
   */
  async elevationsM(lngLat: ArrayLike<number>, opts: ManyOptions = {}): Promise<Float32Array> {
    const n = Math.floor(lngLat.length / 2)
    const out = new Float32Array(n).fill(NaN)
    if (n === 0) return out
    const h = await this.getHeader()
    if (!isDemTileType(h.tileType)) return out
    const z = Math.min(h.maxZoom, opts.maxZoom ?? h.maxZoom)
    const groups = new Map<string, { x: number; y: number; idx: number[]; px: number[] }>()
    for (let i = 0; i < n; i++) {
      const lng = lngLat[2 * i]!, lat = lngLat[2 * i + 1]!
      if (!(lng >= h.minLon && lng <= h.maxLon && lat >= h.minLat && lat <= h.maxLat)) continue
      const t = latLngToTilePixel(lat, lng, z)
      const key = `${t.x}/${t.y}`
      let g = groups.get(key)
      if (!g) { g = { x: t.x, y: t.y, idx: [], px: [] }; groups.set(key, g) }
      g.idx.push(i); g.px.push(t.py * TILE_PX + t.px)
    }
    const queue = [...groups.values()]
    const worker = async () => {
      for (let g = queue.shift(); g; g = queue.shift()) {
        if (opts.signal?.aborted) return
        const dem = await this.tile(z, g.x, g.y).catch((err) => { opts.onError?.(err); return null })
        if (!dem) continue
        for (let k = 0; k < g.idx.length; k++) out[g.idx[k]!] = dem[g.px[k]!] ?? NaN
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, opts.concurrency ?? 4) }, worker))
    return out
  }
}

/** For many points at once: `maxZoom` caps the zoom read, `concurrency` tiles are in flight, `onError` hears of every tile or
 *  archive that could not be read (its points are NaN, like points without terrain). */
export interface ManyOptions { maxZoom?: number; concurrency?: number; signal?: AbortSignal; onError?: (err: unknown) => void }

/** How far (km) the coarse country outlines (countryShapes, ~3-4 km simplification) may be off the real border. */
const BORDER_TOLERANCE_KM = 4

/** The country of a `<cc>-terrain.pmtiles` or `<cc>-hillshade.pmtiles` path or URL (`next-` too), else undefined. */
export function demCountryOf(location: string): string | undefined {
  return /(?:^|\/)(?:next-)?([a-z]{2})-(?:terrain|hillshade)\.pmtiles(?:$|[?#])/.exec(location)?.[1]
}

/** Whether an archive has real heights past its country's border too: the terrain archives do, hillshade ones do not. */
export function demRealAbroad(location: string): boolean {
  return /-terrain\.pmtiles(?:$|[?#])/.test(location)
}

/**
 * The archives whose height at the point is real, best first.
 *
 * A hillshade archive holds real terrain only inside its own country. Past the border the pipeline fills it with a smooth made-up
 * continuation (so relief shading has no cliff there), and its bounds are a rectangle reaching far into the neighbours:
 * Germany's archive answers 1581 m at Innsbruck airport (581 m). So the country the point lies in decides, not coverage:
 *  1. that country's archive;
 *  2. archives of countries within the outlines' error of the point (it may really lie there);
 *  3. a neighbour's terrain archive (`realAbroad`: real heights as far as it reaches);
 *  4. over the sea (no outline): any other archive;
 *  5. archives of unknown country (a self-hoster's own file).
 * On land with none of these the ground is unknown: a neighbour's hillshade archive is never asked for it.
 */
export function* demsForPoint<T extends { readonly country?: string; readonly realAbroad?: boolean }>(dems: readonly T[], lat: number, lng: number): Generator<T> {
  const here = countryAt(lat, lng)
  if (here) for (const d of dems) if (d.country === here) yield d
  const rest = dems.filter((d) => d.country && d.country !== here)
  if (rest.length > 0) {
    const near = countriesWithin(lat, lng, BORDER_TOLERANCE_KM)
    for (const d of rest) if (near.includes(d.country!)) yield d
    for (const d of rest) if (d.realAbroad && !near.includes(d.country!)) yield d
    if (!here) for (const d of rest) if (!d.realAbroad && !near.includes(d.country!)) yield d
  }
  for (const d of dems) if (!d.country) yield d
}

/**
 * Heights (m) of many points (lng, lat pairs), each from the archive that is real there (demsForPoint, in its order until
 * one has a value); NaN where none is. An archive that cannot be read counts as having no value.
 */
export async function elevationsByCountryM(
  dems: readonly PmtilesDem[], lngLat: ArrayLike<number>,
  opts: ManyOptions = {},
): Promise<Float32Array> {
  const n = Math.floor(lngLat.length / 2)
  const out = new Float32Array(n).fill(NaN)
  const order = Array.from({ length: n }, (_, i) => demsForPoint(dems, lngLat[2 * i + 1]!, lngLat[2 * i]!))
  let open = Array.from({ length: n }, (_, i) => i)
  while (open.length > 0 && !opts.signal?.aborted) {
    const asked = new Map<PmtilesDem, number[]>()
    for (const i of open) {
      const dem = order[i]!.next()
      if (dem.done) continue
      const list = asked.get(dem.value)
      if (list) list.push(i); else asked.set(dem.value, [i])
    }
    open = []
    await Promise.all([...asked].map(async ([dem, idx]) => {
      const v = await dem.elevationsM(idx.flatMap((i) => [lngLat[2 * i]!, lngLat[2 * i + 1]!]), opts)
        .catch((err) => { console.warn(`[terrainDem] ${dem.country ?? 'terrain'} archive not readable:`, err); opts.onError?.(err); return null })
      idx.forEach((i, k) => { const e = v ? v[k]! : NaN; if (Number.isFinite(e)) out[i] = e; else open.push(i) })
    }))
  }
  return out
}

/** A DEM that also says whether it covers a point (PmtilesDem does), and whose it is. */
export type CoveringDem = ElevationLookup & { readonly country?: string; readonly realAbroad?: boolean; covers(lat: number, lng: number): Promise<boolean> }

/**
 * Several countries' DEM archives as one lookup: the first archive that is real at the point (demsForPoint), covers it
 * and has a value answers. A null from one (outside its data, a failed read) falls through to the next.
 * Native: every downloaded country's terrain. Web: every served country's.
 */
export class CompositeDem implements ElevationLookup {
  constructor(private readonly dems: readonly CoveringDem[]) {}
  /** Archives whose read failure was logged (once each: this runs per profile point). */
  private readonly logged = new Set<CoveringDem>()

  private failed(dem: CoveringDem, what: string, err: unknown): void {
    if (this.logged.has(dem)) return
    this.logged.add(dem)
    // A damaged or truncated archive must be told apart from a real coverage gap ("no terrain here").
    console.warn(`[terrainDem] terrain archive ${what} failed (treated as no coverage):`, err)
  }

  async elevationFt(lat: number, lng: number): Promise<number | null> {
    for (const dem of demsForPoint(this.dems, lat, lng)) {
      let inside = false
      try { inside = await dem.covers(lat, lng) } catch (err) { this.failed(dem, 'header read', err); inside = false }
      if (!inside) continue
      const ft = await dem.elevationFt(lat, lng).catch((err) => { this.failed(dem, 'tile read', err); return null })
      if (ft != null) return ft
    }
    return null
  }
}
