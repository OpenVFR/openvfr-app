/** The terrain along a route, stored and read back without a device: in-memory files, a real (tiny) PMTiles archive as the server. */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { corridorTiles } from '@open-vfr/shared/corridorTerrain'

const disk = new Map<string, Uint8Array>()
let online = true
let requests = 0
let failAfter = Infinity
/** Bytes missing at the end of every tile answer. */
let cut = 0
/** Set: transfers hang until cancelled. */
let hang = false
let cancelled = 0
/** Set: files cannot be deleted. */
let stuck = false
/** The server's archive, answered by range. */
let archive = new Uint8Array(0)

vi.mock('expo-file-system', () => {
  const join = (...p: Array<string | { uri: string }>) => { const [head, ...rest] = p.map(x => (typeof x === 'string' ? x : x.uri)); return [head!.replace(/\/+$/, ''), ...rest].join('/') }
  class Directory {
    uri: string
    constructor(...p: Array<string | { uri: string }>) { this.uri = join(...p) }
    get exists() { return disk.has(this.uri + '/.dir') }
    create() { disk.set(this.uri + '/.dir', new Uint8Array(0)) }
    list() { const n = new Set<string>(); for (const k of disk.keys()) if (k.startsWith(this.uri + '/') && !k.endsWith('/.dir')) n.add(k.slice(this.uri.length + 1).split('/')[0]!); return [...n].map(x => new File(this, x)) }
  }
  class File {
    uri: string; name: string
    constructor(...p: Array<string | { uri: string }>) { this.uri = join(...p); this.name = this.uri.split('/').pop()! }
    get exists() { return disk.has(this.uri) }
    get size() { return disk.get(this.uri)?.byteLength ?? 0 }
    delete() { if (stuck && this.uri.endsWith('.tile')) throw new Error('busy'); disk.delete(this.uri) }
    writeSync(t: string | Uint8Array) { disk.set(this.uri, typeof t === 'string' ? new TextEncoder().encode(t) : t) }
    textSync() { return new TextDecoder().decode(disk.get(this.uri)) }
    open() { const uri = this.uri; return { offset: 0, async readBytes(n: number) { return disk.get(uri)!.slice(this.offset, this.offset + n) }, close() {} } }
    async bytes() { return disk.get(this.uri)! }
    moveSync(to: File) { disk.set(to.uri, disk.get(this.uri)!); disk.delete(this.uri) }
    static createDownloadTask(_url: string, dest: File, opts?: { headers?: Record<string, string> }) {
      const m = /bytes=(\d+)-(\d+)/.exec(opts?.headers?.Range ?? '')!
      const ok = online && ++requests <= failAfter
      let stop = () => {}
      return { response: { status: ok ? 206 : 404 }, cancel() { cancelled++; stop() }, async downloadAsync() { if (hang) await new Promise((_r, no) => { stop = () => no(new Error('cancelled')) }); if (ok) disk.set(dest.uri, archive.slice(+m[1]!, +m[2]! + 1 - (+m[1]! > 0 ? cut : 0))); return dest } }
    }
  }
  return { File, Directory, Paths: { document: { uri: 'file:///doc' }, cache: { uri: 'file:///cache' } }, FileMode: { ReadWrite: 'rw' } }
})
vi.mock('react-native', () => ({ AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }, Platform: { OS: 'android' } }))
vi.mock('../config', () => ({ homeCountry: () => 'se', tileFileUrl: (n: string) => `https://t/${n}`, tileFileUrlReady: async (n: string) => `https://t/${n}` }))
let manifest: { files: Record<string, { sha256: string; bytes: number }> } = { files: {} }
vi.mock('@open-vfr/shared/tileManifest', async (orig) => ({ ...(await orig<typeof import('@open-vfr/shared/tileManifest')>()), getCachedTileManifest: () => manifest }))

const tile = new Uint8Array(readFileSync(path.join(__dirname, '../../../../packages/shared/src/__fixtures__/terrain-tile.webp')))

