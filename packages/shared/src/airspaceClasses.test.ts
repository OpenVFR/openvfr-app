import { describe, it, expect } from 'vitest'
import {
  AIRSPACE_COLORS, airspaceDisplayClass, controlledStyle, isClasslessControlled, isControlledLayerClass,
  isTemporaryReserved, needsClearance,
} from './airspaceColors'

describe('temporary segregated areas (TSA)', () => {
  it('are temporary reserved areas like a TRA', () => {
    expect(isTemporaryReserved('TSA')).toBe(true)
    expect(isTemporaryReserved('TRA')).toBe(true)
    expect(isTemporaryReserved('R')).toBe(false)
    expect(airspaceDisplayClass('', 'TSA')).toBe('TSA')
    expect(needsClearance('TSA')).toBe(false)
    expect(isControlledLayerClass('TSA')).toBe(false)
  })
})

describe('controlled airspace of unknown class (class = type)', () => {
  it('is recognised for CTR, TMA and CTA only', () => {
    expect(['CTR', 'TMA', 'CTA'].every(isClasslessControlled)).toBe(true)
    expect(['C', 'D', 'G', 'R', 'TRA', 'RMZ', 'ATZ', ''].some(isClasslessControlled)).toBe(false)
  })
  it('is drawn on the controlled layers and assumed to need a clearance', () => {
    expect(isControlledLayerClass('CTR')).toBe(true)
    expect(isControlledLayerClass('TMA')).toBe(true)
    expect(needsClearance('CTR')).toBe(true)
    expect(needsClearance('CTA')).toBe(true)
    expect(needsClearance('C')).toBe(true)
    expect(needsClearance('E')).toBe(false)
    expect(needsClearance('G')).toBe(false)
  })
  it('a record with an empty class and a controlled type is filed under its type', () => {
    expect(airspaceDisplayClass('', 'CTR')).toBe('CTR')
    expect(airspaceDisplayClass('', 'RMZ')).toBe('')
    expect(airspaceDisplayClass('D', 'D')).toBe('R')
    expect(airspaceDisplayClass('D', 'CTR')).toBe('D')
  })
  it('gets the neutral controlled colour with an inset band, never a class colour', () => {
    const ctr = controlledStyle('CTR', 'CTR')
    expect(ctr.border).toBe(AIRSPACE_COLORS.unknownCtlBorder)
    expect(ctr.mapFill).toBe(AIRSPACE_COLORS.unknownCtlFill)
    expect(ctr.band).toBe(1)
    const tma = controlledStyle('TMA', 'TMA')
    expect(tma.border).toBe(AIRSPACE_COLORS.unknownCtlBorder)
    expect(tma.mapFill).not.toBe(AIRSPACE_COLORS.unknownCtlFill)   // near-clear like other TMA/CTA
    expect(controlledStyle('TMA', 'TMA').border).not.toBe(controlledStyle('G', 'TMA').border)
  })
})
