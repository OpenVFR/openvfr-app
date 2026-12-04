import { test, expect } from 'vitest'
import { countriesInScope } from './countryScope'

const served = ['se', 'dk', 'de', 'at']

test('home country is always in scope', () => {
  expect(countriesInScope({ served, home: 'se' })).toEqual(['se'])
})

test('a home country that is not served is ignored', () => {
  expect(countriesInScope({ served, home: 'no' })).toEqual([])
})

test('the view adds the countries it shows, from MIN_VIEW_ZOOM on', () => {
  // Billund area: Denmark (and Germany's box reaches 55.1 N, not up here)
  const view = [8.8, 55.5, 9.5, 56.0] as const
  expect(countriesInScope({ served, home: 'se', view, zoom: 9 })).toEqual(['dk', 'se'])
  // zoomed out: the view does not count
  expect(countriesInScope({ served, home: 'se', view, zoom: 5 })).toEqual(['se'])
})

test('own position adds its country', () => {
  expect(countriesInScope({ served, position: { lat: 48.2, lng: 16.4 } })).toEqual(['at'])
})

test('a route leg crossing a third country adds it (legs are sampled)', () => {
  // Malmo -> Hamburg: crosses Denmark's box over the Baltic/Lolland
  const route = [{ lat: 55.6, lng: 13.0 }, { lat: 53.6, lng: 10.0 }]
  const got = countriesInScope({ served, route })
  expect(got).toEqual(expect.arrayContaining(['se', 'de', 'dk']))
})

test('only served countries are returned, sorted, without duplicates', () => {
  expect(countriesInScope({ served: ['dk', 'SE', 'dk'], home: 'se', position: { lat: 59.9, lng: 10.7 } })).toEqual(['se'])
})
