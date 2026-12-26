/**
 * Whose terrain archive is drawn where, exactly along the borders.
 *
 * Above its deepest zoom an archive is only real inside its own country: past the border it goes on with made-up heights (so
 * that relief shading has no edge there), hundreds of metres off within a few kilometres. One archive per tile therefore put
 * cliffs along the tile edges at a border (Salzburg airport, 430 m, stood under a 700 m plateau). Here every pixel is taken
 * from the country it lies in. In a country without an archive the neighbours' continuations fade into each other with the
 * distance to their borders.
 */
import { zlibSync } from 'fflate'
import { countryRings } from '@open-vfr/shared/countryShapes'
import { TILE_PX, decodeTerrariumTile } from '@open-vfr/shared/terrainDem'
import { decodeWebpLossless, isWebp } from '@open-vfr/shared/webpLossless'
import { DEM_OUTLINES } from './demBorders.data'

type Edges = Float64Array // ax, ay, bx, by (lng, lat) of one edge after the other
interface Outline {
  w: number; s: number; e: number; n: number
  /** Edges by band of latitude (BAND_DEG), an edge in every band it passes: a point or tile only looks at its own. */
  bands: Map<number, Edges>
  /** A coarse line for distances, which only weigh made-up heights against each other. */
  coarse: Edges
}
const BAND_DEG = 0.05
const COARSE_STEP = 8

const outlines = new Map<string, Outline>()
function outlineOf(cc: string): Outline {
  const have = outlines.get(cc)
  if (have) return have
  const exact = DEM_OUTLINES[cc]
  const rings = exact
    ? exact.map((d) => { const r = new Float64Array(d.length); let x = 0, y = 0; for (let i = 0; i < d.length; i += 2) { r[i] = (x += d[i]!) / 1e4; r[i + 1] = (y += d[i + 1]!) / 1e4 } return r })
    : countryRings(cc).map((ring) => Float64Array.from(ring.flatMap(([x, y]) => [x, y])))
  const o: Outline = { w: Infinity, s: Infinity, e: -Infinity, n: -Infinity, bands: new Map(), coarse: new Float64Array(0) }
  const bands = new Map<number, number[]>(), coarse: number[] = []
  for (const r of rings) {
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      const ax = r[j]!, ay = r[j + 1]!, bx = r[i]!, by = r[i + 1]!
      o.w = Math.min(o.w, bx); o.e = Math.max(o.e, bx); o.s = Math.min(o.s, by); o.n = Math.max(o.n, by)
      for (let k = Math.floor(Math.min(ay, by) / BAND_DEG); k <= Math.floor(Math.max(ay, by) / BAND_DEG); k++) {
        const band = bands.get(k)
        if (band) band.push(ax, ay, bx, by); else bands.set(k, [ax, ay, bx, by])
      }
    }
    const step = 2 * Math.max(1, Math.min(COARSE_STEP, Math.floor(r.length / 8)))
    for (let i = 0; i < r.length; i += step) { const j = i + step < r.length ? i + step : 0; coarse.push(r[i]!, r[i + 1]!, r[j]!, r[j + 1]!) }
  }
  for (const [k, v] of bands) o.bands.set(k, Float64Array.from(v))
  o.coarse = Float64Array.from(coarse)
  outlines.set(cc, o)
  return o
}

function inside(o: Outline, lng: number, lat: number): boolean {
  if (lng < o.w || lng > o.e || lat < o.s || lat > o.n) return false
  const g = o.bands.get(Math.floor(lat / BAND_DEG))
  let hit = false
  if (g) for (let i = 0; i < g.length; i += 4) {
    const ay = g[i + 1]!, by = g[i + 3]!
    if ((ay > lat) !== (by > lat) && lng < ((g[i + 2]! - g[i]!) * (lat - ay)) / (by - ay) + g[i]!) hit = !hit
  }
  return hit
}

/** Distance to the (coarse) outline, in degrees of latitude; 0 inside. */
function distance(o: Outline, lng: number, lat: number): number {
  if (inside(o, lng, lat)) return 0
  const kx = Math.cos((lat * Math.PI) / 180), g = o.coarse
  let best = Infinity
  for (let i = 0; i < g.length; i += 4) {
    const px = (g[i]! - lng) * kx, py = g[i + 1]! - lat, dx = (g[i + 2]! - g[i]!) * kx, dy = g[i + 3]! - g[i + 1]!
    const len2 = dx * dx + dy * dy, t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(px * dx + py * dy) / len2))
    const d = (px + t * dx) ** 2 + (py + t * dy) ** 2
    if (d < best) best = d
  }
  return Math.sqrt(best)
}

// ── points ──

/** Whose terrain is drawn at the point: the country it lies in, else the nearest of `ccs`. */
export function demOwnerAt(ccs: readonly string[], lng: number, lat: number): string | undefined {
  let best: string | undefined, bestD = Infinity
  for (const cc of ccs) {
    const d = distance(outlineOf(cc), lng, lat)
    if (d === 0) return cc
    if (d < bestD) { best = cc; bestD = d }
  }
  return best
}

