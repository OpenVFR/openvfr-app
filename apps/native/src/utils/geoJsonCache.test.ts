import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The device: an older copy of se-obstacles, a server with a newer one that may not answer.
const dev = vi.hoisted(() => ({ online: false, version: 0, current: new Set<string>(), stored: {} as Record<string, unknown>, parsed: 0, change: [] as (() => void)[] }))
const file = (name: string) => ({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [18, 59] }, properties: { kind: 'mast', name } }] })

vi.mock('expo-file-system', () => ({ File: class {}, Directory: class {}, Paths: {} }))
vi.mock('../config', () => ({ TILE_BASE: 'https://t', onTileDataChange: () => () => {}, tileFileUrl: (f: string) => `https://t/${f}?v=${dev.version}`, tileFileUrlReady: async (f: string) => `https://t/${f}` }))
vi.mock('@open-vfr/shared/tileManifest', async (orig) => ({ ...(await orig<object>()), waitForTileManifest: async () => {}, onTileManifestChanged: () => () => {}, getCachedTileManifest: () => null }))
vi.mock('./offlineCache', () => ({
  currentLocalUri: (f: string) => (dev.current.has(f) ? `file:///d/${f}` : null),
  localUriIfCached: (f: string) => (dev.stored[f] ? `file:///d/${f}` : null),
  readLocalJson: async (f: string) => { dev.parsed++; return dev.stored[f] ?? null },
  onDeviceDataChange: (l: () => void) => { dev.change.push(l) }, discardStored: () => {}, downloadWithStallGuard: async () => {},
}))
const fetched = vi.fn(async (url: string) => {
  if (!dev.online && !url.includes('/dk-')) throw new Error('no network')
  return { ok: true, json: async () => file(url.includes('/dk-') ? 'dk' : 'new') }
})
vi.stubGlobal('fetch', fetched)

const { setActiveCountries } = await import('@open-vfr/shared/countryData')
const { loadSafetyPoints, loadTileGeoJson, tileDataKey, missingCountriesOf, onPartialDataRetry } = await import('./geoJsonCache')

const settled = async <T>(p: Promise<T>): Promise<T> => { await vi.advanceTimersByTimeAsync(1000); return p }
const readers = {
  obstacles: async () => (await settled(loadSafetyPoints('obstacles'))),
  airspace: async () => (await settled(loadTileGeoJson('airspace'))),
}
const names = (d: object): string[] => ('names' in d ? [...(d as { names: string[] }).names] : (d as GeoJSON.FeatureCollection).features.map(f => String(f.properties!['name'])))

describe.each(['obstacles', 'airspace'] as const)('%s when a download fails', (key) => {
  const load = readers[key], stored = `se-${key}.geojson`
  const told = vi.fn()
  onPartialDataRetry(told)
  beforeEach(() => {
    vi.useFakeTimers(); vi.spyOn(console, 'warn').mockImplementation(() => {})
    dev.version++   // nothing downloaded earlier is current
    dev.online = false; dev.current.clear(); dev.stored = {}; dev.parsed = 0
    dev.change.forEach(l => l())
    setActiveCountries(['dk', 'se'])
    told.mockClear(); fetched.mockClear()
  })
  afterEach(() => { setActiveCountries(['no']); vi.advanceTimersByTime(60_000); vi.useRealTimers() })

  it('an older copy is used and kept while the download fails, then the new file replaces it', async () => {
    dev.stored[stored] = file('old')
    const first = await load(), key1 = tileDataKey(key)
    expect(names(first)).toEqual(['dk', 'old'])
    expect(missingCountriesOf(first)).toEqual([])
    const asked = fetched.mock.calls.length
    await vi.advanceTimersByTimeAsync(65_000)
    expect(fetched.mock.calls.length).toBeGreaterThan(asked + 2)             // tried again ...
    expect([dev.parsed, told.mock.calls.length, tileDataKey(key)]).toEqual([1, 0, key1])   // ... without work for anyone
    expect(await load()).toBe(first)
    dev.online = true
    await vi.advanceTimersByTimeAsync(25_000)
    expect(told).toHaveBeenCalledTimes(1)
    expect(tileDataKey(key)).not.toBe(key1)                                  // what others derived from the old copy is made again
    expect(names(await load())).toEqual(['dk', 'new'])
    const done = fetched.mock.calls.length
    await vi.advanceTimersByTimeAsync(65_000)
    expect(fetched.mock.calls.length).toBe(done)
  })
  it('a country without any copy is named as missing until its file arrives', async () => {
    const first = await load(), key1 = tileDataKey(key)
    expect([names(first), missingCountriesOf(first)]).toEqual([['dk'], ['se']])
    dev.online = true
    await vi.advanceTimersByTimeAsync(25_000)
    const then = await load()
    expect([names(then), missingCountriesOf(then)]).toEqual([['dk', 'new'], []])
    expect(tileDataKey(key)).not.toBe(key1)
  })
  it('an unrelated change on the device does not leave an incomplete result under the same key', async () => {
    await load()
    const key1 = tileDataKey(key)
    dev.change.forEach(l => l())
    expect(tileDataKey(key)).not.toBe(key1)
  })
  it('nor does one that was still loading then', async () => {
    const key1 = tileDataKey(key)
    const p: Promise<object> = key === 'obstacles' ? loadSafetyPoints(key) : loadTileGeoJson(key)
    await vi.advanceTimersByTimeAsync(100)   // between the two download attempts
    dev.change.forEach(l => l())
    expect(missingCountriesOf(await settled(p))).toEqual(['se'])
    expect(tileDataKey(key)).not.toBe(key1)
    await vi.advanceTimersByTimeAsync(25_000)
    expect(told).toHaveBeenCalled()
  })
  it('a file saved to the device is read from there', async () => {
    dev.online = true
    await load()
    dev.stored[stored] = file('saved'); dev.current.add(stored)
    dev.change.forEach(l => l())
    expect(names(await load())).toEqual(['dk', 'saved'])
  })
})
