import { afterEach, describe, expect, it, vi } from 'vitest'
import { EtagMismatch } from 'pmtiles'
import { RangeSource } from './rangeSource'

const file = new Uint8Array(5000).map((_, i) => i % 251)
/** `cached`: how many bytes the browser's cache hands out (null: all). */
function serve(cached: number | null, host = (a: number, z: number) => file.slice(a, z + 1)) {
  const calls: (string | undefined)[] = []
  vi.stubGlobal('fetch', async (_: string, o: RequestInit) => {
    const [, a, z] = /bytes=(\d+)-(\d+)/.exec(new Headers(o.headers).get('range')!)!.map(Number)
    calls.push(o.cache)
    const body = host(a!, z!)
    return new Response(o.cache === 'reload' || cached == null ? body : body.slice(0, cached), { status: 206, headers: { 'content-length': String(z! - a! + 1) } })
  })
  return calls
}
afterEach(() => vi.unstubAllGlobals())

describe('RangeSource', () => {
  it('a whole answer is asked for once', async () => {
    const calls = serve(null)
    expect(new Uint8Array((await new RangeSource('https://t/x').getBytes(100, 200)).data)).toEqual(file.slice(100, 300))
    expect(calls).toHaveLength(1)
  })
  it('a short answer is asked for again past the cache', async () => {
    const calls = serve(19)
    expect(new Uint8Array((await new RangeSource('https://t/x').getBytes(100, 200)).data)).toEqual(file.slice(100, 300))
    expect(calls).toEqual([undefined, 'reload'])
  })
  it('still short: an error, never half a tile', async () => {
    serve(null, (a) => file.slice(a, a + 50))
    await expect(new RangeSource('https://t/x').getBytes(100, 200)).rejects.toThrow('50 of 200 bytes')
  })
  it('the first read may reach past the end of a small archive', async () => {
    serve(null)
    expect((await new RangeSource('https://t/x').getBytes(0, 16384)).data.byteLength).toBe(5000)
  })
  it('a small archive read to its end is not asked for twice', async () => {
    const small = file.slice()
    small.set([0x50, 0x4d]) // "PM"; then the four sections, the last one up to the end of the file
    const v = new DataView(small.buffer)
    ;[[127, 100], [227, 100], [0, 0], [327, 5000 - 327]].forEach(([at, n], i) => { v.setBigUint64(8 + 16 * i, BigInt(at!), true); v.setBigUint64(16 + 16 * i, BigInt(n!), true) })
    const whole = serve(null, (a, z) => small.slice(a, z + 1))
    expect((await new RangeSource('https://t/x').getBytes(0, 16384)).data.byteLength).toBe(5000)
    expect(whole).toHaveLength(1)
    const cut = serve(319, (a, z) => small.slice(a, z + 1))
    expect((await new RangeSource('https://t/x').getBytes(0, 16384)).data.byteLength).toBe(5000)
    expect(cut).toEqual([undefined, 'reload'])
  })
  it('an archive replaced between the two reads is a mismatch, not the bytes of another file', async () => {
    let n = 0
    vi.stubGlobal('fetch', async () => new Response(file.slice(0, n++ ? 200 : 19), { status: 206, headers: { 'content-length': '200', etag: `"v${n}"` } }))
    await expect(new RangeSource('https://t/x').getBytes(100, 200)).rejects.toBeInstanceOf(EtagMismatch)
  })
})
