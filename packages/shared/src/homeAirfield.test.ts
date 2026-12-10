import { describe, it, expect } from 'vitest'
import { aerodromeEntriesOfFile, searchAerodromes } from './homeAirfield'
import type { SearchEntry } from './searchIndex'

const ad = (id: string, name: string, cc: string): SearchEntry => ({ kind: 'AD', id, name, sub: id, cc, lng: 13, lat: 55 })
const entries: SearchEntry[] = [
  ad('ESME', 'ESLÖV', 'se'), ad('ESMS', 'MALMÖ', 'se'), ad('EKCH', 'KØBENHAVN/KASTRUP', 'dk'), ad('EKRK', 'ROSKILDE', 'dk'),
  { kind: 'VOR', id: 'ESM', name: 'ESME VOR', sub: '', cc: 'se', lng: 1, lat: 1 },
]

describe('searchAerodromes', () => {
  it('ICAO prefix first, then name', () => {
    expect(searchAerodromes(entries, 'ESM').map(e => e.id)).toEqual(['ESME', 'ESMS'])
    expect(searchAerodromes(entries, 'kast').map(e => e.id)).toEqual(['EKCH'])
  })
  it('is accent- and case-insensitive', () => {
    expect(searchAerodromes(entries, 'eslov').map(e => e.id)).toEqual(['ESME'])
    expect(searchAerodromes(entries, 'malmo').map(e => e.id)).toEqual(['ESMS'])
  })
  it('skips non-aerodromes, empty query and honours the limit', () => {
    expect(searchAerodromes(entries, '').length).toBe(0)
    expect(searchAerodromes(entries, 'E', 2).length).toBe(2)
    expect(searchAerodromes(entries, 'E').every(e => e.kind === 'AD')).toBe(true)
  })
})

describe('aerodromeEntriesOfFile', () => {
  it('turns aerodrome features into entries of the country', () => {
    const out = aerodromeEntriesOfFile('dk', { features: [
      { properties: { icao: 'EKRK', name: 'ROSKILDE' }, geometry: { type: 'Point', coordinates: [12.1, 55.6] } },
      { properties: { name: 'no code' }, geometry: { type: 'Point', coordinates: [1, 2] } },
      { properties: { icao: 'EKXX' }, geometry: { type: 'Polygon', coordinates: [] } },
    ] })
    expect(out).toEqual([{ kind: 'AD', id: 'EKRK', name: 'ROSKILDE', sub: 'EKRK', cc: 'dk', lng: 12.1, lat: 55.6 }])
    expect(aerodromeEntriesOfFile('dk', null)).toEqual([])
  })
})
