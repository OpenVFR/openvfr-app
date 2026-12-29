import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { FeatureCollection } from 'geojson'
import {
  configureCountryData, setActiveCountries, getActiveCountries, loadCountryGeojson,
  countryDatasetFile, countryArchiveFile, countryCuratedFiles, mergeFeatureCollections, countryDatasetSource,
  onActiveCountriesChange, invalidateCountryData, countryFileUrlReady,
  getServedCountries, setServedCountries, onServedCountriesChange, prefetchCountryFiles, missingCountriesOf,
} from './countryData'

const fc = (...features: FeatureCollection['features']): FeatureCollection => ({ type: 'FeatureCollection', features })
const pt = (icao: string, lon: number, lat: number) => ({
  type: 'Feature' as const, properties: { icao }, geometry: { type: 'Point' as const, coordinates: [lon, lat] },
})

const files: Record<string, unknown> = {
  'se-aerodromes.geojson': fc(pt('ESSA', 17.9, 59.6), pt('EKCH', 12.6, 55.6)),
  'dk-aerodromes.geojson': fc(pt('EKCH', 12.6, 55.6), pt('EKBI', 9.2, 55.7)),
}
let fetched: string[] = []

beforeEach(() => {
  fetched = []
  configureCountryData({
    resolveUrl: (f) => `https://tiles/${f}`,
    fetchJson: async (url) => {
      fetched.push(url)
      const name = url.replace('https://tiles/', '')
      if (!(name in files)) throw new Error('404')
      return files[name]
    },
  })
  setActiveCountries(['se'])
})

describe('file names', () => {
  it('builds per-country names', () => {
    expect(countryDatasetFile('se', 'runwayThresholds')).toBe('se-runway-thresholds.geojson')
    expect(countryArchiveFile('no', 'basemap')).toBe('no-basemap.pmtiles')
    expect(countryDatasetFile('se', 'aerodromeDetails')).toBe('se-aerodrome-details.geojson')
    expect(countryDatasetFile('se', 'aerodromesPreview')).toBe('se-aerodromes.preview.geojson')
    expect(countryDatasetFile('se', 'aerodromeDetailsPreview')).toBe('se-aerodrome-details.preview.geojson')
    expect(countryDatasetFile('se', 'charts')).toBe('se-charts.public.json')
    expect(countryDatasetFile('se', 'chartsPreview')).toBe('se-charts.preview.json')
  })
})

describe('active countries', () => {
  it('sorts, de-duplicates and notifies only on change', () => {
    const seen: string[][] = []
    const off = onActiveCountriesChange(c => seen.push(c))
    setActiveCountries(['se', 'dk', 'se'])
    setActiveCountries(['dk', 'se'])
    off()
    expect(getActiveCountries()).toEqual(['dk', 'se'])
    expect(seen).toEqual([['dk', 'se']])
  })
})

describe('loadCountryGeojson', () => {
  it('merges countries and drops border duplicates', async () => {
    setActiveCountries(['se', 'dk'])
    const merged = await loadCountryGeojson('aerodromes')
    expect(merged.features.map(f => f.properties!['icao']).sort()).toEqual(['EKBI', 'EKCH', 'ESSA'])
  })
  it('caches per URL set', async () => {
    await loadCountryGeojson('aerodromes', ['se'])
    await loadCountryGeojson('aerodromes', ['se'])
    expect(fetched).toEqual(['https://tiles/se-aerodromes.geojson'])
  })
  it('skips a country whose file is missing', async () => {
    const merged = await loadCountryGeojson('aerodromes', ['se', 'no'])
    expect(merged.features).toHaveLength(2)
  })
  it('rejects when nothing loads, and retries next time', async () => {
    await expect(loadCountryGeojson('navaids', ['no'])).rejects.toThrow()
    await expect(loadCountryGeojson('navaids', ['no'])).rejects.toThrow()
    expect(fetched.filter(u => u.includes('no-navaids'))).toHaveLength(2)
  })
  it('source key changes with the country set', () => {
    expect(countryDatasetSource('airspace', ['se']).key).not.toBe(countryDatasetSource('airspace', ['se', 'dk']).key)
  })
})

describe('a country whose file fails', () => {
  it('is reported as missing and the partial result is not cached (the next load tries it again)', async () => {
    const r = await loadCountryGeojson('aerodromes', ['se', 'xx'])
    expect(r.features.map(f => (f.properties as { icao: string }).icao)).toEqual(['ESSA', 'EKCH'])
    expect(missingCountriesOf(r)).toEqual(['xx'])
    fetched = []
    await loadCountryGeojson('aerodromes', ['se', 'xx'])
    expect(fetched).toEqual(['https://tiles/xx-aerodromes.geojson'])
    expect(missingCountriesOf(await loadCountryGeojson('aerodromes', ['se']))).toEqual([])
  })
})

