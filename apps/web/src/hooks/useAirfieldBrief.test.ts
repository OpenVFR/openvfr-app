import { describe, it, expect, vi } from 'vitest'

// Controllable country set and loads.
let activeKey = 'se'
const pending: { key: string; resolve: (fc: GeoJSON.FeatureCollection) => void; reject: (e: unknown) => void }[] = []
vi.mock('@open-vfr/shared/countryData', () => ({
  activeCountriesKey: () => activeKey,
  loadCountryGeojson: () => new Promise((resolve, reject) => { pending.push({ key: activeKey, resolve, reject }) }),
}))
vi.mock('../utils/countryData', () => ({ useActiveCountries: () => ({ countries: [activeKey], key: activeKey }) }))

const { loadAerodromes } = await import('./useAirfieldBrief')

const fc = (icao: string): GeoJSON.FeatureCollection => ({
  type: 'FeatureCollection',
  features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [18, 59] }, properties: { icao, name: icao } }],
})

describe('loadAerodromes (shared cache keyed by the active countries)', () => {
  it('a load for an earlier country set that finishes late does not become the new set\'s cache', async () => {
    activeKey = 'se'
    const first = loadAerodromes()                 // load for 'se' in flight
    activeKey = 'se,no'
    const second = loadAerodromes()                // set changed: new load
    const [loadSe, loadSeNo] = pending.splice(0)
    loadSeNo!.resolve(fc('ENGM'))
    expect((await second).map(a => a.key)).toEqual(['ENGM'])
    loadSe!.resolve(fc('ESSA'))                    // the old load answers last
    expect((await first).map(a => a.key)).toEqual(['ESSA'])
    // The cache still holds the current set's aerodromes.
    expect((await loadAerodromes()).map(a => a.key)).toEqual(['ENGM'])
    expect(pending).toHaveLength(0)
  })

  it('a failed load for an earlier set does not drop the current set\'s load in flight', async () => {
    activeKey = 'dk'
    void loadAerodromes()
    activeKey = 'dk,de'
    const current = loadAerodromes()
    const [old, cur] = pending.splice(0)
    old!.reject(new Error('offline'))
    await new Promise(r => setTimeout(r, 0))
    // Asking again shares the current load instead of starting another.
    const again = loadAerodromes()
    expect(pending).toHaveLength(0)
    cur!.resolve(fc('EKCH'))
    expect((await current).map(a => a.key)).toEqual(['EKCH'])
    expect((await again).map(a => a.key)).toEqual(['EKCH'])
  })
})
