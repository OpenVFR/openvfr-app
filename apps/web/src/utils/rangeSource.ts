import { EtagMismatch, FetchSource, type RangeResponse, type Source } from 'pmtiles'

/** Length of the archive by its own header (PMTiles v3: offset and length of its four sections), Infinity when `b` is none. */
function archiveBytes(b: ArrayBuffer): number {
  if (b.byteLength < 127) return Infinity
  const v = new DataView(b), u64 = (at: number) => Number(v.getBigUint64(at, true))
  if (v.getUint16(0, true) !== 0x4d50) return Infinity // 'PM'
  return Math.max(...[8, 24, 40, 56].map((at) => u64(at) + u64(at + 8)))
}

/**
 * An archive read with HTTP Range requests, every answer checked for its length. Chrome sometimes hands out a cached part of
 * a range as if it were the whole (seen on Linux: 319 of 2081 bytes under a correct Content-Length, always the same tile
 * until a reload; pmtiles avoids the cache on Windows for such a fault). A tile cut short does not decode: a hole in the
 * map, or ground nobody knows. A short answer is asked for again past the browser's cache, which also mends the cache.
 */
export class RangeSource implements Source {
  private readonly inner: FetchSource
  constructor(private readonly url: string) { this.inner = new FetchSource(url) }
  getKey(): string { return this.url }

  async getBytes(offset: number, length: number, signal?: AbortSignal, etag?: string): Promise<RangeResponse> {
    const res = await this.inner.getBytes(offset, length, signal, etag)
    if (res.data.byteLength >= length) return res
    // The first read (header and root directory, a fixed 16 KB) may reach past the end of a small archive.
    if (offset === 0 && res.data.byteLength >= archiveBytes(res.data)) return res
    const again = await fetch(this.url, { signal, cache: 'reload', headers: { range: `bytes=${offset}-${offset + length - 1}` } })
    if (again.status === 206) {
      const data = await again.arrayBuffer()
      const tag = again.headers.get('etag'), now = tag && !tag.startsWith('W/') ? tag : undefined
      if (offset === 0) { if (data.byteLength >= res.data.byteLength) return { ...res, data, etag: now } }
      // Replaced since the first answer: its bytes do not belong to the directory they were looked up in.
      else if (now && res.etag && now !== res.etag) throw new EtagMismatch(`${this.url.split('?')[0]} has changed`)
      else if (data.byteLength === length) return { ...res, data }
    } else void again.body?.cancel()
    if (offset === 0) return res
    throw new Error(`${this.url.split('?')[0]}: ${res.data.byteLength} of ${length} bytes at ${offset}`)
  }
}
