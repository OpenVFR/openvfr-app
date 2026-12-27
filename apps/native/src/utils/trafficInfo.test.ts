import { expect, it } from 'vitest'
import { trafficFeatureInfo } from './trafficInfo'

const base = { icao24: '4aca67', iconId: 'x', callsign: 'SAS979', altFt: 6373, speedKts: 280, trackDeg: 114, vertFpm: 2562, category: 5, source: 'opensky', onGround: false }

it('shows registration and aircraft when the server knows them', () => {
  const f = trafficFeatureInfo({ ...base, registration: 'SE-RSG', typeCode: 'A359', model: 'Airbus A350-941' }, [12, 55])
  expect(f.name).toBe('SAS979')
  expect(f.subtitle).toBe('SE-RSG · ICAO 4ACA67')
  expect(f.rows.find(r => r.label === 'Aircraft')).toEqual({ label: 'Aircraft', value: 'Airbus A350-941 (A359)', plain: true })
})

it('is unchanged without them (unknown aircraft, older server)', () => {
  const f = trafficFeatureInfo({ ...base, registration: null, typeCode: null, model: null }, [12, 55])
  expect(f.subtitle).toBe('ICAO 4ACA67')
  expect(f.rows.some(r => r.label === 'Aircraft')).toBe(false)
  expect(trafficFeatureInfo({ ...base, callsign: null }, [12, 55]).subtitle).toBe('Traffic')
})
