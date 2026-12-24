import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NotamItem } from './fetchNotam'
import { clearAerodromeNotamCache } from './notamAvailability'
import { plannedPeriod } from './notamPeriod'
import { notamsValidDuring } from './notamValidity'
import { fetchCardNotams, getNotamView, nowNotamsNote, periodLabel, setPlannedPeriod, setShowNow, shownPeriod, subscribeNotamView } from './notamView'

const at = (iso: string) => Date.parse(iso)
const ETA = [at('2026-12-25T10:00:00Z'), at('2026-12-25T10:38:40Z')]
const P = plannedPeriod(ETA)!
const n = (id: string, effective: string | null, expires: string | null) => ({ id, nmsId: id, text: 'AD CLSD', effective, expires }) as unknown as NotamItem

describe('period', () => {
  it('is the flight with its margins, and labelled with its day', () => {
    expect(periodLabel(P.window)).toBe('Fri 25 Dec 09:00–12:39Z')
    expect(periodLabel({ fromMs: at('2026-12-25T22:00:00Z'), toMs: at('2026-12-26T01:30:00Z') })).toBe('Fri 25 Dec 22:00–Sat 26 Dec 01:30Z')
    expect(plannedPeriod(null)).toBeNull()
  })
  it('keeps NOTAMs that touch the window, and those with unreadable dates', () => {
    const list = [n('before', '2026-12-24T00:00:00Z', '2026-12-25T08:00:00Z'), n('in', '2026-12-25T12:00:00Z', null), n('after', '2026-12-25T13:00:00Z', null), n('odd', 'x', 'PERM')]
    expect(notamsValidDuring(list, P.window).map(x => x.id)).toEqual(['in', 'odd'])
  })
})

describe('view', () => {
  afterEach(() => setPlannedPeriod(null))
  it('shows the planned flight, now on request, and forgets that choice with the plan', () => {
    const l = vi.fn(); const off = subscribeNotamView(l)
    expect(shownPeriod(getNotamView())).toBeNull()
    setShowNow(true)                             // nothing planned: nothing to choose
    expect(getNotamView().showNow).toBe(false)
    setPlannedPeriod(P)
    expect(shownPeriod(getNotamView())).toBe(P)
    setPlannedPeriod(plannedPeriod(ETA))         // same times: no change
    expect(l).toHaveBeenCalledTimes(1)
    setShowNow(true)
    expect(shownPeriod(getNotamView())).toBeNull()
    setPlannedPeriod(null); setPlannedPeriod(P)
    expect(shownPeriod(getNotamView())).toBe(P)
    off()
  })
})

describe('fetchCardNotams', () => {
  beforeEach(() => clearAerodromeNotamCache())
  afterEach(() => vi.unstubAllGlobals())
  const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body })

  it('loads the list for now and the one for the planned flight', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => ok({ window: {}, notams: u.includes('from=2026-12-25T09') ? [n('p', null, null), n('late', '2026-12-25T12:50:00Z', null)] : [n('now', null, null)] })))
    const r = await fetchCardNotams('ESMS', P, 'https://x')
    expect(r.now.notams.map(x => x.id)).toEqual(['now'])
    expect(r.shown.notams.map(x => x.id)).toEqual(['p'])
    expect((await fetchCardNotams('ESMS', null, 'https://x')).shown.notams.map(x => x.id)).toEqual(['now'])
  })
  it('an older server still gives the list for now, but none for the planned flight', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok({ notams: [n('now', null, null)] })))
    const r = await fetchCardNotams('ESMS', P, 'https://x')
    expect(r.now).toMatchObject({ unavailable: false, notams: [{ id: 'now' }] })
    expect(r.shown).toMatchObject({ unavailable: true, notams: [] })
  })
  it('says so when only the list for now failed', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn(async (u: string) => (u.includes('from=2026-12-25T09') ? ok({ window: {}, notams: [] }) : { ok: false, status: 500, json: async () => ({}) })))
    const p = fetchCardNotams('ESMS', P, 'https://x')
    await vi.runAllTimersAsync()
    const r = await p
    vi.useRealTimers()
    expect(r.shown.unavailable).toBe(false)
    expect(nowNotamsNote(r)).toMatch(/could not be loaded: a closure now is not shown/)
    expect(nowNotamsNote({ ...r, now: { ...r.now, fetchedAt: 0 } }, 600_000)).toMatch(/from 10 min ago/)
    expect(nowNotamsNote({ now: r.now, shown: r.now })).toBeNull()
  })
})
