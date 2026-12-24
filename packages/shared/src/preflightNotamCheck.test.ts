import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchNotams } from './fetchNotam'
import { closureChecks } from './routeClosures'
import { notamCheckStatus, plannedTimes } from './preflightNotamCheck'

const NOW = Date.parse('2026-12-24T14:00:00Z')
const wps = [{ lat: 58, lng: 15, name: 'ESAA' }, { lat: 59, lng: 15, name: 'ESBB' }]
const good = { unavailable: false, failed: false, fetchedAt: NOW }
const none = { unavailable: false, failed: false, fetchedAt: null }
const closure = { icao: 'ESAA', roles: ['departure' as const], lat: 58, lon: 15, notams: [] }
const planned = plannedTimes({ takeoffMs: NOW + 3_600_000, ahead: true, nowMs: NOW, waypoints: wps, legOverrides: [] })
const status = (over: Partial<Parameters<typeof notamCheckStatus>[0]> = {}) =>
  notamCheckStatus({ signedIn: true, enabled: true, regional: good, closureCount: 1, closures: [closure], period: null, takeoffMs: null, nowMs: NOW, ...over })

describe('notam check', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('has times only for a takeoff that is ahead', () => {
    expect(planned.etaMs).toHaveLength(2)
    expect(plannedTimes({ takeoffMs: NOW, ahead: false, nowMs: NOW, waypoints: wps, legOverrides: [] })).toMatchObject({ etaMs: null, period: null })
  })
  it('without one: a departure within 3 hours, each aerodrome when it would be reached', () => {
    const H = 3_600_000
    // 300 NM at 100 kt: 3 h.
    const far = [{ lat: 55, lng: 15, name: 'ESAA' }, { lat: 60, lng: 15, name: 'ESBB' }]
    const t = plannedTimes({ takeoffMs: null, ahead: false, nowMs: NOW, waypoints: far, legOverrides: [] })
    const lists = { ESAA: { notams: [], unavailable: false, fetchedAt: 1 }, ESBB: { notams: [], unavailable: false, fetchedAt: 1 } }
    const hours = closureChecks(far, null, lists, t.flight).map(c => [c.icao, ...[c.window!.fromMs, c.window!.toMs].map(ms => Math.round((ms - NOW) / H))])
    expect(hours).toEqual([['ESAA', 0, 3], ['ESBB', 2, 6]])
    expect([t.areaWindow.fromMs, Math.round((t.areaWindow.toMs - NOW) / H)]).toEqual([NOW, 6])
  })
  it('is pending until both lists are there, and only while they are asked for', () => {
    expect(status({ regional: none }).pending).toBe(true)
    expect(status({ closures: undefined }).pending).toBe(true)
    expect(status({ closures: undefined, closureCount: 0 }).pending).toBe(false)
    expect(status({ regional: none, enabled: false }).pending).toBe(false)
  })
  it('names the period only when everything was checked with current closure lists', () => {
    expect(status().periodText).toMatch(/^NOTAMs checked for a departure between now/)
    expect(status({ period: planned.period }).periodText).toMatch(/^NOTAMs checked for Thu 24 Dec/)
    expect(status({ noLookup: ['Farm strip'] }).periodText).toMatch(/Closures not checked at Farm strip: no ICAO code/)
    expect(status({ closures: [{ ...closure, notams: null }] }).periodText).toBeNull()
    expect(status({ closures: [{ ...closure, staleFromMs: 1 }] }).periodText).toBeNull()
    expect(status({ regional: { ...good, unavailable: true, fetchedAt: NOW - 600_000 } }).periodText).toMatch(/^NOTAMs checked.*list from 10 min ago\.$/)
    // Both old: the closures have their own notice, the restricted areas still get theirs.
    expect(status({ closures: [{ ...closure, staleFromMs: 1 }], regional: { ...good, unavailable: true, fetchedAt: NOW - 600_000 } }).periodText).toMatch(/^The NOTAM service.*10 min ago\.$/)
  })
  it('gives the reason: signed out, no service, or a server that only knows now', async () => {
    const failed = { unavailable: true, failed: true, fetchedAt: null }
    expect(status({ signedIn: false }).notams).toMatch(/^Sign in/)
    expect(status({ regional: failed }).notams).toMatch(/could not be reached/)
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ notams: [] }) })))
    await expect(fetchNotams('ESAA', '', undefined, undefined, { fromMs: 0, toMs: 1 })).rejects.toThrow()
    expect(status({ regional: failed, period: planned.period })).toMatchObject({ notamWindow: true, notams: expect.stringMatching(/only look up NOTAMs in force now/) })
    expect(status().periodText).toMatch(/^NOTAMs in force now were checked/)
  })
})
