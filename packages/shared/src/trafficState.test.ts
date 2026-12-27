import { describe, it, expect } from 'vitest'
import { trafficOnGround, trafficAltitudeM, trafficDeviceLabel, trafficNetworkLabel, trafficAircraftLabel } from './trafficState'

describe('trafficOnGround', () => {
  it('trusts the ground flag while slow', () => {
    expect(trafficOnGround(true, 12)).toBe(true)
    expect(trafficOnGround(true, null)).toBe(true)
  })
  it('a slow flyer wrongly reported on ground is airborne', () => {
    expect(trafficOnGround(true, 55)).toBe(false)
  })
  it('never on ground without the flag', () => {
    expect(trafficOnGround(false, 0)).toBe(false)
  })
})

describe('trafficAltitudeM', () => {
  it('prefers GNSS altitude over pressure altitude', () => {
    expect(trafficAltitudeM(-107, 60)).toBe(60)
    expect(trafficAltitudeM(300, null)).toBe(300)
    expect(trafficAltitudeM(300, undefined)).toBe(300)
    expect(trafficAltitudeM(null, null)).toBe(null)
  })
})

describe('traffic labels', () => {
  it('device from the address, network from the source', () => {
    expect(trafficDeviceLabel('ogn-dda5ba')).toBe('FLARM')
    // ADS-B relayed by an OGN station: still ADS-B, credited to OGN.
    expect(trafficDeviceLabel('4ab569')).toBe('ADS-B')
    expect(trafficNetworkLabel('ogn')).toBe('Open Glider Network')
    expect(trafficNetworkLabel('opensky')).toBe('OpenSky Network')
  })
})

import { isOwnTraffic, trafficUrgency } from './trafficState'
it('traffic is judged by distance alone when own altitude is unknown', () => {
  expect(trafficUrgency(0.5, null)).toBe(3)
  expect(trafficUrgency(0.5, 3000)).toBe(0)
  expect(trafficUrgency(1.5, 900)).toBe(2)
})
it('knows the own aircraft by its address or its registration', () => {
  expect(isOwnTraffic({ icao24: '4ab123', callsign: null }, { modeSHex: '4AB123' })).toBe(true)
  expect(isOwnTraffic({ icao24: 'ffffff', callsign: 'SEABC ' }, { registration: 'SE-ABC' })).toBe(true)
  expect(isOwnTraffic({ icao24: 'ffffff', callsign: 'SEABD' }, { registration: 'SE-ABC', modeSHex: '' })).toBe(false)
  expect(isOwnTraffic({ icao24: 'ffffff', callsign: null }, { registration: '' })).toBe(false)
})

it('trafficAircraftLabel: the type code only when the model does not say it', () => {
  expect(trafficAircraftLabel('Airbus A350-941', 'A359')).toBe('Airbus A350-941 (A359)')
  expect(trafficAircraftLabel('Diamond DA-42', 'DA42')).toBe('Diamond DA-42')
  expect(trafficAircraftLabel(null, 'A359')).toBe('A359')
  expect(trafficAircraftLabel(undefined, undefined)).toBeNull()
})
