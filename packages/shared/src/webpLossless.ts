/**
 * webpLossless — decoder for lossless WebP (VP8L), in plain TypeScript.
 *
 * Terrain tiles are lossless WebP because it is about half the size of PNG on height data. The apps read single tiles
 * themselves for ground elevation, on three runtimes: browser, Node (API server) and Hermes (native), which has neither
 * an image API nor WebAssembly. Hence one small decoder for all, written from the published format description
 * ("WebP Lossless Bitstream Specification", RFC 9649).
 *
 * Full VP8L: all four transforms, colour cache, meta prefix codes. Not covered (null): lossy or animated WebP.
 * Damaged input ends in null, never in an endless loop or a read outside the data.
 */

/** Pixels as 0xAARRGGBB in signed 32-bit integers, row-major. */
export interface WebpImage { width: number; height: number; argb: Int32Array }

class BitReader {
  private pos: number
  private val = 0
  private bits = 0
  /** Bits asked for past the end of the data (they read as 0). */
  private over = 0

  constructor(private readonly buf: Uint8Array, start: number, private readonly end: number) { this.pos = start }

  /** Make at least `n` (<= 24) bits available. */
  private fill(n: number): void {
    while (this.bits < n) {
      if (this.pos < this.end) this.val |= this.buf[this.pos++]! << this.bits
      else this.over += 8
      this.bits += 8
    }
  }
  read(n: number): number {
    if (n === 0) return 0
    this.fill(n)
    const v = this.val & ((1 << n) - 1)
    this.val >>>= n
    this.bits -= n
    return v
  }
  peek(n: number): number {
    this.fill(n)
    return this.val & ((1 << n) - 1)
  }
  skip(n: number): void {
    this.val >>>= n
    this.bits -= n
  }
  /** Throws once bits that do not exist were consumed. */
  check(): void {
    if (this.over > this.bits) throw new Error('webp: data ends early')
  }
}

// ── Prefix codes ────────────────────────────────────────────────────────────

const MAX_LEN = 15
const FAST_BITS = 8

/** One canonical prefix code. `only` >= 0: a single symbol, which takes no bits. */
interface Code { only: number; fast: Uint16Array; count: Uint16Array; symbols: Uint16Array }

const NO_TABLE = new Uint16Array(0)
const single = (symbol: number): Code => ({ only: symbol, fast: NO_TABLE, count: NO_TABLE, symbols: NO_TABLE })

function buildCode(lengths: Uint8Array): Code {
  const count = new Uint16Array(MAX_LEN + 1)
  let used = 0, last = 0
  for (let i = 0; i < lengths.length; i++) if (lengths[i]) { count[lengths[i]!]!++; used++; last = i }
  if (used === 0) return single(0)
  if (used === 1) return single(last)
  let left = 1
  for (let len = 1; len <= MAX_LEN; len++) left = left * 2 - count[len]!
  if (left !== 0) throw new Error('webp: bad prefix code')

  const offs = new Uint16Array(MAX_LEN + 2)
  const next = new Uint16Array(MAX_LEN + 2)
  for (let len = 1, code = 0; len <= MAX_LEN; len++) {
    offs[len + 1] = offs[len]! + count[len]!
    next[len] = code
    code = (code + count[len]!) << 1
  }
  const symbols = new Uint16Array(used)
  // Codes of up to FAST_BITS bits: looked up by the next bits of the stream (code bits come first bit first, so
  // reversed). Entry = symbol << 4 | length; 0 = longer code.
  const fast = new Uint16Array(1 << FAST_BITS)
  for (let s = 0; s < lengths.length; s++) {
    const len = lengths[s]!
    if (!len) continue
    symbols[offs[len]!++] = s
    const code = next[len]!++
    if (len > FAST_BITS) continue
    let rev = 0
    for (let b = 0; b < len; b++) if (code & (1 << b)) rev |= 1 << (len - 1 - b)
    for (let k = rev; k < fast.length; k += 1 << len) fast[k] = (s << 4) | len
  }
  return { only: -1, fast, count, symbols }
}

function readSymbol(br: BitReader, c: Code): number {
  if (c.only >= 0) return c.only
  const bits = br.peek(MAX_LEN)
  const e = c.fast[bits & ((1 << FAST_BITS) - 1)]!
  if (e) { br.skip(e & 15); return e >> 4 }
  let code = 0, first = 0, index = 0
  for (let len = 1; len <= MAX_LEN; len++) {
    code |= (bits >> (len - 1)) & 1
    const n = c.count[len]!
    if (code - n < first) { br.skip(len); return c.symbols[index + code - first]! }
    index += n
    first = (first + n) << 1
    code <<= 1
  }
  throw new Error('webp: bad code')
}

