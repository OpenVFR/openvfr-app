import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { zlibSync } from 'fflate'
import { PmtilesDem, CompositeDem, demCountryOf, demRealAbroad, decodeTerrariumPng, latLngToTilePixel, type RangeSource } from './terrainDem'

// ── Synthetic PNG helpers ─────────────────────────────────────────────────
function crc32(buf: Uint8Array): number {
  let c = ~0
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)) }
  return ~c >>> 0
}
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, data.length)
  out.set([...type].map(ch => ch.charCodeAt(0)), 4)
  out.set(data, 8)
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}
/** 256x256 RGB Terrarium PNG where every pixel encodes `elevM(x,y)`; filter type per row. */
function terrariumPng(elevM: (x: number, y: number) => number, filter = 0, channels = 3): Uint8Array {
  const w = 256, h = 256, stride = w * channels
  const raw = new Uint8Array((stride + 1) * h)
  let prev = new Uint8Array(stride)
  for (let y = 0; y < h; y++) {
    const cur = new Uint8Array(stride)
    for (let x = 0; x < w; x++) {
      const v = elevM(x, y) + 32768
      cur[x * channels] = Math.floor(v / 256); cur[x * channels + 1] = Math.floor(v) % 256; cur[x * channels + 2] = Math.round((v % 1) * 256) % 256
      if (channels === 4) cur[x * channels + 3] = 255
    }
    raw[y * (stride + 1)] = filter
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? cur[x - channels] : 0, b = prev[x], c = x >= channels ? prev[x - channels] : 0
      let f: number
      if (filter === 0) f = cur[x]
      else if (filter === 1) f = cur[x] - a
      else if (filter === 2) f = cur[x] - b
      else if (filter === 3) f = cur[x] - ((a + b) >> 1)
      else { const p = a + b - c; const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); f = cur[x] - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c) }
      raw[y * (stride + 1) + 1 + x] = f & 0xff
    }
    prev = cur
  }
  const ihdr = new Uint8Array(13); const dv = new DataView(ihdr.buffer)
  dv.setUint32(0, w); dv.setUint32(4, h); ihdr[8] = 8; ihdr[9] = channels === 3 ? 2 : 6
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const parts = [sig, chunk('IHDR', ihdr), chunk('IDAT', zlibSync(raw)), chunk('IEND', new Uint8Array())]
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}

describe('decodeTerrariumPng', () => {
  it.each([0, 1, 2, 3, 4])('round-trips with filter %i', (filter) => {
    const dem = decodeTerrariumPng(terrariumPng((x, y) => x * 4 + y - 100, filter))!
    expect(dem).not.toBeNull()
    expect(dem[0]).toBe(-100)
    expect(dem[10 * 256 + 20]).toBe(20 * 4 + 10 - 100)
    expect(dem[255 * 256 + 255]).toBe(255 * 4 + 255 - 100)
  })
  it('RGBA', () => expect(decodeTerrariumPng(terrariumPng(() => 1234, 0, 4))![5]).toBe(1234))
  it('rejects non-PNG and wrong geometry', () => {
    expect(decodeTerrariumPng(new Uint8Array(40))).toBeNull()
    const png = terrariumPng(() => 1); png[25] = 3 // palette
    expect(decodeTerrariumPng(png)).toBeNull()
  })
})

describe('latLngToTilePixel', () => {
  it('Stockholm z10', () => {
    const t = latLngToTilePixel(59.33, 18.07, 10)
    expect(t.x).toBe(563); expect(t.y).toBe(301)
    expect(t.px).toBeGreaterThanOrEqual(0); expect(t.px).toBeLessThan(256)
  })
})

// ── Real archive, when present (web public tiles are gitignored data) ─────
const archive = path.resolve(__dirname, '../../../apps/web/public/tiles/se-hillshade.pmtiles')
const haveArchive = fs.existsSync(archive)

describe.skipIf(!haveArchive)('PmtilesDem against se-hillshade.pmtiles', () => {
  let maxRead = 0
  // describe bodies run even when skipped: don't open a missing file (CI)
  const fd = haveArchive ? fs.openSync(archive, 'r') : -1
  const source: RangeSource = {
    getKey: () => archive,
    async getBytes(offset, length) {
      maxRead = Math.max(maxRead, length)
      const b = Buffer.alloc(length)
      fs.readSync(fd, b, 0, length, offset)
      return { data: b.buffer.slice(b.byteOffset, b.byteOffset + length) }
    },
  }
  const dem = new PmtilesDem(source)

  it('Kebnekaise summit area is high', async () => {
    const ft = await dem.elevationFt(67.90, 18.52)
    expect(ft).not.toBeNull(); expect(ft!).toBeGreaterThan(4000)
  })
  it('Stockholm archipelago is near sea level', async () => {
    const ft = await dem.elevationFt(59.33, 18.07)
    expect(ft).not.toBeNull(); expect(ft!).toBeLessThan(300); expect(ft!).toBeGreaterThan(-50)
  })
  it('outside coverage → null', async () => {
    expect(await dem.elevationFt(48.0, 2.0)).toBeNull()
  })
  it('never reads more than one tile at a time', () => {
    expect(maxRead).toBeLessThan(512 * 1024)
  })
})

describe('PmtilesDem header errors', () => {
  it('a failed header read is retried on the next lookup', async () => {
    let calls = 0
    const source: RangeSource = {
      getKey: () => 'flaky',
      async getBytes() { calls++; throw new Error('network down') },
    }
    const dem = new PmtilesDem(source)
    await expect(dem.ready()).rejects.toThrow('network down')
    await new Promise((r) => setTimeout(r, 0))
    await expect(dem.elevationFt(60, 15)).rejects.toThrow('network down')
    expect(calls).toBe(2)
  })
})

