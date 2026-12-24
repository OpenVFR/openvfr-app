import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NotamItem } from './fetchNotam'
import { clearAerodromeNotamCache } from './notamAvailability'
import { computeWarnings } from './preflightWarnings'
import { closureChecks, closurePoints, fetchClosureNotams, type ClosureCheck, type ClosureRole } from './routeClosures'
import type { VirtualRadarProfile } from './virtualRadarCalc'

const A = { lat: 58, lng: 15, name: 'ESAA' }
const B = { lat: 59, lng: 15, name: 'ESBB' }
const NOW = Date.parse('2026-11-10T12:00:00Z')

const closed = (over: Partial<NotamItem> = {}) => ({
  id: 'A1/26', nmsId: 'x', text: 'AD CLSD', effective: '2026-11-01T00:00:00Z', expires: '2026-11-10T18:00:00Z',
  qCode: 'QFALC', polygon: null, lat: 59, lon: 15, radiusNm: 5, icao: null, ...over,
}) as unknown as NotamItem

describe('closurePoints', () => {
  it('takes departure, fuel stops, destination and alternate, not plain waypoints or strips without a code', () => {
    const pts = closurePoints(
      [A, { lat: 58.2, lng: 15, name: 'ESXX' }, { lat: 58.5, lng: 15, name: 'ESFF', fuelStop: true }, { lat: 59, lng: 15, name: 'Farm strip' }],
      { icao: 'ESCC', lat: 59.5, lng: 15 },
    )
    expect(pts.map(p => [p.icao, p.roles])).toEqual([['ESAA', ['departure']], ['ESFF', ['fuel stop']], ['ESCC', ['alternate']]])
    expect(pts[1]!.focusNm).toBeCloseTo(30, 0)
    expect(pts[2]!.focusNm).toBeUndefined()
  })
  it('lists an aerodrome once, with every role', () => {
    expect(closurePoints([A, B, A], { icao: 'ESAA', lat: 58, lng: 15 }).map(p => [p.icao, p.roles]))
      .toEqual([['ESAA', ['departure', 'destination', 'alternate']]])
  })
  it('needs a route', () => expect(closurePoints([A], null)).toEqual([]))
})

describe('fetchClosureNotams', () => {
  beforeEach(() => { clearAerodromeNotamCache(); vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
  const down = { ok: false, status: 503, json: async () => ({}) }

  it('asks for the window, and marks an aerodrome that failed as null', async () => {
    const f = vi.fn(async (url: string) => (url.includes('ESBB') ? down : { ok: true, status: 200, json: async () => ({ notams: [], window: {} }) }))
    vi.stubGlobal('fetch', f)
    const p = fetchClosureNotams(['ESAA', 'ESBB'], { fromMs: NOW, toMs: NOW + 3_600_000 }, 'https://x')
    await vi.runAllTimersAsync()
    expect(await p).toEqual({ ESAA: [], ESBB: null })
    expect(f.mock.calls[0]![0]).toBe('https://x/api/notam?icao=ESAA&from=2026-11-10T12%3A00%3A00.000Z&to=2026-11-10T13%3A00%3A00.000Z')
  })
  it('a server that ignores the window has not checked it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ notams: [] }) })))
    await expect(fetchClosureNotams(['ESAA'], null, 'https://x')).rejects.toThrow()
  })
  it('throws when nothing could be loaded', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => down))
    const p = expect(fetchClosureNotams(['ESAA'], null, 'https://x')).rejects.toThrow()
    await vi.runAllTimersAsync()
    await p
  })
})

describe('closureChecks with planned times', () => {
  const H = 3_600_000
  it('checks each use of an aerodrome at its own time', () => {
    const c = closureChecks([A, B, A], { icao: 'ESCC', lat: 59, lng: 15 }, { ESAA: [], ESBB: [], ESCC: null }, [NOW, NOW + H, NOW + 6 * H])
    expect(c.map(x => [x.icao, x.roles[0], (x.window!.fromMs - NOW) / H, (x.window!.toMs - NOW) / H])).toEqual([
      ['ESAA', 'departure', -1, 1], ['ESAA', 'destination', 5, 8], ['ESCC', 'alternate', 6, 8]])
    expect(c[2]!.notams).toBeNull()
    expect(c[1]!.focusNm).toBeCloseTo(120, 0)
  })
})

describe('closure warnings', () => {
  const profile = { totalNm: 60, altitudeProfile: [{ distNm: 0, altFt: 3000 }], airspaceBands: [], obstacles: [], landmarks: [] } as unknown as VirtualRadarProfile
  const check = (notams: NotamItem[] | null, roles: ClosureRole[] = ['destination']): ClosureCheck => ({ icao: 'ESBB', roles, lat: 59, lon: 15, focusNm: 60, notams })
  const run = (...closures: ClosureCheck[]) => computeWarnings(profile, [], undefined, [A, B], [{}], undefined, false, undefined, undefined, { closures, nowMs: NOW })

  it('a closed destination is serious and names the NOTAM', () => {
    expect(run(check([closed()]))).toMatchObject([{
      level: 'danger', code: 'aerodrome-closed', title: 'ESBB (destination) closed by NOTAM',
      detail: 'Closed until 18:00Z. NOTAM A1/26: AD CLSD', focusNm: 60,
    }])
  })
  it('a restriction, unreadable times and a closed alternate are cautions', () => {
    expect(run(check([closed({ text: 'AD CLSD EXC FOR AMBULANCE FLIGHTS' })]))).toMatchObject([{ level: 'warn', title: 'ESBB (destination) restricted by NOTAM' }])
    expect(run(check([closed({ icao: { schedule: 'WHEN RAINING' } as NotamItem['icao'] })]))).toMatchObject([{ level: 'warn', title: 'ESBB (destination) may be closed by NOTAM' }])
    expect(run(check([closed()], ['alternate']))).toMatchObject([{ level: 'warn' }])
  })
  it('a runway closure or a later closure is not one', () => {
    expect(run(check([closed({ qCode: 'QMRLC', text: 'RWY 09/27 CLSD' }), closed({ effective: '2026-11-10T17:00:00Z' })]))).toEqual([])
  })
  it('says so when the NOTAMs did not load', () => {
    expect(run(check(null))).toMatchObject([{ level: 'info', code: 'closures-unavailable', detail: expect.stringContaining('ESBB') }])
  })
})
