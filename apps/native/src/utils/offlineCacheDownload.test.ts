/**
 * offlineCache downloads against an in-memory file system (no device): what a finished download records about the
 * version it stored. The native modules are mocked.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const disk = new Map<string, Uint8Array>()
/** Runs while a download is in flight (between the request and the file landing on disk). */
let duringDownload: () => void = () => {}
let downloadBody = new Uint8Array(0)

vi.mock('expo-file-system', () => {
  const join = (...p: Array<string | { uri: string }>) => { const [head, ...rest] = p.map(x => (typeof x === 'string' ? x : x.uri)); return [head.replace(/\/+$/, ''), ...rest.map(r => r.replace(/^\/+|\/+$/g, ''))].join('/') }
  class Directory {
    uri: string
    constructor(...p: Array<string | { uri: string }>) { this.uri = join(...p) }
    get exists() { return disk.has(this.uri + '/.dir') }
    create() { disk.set(this.uri + '/.dir', new Uint8Array(0)) }
    list() {
      const names = new Set<string>()
      for (const k of disk.keys()) if (k.startsWith(this.uri + '/') && !k.endsWith('/.dir')) names.add(k.slice(this.uri.length + 1).split('/')[0])
      return [...names].map(n => new File(this, n))
    }
  }
  class File {
    uri: string
    name: string
    constructor(...p: Array<string | { uri: string }>) { this.uri = join(...p); this.name = this.uri.split('/').pop()! }
    get exists() { return disk.has(this.uri) }
    get size() { return disk.get(this.uri)?.byteLength ?? 0 }
    delete() { disk.delete(this.uri) }
    writeSync(t: string) { disk.set(this.uri, new TextEncoder().encode(t)) }
    textSync() { return new TextDecoder().decode(disk.get(this.uri)) }
    moveSync(to: File) { disk.set(to.uri, disk.get(this.uri)!); disk.delete(this.uri) }
    static createDownloadTask(_url: string, dest: File, opts?: { onProgress?: (p: { bytesWritten: number; totalBytes: number }) => void }) {
      return {
        response: { status: 200 },
        async downloadAsync() {
          duringDownload()
          opts?.onProgress?.({ bytesWritten: downloadBody.byteLength, totalBytes: downloadBody.byteLength })
          disk.set(dest.uri, downloadBody)
          return dest
        },
      }
    }
  }
  return { File, Directory, Paths: { document: { uri: 'file:///doc' }, cache: { uri: 'file:///cache' } }, FileMode: { ReadWrite: 'rw' } }
})

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  Platform: { OS: 'android' },
}))

vi.mock('../config', () => ({
  homeCountry: () => 'se',
  tileFileUrl: (n: string) => `https://tiles.example/${n}`,
  tileFileUrlReady: async (n: string) => `https://tiles.example/${n}`,
}))

type Manifest = { files: Record<string, { sha256: string; bytes: number }>; countries?: Record<string, Record<string, { airac_cycle?: string }>> }
let manifest: Manifest | null = null
vi.mock('@open-vfr/shared/tileManifest', async (orig) => ({
  ...(await orig<typeof import('@open-vfr/shared/tileManifest')>()),
  getCachedTileManifest: () => manifest,
}))

const FILE = 'se-airspace.geojson'
const V1 = new TextEncoder().encode('{"type":"FeatureCollection","features":[]}')

beforeEach(() => {
  disk.clear()
  vi.resetModules()
  duringDownload = () => {}
  downloadBody = V1
  manifest = { files: { [FILE]: { sha256: 'hash-v1', bytes: V1.byteLength } }, countries: { se: { airspace: { airac_cycle: '2601' } } } }
})

