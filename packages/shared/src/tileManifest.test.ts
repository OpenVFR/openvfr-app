import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

type Mod = typeof import('./tileManifest')

const BASE = 'https://tiles.example.org'
const manifest = (hash: string) => ({
  generated_at: '2026-11-13T00:00:00Z',
  countries: {},
  files: { 'se-airspace.geojson': { sha256: hash.repeat(64 / hash.length), bytes: 10 } },
})

/** A fetch whose manifest response the test resolves (or fails) by hand. */
function deferredFetch() {
  const calls: string[] = []
  let respond: (body: unknown) => void = () => {}
  let fail: () => void = () => {}
  const fetchMock = vi.fn((url: string) => {
    calls.push(url)
    return new Promise<Response>((resolve, reject) => {
      respond = (body) => resolve({ ok: true, json: async () => body } as Response)
      fail = () => reject(new Error('offline'))
    })
  })
  return { fetchMock, calls, respond: (b: unknown) => respond(b), fail: () => fail() }
}

let mod: Mod
beforeEach(async () => {
  vi.useFakeTimers()
  vi.resetModules()
  mod = await import('./tileManifest')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a start without a connection', () => {
  const body = manifest('ab')
  const stored = { getItem: () => JSON.stringify({ base: BASE, manifest: body }), setItem: () => {} }

  it('asks again when told to, once for all callers, and says when the manifest is there', async () => {
    let online = false
    const fetchMock = vi.fn(async () => { if (!online) throw new Error('offline'); return { ok: true, json: async () => body } as Response })
    vi.stubGlobal('fetch', fetchMock)
    mod.enableTileManifestPersistence(stored)
    const fetched = vi.fn(), changed = vi.fn()
    mod.onTileManifestFetched(fetched)
    mod.onTileManifestChanged(changed)

    await mod.loadTileManifest(BASE)
    expect(mod.isTileManifestFromStorage()).toBe(true)
    expect(await mod.ensureTileManifestFetched(BASE)).toBe(false)
    expect(fetched).not.toHaveBeenCalled()

    online = true
    fetchMock.mockClear()
    expect(await Promise.all([mod.ensureTileManifestFetched(BASE), mod.ensureTileManifestFetched(BASE)])).toEqual([true, true])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetched).toHaveBeenCalledTimes(1)
    expect(changed).not.toHaveBeenCalled()      // the same data as the stored copy

    await mod.ensureTileManifestFetched(BASE)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await mod.refreshTileManifest(BASE)
    expect(fetched).toHaveBeenCalledTimes(1)
  })
})