/** PMTiles v3 with every z11 tile being the same WebP: one directory entry over the whole zoom. */
function pmtiles(): Uint8Array {
  const varint = (n: number): number[] => { const o: number[] = []; while (n > 127) { o.push((n % 128) | 128); n = Math.floor(n / 128) } o.push(n); return o }
  const z11 = (4 ** 11 - 1) / 3
  const dir = [...varint(1), ...varint(z11), ...varint(4 ** 11), ...varint(tile.length), ...varint(1)]
  const out = new Uint8Array(127 + dir.length + tile.length), v = new DataView(out.buffer)
  out.set(new TextEncoder().encode('PMTiles')); out[7] = 3
  const u64 = (o: number, n: number) => v.setBigUint64(o, BigInt(n), true)
  u64(8, 127); u64(16, dir.length); u64(56, 127 + dir.length); u64(64, tile.length)
  out[97] = 1; out[98] = 1; out[99] = 4; out[100] = 11; out[101] = 11
  v.setInt32(102, -180e7, true); v.setInt32(106, -85e7, true); v.setInt32(110, 180e7, true); v.setInt32(114, 85e7, true)
  out.set(dir, 127); out.set(tile, 127 + dir.length)
  return out
}

const ROUTE = [{ lat: 47.26, lng: 11.34 }, { lat: 47.45, lng: 12.36 }]
const stored = () => [...disk.keys()].filter(k => k.endsWith('.tile')).length
const load = async () => ({ store: await import('./routeTerrainStore'), dem: await import('./terrainDem') })

beforeEach(() => {
  disk.clear(); vi.resetModules()
  online = true; requests = 0; failAfter = Infinity; cut = 0; hang = false; cancelled = 0; stuck = false; archive = pmtiles()
  manifest = { files: { 'at-terrain.pmtiles': { sha256: 'v1', bytes: 1 } } }
})

