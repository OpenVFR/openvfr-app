import { describe, it, expect } from 'vitest'
import { waypointTypeLabel, aerodromeTypeLabel, navaidSubtitle, navaidBaseRows, isNdbType } from './waypointLabels'

describe('type labels spell the codes out', () => {
  it('waypoints', () => {
    expect(waypointTypeLabel('RP')).toBe('VFR Reporting Point')
    expect(waypointTypeLabel('MRP')).toBe('Mandatory Reporting Point')
    expect(waypointTypeLabel(undefined)).toBe('Waypoint')
  })
  it('aerodromes', () => {
    expect(aerodromeTypeLabel('AD')).toBe('Aerodrome')
    expect(aerodromeTypeLabel('HP')).toBe('Heliport')
  })
})

describe('navaids', () => {
  it('the line under the name: what it is and its identifier', () => {
    expect(navaidSubtitle({ navaid_type: 'DVOR', has_dme: true, id: 'SUP' })).toBe('VOR/DME · SUP')
    expect(navaidSubtitle({ navaid_type: 'VOR', has_dme: false, id: 'XYZ' })).toBe('VOR · XYZ')
    expect(navaidSubtitle({ navaid_type: 'NDB', id: 'ABC' })).toBe('NDB · ABC')
    expect(navaidSubtitle({ navaid_type: 'DVOR/DME', id: 'KAL' })).toBe('VOR/DME · KAL')
  })
  it('NDBs and homers are told apart from the VOR types', () => {
    expect(isNdbType('NDB')).toBe(true)
    expect(isNdbType('HOMER')).toBe(true)
    expect(isNdbType('DVOR/DME')).toBe(false)
    expect(isNdbType(undefined)).toBe(false)
  })
  it('rows: the frequency only (a DME is in the subtitle)', () => {
    expect(navaidBaseRows({ freq_str: '113.00 MHz' })).toEqual([{ label: 'Frequency', value: '113.00 MHz' }])
    expect(navaidBaseRows({})).toEqual([])
  })
})
