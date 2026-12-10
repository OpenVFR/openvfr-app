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

  it('keeps the units of the lowest areas before sorting by service rank when capped at MAX_UNIT_ROWS', () => {
    const got = airspaceUnitFrequencies([
      area('HIGH TMA', 4500, [
        { freq_mhz: 120.1, callsign: 'HIGH ATIS', service: 'ATIS' },
        { freq_mhz: 120.2, callsign: 'HIGH APP 1', service: 'APP' },
        { freq_mhz: 120.3, callsign: 'HIGH APP 2', service: 'APP' },
      ]),
      area('LOW TIZ', 0, [
        { freq_mhz: 118.1, callsign: 'LOW INFO', service: 'FIS' },
        { freq_mhz: 118.2, callsign: 'LOW AFIS', service: 'AFIS' },
      ]),
      area('MID TMA', 1500, [
        { freq_mhz: 119.1, callsign: 'MID APP 1', service: 'APP' },
        { freq_mhz: 119.2, callsign: 'MID APP 2', service: 'APP' },
        { freq_mhz: 119.3, callsign: 'MID ACC', service: 'ACC' },
      ]),
    ], 100)
    // 2 from LOW TIZ + 3 from MID TMA + 1 (highest-ranked: ATIS) from HIGH TMA = 6 rows, then sorted by service rank.
    expect(got).toHaveLength(6)
    expect(got.map((g) => g.callsign)).toEqual([
      'HIGH ATIS',
      'LOW AFIS',
      'MID APP 1',
      'MID APP 2',
      'LOW INFO',
      'MID ACC',
    ])
  })
})