describe('the key for derived data', () => {
  it('changes when a missing country is due again, of that dataset only', async () => {
    vi.useFakeTimers()
    vi.resetModules()      // its own copy: the tests above left a retry pending on the real clock
    try {
      const own = await import('./countryData')
      own.configureCountryData({ resolveUrl: f => `https://tiles/${f}`, fetchJson: async (url) => { if (url.includes('/xx-')) throw new Error('404'); return fc() } })
      const key = (kind: 'aerodromes' | 'airspace') => own.countryDatasetSource(kind, ['se', 'xx']).key
      const before = [key('aerodromes'), key('airspace')]
      await own.loadCountryGeojson('aerodromes', ['se', 'xx'])
      expect(key('aerodromes')).toBe(before[0])      // kept meanwhile
      vi.advanceTimersByTime(own.RETRY_MISSING_MS)
      expect(key('aerodromes')).not.toBe(before[0])
      expect(key('airspace')).toBe(before[1])
    } finally { vi.useRealTimers() }
  })
})

describe('mergeFeatureCollections', () => {
  it('keeps distinct features with the same name but different geometry', () => {
    const m = mergeFeatureCollections([fc(pt('X', 1, 1)), fc(pt('X', 2, 2))])
    expect(m.features).toHaveLength(2)
  })
  it('drops exact duplicates across countries', () => {
    const m = mergeFeatureCollections([fc(pt('X', 1, 1), pt('Y', 3, 3)), fc(pt('X', 1, 1))])
    expect(m.features).toHaveLength(2)
  })
  it('merges tens of thousands of unnamed points quickly (was quadratic: froze the native JS thread)', () => {
    const many = (n: number, off: number) => fc(...Array.from({ length: n }, (_, i) => pt('', off + i * 1e-4, 55)))
    const t = Date.now()
    const m = mergeFeatureCollections([many(20_000, 0), many(20_000, 10), many(5_000, 0)])
    expect(m.features).toHaveLength(40_000)
    expect(Date.now() - t).toBeLessThan(2000)
  })
})

describe('waiting for final (versioned) URLs', () => {
  /** A resolver that is unversioned until the "manifest" is known, like the web wiring. */
  function setup() {
    let version: string | null = null
    let release: () => void = () => {}
    const ready = new Promise<void>((r) => { release = r })
    configureCountryData({
      resolveUrl: (f) => `https://tiles/${f}${version ? `?v=${version}` : ''}`,
      whenReady: () => ready,
      fetchJson: async (url) => {
        fetched.push(url)
        const name = url.replace('https://tiles/', '').replace(/\?.*$/, '')
        if (!(name in files)) throw new Error('404')
        return files[name]
      },
    })
    return { setVersion: (v: string) => { version = v }, release: () => release() }
  }

  it('does not fetch before the URLs are final, then fetches the versioned URL', async () => {
    const m = setup()
    const p = loadCountryGeojson('aerodromes', ['se'])
    await Promise.resolve()
    expect(fetched).toEqual([])
    m.setVersion('abc')
    m.release()
    await p
    expect(fetched).toEqual(['https://tiles/se-aerodromes.geojson?v=abc'])
    await expect(countryFileUrlReady('se-airspace.geojson')).resolves.toBe('https://tiles/se-airspace.geojson?v=abc')
  })

  it('uses the unversioned URL when the wait ends without a manifest (timeout / failure)', async () => {
    const m = setup()
    m.release()
    await loadCountryGeojson('aerodromes', ['se'])
    expect(fetched).toEqual(['https://tiles/se-aerodromes.geojson'])
  })

  it('keeps no unversioned entry once the manifest is known', async () => {
    const m = setup()
    m.release()
    await loadCountryGeojson('aerodromes', ['se'])
    m.setVersion('abc')
    invalidateCountryData() // what the platform wiring does on onTileManifestChanged
    await loadCountryGeojson('aerodromes', ['se'])
    expect(fetched).toEqual(['https://tiles/se-aerodromes.geojson', 'https://tiles/se-aerodromes.geojson?v=abc'])
    // and the versioned result is cached from then on
    await loadCountryGeojson('aerodromes', ['se'])
    expect(fetched).toHaveLength(2)
  })

  it('a rejecting whenReady does not block loading', async () => {
    configureCountryData({
      resolveUrl: (f) => `https://tiles/${f}`,
      whenReady: () => Promise.reject(new Error('boom')),
      fetchJson: async (url) => { fetched.push(url); return files[url.replace('https://tiles/', '')] },
    })
    await expect(loadCountryGeojson('aerodromes', ['se'])).resolves.toBeTruthy()
  })
})