describe('versionedTileUrlReady', () => {
  it('returns the versioned URL once the manifest resolves, even when asked before it', async () => {
    const f = deferredFetch()
    vi.stubGlobal('fetch', f.fetchMock)
    mod.loadTileManifest(BASE)
    expect(mod.versionedTileUrl(BASE, 'se-airspace.geojson')).toBe(`${BASE}/se-airspace.geojson`) // sync: not yet
    const p = mod.versionedTileUrlReady(BASE, 'se-airspace.geojson')
    f.respond(manifest('ab'))
    expect(await p).toBe(`${BASE}/se-airspace.geojson?v=${'ab'.repeat(6)}`)
    expect(f.calls).toEqual([`${BASE}/manifest.json`])
  })

  it('falls back to the unversioned URL after the timeout, and does not wait again for the same load', async () => {
    const f = deferredFetch()
    vi.stubGlobal('fetch', f.fetchMock)
    const p = mod.versionedTileUrlReady(BASE, 'se-airspace.geojson', 3000)
    await vi.advanceTimersByTimeAsync(3000)
    expect(await p).toBe(`${BASE}/se-airspace.geojson`)
    // Later callers do not pay the timeout again while the manifest is still missing.
    let resolved = false
    void mod.versionedTileUrlReady(BASE, 'se-airspace.geojson', 3000).then(() => { resolved = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(resolved).toBe(true)
  })

  it('falls back to the unversioned URL when the manifest fails to load', async () => {
    const f = deferredFetch()
    vi.stubGlobal('fetch', f.fetchMock)
    const p = mod.versionedTileUrlReady(BASE, 'se-airspace.geojson')
    f.fail()
    expect(await p).toBe(`${BASE}/se-airspace.geojson`)
  })

  it('keeps a file the manifest does not list unversioned (optional file, 404 path)', async () => {
    const f = deferredFetch()
    vi.stubGlobal('fetch', f.fetchMock)
    const p = mod.versionedTileUrlReady(BASE, 'se-aerodrome-details.geojson')
    f.respond(manifest('ab'))
    expect(await p).toBe(`${BASE}/se-aerodrome-details.geojson`)
  })

  it('does not wait when a manifest is already known, even during a refetch', async () => {
    const f = deferredFetch()
    vi.stubGlobal('fetch', f.fetchMock)
    const first = mod.loadTileManifest(BASE)
    f.respond(manifest('ab'))
    await first
    void mod.refreshTileManifest(BASE) // left pending
    let url = ''
    void mod.versionedTileUrlReady(BASE, 'se-airspace.geojson').then((u) => { url = u })
    await vi.advanceTimersByTimeAsync(0)
    expect(url).toBe(`${BASE}/se-airspace.geojson?v=${'ab'.repeat(6)}`)
  })

  it('keeps the known manifest when a refetch fails', async () => {
    const f = deferredFetch()
    vi.stubGlobal('fetch', f.fetchMock)
    const first = mod.loadTileManifest(BASE)
    f.respond(manifest('ab'))
    await first
    const again = mod.refreshTileManifest(BASE)
    f.fail()
    await again
    expect(mod.versionedTileUrl(BASE, 'se-airspace.geojson')).toBe(`${BASE}/se-airspace.geojson?v=${'ab'.repeat(6)}`)
  })
})

describe('change listeners and the unversioned fallback', () => {
  it('fire when the first manifest arrives after a caller went on without one', async () => {
    const f = deferredFetch()
    vi.stubGlobal('fetch', f.fetchMock)
    const seen = vi.fn()
    mod.onTileManifestChanged(seen)
    const early = mod.versionedTileUrlReady(BASE, 'se-airspace.geojson', 1000)
    await vi.advanceTimersByTimeAsync(1000)
    expect(await early).toBe(`${BASE}/se-airspace.geojson`)
    f.respond(manifest('ab'))
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toHaveBeenCalledTimes(1)
    expect(seen).toHaveBeenCalledWith('versioned', [])
  })

  it('do not fire on a normal start where every caller got the manifest', async () => {
    const f = deferredFetch()
    vi.stubGlobal('fetch', f.fetchMock)
    const seen = vi.fn()
    mod.onTileManifestChanged(seen)
    const p = mod.versionedTileUrlReady(BASE, 'se-airspace.geojson')
    // A synchronous URL built before the manifest (a cache key, not a fetch) must not count as a fallback.
    mod.versionedTileUrl(BASE, 'se-airspace.geojson')
    f.respond(manifest('ab'))
    await p
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).not.toHaveBeenCalled()
  })
})

describe('stored manifest (offline start)', () => {
  const memStore = (init?: string) => {
    const m = new Map<string, string>()
    if (init) m.set('ovfr:tile-manifest:v1', init)
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, m }
  }

  it('keeps a fetched manifest and uses it when the next start is offline', async () => {
    const store = memStore()
    let f = deferredFetch()
    vi.stubGlobal('fetch', f.fetchMock)
    mod.enableTileManifestPersistence(store)
    const p = mod.loadTileManifest(BASE)
    f.respond(manifest('ab'))
    await p
    expect(store.m.size).toBe(1)

    vi.resetModules()
    mod = await import('./tileManifest')
    f = deferredFetch()
    vi.stubGlobal('fetch', f.fetchMock)
    mod.enableTileManifestPersistence(store)
    const url = mod.versionedTileUrlReady(BASE, 'se-airspace.geojson')
    f.fail()
    expect(await url).toBe(`${BASE}/se-airspace.geojson?v=${'ab'.repeat(6)}`)
    expect(mod.isTileManifestFromStorage()).toBe(true)
  })

  it('uses the stored copy when the network wait times out, and fires listeners when the fresh one differs', async () => {
    const store = memStore(JSON.stringify({ base: BASE, manifest: manifest('ab') }))
    const f = deferredFetch()
    vi.stubGlobal('fetch', f.fetchMock)
    mod.enableTileManifestPersistence(store)
    const seen = vi.fn()
    mod.onTileManifestChanged(seen)
    const url = mod.versionedTileUrlReady(BASE, 'se-airspace.geojson', 1000)
    await vi.advanceTimersByTimeAsync(1000)
    expect(await url).toBe(`${BASE}/se-airspace.geojson?v=${'ab'.repeat(6)}`)
    f.respond(manifest('cd'))
    await vi.advanceTimersByTimeAsync(0)
    expect(mod.versionedTileUrl(BASE, 'se-airspace.geojson')).toBe(`${BASE}/se-airspace.geojson?v=${'cd'.repeat(6)}`)
    expect(mod.isTileManifestFromStorage()).toBe(false)
    expect(seen).toHaveBeenCalledTimes(1)
    expect(seen).toHaveBeenCalledWith('update', expect.any(Array))
  })

  it('ignores a stored manifest of another tile host', async () => {
    const store = memStore(JSON.stringify({ base: 'https://other.example.org', manifest: manifest('ab') }))
    const f = deferredFetch()
    vi.stubGlobal('fetch', f.fetchMock)
    mod.enableTileManifestPersistence(store)
    const url = mod.versionedTileUrlReady(BASE, 'se-airspace.geojson')
    f.fail()
    expect(await url).toBe(`${BASE}/se-airspace.geojson`)
  })
})