/** An archive is a rectangle of whole degrees around its country. */
const ARCHIVE_MARGIN_DEG = 1.5
/** Whether the country's archive can hold the point at all, without reading its header. */
export function demMayReach(cc: string, lng: number, lat: number): boolean {
  const o = outlineOf(cc), d = ARCHIVE_MARGIN_DEG
  return lng >= o.w - d && lng <= o.e + d && lat >= o.s - d && lat <= o.n + d
}

const CELL_DEG = 0.05
/** demOwnerAt for many points: only cells with a border in them are looked at point by point. */
export function demOwners(ccs: readonly string[]): (lng: number, lat: number) => string | undefined {
  const cells = new Map<number, string | undefined | null>() // null = a border runs through it
  return (lng, lat) => {
    const cx = Math.floor(lng / CELL_DEG), cy = Math.floor(lat / CELL_DEG), key = cx * 100_000 + cy
    if (!cells.has(key)) {
      const w = cx * CELL_DEG, s = cy * CELL_DEG
      cells.set(key, ccs.some((cc) => crosses(outlineOf(cc), w, s, w + CELL_DEG, s + CELL_DEG)) ? null : demOwnerAt(ccs, w + CELL_DEG / 2, s + CELL_DEG / 2))
    }
    const c = cells.get(key)
    return c === null ? demOwnerAt(ccs, lng, lat) : c
  }
}

/** Does the outline run through the box? (By the boxes of its edges: may say yes when it only passes close by.) */
function crosses(o: Outline, w: number, s: number, e: number, n: number): boolean {
  if (o.w > e || o.e < w || o.s > n || o.n < s) return false
  for (let k = Math.floor(s / BAND_DEG); k <= Math.floor(n / BAND_DEG); k++) {
    const g = o.bands.get(k)
    if (g) for (let i = 0; i < g.length; i += 4) {
      if (Math.min(g[i]!, g[i + 2]!) <= e && Math.max(g[i]!, g[i + 2]!) >= w && Math.min(g[i + 1]!, g[i + 3]!) <= n && Math.max(g[i + 1]!, g[i + 3]!) >= s) return true
    }
  }
  return false
}

// ── tiles ──

/** Distances are taken at the corners of 8 x 8 fields per tile and interpolated. */
const FIELDS = 8
/** A continuation that counts less than this everywhere in a tile is left out. */
const MIN_WEIGHT = 0.05

/**
 * The share of every country in each pixel of a tile (row-major, TILE_PX²; they add up to 1), without the countries that have
 * none. A single entry with `null`: that country's tile as it is. `owners`: the countries with pixels of their own in the tile;
 * the others only go on past their border there.
 */
export function tileShares(ccs: readonly string[], z: number, x: number, y: number): { shares: Map<string, Float32Array | null>; owners: ReadonlySet<string> } {
  const size = 2 ** z
  const lngAt = (px: number) => ((x + px / TILE_PX) / size) * 360 - 180
  const latAt = (py: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + py / TILE_PX)) / size))) * 180) / Math.PI
  const w = lngAt(0), e = lngAt(TILE_PX), n = latAt(0), s = latAt(TILE_PX)
  const list = ccs.map((cc) => ({ cc, o: outlineOf(cc) }))
  if (!list.some(({ o }) => crosses(o, w, s, e, n))) {
    const home = list.find(({ o }) => inside(o, lngAt(TILE_PX / 2), latAt(TILE_PX / 2)))
    if (home) return { shares: new Map([[home.cc, null]]), owners: new Set([home.cc]) }
  }

  const px = TILE_PX * TILE_PX
  // 1. inside: even-odd fill along the pixel centres of every row
  const owned = new Uint8Array(px)
  const owners = new Set<string>()
  const shares = list.map(({ cc, o }) => {
    const share = new Float32Array(px)
    if (o.w > e || o.e < w || o.s > n || o.n < s) return share
    for (let row = 0; row < TILE_PX; row++) {
      const lat = latAt(row + 0.5), cuts: number[] = []
      const g = o.bands.get(Math.floor(lat / BAND_DEG))
      if (!g) continue
      for (let i = 0; i < g.length; i += 4) {
        const ay = g[i + 1]!, by = g[i + 3]!
        if ((ay > lat) !== (by > lat)) cuts.push((((g[i + 2]! - g[i]!) * (lat - ay)) / (by - ay) + g[i]! - w) / (e - w) * TILE_PX)
      }
      cuts.sort((a, b) => a - b)
      for (let k = 0; k + 1 < cuts.length; k += 2) {
        for (let c = Math.max(0, Math.ceil(cuts[k]! - 0.5)); c < Math.min(TILE_PX, cuts[k + 1]! - 0.5); c++) { share[row * TILE_PX + c] = 1; owned[row * TILE_PX + c]!++; owners.add(cc) }
      }
    }
    return share
  })

  // 2. in none of them: by the distance to each
  if (owned.includes(0)) {
    const side = FIELDS + 1
    const dist = list.map(({ o }) => Float32Array.from({ length: side * side }, (_, i) =>
      distance(o, lngAt(((i % side) * TILE_PX) / FIELDS), latAt((Math.floor(i / side) * TILE_PX) / FIELDS))))
    const v = new Float64Array(list.length)
    for (let i = 0; i < px; i++) {
      if (owned[i]) continue
      const fx = ((i % TILE_PX) + 0.5) * FIELDS / TILE_PX, fy = (Math.floor(i / TILE_PX) + 0.5) * FIELDS / TILE_PX
      const cx = Math.floor(fx), cy = Math.floor(fy), tx = fx - cx, ty = fy - cy, at = cy * side + cx
      let sum = 0
      for (let k = 0; k < list.length; k++) {
        const d = dist[k]!
        const m = (d[at]! * (1 - tx) + d[at + 1]! * tx) * (1 - ty) + (d[at + side]! * (1 - tx) + d[at + side + 1]! * tx) * ty
        sum += v[k] = 1 / (m + 1e-4) ** 4
      }
      for (let k = 0; k < list.length; k++) shares[k]![i] = v[k]! / sum
    }
  }

  const out = new Map<string, Float32Array | null>()
  list.forEach(({ cc }, k) => { if (shares[k]!.some((q) => q >= MIN_WEIGHT)) out.set(cc, shares[k]!) })
  if (out.size === 1) return { shares: new Map([[[...out.keys()][0]!, null]]), owners }
  return { shares: out, owners }
}

