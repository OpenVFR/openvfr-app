import { describe, it, expect } from 'vitest'
import { countryAt, countriesWithin, nearestCountry, countryPartBounds, countriesWithShapes } from './countryShapes'
import { EUROPEAN_REGIONS } from './regions'
import { routeUnservedCountries } from './preflightPrompts'

describe('countryShapes', () => {
  it('has an outline for every region', () => {
    expect(countriesWithShapes()).toEqual(EUROPEAN_REGIONS.map(r => r.code).sort())
  })
  it('countryAt: the containing country, null over the sea', () => {
    expect(countryAt(55.11, 14.9)).toBe('dk')          // Bornholm (the old boxes: Germany too)
    expect(countryAt(50.08, 14.42)).toBe('cz')         // Prague (the old boxes: Germany and Austria too)
    expect(countryAt(48.2, 16.37)).toBe('at')          // Vienna
    expect(countryAt(55.7, 13.19)).toBe('se')          // Lund
    expect(countryAt(55.4, 13.9)).toBeNull()           // Baltic between Skåne and Bornholm
  })
  it('countriesWithin: neighbours within the distance', () => {
    expect(countriesWithin(55.6, 12.85, 30)).toEqual(['dk', 'se'])   // Öresund
    expect(countriesWithin(55.4, 13.9, 30)).toEqual(['se'])          // just off Skåne
    expect(countriesWithin(59.3, 18.0, 30)).toEqual(['se'])
  })
  it('nearestCountry: offshore, within the limit', () => {
    expect(nearestCountry(55.2, 15.4, 150)).toBe('dk')
    expect(nearestCountry(45, -20, 150)).toBeNull()
  })
  it('countryPartBounds: Bornholm is its own part of Denmark', () => {
    expect(countryPartBounds('dk').some(([w, s, e, n]) => w > 14.5 && e < 15.3 && s > 54.9 && n < 55.4)).toBe(true)
    expect(countryPartBounds('xx')).toEqual([])
  })
  it('a Salzburg-Malmö leg is reported as crossing Czechia (the boxes never reported it)', () => {
    expect(routeUnservedCountries([{ lat: 47.79, lng: 13.0 }, { lat: 55.53, lng: 13.37 }], ['at', 'de', 'dk', 'se'])).toContain('cz')
  })
})