describe('robustness', () => {
  it('ignores an older load that finishes after a refresh started a newer one', async () => {
    const responders: Array<(b: unknown) => void> = []
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => {
      responders.push((b) => resolve({ ok: true, json: async () => b } as Response))
    })))
    const first = mod.loadTileManifest(BASE)
    const second = mod.refreshTileManifest(BASE)
    responders[1]!(manifest('cd'))
    await second
    responders[0]!(manifest('ab'))
    await first
    expect(mod.versionedTileUrl(BASE, 'se-airspace.geojson')).toBe(`${BASE}/se-airspace.geojson?v=${'cd'.repeat(6)}`)
  })

  it('drops entries without a valid sha256 instead of failing in every URL builder', async () => {
    const f = deferredFetch()
    vi.stubGlobal('fetch', f.fetchMock)
    const p = mod.loadTileManifest(BASE)
    f.respond({ files: { 'a.geojson': { sha256: 42 }, 'b.geojson': { sha256: 'x&y=1' }, 'se-airspace.geojson': { sha256: 'ab'.repeat(32), bytes: 1 } } })
    await p
    expect(mod.versionedTileUrl(BASE, 'a.geojson')).toBe(`${BASE}/a.geojson`)
    expect(mod.versionedTileUrl(BASE, 'b.geojson')).toBe(`${BASE}/b.geojson`)
    expect(mod.versionedTileUrl(BASE, 'se-airspace.geojson')).toBe(`${BASE}/se-airspace.geojson?v=${'ab'.repeat(6)}`)
  })

  it('archiveMaxzoom: the published depth, the fallback when it is absent or nonsense', async () => {
    const f = deferredFetch()
    vi.stubGlobal('fetch', f.fetchMock)
    const p = mod.loadTileManifest(BASE)
    const e = { sha256: 'ab'.repeat(32), bytes: 1 }
    f.respond({ files: { 'se-contours.pmtiles': { ...e, maxzoom: 11 }, 'dk-contours.pmtiles': e, 'de-contours.pmtiles': { ...e, maxzoom: 'x' } } })
    await p
    expect(['se', 'dk', 'de', 'at'].map((c) => mod.archiveMaxzoom(`${c}-contours.pmtiles`, 12))).toEqual([11, 12, 12, 12])
  })

  it('a refresh that names other content notifies `update`, an identical one does not', async () => {
    let f = deferredFetch()
    vi.stubGlobal('fetch', f.fetchMock)
    const seen = vi.fn()
    mod.onTileManifestChanged(seen)
    let p = mod.loadTileManifest(BASE); f.respond(manifest('ab')); await p
    f = deferredFetch(); vi.stubGlobal('fetch', f.fetchMock)
    p = mod.refreshTileManifest(BASE); f.respond(manifest('ab')); await p
    expect(seen).not.toHaveBeenCalled()
    f = deferredFetch(); vi.stubGlobal('fetch', f.fetchMock)
    p = mod.refreshTileManifest(BASE); f.respond(manifest('cd')); await p
    expect(seen).toHaveBeenCalledWith('update', expect.any(Array))
  })

  it('shares one wait (and one storage read) between concurrent callers, and uses a stored copy after the short grace', async () => {
    const getItem = vi.fn(() => JSON.stringify({ base: BASE, manifest: manifest('ab') }))
    vi.stubGlobal('fetch', deferredFetch().fetchMock)            // never answers
    mod.enableTileManifestPersistence({ getItem, setItem: () => {} })
    const urls = Promise.all(Array.from({ length: 20 }, () => mod.versionedTileUrlReady(BASE, 'se-airspace.geojson')))
    await vi.advanceTimersByTimeAsync(1000)                      // grace, well before the 3 s timeout
    expect(new Set(await urls)).toEqual(new Set([`${BASE}/se-airspace.geojson?v=${'ab'.repeat(6)}`]))
    expect(getItem).toHaveBeenCalledTimes(1)
  })

  it('rejects a stored manifest with invalid entries', async () => {
    const store = { getItem: () => JSON.stringify({ base: BASE, manifest: { files: { 'se-airspace.geojson': { sha256: null } } } }), setItem: () => {} }
    const f = deferredFetch()
    vi.stubGlobal('fetch', f.fetchMock)
    mod.enableTileManifestPersistence(store)
    const url = mod.versionedTileUrlReady(BASE, 'se-airspace.geojson')
    f.fail()
    expect(await url).toBe(`${BASE}/se-airspace.geojson`)
  })
})

