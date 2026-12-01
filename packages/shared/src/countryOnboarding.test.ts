import { describe, it, expect } from 'vitest'
import { countryOfferDue, countryPick } from './countryOnboarding'
import { claimModal, isModalClaimed, subscribeModalGate } from './modalGate'

const two = [{ code: 'se', name: 'Sweden' }, { code: 'no', name: 'Norway' }]

describe('countryOfferDue', () => {
  it('is due for a new pilot when several countries are served', () => {
    expect(countryOfferDue({ loaded: true, chosen: false, available: two })).toBe(true)
  })
  it('not before the stored selection is read', () => {
    expect(countryOfferDue({ loaded: false, chosen: false, available: two })).toBe(false)
  })
  it('not once a country was chosen', () => {
    expect(countryOfferDue({ loaded: true, chosen: true, available: two })).toBe(false)
  })
  it('not with one country or no list', () => {
    expect(countryOfferDue({ loaded: true, chosen: false, available: [two[0]] })).toBe(false)
    expect(countryOfferDue({ loaded: true, chosen: false, available: null })).toBe(false)
  })
})

describe('modalGate', () => {
  it('is claimed until every holder releases', () => {
    let calls = 0
    const off = subscribeModalGate(() => { calls++ })
    const a = claimModal(), b = claimModal()
    expect(isModalClaimed()).toBe(true)
    a(); expect(isModalClaimed()).toBe(true)
    b(); b(); expect(isModalClaimed()).toBe(false)
    expect(calls).toBe(4)
    off()
  })
})

describe('countryPick', () => {
  it('prefers the pilot, then the device region, then the active country', () => {
    expect(countryPick(['no'], 'se', ['dk'])).toEqual(['no'])
    expect(countryPick(null, 'se', ['dk'])).toEqual(['se'])
    expect(countryPick(null, null, ['dk'])).toEqual(['dk'])
  })
})
