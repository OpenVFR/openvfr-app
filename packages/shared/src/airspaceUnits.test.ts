import { describe, it, expect } from 'vitest'
import { airspaceUnitFrequencies } from './airspaceUnits'
import type { AirspaceQueryFeature } from './airspaceQuery'

const area = (name: string, lower_ft: number, freqs: { freq_mhz: number; callsign: string; service: string }[]): AirspaceQueryFeature => ({
  class: 'C', type: 'TMA', name, upper: 'FL095', lower: `${lower_ft} ft MSL`, upper_ft: 9500, lower_ft, frequencies: freqs,
})

describe('airspaceUnitFrequencies', () => {
  it('keeps the AIP condition and puts the tower before the approach', () => {
    const got = airspaceUnitFrequencies([
      area('SECTOR', 1500, [{ freq_mhz: 134.555, callsign: 'SÅTENÄS APPROACH', service: 'APP', note: 'When Såtenäs APP open' }, { freq_mhz: 122.73, callsign: 'STALLBACKA TOWER', service: 'TWR' }]),
    ], 100)
    expect(got.map((g) => [g.service, g.note])).toEqual([['TWR', undefined], ['APP', 'When Såtenäs APP open']])
  })

  it('lists the units of the areas over the aerodrome, lowest first, without its own channels or repeats', () => {
    const got = airspaceUnitFrequencies([
      area('GÖTEBORG TMA B', 2500, [{ freq_mhz: 124.68, callsign: 'GÖTEBORG APPROACH', service: 'APP' }]),
      area('GÖTEBORG TMA A', 1500, [{ freq_mhz: 124.68, callsign: 'GÖTEBORG APPROACH', service: 'APP' }, { freq_mhz: 124.205, callsign: 'GÖTEBORG APPROACH', service: 'APP' }]),
      area('SÄVE CTR', 0, [{ freq_mhz: 123.35, callsign: 'SÄVE TOWER', service: 'TWR' }]),
    ], 18, [{ freq_mhz: 123.35 }])
    expect(got.map((g) => [g.airspace, g.freq_mhz])).toEqual([['GÖTEBORG TMA A', 124.68], ['GÖTEBORG TMA A', 124.205]])
  })

  it('leaves out areas high above the aerodrome', () => {
    const got = airspaceUnitFrequencies([area('HIGH CTA', 9500, [{ freq_mhz: 128.7, callsign: 'SWEDEN CONTROL', service: 'ACC' }])], 300)
    expect(got).toEqual([])
  })
})