describe('manifestFilesOfCountry', () => {
  it('lists the manifest files of one country, sorted, and nothing before the manifest has loaded', async () => {
    expect(mod.manifestFilesOfCountry('se')).toEqual([])
    const f = deferredFetch()
    vi.stubGlobal('fetch', f.fetchMock)
    const p = mod.loadTileManifest(BASE)
    const h = 'ab'.repeat(32)
    f.respond({ generated_at: 'x', countries: {}, files: {
      'se-airspace.geojson': { sha256: h, bytes: 1 }, 'se-aerodromes.geojson': { sha256: h, bytes: 1 }, 'dk-aerodromes.geojson': { sha256: h, bytes: 1 }, 'europe-overview.pmtiles': { sha256: h, bytes: 1 } } })
    await p
    expect(mod.manifestFilesOfCountry('se')).toEqual(['se-aerodromes.geojson', 'se-airspace.geojson'])
    expect(mod.manifestFilesOfCountry('SE')).toEqual(['se-aerodromes.geojson', 'se-airspace.geojson'])
    expect(mod.manifestFilesOfCountry('dk')).toEqual(['dk-aerodromes.geojson'])
    expect(mod.manifestFilesOfCountry('no')).toEqual([])
  })
})

describe('country relevance of changes', () => {
  it('counts shared files and selected countries only', () => {
    expect(mod.isFileRelevantTo('se-airspace.geojson', ['dk'])).toBe(false)
    expect(mod.isFileRelevantTo('dk-airspace.geojson', ['dk'])).toBe(true)
    expect(mod.isFileRelevantTo('europe-overview.pmtiles', ['dk'])).toBe(true)
    expect(mod.hasRelevantChange(['se-a.geojson', 'se-b.geojson'], ['dk'])).toBe(false)
    expect(mod.hasRelevantChange(['se-a.geojson', 'no-b.geojson'], ['dk', 'no'])).toBe(true)
  })

  it('changedSince only looks at files known before', () => {
    const h = 'ab'.repeat(32), h2 = 'cd'.repeat(32)
    const m = { generated_at: 'x', files: { 'se-a': { sha256: h2, bytes: 1 }, 'dk-a': { sha256: h, bytes: 1 }, 'dk-new': { sha256: h, bytes: 1 } } } as never
    expect(mod.changedSince({ 'se-a': h, 'dk-a': h }, m)).toEqual(['se-a'])
  })
})

describe('mergeNewFiles', () => {
  it('adds unknown files at current hash and keeps known ones', () => {
    const h = 'ab'.repeat(32), h2 = 'cd'.repeat(32)
    const m = { generated_at: 'x', files: { 'se-a': { sha256: h2, bytes: 1 }, 'dk-a': { sha256: h2, bytes: 1 } } } as never
    expect(mod.mergeNewFiles({ 'se-a': h }, m)).toEqual({ 'se-a': h, 'dk-a': h2 })
  })
})

describe('offline detail levels', () => {
  it('a level is a prefix only when the manifest lists it and it is smaller than the file', async () => {
    const { levelPrefix } = await import('./tileManifest')
    const e = { sha256: 'a'.repeat(64), bytes: 1000, levels: { low: { maxzoom: 10, bytes: 200 }, medium: { maxzoom: 11, bytes: 1000 } } }
    expect(levelPrefix(e, 'low')).toEqual({ maxzoom: 10, bytes: 200 })
    expect(levelPrefix(e, 'medium')).toBeNull()
    expect(levelPrefix(e, 'high')).toBeNull()
    expect(levelPrefix({ sha256: e.sha256, bytes: 5 }, 'low')).toBeNull()
  })
})

describe('archiveNames', () => {
  it('every name an archive was published under, newest first', async () => {
    const { archiveNames } = await import('./tileManifest')
    const relief = ['se-terrain.pmtiles', 'next-se-hillshade.pmtiles', 'se-hillshade.pmtiles']
    for (const n of relief) expect(archiveNames(n)).toEqual(relief)
    expect(archiveNames('se-basemap.pmtiles')).toEqual(['next-se-basemap.pmtiles', 'se-basemap.pmtiles'])
    expect(archiveNames('se-contours.pmtiles')).toEqual(['se-contours.pmtiles'])
    expect(archiveNames('se-airspace.geojson')).toEqual(['se-airspace.geojson'])
  })
})