// ── pixels ──

/** Terrarium tile to metres with the fraction (the shared decoder rounds to whole metres, which shading shows as steps). */
function decode(bytes: ArrayBuffer): ArrayLike<number> | null {
  const b = new Uint8Array(bytes)
  if (!isWebp(b)) return decodeTerrariumTile(b)
  const img = decodeWebpLossless(b, TILE_PX)
  if (!img || img.width !== TILE_PX || img.height !== TILE_PX) return null
  const out = new Float32Array(img.argb.length)
  for (let i = 0; i < out.length; i++) out[i] = (img.argb[i]! & 0xffffff) / 256 - 32768
  return out
}

/** One tile out of several countries' tiles, each with its share per pixel. */
export function mixTiles(parts: readonly { bytes: ArrayBuffer; share: Float32Array }[]): ArrayBuffer {
  const sum = new Float32Array(TILE_PX * TILE_PX), total = new Float32Array(TILE_PX * TILE_PX)
  let first: ArrayLike<number> | null = null
  for (const { bytes, share } of parts) {
    const m = decode(bytes)
    if (!m) throw new Error('terrain tile not readable')
    first ??= m
    for (let i = 0; i < sum.length; i++) { sum[i]! += m[i]! * share[i]!; total[i]! += share[i]! }
  }
  // Where only a left-out country has a share (its archive has no tile here), the first one goes on.
  for (let i = 0; i < sum.length; i++) sum[i] = total[i]! > 1e-3 ? sum[i]! / total[i]! : first![i]!
  return encodeTerrariumPng(sum)
}

let crcTable: Uint32Array | null = null
function crc32(b: Uint8Array): number {
  crcTable ??= Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c })
  let c = 0xffffffff
  for (const v of b) c = crcTable[(c ^ v) & 255]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** Metres (TILE_PX²) as a Terrarium PNG, not compressed (it never leaves the browser). Not through a canvas: browsers that protect against fingerprinting change its pixels. */
export function encodeTerrariumPng(m: ArrayLike<number>): ArrayBuffer {
  const stride = TILE_PX * 3 + 1, raw = new Uint8Array(stride * TILE_PX)
  for (let row = 0; row < TILE_PX; row++) {
    raw[row * stride] = 0
    for (let c = 0; c < TILE_PX; c++) {
      const v = Math.max(0, Math.min(0xffffff, Math.round((m[row * TILE_PX + c]! + 32768) * 256))), o = row * stride + 1 + c * 3
      raw[o] = v >> 16; raw[o + 1] = (v >> 8) & 255; raw[o + 2] = v & 255
    }
  }
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(data.length + 12), dv = new DataView(out.buffer)
    dv.setUint32(0, data.length)
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
    out.set(data, 8)
    dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
    return out
  }
  const head = new Uint8Array(13), dv = new DataView(head.buffer)
  dv.setUint32(0, TILE_PX); dv.setUint32(4, TILE_PX); head[8] = 8; head[9] = 2
  const all = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlibSync(raw, { level: 0 })), chunk('IEND', new Uint8Array(0))]
  const png = new Uint8Array(all.reduce((s, a) => s + a.length, 0))
  let o = 0
  for (const a of all) { png.set(a, o); o += a.length }
  return png.buffer
}
