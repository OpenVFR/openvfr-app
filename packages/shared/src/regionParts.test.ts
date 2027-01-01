import { describe, expect, it } from 'vitest'
import { countriesForPoint } from './countryScope'
import { countryAt } from './countryShapes'
import { notamRegionsFor, parseRegionsParam, regionsForIcaos } from './notamRegionScope'
import { regionFromIcao } from './preflightPrompts'
import { EUROPEAN_REGIONS, REGION_PARTS } from './regions'

// Luxembourg is served as part of Belgium. Before, a position at Echternach counted for Luxembourg (not served) and Germany only,
// so Belgium's file, which holds Luxembourg's airspace, was not loaded for the alerts.
describe('Luxembourg is part of Belgium', () => {
  const ECHTERNACH = { lat: 49.81, lng: 6.42 }
  it('counts for Belgium everywhere in the country', () => {
    for (const [lat, lng] of [[49.61, 6.13], [49.81, 6.4], [49.5, 6.3], [50.1, 6.05]] as const) {
      expect(countryAt(lat, lng)).toBe('be')
      expect(countriesForPoint(lat, lng, ['be', 'de'])).toContain('be')
    }
  })
  it('gives its NOTAMs with Belgium, and to an older app that asks for lu', () => {
    expect(notamRegionsFor({ selected: [], position: ECHTERNACH })).toEqual(['be'])
    expect(regionsForIcaos(['ELLX'])).toEqual(['be'])
    expect(regionFromIcao('ELLX')).toBe('be')
    expect(parseRegionsParam('lu,be,de')).toEqual(['be', 'de'])
  })
  it('a part is no region of its own, and its region exists', () => {
    const codes = EUROPEAN_REGIONS.map((r) => r.code)
    for (const [part, whole] of Object.entries(REGION_PARTS)) {
      expect(codes).not.toContain(part)
      expect(codes).toContain(whole)
    }
  })
})
