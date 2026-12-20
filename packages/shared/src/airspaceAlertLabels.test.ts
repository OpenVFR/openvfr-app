import { describe, it, expect } from 'vitest'
import { airspaceAlertBadge, airspaceNoticeBadge } from './airspaceAlertLabels'

describe('airspace alert badges', () => {
  it('keep the existing wording', () => {
    expect(airspaceAlertBadge({ cls: 'R', type: 'D' })).toBe('DANGER')
    expect(airspaceAlertBadge({ cls: 'TRA', type: 'TRA' })).toBe('TEMP RESERVED')
    expect(airspaceAlertBadge({ cls: 'C', type: 'TMA' })).toBe('CLASS C')
    expect(airspaceAlertBadge({ cls: 'D', type: 'CTR' })).toBe('CTR D')
    expect(airspaceNoticeBadge('C', 'TMA')).toBe('Class C')
    expect(airspaceNoticeBadge('', 'ATZ')).toBe('ATZ')
  })
  it('name a TSA as such, with TRA severity elsewhere', () => {
    expect(airspaceAlertBadge({ cls: 'TSA', type: 'TSA' })).toBe('TEMP SEGREGATED')
    expect(airspaceNoticeBadge('TSA', 'TSA')).toBe('TSA')
  })
  it('say "unknown class" for controlled airspace the data gives no class for', () => {
    expect(airspaceAlertBadge({ cls: 'CTR', type: 'CTR' })).toBe('CTR UNKNOWN CLASS')
    expect(airspaceAlertBadge({ cls: 'TMA', type: 'TMA' })).toBe('TMA UNKNOWN CLASS')
    expect(airspaceNoticeBadge('CTA', 'CTA')).toBe('CTA, unknown class')
  })
})
