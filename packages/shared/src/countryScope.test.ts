import { test, expect } from 'vitest'
import { countriesInScope, countriesForPoint, countriesNearView, routeOfflineGaps, retainRecentCountries, capMapCountries, airspaceCountriesInView, approxViewBounds, trackCountries, groundSourcesWanted } from './countryScope'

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

test('a position counts for every country within POINT_MARGIN_KM, over the sea for the nearest one', () => {
  // east of Bornholm, by its danger areas (sea): Denmark (Bornholm ~15 km), not Germany or Poland (~90 km)
  expect(countriesInScope({ served: ['se', 'dk', 'pl', 'de'], position: { lat: 55.2, lng: 15.4 } })).toEqual(['dk'])
  // Öresund off Malmö: both sides
  expect(countriesInScope({ served, position: { lat: 55.6, lng: 12.85 } })).toEqual(['dk', 'se'])
  // middle of the Kattegat, more than 30 km from any coast: the nearest country
  expect(countriesInScope({ served, position: { lat: 56.75, lng: 11.6 } })).toHaveLength(1)
  // central Sweden: nothing else near
  expect(countriesInScope({ served, position: { lat: 59.3, lng: 18.0 } })).toEqual(['se'])
})

test('a Malmö-Bornholm route does not touch Germany (the old boxes put Bornholm in Germany\'s)', () => {
  const route = [{ lat: 55.53, lng: 13.37 }, { lat: 55.06, lng: 14.76 }]
  expect(countriesInScope({ served, route })).toEqual(['dk', 'se'])
})

test('a route leg crossing a third country adds it (legs are sampled)', () => {
  // Malmo -> Hamburg: crosses Denmark's box over the Baltic/Lolland
  const route = [{ lat: 55.6, lng: 13.0 }, { lat: 53.6, lng: 10.0 }]
  const got = countriesInScope({ served, route })
  expect(got).toEqual(expect.arrayContaining(['se', 'de', 'dk']))
})

test('over the sea, an unserved coast nearby does not shadow the nearest served country', () => {
  // East of Bornholm: within POINT_MARGIN_KM of Denmark only. With Denmark not served, Sweden (the nearest served) counts.
  expect(countriesInScope({ served: ['se'], position: { lat: 55.0, lng: 15.45 } })).toEqual(['se'])
  expect(countriesForPoint(55.0, 15.45, ['se'])).toEqual(['dk', 'se'])
  // On land abroad nothing is added: the served neighbour is too far away to matter.
  expect(countriesForPoint(55.5, 11.8, ['de'])).not.toContain('de')
})

test('only served countries are returned, sorted, without duplicates', () => {
  expect(countriesInScope({ served: ['dk', 'SE', 'dk'], home: 'se', position: { lat: 59.9, lng: 10.7 } })).toEqual(['se'])
})

test("countriesNearView: a neighbour within the prefetch ring, not yet in scope", () => {
  // Kalmar area, zoom 9: Denmark (Bornholm reaches 15.2 E) is outside the scope margin but inside the prefetch ring
  const view = [16.0, 56.5, 16.6, 56.9] as const
  expect(countriesInScope({ served, home: "se", view, zoom: 9 })).toEqual(["se"])
  expect(countriesNearView(served, view, 9)).toEqual(expect.arrayContaining(["dk", "se"]))
  expect(countriesNearView(served, view, 9)).not.toContain("at")
  // zoomed out or no view: nothing
  expect(countriesNearView(served, view, 5)).toEqual([])
  expect(countriesNearView(served, null, 9)).toEqual([])
})

test("routeOfflineGaps: what is stored counts, not what is ticked", () => {
  const downloaded = (c: string) => c === "dk"
  // home SE pre-ticked but never downloaded, DE not ticked, DK on the device
  expect(routeOfflineGaps(["de", "dk", "se"], downloaded, new Set(["se"]))).toEqual({ notSelected: ["de"], notDownloaded: ["se"] })
  // everything on the device: nothing to say
  expect(routeOfflineGaps(["dk"], downloaded, new Set())).toEqual({ notSelected: [], notDownloaded: [] })
})

