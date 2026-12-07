import { describe, it, expect } from 'vitest'
import { parseSearchIndex, aerodromeCountry, entriesOfCountries } from './searchIndex'

const doc = {
  v: 1,
  countries: ['dk', 'se'],
  items: [
    ['AD', 'EKCH', 'Kastrup', 'EKCH', 'dk', 12.65, 55.62],
    ['VOR', 'ARL', 'Arlanda', '116.000', 'se', 17.9, 59.6],
    ['RP', 'X1', 'X1', 'RP', 'se', 18.0, 59.4],
    ['XX', 'bad', 'kind', '', 'se', 1, 2],          // unknown kind
    ['AD', 'ESXX', 'No position', '', 'se', null, 59],
    ['AD'],                                          // short row
  ],
}

describe('searchIndex', () => {
  it('parses v1 rows and skips the ones that do not fit', () => {
    const e = parseSearchIndex(doc)!
    expect(e.map(x => x.id)).toEqual(['EKCH', 'ARL', 'X1'])
    expect(e[0]).toEqual({ kind: 'AD', id: 'EKCH', name: 'Kastrup', sub: 'EKCH', cc: 'dk', lng: 12.65, lat: 55.62 })
  })
  it('is null for anything that is not a v1 index', () => {
    expect(parseSearchIndex(null)).toBeNull()
    expect(parseSearchIndex({ v: 2, items: [] })).toBeNull()
    expect(parseSearchIndex({ type: 'FeatureCollection', features: [] })).toBeNull()
  })
  it('finds an aerodrome country by ICAO and filters by country', () => {
    const e = parseSearchIndex(doc)!
    expect(aerodromeCountry(e, 'ekch')).toBe('dk')
    expect(aerodromeCountry(e, 'ARL')).toBeNull()          // a navaid id, not an aerodrome
    expect(entriesOfCountries(e, ['SE']).map(x => x.id)).toEqual(['ARL', 'X1'])
  })
})