describe('terrain along the route', () => {
  it('is stored online and answers offline near the route only, also after a restart', async () => {
    let m = await load()
    expect(m.dem.getOfflineDem()).toBeNull()
    await m.store.saveRouteTerrain(ROUTE, ['at', 'de'], false)
    expect(stored()).toBe(corridorTiles(ROUTE, 11).get('at')!.length)
    online = false; vi.resetModules(); m = await load()
    expect(await m.dem.getOfflineDem()!.elevationFt(47.3, 11.5)).toEqual(expect.any(Number))
    expect(await m.dem.getOfflineDem()!.elevationFt(48.2, 16.4)).toBeNull()
    expect([...disk.keys()].filter(k => k.includes('/cache/'))).toEqual([])
  })

  it('fetches nothing twice, and nothing for a country whose terrain is downloaded or not served', async () => {
    const { store } = await load()
    await store.saveRouteTerrain(ROUTE, ['de'], false)
    expect(requests).toBe(0)
    await store.saveRouteTerrain(ROUTE, ['at'], false)
    const n = requests
    await store.saveRouteTerrain(ROUTE, ['at'], false)
    expect(requests - n).toBeLessThanOrEqual(1) // the archive's header at most
    disk.set('file:///doc/ovfr-offline/at-terrain.pmtiles', archive)
    await store.saveRouteTerrain(ROUTE, ['at'], false)
    expect(stored()).toBe(0)
  })

  it('an interrupted save keeps what arrived and says so', async () => {
    const { store } = await load()
    failAfter = 10
    await expect(store.saveRouteTerrain(ROUTE, ['at'], false)).rejects.toThrow('not stored')
    const n = stored()
    expect(n).toBeGreaterThan(0)
    failAfter = Infinity
    await store.saveRouteTerrain(ROUTE, ['at'], false)
    expect(stored()).toBeGreaterThan(n)
  })

  it('a newer version is collected beside the stored one, goes on after a failure, and never starts in flight', async () => {
    const { store, dem } = await load()
    await store.saveRouteTerrain(ROUTE, ['at'], false)
    const n = stored()
    manifest = { files: { 'at-terrain.pmtiles': { sha256: 'v2-new', bytes: 1 } } }
    requests = 0
    await store.saveRouteTerrain(ROUTE, ['at'], true)
    expect(requests).toBe(0)
    failAfter = 8
    await expect(store.saveRouteTerrain(ROUTE, ['at'], false)).rejects.toThrow()
    const partly = stored() - n
    expect(partly).toBeGreaterThan(0)
    for (const p of ROUTE) expect(await dem.getOfflineDem()!.elevationFt(p.lat, p.lng)).toEqual(expect.any(Number))
    failAfter = Infinity; requests = 0
    await store.saveRouteTerrain(ROUTE, ['at'], false)
    expect(requests).toBeLessThanOrEqual(n - partly + 1)
    expect(stored()).toBe(n)
    requests = 0
    await store.saveRouteTerrain(ROUTE, ['at'], false)
    expect(requests).toBeLessThanOrEqual(1)
  })

  it('gives up after a few failures in a row instead of trying every tile', async () => {
    const { store } = await load()
    failAfter = 6; requests = 0
    await expect(store.saveRouteTerrain(ROUTE, ['at', 'de'], false)).rejects.toThrow('given up')
    expect(requests).toBeLessThan(6 + 12)
  })

  it('an aborted save ends at once, so that the next route does not wait behind it', async () => {
    const { store } = await load()
    hang = true
    const ac = new AbortController()
    const first = store.saveRouteTerrain(ROUTE, ['at'], false, ac.signal)
    await vi.waitFor(() => expect(requests).toBeGreaterThan(0))
    ac.abort()
    await first
    expect(cancelled).toBeGreaterThan(0)
    hang = false
    await store.saveRouteTerrain(ROUTE, ['at'], false)
    expect(stored()).toBe(corridorTiles(ROUTE, 11).get('at')!.length)
  })

  const INDEX = 'file:///doc/ovfr-offline/route-terrain/index.json'
  it('an app closed during a save keeps the tiles the index was written for', async () => {
    let { store } = await load()
    const all = corridorTiles(ROUTE, 11).get('at')!.length
    expect(all).toBeGreaterThan(20)
    // the state on disk right after the first intermediate index
    let snapshot: Map<string, Uint8Array> | null = null
    const set = disk.set.bind(disk)
    const spy = vi.spyOn(disk, 'set').mockImplementation((k, v) => { set(k, v); if (k === INDEX) snapshot ??= new Map(disk); return disk })
    await store.saveRouteTerrain(ROUTE, ['at'], false)
    spy.mockRestore()
    disk.clear(); for (const [k, v] of snapshot!) disk.set(k, v)
    vi.resetModules(); ({ store } = await load()); requests = 0
    await store.saveRouteTerrain(ROUTE, ['at'], false)
    expect(stored()).toBe(all)
    expect(requests).toBeLessThanOrEqual(all - 20 + 1)
  })
  it('an index caught between its two names is found', async () => {
    let { store, dem } = await load()
    await store.saveRouteTerrain(ROUTE, ['at'], false)
    disk.set(`${INDEX}.tmp`, disk.get(INDEX)!); disk.delete(INDEX)
    vi.resetModules(); ({ store, dem } = await load())
    expect(await dem.getOfflineDem()!.elevationFt(47.3, 11.5)).toEqual(expect.any(Number))
  })
  it.each(['null', '[]', '{"at-v1":null}', '{"at-v1":{"cc":"at"}}', '{'])('an index of the wrong shape counts as none: %s', async (text) => {
    disk.set('file:///doc/ovfr-offline/route-terrain/.dir', new Uint8Array(0))
    disk.set(INDEX, new TextEncoder().encode(text))
    disk.set('file:///doc/ovfr-offline/at-terrain.pmtiles', archive)
    const { dem } = await load()
    expect(await dem.getOfflineDem()!.elevationFt(47.3, 11.5)).toEqual(expect.any(Number))
  })
  it('a tile that cannot be deleted does not cost the save its index', async () => {
    const { store } = await load()
    await store.saveRouteTerrain(ROUTE, ['at'], false)
    const n = stored()
    manifest = { files: { 'at-terrain.pmtiles': { sha256: 'v2-new', bytes: 1 } } }
    stuck = true
    await store.saveRouteTerrain(ROUTE, ['at'], false)
    requests = 0
    await store.saveRouteTerrain(ROUTE, ['at'], false)
    expect(requests).toBeLessThanOrEqual(1)
    stuck = false
    await store.saveRouteTerrain(ROUTE, ['at'], false)
    expect(stored()).toBe(n)
  })

  it('a cut-off answer is not stored', async () => {
    const { store } = await load()
    cut = 10
    await expect(store.saveRouteTerrain(ROUTE, ['at'], false)).rejects.toThrow('not stored')
    expect(stored()).toBe(0)
    cut = 0
  })

  it('tells its own listeners only, and removes tiles no index knows at the next start', async () => {
    let m = await load()
    const cache = await import('./offlineCache')
    const own = vi.fn(), all = vi.fn()
    m.store.onRouteTerrainChange(own); cache.onDeviceDataChange(all)
    await m.store.saveRouteTerrain(ROUTE, ['at'], false)
    expect([own.mock.calls.length, all.mock.calls.length]).toEqual([1, 0])
    expect(m.dem.getDownloadedDem()).toBeNull()
    const n = stored()
    disk.set('file:///doc/ovfr-offline/route-terrain/at-v0-11-1-1.tile', tile)
    vi.resetModules(); m = await load()
    m.dem.getOfflineDem()
    expect(stored()).toBe(n)
  })
})
