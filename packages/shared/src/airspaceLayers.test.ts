import { describe, it, expect } from 'vitest'
import { unavailableAirspaceLayers } from './airspaceLayers'

const m = (classes?: Record<string, string[]>) => ({ generated_at: 'x', countries: {}, files: {}, airspace_classes: classes })

describe('optional airspace layers by country', () => {
  it('hides a layer no selected country has, shows it when one has', () => {
    const man = m({ se: ['CTR', 'GLDR'], de: ['CTR', 'NRA', 'LFA'] })
    expect([...unavailableAirspaceLayers(man, ['se'])].sort()).toEqual(['lfa', 'model', 'nra', 'para'])
    expect([...unavailableAirspaceLayers(man, ['se', 'de'])].sort()).toEqual(['model', 'para'])
    // Denmark publishes parachute drop zones (class PARA): the switch is offered there
    expect([...unavailableAirspaceLayers(m({ dk: ['C', 'PARA'] }), ['dk'])].sort()).toEqual(['glider', 'lfa', 'model', 'nra'])
  })
  it('never hides the restricted / TRA switch, which also draws TSAs', () => {
    expect(unavailableAirspaceLayers(m({ dk: ['C', 'TSA'] }), ['dk']).has('restricted')).toBe(false)
    expect(unavailableAirspaceLayers(m({ dk: ['C'] }), ['dk']).has('restricted')).toBe(false)
  })
  it('errs on showing: no manifest, no class list, or no entry for the selected countries', () => {
    expect(unavailableAirspaceLayers(null, ['se']).size).toBe(0)
    expect(unavailableAirspaceLayers(m(undefined), ['se']).size).toBe(0)
    expect(unavailableAirspaceLayers(m({ de: ['CTR'] }), ['se']).size).toBe(0)
    expect(unavailableAirspaceLayers(m({ de: ['CTR'] }), []).size).toBe(0)
  })
  it('mixed selection: a country without an entry keeps every switch', () => {
    expect(unavailableAirspaceLayers(m({ se: ['CTR'] }), ['se', 'de']).size).toBe(0)
    expect(unavailableAirspaceLayers(m({ de: ['CTR'] }), ['se', 'de']).size).toBe(0)
  })
})