describe('invalidateCountryData', () => {
  it('drops only entries whose URL changed', async () => {
    let versions: Record<string, string> = { 'se-aerodromes.geojson': 'a1', 'dk-aerodromes.geojson': 'b1' }
    configureCountryData({
      resolveUrl: (f) => `https://tiles/${f}?v=${versions[f] ?? 'x'}`,
      fetchJson: async (url) => { fetched.push(url); return files[url.replace('https://tiles/', '').replace(/\?.*$/, '')] },
    })
    await loadCountryGeojson('aerodromes', ['se'])
    await loadCountryGeojson('aerodromes', ['dk'])
    versions = { ...versions, 'se-aerodromes.geojson': 'a2' }
    invalidateCountryData()
    await loadCountryGeojson('aerodromes', ['dk'])               // unchanged: still cached
    await loadCountryGeojson('aerodromes', ['se'])               // changed: fetched again
    expect(fetched).toEqual(['https://tiles/se-aerodromes.geojson?v=a1', 'https://tiles/dk-aerodromes.geojson?v=b1', 'https://tiles/se-aerodromes.geojson?v=a2'])
  })
})

describe('countryCuratedFiles', () => {
  it('names the five files the curation publish uploads, per country', () => {
    expect(countryCuratedFiles('se')).toEqual([
      'se-aerodrome-details.geojson', 'se-aerodrome-details.preview.geojson', 'se-aerodromes.preview.geojson',
      'se-charts.public.json', 'se-charts.preview.json',
    ])
    expect(countryCuratedFiles('no')[0]).toBe('no-aerodrome-details.geojson')
  })
})

describe('multi-country loading', () => {
  it('fetches each file once, whatever set of countries it is merged into', async () => {
    await loadCountryGeojson('aerodromes', ['se'])
    const both = await loadCountryGeojson('aerodromes', ['se', 'dk'])
    expect(both.features.map(f => (f.properties as { icao: string }).icao).sort()).toEqual(['EKBI', 'EKCH', 'ESSA'])
    await loadCountryGeojson('aerodromes', ['dk'])
    expect(fetched).toEqual(['https://tiles/se-aerodromes.geojson', 'https://tiles/dk-aerodromes.geojson'])
  })

  it('retries a file that failed', async () => {
    await expect(loadCountryGeojson('aerodromes', ['no'])).rejects.toThrow()
    await expect(loadCountryGeojson('aerodromes', ['no'])).rejects.toThrow()
    expect(fetched.filter(u => u.includes('no-')).length).toBe(2)
  })

  it('keeps a served list apart from the active one, notifying on change only', () => {
    const seen: string[][] = []
    const off = onServedCountriesChange(c => seen.push(c))
    setServedCountries(['SE', 'dk', 'dk'])
    setServedCountries(['dk', 'se'])
    setServedCountries([])
    off()
    expect(getServedCountries()).toEqual(['dk', 'se'])
    expect(seen).toEqual([['dk', 'se']])
    expect(getActiveCountries()).toEqual(['se'])
  })
})

describe("prefetchCountryFiles", () => {
  it("fetches the files once, and a later merged load reuses them without fetching again", async () => {
    await prefetchCountryFiles(["dk"], ["aerodromes"])
    expect(fetched).toEqual(["https://tiles/dk-aerodromes.geojson"])
    const merged = await loadCountryGeojson("aerodromes", ["se", "dk"])
    expect(merged.features.map(f => f.properties?.["icao"]).sort()).toEqual(["EKBI", "EKCH", "ESSA"])
    expect(fetched).toEqual(["https://tiles/dk-aerodromes.geojson", "https://tiles/se-aerodromes.geojson"])
  })

  it("never rejects; a missing file is not cached (the real load tries again)", async () => {
    await expect(prefetchCountryFiles(["dk"], ["airspace"])).resolves.toBeUndefined()
    await expect(loadCountryGeojson("airspace", ["dk"])).rejects.toThrow()
    expect(fetched.filter(u => u.endsWith("dk-airspace.geojson"))).toHaveLength(2)
  })
})
