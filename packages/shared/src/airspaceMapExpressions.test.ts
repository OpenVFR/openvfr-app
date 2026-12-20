import { describe, it, expect } from 'vitest'
import {
  AIRSPACE_LABEL_TEXT_FIELD, AIRSPACE_RESTRICTED_LABEL_TEXT_FIELD, RESTRICTED_FILTER, RESTRICTED_ONLY_FILTER, TEMPORARY_RESERVED_FILTER, controlledFilter,
} from './airspaceMapExpressions'
import { evalMapExpression, filterDraws } from './testing/evalMapExpression'
import { iosUnsafeCaseConditions } from './iosSafeExpression'

const f = (cls: string, type: string, extra: Record<string, unknown> = {}) => ({ class: cls, type, name: `X ${type}`, lower: 'SFC', upper: '2000', ...extra })

describe('controlled-airspace layer filters', () => {
  it('draw ICAO classes A-F by kind, as before', () => {
    expect(filterDraws(controlledFilter('ctr'), f('D', 'CTR'))).toBe(true)
    expect(filterDraws(controlledFilter('tma'), f('D', 'CTR'))).toBe(false)
    expect(filterDraws(controlledFilter('tma'), f('C', 'TMA'))).toBe(true)
    expect(filterDraws(controlledFilter('tma'), f('E', 'CTA'))).toBe(true)
  })
  it('draw controlled airspace whose source had no class (class = type)', () => {
    expect(filterDraws(controlledFilter('ctr'), f('CTR', 'CTR'))).toBe(true)
    expect(filterDraws(controlledFilter('tma'), f('TMA', 'TMA'))).toBe(true)
    expect(filterDraws(controlledFilter('tma'), f('CTA', 'CTA'))).toBe(true)
    expect(filterDraws(controlledFilter('tma'), f('CTR', 'CTR'))).toBe(false)
  })
  it('leave class G, zones, danger areas and restricted areas to their own layers', () => {
    for (const k of ['ctr', 'tma'] as const) {
      expect(filterDraws(controlledFilter(k), f('G', 'RMZ'))).toBe(false)
      expect(filterDraws(controlledFilter(k), f('D', 'D'))).toBe(false)
      expect(filterDraws(controlledFilter(k), f('R', 'R'))).toBe(false)
      expect(filterDraws(controlledFilter(k), f('TRA', 'TRA'))).toBe(false)
    }
  })
})

describe('controlled-airspace label', () => {
  const label = (cls: string, type: string) => evalMapExpression(AIRSPACE_LABEL_TEXT_FIELD, f(cls, type))
  it('shows the class, CTRs prefixed', () => {
    expect(label('D', 'CTR')).toBe('CTR D SFC-2000')
    expect(label('C', 'TMA')).toBe('C SFC-2000')
  })
  it('says "unknown class" instead of repeating the type as a class', () => {
    expect(label('CTR', 'CTR')).toBe('CTR unknown class SFC-2000')
    expect(label('TMA', 'TMA')).toBe('TMA unknown class SFC-2000')
    expect(label('CTA', 'CTA')).toBe('CTA unknown class SFC-2000')
  })
  it('is safe for MapLibre iOS (no compound condition in a multi-branch case)', () => {
    expect(iosUnsafeCaseConditions(AIRSPACE_LABEL_TEXT_FIELD)).toEqual([])
  })
})

describe('restricted layers: TSA drawn like TRA', () => {
  it('the restricted filters draw R, TRA, TSA and danger areas, nothing controlled', () => {
    for (const [c, t] of [['R', 'R'], ['TRA', 'TRA'], ['TSA', 'TSA'], ['D', 'D']]) expect(filterDraws(RESTRICTED_FILTER, f(c, t))).toBe(true)
    expect(filterDraws(RESTRICTED_ONLY_FILTER, f('TSA', 'TSA'))).toBe(true)
    expect(filterDraws(RESTRICTED_ONLY_FILTER, f('D', 'D'))).toBe(false)
    expect(filterDraws(RESTRICTED_FILTER, f('D', 'CTR'))).toBe(false)
    expect(filterDraws(TEMPORARY_RESERVED_FILTER, f('TSA', 'TSA'))).toBe(true)
    expect(filterDraws(TEMPORARY_RESERVED_FILTER, f('R', 'R'))).toBe(false)
  })
  it('the label shows the name, and the type for a TSA', () => {
    const label = (cls: string, name: string) => evalMapExpression(AIRSPACE_RESTRICTED_LABEL_TEXT_FIELD, f(cls, cls, { name, lower: 'FL125', upper: 'FL195' }))
    expect(label('TRA', 'ESTRA80')).toBe('ESTRA80  ·  FL125 – FL195')
    expect(label('TSA', 'EK TEST')).toBe('EK TEST  ·  TSA  ·  FL125 – FL195')
    expect(iosUnsafeCaseConditions(AIRSPACE_RESTRICTED_LABEL_TEXT_FIELD)).toEqual([])
  })
})