describe('CompositeDem', () => {
  const box = (w: number, s: number, e: number, n: number, ft: number | null) => ({
    covers: async (lat: number, lng: number) => lng >= w && lng <= e && lat >= s && lat <= n,
    elevationFt: async () => ft,
  })
  it('answers from the archive covering the point', async () => {
    const dem = new CompositeDem([box(10, 55, 25, 70, 300), box(8, 54, 15, 58, 50)])
    expect(await dem.elevationFt(60, 15)).toBe(300)
    expect(await dem.elevationFt(54.5, 9)).toBe(50)
    expect(await dem.elevationFt(40, 0)).toBeNull()
  })
  it('falls through a covering archive without a value, and one that fails', async () => {
    const failing = { covers: async () => { throw new Error('header') }, elevationFt: async () => 1 }
    const dem = new CompositeDem([failing, box(10, 55, 25, 70, null), box(8, 54, 15, 58, 50)])
    expect(await dem.elevationFt(56, 12)).toBe(50)
  })

  // Real bounds: both archives' rectangles cover both sides of the Alps' border.
  const de = { ...box(5, 47, 16, 56, 5187), country: 'de' }, at = { ...box(9, 46, 18, 50, 1900), country: 'at' }
  it('asks the archive of the country the point lies in, whatever the order', async () => {
    for (const dems of [[de, at], [at, de]]) {
      const dem = new CompositeDem(dems)
      expect(await dem.elevationFt(47.2602, 11.3439)).toBe(1900) // Innsbruck
      expect(await dem.elevationFt(47.856, 12.128)).toBe(5187) // Rosenheim
    }
  })
  it('is unknown on the land of a country whose archive is not there (a neighbour only has made-up heights)', async () => {
    expect(await new CompositeDem([de]).elevationFt(47.2602, 11.3439)).toBeNull()
  })
  it('uses a terrain archive past its border, after the archive of the country there', async () => {
    const atTerrain = { ...at, realAbroad: true }
    expect(await new CompositeDem([atTerrain]).elevationFt(47.856, 12.128)).toBe(1900) // Rosenheim, only Austria stored
    expect(await new CompositeDem([atTerrain, de]).elevationFt(47.856, 12.128)).toBe(5187)
  })
  it('still answers next to the border (coarse outlines) and over the sea', async () => {
    expect(await new CompositeDem([de]).elevationFt(47.58, 12.17)).toBe(5187) // Kufstein, ~2 km inside Austria
    expect(await new CompositeDem([de]).elevationFt(54.6, 13.0)).toBe(5187) // Baltic
  })
  it('reads the country from the archive name', () => {
    expect(demCountryOf('https://t/se-hillshade.pmtiles?v=1')).toBe('se')
    expect(demCountryOf('file:///data/next-at-hillshade.pmtiles')).toBe('at')
    expect(demCountryOf('https://t/dk-terrain.pmtiles?v=1')).toBe('dk')
    expect(demCountryOf('/srv/my-dem.pmtiles')).toBeUndefined()
    expect(['https://t/at-terrain.pmtiles?v=1', 'next-at-hillshade.pmtiles'].map(demRealAbroad)).toEqual([true, false])
  })
})

describe('PmtilesDem after a failed read', () => {
  /** A one-tile archive (z0) whose root directory points to a leaf directory. */
  function archive(tile: Uint8Array): { file: Uint8Array; leafAt: number } {
    const varint = (v: number) => { const o: number[] = []; for (; v > 127; v >>>= 7) o.push((v & 127) | 128); o.push(v); return o }
    const dir = (run: number, len: number) => new Uint8Array([1, 0, run, ...varint(len), 1]) // one entry: id 0, offset 0
    const leaf = dir(1, tile.length), root = dir(0, leaf.length)
    const leafAt = 127 + root.length, dataAt = leafAt + leaf.length
    const file = new Uint8Array(Math.max(20_000, dataAt + tile.length)) // longer than the header read, so the leaf is its own
    const dv = new DataView(file.buffer)
    file.set([...'PMTiles'].map((c) => c.charCodeAt(0))); file[7] = 3
    const u64 = (o: number, v: number) => dv.setBigUint64(o, BigInt(v), true)
    u64(8, 127); u64(16, root.length); u64(40, leafAt); u64(48, leaf.length); u64(56, dataAt); u64(64, tile.length)
    file[96] = 1; file[97] = 1; file[98] = 1; file[99] = 2; file[100] = 0; file[101] = 0
    for (const [o, v] of [[102, -180], [106, -85], [110, 180], [114, 85]] as const) dv.setInt32(o, v * 1e7, true)
    file.set(root, 127); file.set(leaf, leafAt); file.set(tile, dataAt)
    return { file, leafAt }
  }
  it('reads the directory again instead of keeping the failure', async () => {
    const { file, leafAt } = archive(terrariumPng(() => 1234))
    let fail = true
    const dem = new PmtilesDem({
      getKey: () => 'a',
      getBytes: async (offset, length) => {
        if (offset === leafAt && fail) throw new Error('network')
        return { data: file.slice(offset, offset + length).buffer }
      },
    })
    await expect(dem.elevationM(47, 11)).rejects.toThrow('network')
    fail = false
    expect(await dem.elevationM(47, 11)).toBe(1234)
    expect(new Uint8Array((await dem.rawTile(0, 0, 0))!)).toEqual(terrariumPng(() => 1234))
  })
})
