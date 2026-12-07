import { describe, it, expect } from 'vitest'
import { planAutoSave, expiredOnDevice, pruneAutoSaved, routeNotOnDevice, airacNoticeText, agoText, AUTO_SAVED_KEEP_MS, type DeviceCountryAviation } from './deviceAviationData'
import { airacIdentToMs } from './airac'

const served = ['se', 'dk', 'de', 'at']
const dev = (country: string, o: Partial<DeviceCountryAviation> = {}): DeviceCountryAviation =>
  ({ country, onDevice: true, updateAvailable: false, cycle: null, ...o })

describe('planAutoSave', () => {
  it('saves missing safety countries, served only', () => {
    expect(planAutoSave({ safety: ['se', 'dk', 'cz'], device: [dev('se')], served, flightActive: false }))
      .toEqual({ save: ['dk'], update: [] })
  })
  it('a country with incomplete files counts as missing', () => {
    expect(planAutoSave({ safety: ['dk'], device: [dev('dk', { onDevice: false })], served, flightActive: false }).save).toEqual(['dk'])
  })
  it('updates outdated stored copies on the ground, not in flight; missing ones are saved in flight too', () => {
    const device = [dev('se', { updateAvailable: true }), dev('at', { updateAvailable: true })]
    expect(planAutoSave({ safety: ['se', 'dk'], device, served, flightActive: false })).toEqual({ save: ['dk'], update: ['at', 'se'] })
    expect(planAutoSave({ safety: ['se', 'dk'], device, served, flightActive: true })).toEqual({ save: ['dk'], update: [] })
  })
  it('never updates a country no longer served', () => {
    expect(planAutoSave({ safety: [], device: [dev('no', { updateAvailable: true })], served, flightActive: false }).update).toEqual([])
  })
})

describe('expiredOnDevice', () => {
  it('flags a stored cycle that has ended, by date only', () => {
    const start2602 = airacIdentToMs('2602')!
    const device = [dev('se', { cycle: '2601' }), dev('dk', { cycle: '2602' }), dev('de'), dev('at', { onDevice: false, cycle: '2501' })]
    expect(expiredOnDevice(device, start2602 + 86_400_000)).toEqual([{ country: 'se', cycle: '2601' }])
  })
})

describe('pruneAutoSaved', () => {
  const now = 1_000 * AUTO_SAVED_KEEP_MS
  it('removes auto-saved countries unseen for longer than the keep time, keeps user ones and safety ones', () => {
    const r = pruneAutoSaved({
      lastSeen: { dk: now - AUTO_SAVED_KEEP_MS - 1, de: now - 1000, at: now - AUTO_SAVED_KEEP_MS - 1 },
      autoSaved: ['dk', 'de', 'at', 'se'], user: ['se'], safety: ['at'], now,
    })
    expect(r.remove).toEqual(['dk'])
    expect(r.lastSeen).toEqual({ de: now - 1000, at: now })
  })
  it('an auto-saved country without a record starts its clock now', () => {
    expect(pruneAutoSaved({ lastSeen: {}, autoSaved: ['dk'], user: [], safety: [], now })).toEqual({ remove: [], lastSeen: { dk: now } })
  })
})

describe('routeNotOnDevice', () => {
  it('keeps route order', () => {
    expect(routeNotOnDevice(['dk', 'se', 'de'], [dev('se'), dev('de', { onDevice: false })])).toEqual(['dk', 'de'])
  })
})

describe('airacNoticeText', () => {
  const now = 10 * 86_400_000
  it('is empty with nothing to say', () => {
    expect(airacNoticeText([], [], '2601', null, now)).toBe('')
  })
  it('words published and stored data with the last check', () => {
    expect(airacNoticeText([{ country: 'se', cycle: '2512' }], [], '2601', now, now))
      .toBe('Airspace data outdated — SE AIRAC 2512 (current 2601). Verify against official AIP.')
    expect(airacNoticeText([], [{ country: 'dk', cycle: '2512' }], '2601', now - 3 * 86_400_000, now))
      .toBe('Stored airspace expired — DK AIRAC 2512 (current 2601; last checked 3 d ago). Verify against official AIP.')
    expect(airacNoticeText([], [{ country: 'dk', cycle: '2512' }], '2601', null, now)).toContain('never checked online')
  })
  it('agoText steps', () => {
    expect(agoText(now - 60_000, now)).toBe('just now')
    expect(agoText(now - 30 * 60_000, now)).toBe('30 min ago')
    expect(agoText(now - 5 * 3_600_000, now)).toBe('5 h ago')
  })
})
