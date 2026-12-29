import { beforeEach, describe, expect, it, vi } from 'vitest'

// The device: an older copy of se-obstacles, a server with a newer one that may not answer.
const dev = vi.hoisted(() => ({ online: false, current: new Set<string>(), stored: {} as Record<string, unknown>, parsed: 0, change: [] as (() => void)[] }))
const file = (name: string) => ({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [18, 59] }, properties: { kind: 'mast', name } }] })

vi.mock('expo-file-system', () => ({ File: class {}, Directory: class {}, Paths: {} }))
vi.mock('../config', () => ({ TILE_BASE: 'https://t', onTileDataChange: () => () => {}, tileFileUrl: (f: string) => `https://t/${f}?v=2`, tileFileUrlReady: async (f: string) => `https://t/${f}` }))
vi.mock('@open-vfr/shared/tileManifest', async (orig) => ({ ...(await orig<object>()), waitForTileManifest: async () => {}, onTileManifestChanged: () => () => {}, getCachedTileManifest: () => null }))
vi.mock('./offlineCache', () => ({
  currentLocalUri: (f: string) => (dev.current.has(f) ? `file:///d/${f}` : null),
  localUriIfCached: (f: string) => (dev.stored[f] ? `file:///d/${f}` : null),
  readLocalJson: async (f: string) => { dev.parsed++; return dev.stored[f] ?? null },
  onDeviceDataChange: (l: () => void) => { dev.change.push(l) }, discardStored: () => {}, downloadWithStallGuard: async () => {},
}))
const fetched = vi.fn(async (_url: string) => { if (!dev.online) throw new Error('no network'); return { ok: true, json: async () => file('new') } })
vi.stubGlobal('fetch', fetched)

const { setActiveCountries } = await import('@open-vfr/shared/countryData')
const { loadSafetyPoints, onPartialDataRetry } = await import('./geoJsonCache')

describe('obstacle tables when the download fails', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.spyOn(console, 'warn').mockImplementation(() => {}) })
  const load = async () => { const p = loadSafetyPoints('obstacles'); await vi.advanceTimersByTimeAsync(1000); return p }

  it('an older stored copy is used, a retry announced, and the new file taken once it can be had', async () => {
    setActiveCountries(['se'])
    dev.stored['se-obstacles.geojson'] = file('old')
    const retry = vi.fn()
    onPartialDataRetry(retry)
    const first = await load()
    expect(first.names).toEqual(['old'])
    await vi.advanceTimersByTimeAsync(20_000)
    expect(retry).toHaveBeenCalledTimes(1)
    // still no network: asked again, but neither parsed again nor a new object for the readers
    const asked = fetched.mock.calls.length
    expect(await load()).toBe(first)
    expect(fetched.mock.calls.length).toBeGreaterThan(asked)
    expect(dev.parsed).toBe(1)
    dev.online = true
    expect((await load()).names).toEqual(['new'])
    // kept now
    const done = fetched.mock.calls.length
    await load()
    expect(fetched.mock.calls.length).toBe(done)
    // saved to the device: read from there
    dev.stored['se-obstacles.geojson'] = file('saved'); dev.current.add('se-obstacles.geojson')
    dev.change.forEach(l => l())
    expect((await load()).names).toEqual(['saved'])
  })
})