describe('downloadAssets records the version it downloaded', () => {
  it('a finished download is current', async () => {
    const m = await import('./offlineCache')
    const airspace = m.assetsFor('se').find(a => a.key === 'airspace')!
    await m.downloadAssets([airspace])
    expect(m.isStale(airspace)).toBe(false)
    expect(m.currentLocalUri(FILE)).not.toBeNull()
  })

  it('a newer version published while the file was downloading leaves the stored copy outdated, not "current"', async () => {
    const m = await import('./offlineCache')
    const airspace = m.assetsFor('se').find(a => a.key === 'airspace')!
    // The manifest is refreshed mid-transfer: the bytes on the way are still version 1.
    duringDownload = () => { manifest = { files: { [FILE]: { sha256: 'hash-v2', bytes: 999 } }, countries: { se: { airspace: { airac_cycle: '2602' } } } } }
    await m.downloadAssets([airspace])
    expect(m.isCached(airspace)).toBe(true)
    expect(m.isStale(airspace)).toBe(true)
    // not handed out as the current version (the network copy is asked for, the stored one is the fallback)
    expect(m.currentLocalUri(FILE)).toBeNull()
    // the AIRAC cycle recorded is the one of the bytes stored
    expect(m.deviceAviation().find(d => d.country === 'se')?.cycle).toBe('2601')
  })
})

/** What a device looks like that stored a file under a former name: the file and all bookkeeping about it. */
function storedAs(from: string, to: string): void {
  for (const [k, v] of [...disk]) {
    const text = new TextDecoder().decode(v)
    const key = k.replace(from, to)
    disk.delete(k)
    disk.set(key, k.endsWith('.json') ? new TextEncoder().encode(text.replaceAll(from, to)) : v)
  }
}

describe('an archive the tile host renamed (next-se-basemap -> se-basemap)', () => {
  const NEXT = 'next-se-basemap.pmtiles', PLAIN = 'se-basemap.pmtiles'
  const lists = (name: string, sha256: string): void => { manifest = { files: { [name]: { sha256, bytes: V1.byteLength } } } }

  it('the stored copy is current while its content is the published one, outdated after that', async () => {
    lists(PLAIN, 'map-v1')
    await (await import('./offlineCache')).downloadAssets((await import('./offlineCache')).assetsFor('se').filter(a => a.key === 'basemap'))
    storedAs(PLAIN, NEXT)
    vi.resetModules()
    const m = await import('./offlineCache')
    const basemap = m.assetsFor('se').find(a => a.key === 'basemap')!
    expect([...disk.keys()].filter(k => k.endsWith('.pmtiles'))).toEqual([`file:///doc/ovfr-offline/${NEXT}`])
    expect(basemap.fileName).toBe(PLAIN)
    expect(m.isCached(basemap)).toBe(true)
    expect(m.isStale(basemap)).toBe(false)
    lists(PLAIN, 'map-v2')
    expect(m.isStale(basemap)).toBe(true)
    await m.downloadAssets([basemap])
    expect(m.isStale(basemap)).toBe(false)
    expect([...disk.keys()].filter(k => k.endsWith('.pmtiles'))).toEqual([`file:///doc/ovfr-offline/${PLAIN}`])
  })
})

describe('the terrain archive replaces the older hillshade one', () => {
  it('the stored hillshade file is used until terrain is downloaded, then it is gone', async () => {
    const lists = (...names: string[]): void => { manifest = { files: Object.fromEntries(names.map(n => [n, { sha256: `sha-${n}`, bytes: V1.byteLength }])) } }
    lists('se-hillshade.pmtiles')
    await (await import('./offlineCache')).downloadAssets((await import('./offlineCache')).assetsFor('se').filter(a => a.key === 'hillshade'))
    storedAs('se-hillshade.pmtiles', 'next-se-hillshade.pmtiles')
    vi.resetModules()
    const m = await import('./offlineCache')
    const relief = m.assetsFor('se').find(a => a.key === 'hillshade')!
    lists('se-hillshade.pmtiles', 'se-terrain.pmtiles')
    expect(relief.fileName).toBe('se-terrain.pmtiles')
    expect(m.isCached(relief)).toBe(true)
    expect(m.isStale(relief)).toBe(true)
    expect(m.countryOnDevice('se').terrain).toBe(true)
    expect(m.cachedCountryFiles('terrain')).toEqual(['file:///doc/ovfr-offline/next-se-hillshade.pmtiles'])
    await m.downloadAssets([relief])
    expect(m.isStale(relief)).toBe(false)
    expect(m.cachedCountryFiles('terrain')).toEqual(['file:///doc/ovfr-offline/se-terrain.pmtiles'])
    expect([...disk.keys()].filter(k => k.includes('hillshade'))).toEqual([])
  })
})
