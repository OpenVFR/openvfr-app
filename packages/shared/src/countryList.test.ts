import { describe, it, expect } from 'vitest'
import { sortCountries, filterCountries, regionFromLocale, suggestedCountry } from './countryList'

const list = [
  { code: 'se', name: 'Sweden' }, { code: 'no', name: 'Norway' },
  { code: 'at', name: 'Österreich' }, { code: 'dk', name: 'Denmark' },
]

describe('sortCountries', () => {
  it('orders by name without mutating the input', () => {
    const copy = [...list]
    expect(sortCountries(list, 'en').map(c => c.code)).toEqual(['dk', 'no', 'at', 'se'])
    expect(list).toEqual(copy)
  })
})

describe('filterCountries', () => {
  it('matches without accents or case', () => {
    expect(filterCountries(list, 'osterr').map(c => c.code)).toEqual(['at'])
    expect(filterCountries(list, 'SWE').map(c => c.code)).toEqual(['se'])
  })
  it('matches a country code exactly', () => {
    expect(filterCountries(list, 'dk').map(c => c.code)).toEqual(['dk'])
  })
  it('empty query keeps everything', () => { expect(filterCountries(list, '  ')).toHaveLength(4) })
  it('no match gives an empty list', () => { expect(filterCountries(list, 'zzz')).toEqual([]) })
})

describe('regionFromLocale / suggestedCountry', () => {
  it('reads the region', () => {
    expect(regionFromLocale('sv-SE')).toBe('se')
    expect(regionFromLocale('en_GB.UTF-8')).toBe('gb')
    expect(regionFromLocale('zh-Hant-TW')).toBe('tw')
    expect(regionFromLocale('en')).toBeNull()
    expect(regionFromLocale(null)).toBeNull()
  })
  it('suggests only a served country', () => {
    expect(suggestedCountry(list, 'nb-NO')).toBe('no')
    expect(suggestedCountry(list, 'fi-FI')).toBeNull()
    expect(suggestedCountry(list, 'en')).toBeNull()
  })
})