const LENGTH_ORDER = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]

function readCode(br: BitReader, alphabet: number): Code {
  if (br.read(1)) { // one or two symbols given directly
    const two = br.read(1)
    const a = br.read(br.read(1) ? 8 : 1)
    const lengths = new Uint8Array(256)
    lengths[a] = 1
    if (two) lengths[br.read(8)] = 1
    return buildCode(lengths)
  }
  const lenLengths = new Uint8Array(19)
  const n = br.read(4) + 4
  for (let i = 0; i < n; i++) lenLengths[LENGTH_ORDER[i]!] = br.read(3)
  const lenCode = buildCode(lenLengths)
  let tokens = alphabet
  if (br.read(1)) {
    const nbits = 2 + 2 * br.read(3)
    tokens = 2 + br.read(nbits)
    if (tokens > alphabet) throw new Error('webp: bad code lengths')
  }
  const lengths = new Uint8Array(alphabet)
  let prev = 8
  for (let s = 0; s < alphabet && tokens > 0; tokens--) {
    const t = readSymbol(br, lenCode)
    if (t < 16) {
      lengths[s++] = t
      if (t) prev = t
      continue
    }
    const rep = t === 16 ? 3 + br.read(2) : t === 17 ? 3 + br.read(3) : 11 + br.read(7)
    if (s + rep > alphabet) throw new Error('webp: bad code lengths')
    if (t === 16) lengths.fill(prev, s, s + rep)
    s += rep
  }
  br.check()
  return buildCode(lengths)
}

// ── Entropy-coded image ─────────────────────────────────────────────────────

/** Distance codes 1..120: neighbours in 2D, as x, y pairs. */
const NEAR = [
  0, 1, 1, 0, 1, 1, -1, 1, 0, 2, 2, 0, 1, 2, -1, 2, 2, 1, -2, 1, 2, 2, -2, 2, 0, 3, 3, 0, 1, 3, -1, 3, 3, 1, -3, 1,
  2, 3, -2, 3, 3, 2, -3, 2, 0, 4, 4, 0, 1, 4, -1, 4, 4, 1, -4, 1, 3, 3, -3, 3, 2, 4, -2, 4, 4, 2, -4, 2, 0, 5, 3, 4,
  -3, 4, 4, 3, -4, 3, 5, 0, 1, 5, -1, 5, 5, 1, -5, 1, 2, 5, -2, 5, 5, 2, -5, 2, 4, 4, -4, 4, 3, 5, -3, 5, 5, 3, -5, 3,
  0, 6, 6, 0, 1, 6, -1, 6, 6, 1, -6, 1, 2, 6, -2, 6, 6, 2, -6, 2, 4, 5, -4, 5, 5, 4, -5, 4, 3, 6, -3, 6, 6, 3, -6, 3,
  0, 7, 7, 0, 1, 7, -1, 7, 5, 5, -5, 5, 7, 1, -7, 1, 4, 6, -4, 6, 6, 4, -6, 4, 2, 7, -2, 7, 7, 2, -7, 2, 3, 7, -3, 7,
  7, 3, -7, 3, 5, 6, -5, 6, 6, 5, -6, 5, 8, 0, 4, 7, -4, 7, 7, 4, -7, 4, 8, 1, 8, 2, 6, 6, -6, 6, 8, 3, 5, 7, -5, 7,
  7, 5, -7, 5, 8, 4, 6, 7, -6, 7, 7, 6, -7, 6, 8, 5, 7, 7, -7, 7, 8, 6, 8, 7,
]

/** Value of a length / distance prefix symbol plus its extra bits. */
function readPrefixed(br: BitReader, sym: number): number {
  if (sym < 4) return sym + 1
  const extra = (sym - 2) >> 1
  return ((2 + (sym & 1)) << extra) + br.read(extra) + 1
}

const subSize = (size: number, bits: number) => (size + (1 << bits) - 1) >> bits

