import { expect, test } from 'vitest'
import { AIRFIELD_ALIASES, matchingAlias, nameForQuery } from './airfieldAliases'
import { filterAndSortAerodromes, type AerodromeEntry } from './findDestination'
import { searchAerodromes } from './homeAirfield'
import { foldForSearch } from './searchFold'

test('an airfield is found by its common name, accents and case ignored', () => {
  expect(matchingAlias('ESMS', foldForSearch('sturup'))).toBe('Sturup')
  expect(matchingAlias('EDDB', foldForSearch('schonef'))).toBe('Schönefeld')
  expect(matchingAlias('EKOD', foldForSearch('andersen'))).toBe('Hans Christian Andersen')
  expect(matchingAlias('ESMS', 'ST')).toBeNull()
  expect(matchingAlias('ESMS', 'TURUP')).toBeNull()
  expect(matchingAlias('ESSA', 'STURUP')).toBeNull()
})

test('the common name is shown only when it is what was searched for', () => {
  expect(nameForQuery('ESMS', 'MALMÖ', ' sturup ')).toBe('MALMÖ (Sturup)')
  for (const q of ['', 'malmo', 'esms']) expect(nameForQuery('ESMS', 'MALMÖ', q)).toBe('MALMÖ')
})

test('both airfield searches know them', () => {
  const ad = (icao: string, name: string) => ({ icao, name, lat: 55, lng: 13, surfaces: [], fuel: [], maxRunwayM: 0 }) as unknown as AerodromeEntry
  const got = filterAndSortAerodromes([ad('ESMS', 'MALMÖ'), ad('ESSA', 'STOCKHOLM/ARLANDA')], { lat: 55, lng: 13 }, null, { search: 'Sturup' }, null)
  expect(got.map(a => a.icao)).toEqual(['ESMS'])
  const entry = (id: string, name: string) => ({ kind: 'AD' as const, id, name, sub: id, cc: 'se', lng: 13, lat: 55 })
  expect(searchAerodromes([entry('ESSA', 'STOCKHOLM/ARLANDA'), entry('ESMS', 'MALMÖ')], 'sturup').map(e => e.name)).toEqual(['MALMÖ'])
})

test('the list is clean: upper case codes, no name twice', () => {
  for (const [icao, names] of Object.entries(AIRFIELD_ALIASES)) {
    expect(icao).toMatch(/^[A-Z]{4}$/)
    expect(new Set(names.map(foldForSearch)).size).toBe(names.length)
  }
})