test("retainRecentCountries: kept for keepMs after leaving the scope, then dropped", () => {
  let s = retainRecentCountries({}, ["se", "dk"], 0, 1000)
  expect(s.countries).toEqual(["dk", "se"])
  s = retainRecentCountries(s.lastSeen, ["se"], 500, 1000)   // DK left the scope 500 ms ago: kept
  expect(s.countries).toEqual(["dk", "se"])
  s = retainRecentCountries(s.lastSeen, ["se"], 1200, 1000)  // more than keepMs: dropped
  expect(s.countries).toEqual(["se"])
  s = retainRecentCountries(s.lastSeen, ["se", "dk"], 1300, 1000) // back in scope: mounted again
  expect(s.countries).toEqual(["dk", "se"])
})

test('capMapCountries keeps the safety countries and the nearest others', () => {
  // view over Copenhagen: dk contains it, se is near, at is far
  const view = [12.3, 55.5, 12.8, 55.8] as const
  expect(capMapCountries(['at', 'de', 'dk', 'se'], ['at'], view, 3)).toEqual(['at', 'dk', 'se'])
  expect(capMapCountries(['at', 'de', 'dk', 'se'], ['at'], view, 10)).toEqual(['at', 'de', 'dk', 'se'])
  // the safety set alone may exceed the budget: it is never cut
  expect(capMapCountries(['at', 'de', 'dk', 'se'], ['at', 'de', 'se'], view, 2)).toEqual(['at', 'de', 'se'])
})

test('capMapCountries: with room for one more, the country the view centre lies in, not a neighbour whose box covers it', () => {
  for (const [lat, lng, cc] of [[48.14, 11.58, 'de'], [48.37, 10.9, 'de'], [47.8, 13.04, 'at'], [47.27, 11.39, 'at'], [54.78, 9.43, 'de'], [55.62, 12.65, 'dk']] as const) {
    const view = approxViewBounds({ lat, lng }, 10.5, 411, 914)
    expect(capMapCountries(['at', 'de', 'dk', 'se'], ['se'], view, 2)).toEqual([cc, 'se'].sort())
  }
})

test('approxViewBounds: a z10 tablet view over Copenhagen lies inside Denmark\'s box and puts dk in scope', () => {
  const b = approxViewBounds({ lat: 55.62, lng: 12.65 }, 10, 800, 1340)
  expect(b[0]).toBeLessThan(12.65); expect(b[2]).toBeGreaterThan(12.65)
  expect(b[2] - b[0]).toBeCloseTo(800 / (512 * 1024) * 360, 6)
  expect(countriesInScope({ served, view: b, zoom: 10 })).toContain('dk')
})

test('trackCountries: the served countries a logged track crosses', () => {
  const track = [{ lat: 55.6, lng: 13.0 }, ...Array.from({ length: 40 }, (_, i) => ({ lat: 55.6 - i * 0.05, lng: 13.0 - i * 0.07 }))]
  expect(trackCountries(JSON.stringify(track), served)).toEqual(expect.arrayContaining(['se', 'dk']))
  expect(trackCountries('not json', served)).toEqual([])
})

test('groundSourcesWanted: off in an overview, on from zoom 6.2, off again below 5.7 (hysteresis)', () => {
  expect(groundSourcesWanted(5.3, false)).toBe(false)
  expect(groundSourcesWanted(6.1, false)).toBe(false)
  expect(groundSourcesWanted(6.2, false)).toBe(true)
  expect(groundSourcesWanted(5.9, true)).toBe(true)
  expect(groundSourcesWanted(5.6, true)).toBe(false)
  expect(groundSourcesWanted(12, false)).toBe(true)
})

test('airspaceCountriesInView: every country on a zoomed out map, while the heavy files stay behind the zoom limit', () => {
  const all = ['at', 'be', 'de', 'dk', 'se']
  const view = approxViewBounds({ lat: 51.5, lng: 11 }, 4.5, 411, 914)
  expect(airspaceCountriesInView(all, view, 4.5)).toEqual(all)
  expect(countriesInScope({ served: all, view, zoom: 4.5, home: 'se' })).toEqual(['se'])
  expect(airspaceCountriesInView(all, view, 3.9)).toEqual([])
  expect(airspaceCountriesInView(all, null, 8)).toEqual([])
  expect(airspaceCountriesInView(all, approxViewBounds({ lat: 59, lng: 15 }, 9, 411, 914), 9)).toEqual(['se'])
})