function readImage(br: BitReader, width: number, height: number, main: boolean): Int32Array {
  const cacheBits = br.read(1) ? br.read(4) : 0
  if (cacheBits > 11) throw new Error('webp: bad colour cache')
  const cache = cacheBits ? new Int32Array(1 << cacheBits) : null
  const cacheShift = 32 - cacheBits

  // Different code groups for blocks of the picture (main image only).
  let blocks: Int32Array | null = null, blockBits = 0, blockW = 0, groups = 1
  if (main && br.read(1)) {
    blockBits = br.read(3) + 2
    blockW = subSize(width, blockBits)
    blocks = readImage(br, blockW, subSize(height, blockBits), false)
    for (let i = 0; i < blocks.length; i++) {
      const g = (blocks[i]! >> 8) & 0xffff
      blocks[i] = g
      if (g >= groups) groups = g + 1
    }
  }
  const codes: Code[] = []
  for (let g = 0; g < groups; g++) {
    codes.push(readCode(br, 280 + (cache ? cache.length : 0)), readCode(br, 256), readCode(br, 256), readCode(br, 256), readCode(br, 40))
  }

  const total = width * height
  const out = new Int32Array(total)
  let at = 0, cached = 0
  // Pixels enter the colour cache only when a cache code or a new literal needs it up to date.
  const updateCache = () => { for (; cached < at; cached++) cache![Math.imul(out[cached]!, 0x1e35a7bd) >>> cacheShift] = out[cached]! }
  let x = 0, y = 0, g = 0
  const blockMask = blocks ? (1 << blockBits) - 1 : -1
  while (at < total) {
    if (blocks && (x & blockMask) === 0) g = 5 * blocks[(y >> blockBits) * blockW + (x >> blockBits)]!
    const s = readSymbol(br, codes[g]!)
    if (s < 256) {
      const r = readSymbol(br, codes[g + 1]!), b = readSymbol(br, codes[g + 2]!), a = readSymbol(br, codes[g + 3]!)
      out[at++] = (a << 24) | (r << 16) | (s << 8) | b
      if (++x === width) { x = 0; y++; br.check() }
    } else if (s < 280) {
      const len = readPrefixed(br, s - 256)
      const code = readPrefixed(br, readSymbol(br, codes[g + 4]!))
      const dist = code > 120 ? code - 120 : Math.max(1, NEAR[2 * code - 2]! + NEAR[2 * code - 1]! * width)
      if (dist > at || at + len > total) throw new Error('webp: bad copy')
      for (const stop = at + len; at < stop; at++) out[at] = out[at - dist]!
      x += len
      while (x >= width) { x -= width; y++ }
      br.check()
      if (blocks && at < total) g = 5 * blocks[(y >> blockBits) * blockW + (x >> blockBits)]!
    } else {
      if (!cache) throw new Error('webp: bad code')
      updateCache()
      out[at++] = cache[s - 280]!
      if (++x === width) { x = 0; y++; br.check() }
    }
  }
  br.check()
  return out
}

// ── Transforms ──────────────────────────────────────────────────────────────

/** Per-byte sum of two pixels. */
const add = (a: number, b: number) =>
  (((a & 0xff00ff00) + (b & 0xff00ff00)) & 0xff00ff00) | (((a & 0x00ff00ff) + (b & 0x00ff00ff)) & 0x00ff00ff)
/** Per-byte average of two pixels, rounded down. */
const avg = (a: number, b: number) => (((a ^ b) & 0xfefefefe) >>> 1) + (a & b)
const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v)

/** The one of left / top nearer to left + top - topLeft. */
function select(l: number, t: number, tl: number): number {
  let d = 0
  for (let s = 0; s < 32; s += 8) {
    const c = (tl >>> s) & 255
    d += Math.abs(((t >>> s) & 255) - c) - Math.abs(((l >>> s) & 255) - c)
  }
  return d < 0 ? l : t
}
function addSubFull(l: number, t: number, tl: number): number {
  let v = 0
  for (let s = 0; s < 32; s += 8) v |= clamp(((l >>> s) & 255) + ((t >>> s) & 255) - ((tl >>> s) & 255)) << s
  return v
}
function addSubHalf(a: number, b: number): number {
  let v = 0
  for (let s = 0; s < 32; s += 8) {
    const p = (a >>> s) & 255
    v |= clamp(p + (((p - ((b >>> s) & 255)) / 2) | 0)) << s
  }
  return v
}

function predict(mode: number, l: number, t: number, tr: number, tl: number): number {
  switch (mode) {
    case 1: return l
    case 2: return t
    case 3: return tr
    case 4: return tl
    case 5: return avg(avg(l, tr), t)
    case 6: return avg(l, tl)
    case 7: return avg(l, t)
    case 8: return avg(tl, t)
    case 9: return avg(t, tr)
    case 10: return avg(avg(l, tl), avg(t, tr))
    case 11: return select(l, t, tl)
    case 12: return addSubFull(l, t, tl)
    case 13: return addSubHalf(avg(l, t), tl)
    default: return 0xff000000 | 0
  }
}

type Transform = (px: Int32Array) => Int32Array

