import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The device: which stored copies there are (and are current), and a tile host that may not answer for Sweden.
const dev = vi.hoisted(() => ({
  online: false, version: 0, current: new Set<string>(), stored: {} as Record<string, unknown>, parsed: 0,
  deviceChanged: [] as (() => void)[], hostOnline: [] as (() => void)[],
}))
const file = (name: string) => ({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [18, 59] }, properties: { kind: 'mast', name } }] })

vi.mock('react-native', () => ({ AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) } }))
vi.mock('expo-file-system', () => ({ File: class {}, Directory: class {}, Paths: {} }))
vi.mock('../config', () => ({ TILE_BASE: 'https://t', onTileDataChange: () => () => {}, tileFileUrl: (f: string) => `https://t/${f}?v=${dev.version}`, tileFileUrlReady: async (f: string) => `https://t/${f}` }))
vi.mock('./connectivity', () => ({ onTileHostOnline: (l: () => void) => { dev.hostOnline.push(l) } }))
vi.mock('@open-vfr/shared/tileManifest', async (orig) => ({ ...(await orig<object>()), waitForTileManifest: async () => {}, onTileManifestChanged: () => () => {}, getCachedTileManifest: () => null }))
vi.mock('./offlineCache', () => ({
  currentLocalUri: (f: string) => (dev.current.has(f) ? `file:///d/${f}` : null),
  localUriIfCached: (f: string) => (dev.stored[f] ? `file:///d/${f}` : null),
  readLocalJson: async (f: string) => { dev.parsed++; return dev.stored[f] ?? null },
  onDeviceDataChange: (l: () => void) => { dev.deviceChanged.push(l) }, discardStored: () => {}, downloadWithStallGuard: async () => {},
}))
const fetched = vi.fn(async (url: string) => {
  if (!dev.online && !url.includes('/dk-')) throw new Error('no network')
  return { ok: true, json: async () => file(url.includes('/dk-') ? 'dk' : 'new') }
})
vi.stubGlobal('fetch', fetched)

const { missingCountriesOf, setActiveCountries, setSafetyCountries } = await import('@open-vfr/shared/countryData')
const { loadSafetyPoints, loadTileGeoJson, tileDataKey, onPartialDataRetry } = await import('./geoJsonCache')

const deviceChanged = () => dev.deviceChanged.forEach(l => l())
const downloadsOf = (cc: string) => fetched.mock.calls.filter(([url]) => url.includes(`/${cc}-`)).length
/** Past the pause between the two attempts of a download. */
const settled = async <T>(p: Promise<T>): Promise<T> => { await vi.advanceTimersByTimeAsync(1000); return p }

const readers = {
  obstacles: async () => [...(await loadSafetyPoints('obstacles')).names],
  airspace: async () => (await loadTileGeoJson('airspace')).features.map(f => String(f.properties!['name'])),
}

describe.each(['obstacles', 'airspace'] as const)('%s when a download fails', (key) => {
  const load = () => settled(readers[key]())
  const loadRaw = (): Promise<object> => (key === 'obstacles' ? loadSafetyPoints(key) : loadTileGeoJson(key))
  const seFile = `se-${key}.geojson`
  const told = vi.fn()
  let stopTelling: () => void

  beforeEach(() => {
    vi.useFakeTimers(); vi.spyOn(console, 'warn').mockImplementation(() => {})
    dev.version++   // nothing downloaded in an earlier test is current
    dev.online = false; dev.current.clear(); dev.stored = {}; dev.parsed = 0
    setActiveCountries(['dk', 'se']); setSafetyCountries(['dk', 'se'])
    fetched.mockClear(); told.mockClear()
    stopTelling = onPartialDataRetry(told)
  })
  afterEach(() => {
    stopTelling()
    deviceChanged()   // empties the merges, which ends their retries
    vi.useRealTimers()
  })

  it('an older copy is used, parsed once however long the download fails', async () => {
    dev.stored[seFile] = file('old')
    expect(await load()).toEqual(['dk', 'old'])
    const key1 = tileDataKey(key), tries = downloadsOf('se')
    await vi.advanceTimersByTimeAsync(70_000)
    expect(downloadsOf('se')).toBeGreaterThan(tries)
    expect(downloadsOf('dk')).toBe(1)
    expect(dev.parsed).toBe(1)
    expect(told).not.toHaveBeenCalled()
    expect(tileDataKey(key)).toBe(key1)
  })
  it('the new file replaces the older copy as soon as the tile host answers again', async () => {
    dev.stored[seFile] = file('old')
    await load()
    const key1 = tileDataKey(key)
    dev.online = true
    dev.hostOnline.forEach(l => l())
    await vi.advanceTimersByTimeAsync(1000)
    expect(told).toHaveBeenCalledTimes(1)
    expect(tileDataKey(key)).not.toBe(key1)
    expect(await load()).toEqual(['dk', 'new'])
  })
  it('a country without any copy is named as missing until its file arrives', async () => {
    expect(missingCountriesOf(await settled(loadRaw()))).toEqual(['se'])
    dev.online = true
    await vi.advanceTimersByTimeAsync(25_000)
    expect(missingCountriesOf(await settled(loadRaw()))).toEqual([])
    expect(await load()).toEqual(['dk', 'new'])
  })
  it('an unrelated change on the device does not leave an incomplete result under the same key', async () => {
    await load()
    const key1 = tileDataKey(key)
    deviceChanged()
    expect(tileDataKey(key)).not.toBe(key1)
  })
  it('a file saved to the device is read from there', async () => {
    dev.online = true
    await load()
    dev.stored[seFile] = file('saved'); dev.current.add(seFile)
    deviceChanged()
    expect(await load()).toEqual(['dk', 'saved'])
  })
  it('a reader that comes during a retry shares its download, and falls back to the older copy', async () => {
    dev.stored[seFile] = file('old')
    await load()
    await vi.advanceTimersByTimeAsync(20_000)       // the retry has made its first attempt, the second follows
    const tries = downloadsOf('se')
    setActiveCountries(['se']); setSafetyCountries(['se'])
    expect(await load()).toEqual(['old'])
    expect(downloadsOf('se')).toBe(tries + 1)
  })
})