function predictor(w: number, h: number, bits: number, modes: Int32Array): Transform {
  const mw = subSize(w, bits)
  return (px) => {
    px[0] = add(px[0]!, 0xff000000)
    for (let x = 1; x < w; x++) px[x] = add(px[x]!, px[x - 1]!)
    for (let y = 1; y < h; y++) {
      let i = y * w
      px[i] = add(px[i]!, px[i - w]!)
      for (let x = 1; x < w; x++) {
        i++
        const mode = (modes[(y >> bits) * mw + (x >> bits)]! >> 8) & 15
        // The pixel top right of the last column is the first of this row: the next one in memory.
        px[i] = add(px[i]!, predict(mode, px[i - 1]!, px[i - w]!, px[i - w + 1]!, px[i - w - 1]!))
      }
    }
    return px
  }
}

const s8 = (v: number) => (v << 24) >> 24

function crossColour(w: number, h: number, bits: number, data: Int32Array): Transform {
  const mw = subSize(w, bits)
  return (px) => {
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        const m = data[(y >> bits) * mw + (x >> bits)]!, p = px[i]!
        const green = s8(p >> 8)
        const red = ((p >> 16) + ((s8(m) * green) >> 5)) & 255
        const blue = ((p & 255) + ((s8(m >> 8) * green) >> 5) + ((s8(m >> 16) * s8(red)) >> 5)) & 255
        px[i] = (p & 0xff00ff00) | (red << 16) | blue
      }
    }
    return px
  }
}

const addGreen: Transform = (px) => {
  for (let i = 0; i < px.length; i++) {
    const g = (px[i]! >> 8) & 255
    px[i] = add(px[i]!, (g << 16) | g)
  }
  return px
}

function palette(w: number, h: number, bits: number, table: Int32Array): Transform {
  for (let i = 1; i < table.length; i++) table[i] = add(table[i]!, table[i - 1]!)
  const packedW = subSize(w, bits), per = 8 >> bits, mask = (1 << per) - 1, inByte = (1 << bits) - 1
  return (px) => {
    const out = new Int32Array(w * h)
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        const packed = (px[y * packedW + (x >> bits)]! >> 8) & 255
        out[i] = table[(packed >> ((x & inByte) * per)) & mask] ?? 0
      }
    }
    return out
  }
}

// ── File ────────────────────────────────────────────────────────────────────

const tag = (b: Uint8Array, o: number) => String.fromCharCode(b[o]!, b[o + 1]!, b[o + 2]!, b[o + 3]!)

export function isWebp(b: Uint8Array): boolean {
  return b.length >= 20 && tag(b, 0) === 'RIFF' && tag(b, 8) === 'WEBP'
}

/** Decode a lossless WebP file, or null (not lossless WebP, damaged, or larger than `maxSize` on a side). */
export function decodeWebpLossless(bytes: Uint8Array, maxSize = 1024): WebpImage | null {
  if (!isWebp(bytes)) return null
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let pos = 12; pos + 8 <= bytes.length;) {
    const size = dv.getUint32(pos + 4, true)
    if (tag(bytes, pos) !== 'VP8L') { pos += 8 + size + (size & 1); continue }
    try {
      return decodeStream(bytes, pos + 8, Math.min(bytes.length, pos + 8 + size), maxSize)
    } catch {
      return null
    }
  }
  return null
}

function decodeStream(bytes: Uint8Array, start: number, end: number, maxSize: number): WebpImage | null {
  const br = new BitReader(bytes, start, end)
  if (br.read(8) !== 0x2f) return null
  const width = br.read(14) + 1, height = br.read(14) + 1
  br.read(1) // alpha hint
  if (br.read(3) !== 0 || width > maxSize || height > maxSize) return null

  const undo: Transform[] = []
  let w = width, seen = 0
  while (br.read(1)) {
    const type = br.read(2)
    if (seen & (1 << type)) throw new Error('webp: transform twice')
    seen |= 1 << type
    if (type === 2) { undo.push(addGreen); continue }
    if (type === 3) {
      const n = br.read(8) + 1
      const bits = n <= 2 ? 3 : n <= 4 ? 2 : n <= 16 ? 1 : 0
      undo.push(palette(w, height, bits, readImage(br, n, 1, false)))
      w = subSize(w, bits)
      continue
    }
    const bits = br.read(3) + 2
    const data = readImage(br, subSize(w, bits), subSize(height, bits), false)
    undo.push(type === 0 ? predictor(w, height, bits, data) : crossColour(w, height, bits, data))
  }
  let argb = readImage(br, w, height, true)
  for (let i = undo.length - 1; i >= 0; i--) argb = undo[i]!(argb)
  return { width, height, argb }
}
