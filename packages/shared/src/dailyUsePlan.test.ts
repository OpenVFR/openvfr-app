import { describe, it, expect, beforeEach } from 'vitest'
import {
  plannedActiveDesignators, plannedActiveFeatures, areaDesignator, configureDailyUsePlans, dailyUsePlanLines,
  invalidateDailyUsePlans, loadDailyUsePlans, parseDailyUsePlans, PLAN_CACHE_MS, watchDailyUsePlanAreas,
} from './dailyUsePlan'

const row = (desig: string, start_raw: string, end_raw: string, extra = {}) => ({ desig, name: 'X', upper: '2000ft', start: null as string | null, end: null as string | null, start_raw, end_raw, activity: '', info: '', section: '1. R/D', ...extra })
const FILE = {
  schema: 'openvfr.activation/1', country: 'se', source: { name: 'LFV Daily Use Plan', attribution: 'LFV' },
  plans: [
    { date: '2026-12-09', version: 2, created: '2026-12-08T17:00:00Z', areas: { ESR16: [row('ESR16', '09:00', '15:00')] } },
    { date: '2026-12-10', version: 5, created: '2026-12-10T17:57:15Z', areas: { ESR16: [row('ESR16', '09:00', '15:00'), row('ESR16', '18:00', '21:00', { activity: 'ACFT' })], ESR45: [row('ESR45', '08:00', '13 dec')] } },
    { date: '2026-12-11', version: 1, created: '2026-12-10T14:44:41Z', areas: {} },
  ],
}
const NOW = Date.parse('2026-12-10T10:00:00Z')

describe('planned active now', () => {
  const win = (desig: string, start: string, end: string, section = '1. R/D') => ({ ...row(desig, 'x', 'y', { section }), start, end })
  const plans = parseDailyUsePlans({ ...FILE, plans: [
    { date: '2026-12-10', version: 5, created: null, areas: {
      ESR16: [win('ESR16', '2026-12-10T09:00:00Z', '2026-12-10T15:00:00Z'), win('ESR16', '2026-12-10T18:00:00Z', '2026-12-10T21:00:00Z')],
      ESR47: [win('ESR47', '2026-01-01T00:00:00Z', '2026-12-31T23:59:59Z', '7. R/D H24 Active')],
      ESR22A: [{ ...row('ESR22A', 'x', 'y') }],
      ESD182: [win('ESD182', '2026-11-26T00:00:00Z', '2027-01-31T23:59:59Z')],   // a winter's laser zone: not today's news
    } },
    { date: '2026-12-11', version: 1, created: null, areas: { ESR45: [win('ESR45', '2026-12-10T00:00:00Z', '2026-12-13T23:59:59Z')] } },
  ] })
  it('marks the areas whose window contains now, not standing areas, not other days plans', () => {
    expect([...plannedActiveDesignators(plans, Date.parse('2026-12-10T10:00:00Z'))]).toEqual(['ESR16'])
    expect([...plannedActiveDesignators(plans, Date.parse('2026-12-10T16:00:00Z'))]).toEqual([])
    expect([...plannedActiveDesignators(plans, Date.parse('2026-12-10T19:00:00Z'))]).toEqual(['ESR16'])
    expect(plannedActiveDesignators(plans, Date.parse('2026-12-20T10:00:00Z')).size).toBe(0)
  })
  it('gives the polygons of the active areas', () => {
    const g = { type: 'Polygon' as const, coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] }
    const idx = [{ name: 'ESR16 KUNGSÄNGEN', designator: 'ESR16', geometry: g }, { name: 'ESR160 X', designator: 'ESR160', geometry: g }]
    expect(plannedActiveFeatures(idx, plans, Date.parse('2026-12-10T10:00:00Z')).map((f) => f.properties?.name)).toEqual(['ESR16 KUNGSÄNGEN'])
  })
})

describe('dailyUsePlan', () => {
  beforeEach(() => configureDailyUsePlans(null))

  it('reads the file, ignoring anything else', () => {
    expect(parseDailyUsePlans(FILE)).toHaveLength(3)
    expect(parseDailyUsePlans({ schema: 'other' })).toEqual([])
    expect(parseDailyUsePlans(null)).toEqual([])
    expect(parseDailyUsePlans({ ...FILE, plans: [{ date: 'x', version: 1 }, ...FILE.plans] })).toHaveLength(3)
  })

  it('finds the designator at the start of an area name', () => {
    expect(areaDesignator('ESR22A VÄTTERN')).toBe('ESR22A')
    expect(areaDesignator('ESD180 KAUNISVAARA')).toBe('ESD180')
    expect(areaDesignator('GÖTEBORG TMA')).toBeNull()
  })

  it("leads with the plan's entry for today and tomorrow, with version and source, skipping past plans", () => {
    const t = dailyUsePlanLines('ESR16 KUNGSÄNGEN', parseDailyUsePlans(FILE), NOW)!
    expect(t).toContain('Daily use plan 2026-12-10, version 5 (created 2026-12-10 17:57Z): 09:00Z–15:00Z, 18:00Z–21:00Z (ACFT)')
    expect(t).toContain('Daily use plan 2026-12-11, version 1 (created 2026-12-10 14:44Z): not listed')
    expect(t).not.toContain('2026-12-09')
    expect(t).toContain('not a clearance')
    expect(t).toContain('Source: LFV.')
  })

  it('shows a date end as printed', () => {
    expect(dailyUsePlanLines('ESR45 MARMA', parseDailyUsePlans(FILE), NOW)).toContain('from 08:00Z until 13 dec')
  })

  it('puts a date start in words and does not repeat the activity explanation', () => {
    const plans = parseDailyUsePlans({ ...FILE, plans: [{ date: '2026-12-10', version: 1, created: null, areas: { ESR22A: [row('ESR22A', '7 dec', '15:30', { activity: 'ACFT' })], ESR16: [row('ESR16', '18:00', '21:00'), row('ESR16', '08:00', '22:00', { activity: 'UAV/UAS 120m-', info: 'UAV 120m- GND' })] } }] })
    expect(dailyUsePlanLines('ESR22A X', plans, NOW)).toContain('until 15:30Z (since 7 dec) (ACFT)')
    expect(dailyUsePlanLines('ESR16 X', plans, NOW)).toContain('08:00Z–22:00Z (UAV/UAS 120m-), 18:00Z–21:00Z')
  })

  it('says nothing for other areas or without a plan', () => {
    expect(dailyUsePlanLines('GÖTEBORG TMA', parseDailyUsePlans(FILE), NOW)).toBeNull()
    expect(dailyUsePlanLines('ESR16 X', [], NOW)).toBeNull()
    expect(dailyUsePlanLines('ESR16 X', parseDailyUsePlans(FILE), Date.parse('2026-12-20T00:00:00Z'))).toBeNull()
  })

  it('loads through the platform loader, caches, keeps stale plans on transient error, deduplicates in-flight loads, and invalidates', async () => {
    expect(await loadDailyUsePlans(NOW)).toEqual([])
    let n = 0
    configureDailyUsePlans(async () => { n++; return [FILE] })
    const [a, b] = await Promise.all([loadDailyUsePlans(NOW), loadDailyUsePlans(NOW)])
    expect(a).toHaveLength(3)
    expect(b).toHaveLength(3)
    expect(n).toBe(1)
    await loadDailyUsePlans(NOW + 1000)
    expect(n).toBe(1)
    await loadDailyUsePlans(NOW + PLAN_CACHE_MS + 1)
    expect(n).toBe(2)

    // Transient failure after cache expiry keeps the last good plans instead of wiping them.
    let fail = true
    configureDailyUsePlans(async () => {
      n++
      if (fail) throw new Error('offline')
      return [FILE]
    })
    expect(await loadDailyUsePlans(NOW)).toEqual([])
    fail = false
    expect(await loadDailyUsePlans(NOW + 1)).toHaveLength(3)
    fail = true
    expect(await loadDailyUsePlans(NOW + PLAN_CACHE_MS + 2)).toHaveLength(3)

    // Invalidation clears the cache so the next country / manifest version does not see stale plans.
    invalidateDailyUsePlans()
    expect(await loadDailyUsePlans(NOW + PLAN_CACHE_MS + 3)).toEqual([])
  })

  it('deduplicates multiple versions of the same day to the latest version in popup lines', () => {
    const dup = parseDailyUsePlans({
      ...FILE,
      plans: [
        { date: '2026-12-10', version: 3, created: '2026-12-10T10:00:00Z', areas: { ESR16: [row('ESR16', '06:00', '08:00')] } },
        { date: '2026-12-10', version: 5, created: '2026-12-10T17:57:15Z', areas: { ESR16: [row('ESR16', '09:00', '15:00')] } },
      ],
    })
    const t = dailyUsePlanLines('ESR16 KUNGSÄNGEN', dup, NOW)!
    expect(t).toContain('version 5')
    expect(t).not.toContain('version 3')
    expect(t).not.toContain('06:00Z')
  })

  it('normalizes missing or non-string row fields without throwing', () => {
    const partial = parseDailyUsePlans({
      ...FILE,
      plans: [{
        date: '2026-12-10',
        version: 1,
        created: null,
        areas: {
          ESR16: [{ start_raw: '09:00', end_raw: null, activity: 42, info: undefined, section: null }],
        },
      }],
    })
    expect(partial[0]?.areas['ESR16']).toHaveLength(1)
    expect(dailyUsePlanLines('ESR16 KUNGSÄNGEN', partial, NOW)).toContain('from 09:00Z')
    expect(() => plannedActiveDesignators(partial, NOW)).not.toThrow()
  })

  it('watches active plan polygons and stops on cleanup', async () => {
    const today = new Date().toISOString().slice(0, 10)
    const start = new Date(Date.now() - 60_000).toISOString()
    const end = new Date(Date.now() + 3600_000).toISOString()
    configureDailyUsePlans(async () => [{
      ...FILE,
      plans: [{ date: today, version: 1, created: null, areas: { ESR16: [{ ...row('ESR16', '00:00', '23:59'), start, end }] } }],
    }])
    const fc = {
      type: 'FeatureCollection' as const,
      features: [{
        type: 'Feature' as const,
        properties: { name: 'ESR16 KUNGSÄNGEN', class: 'R', type: 'R' },
        geometry: { type: 'Polygon' as const, coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
      }],
    }
    const seen: string[][] = []
    const stop = watchDailyUsePlanAreas(async () => fc, (features) => {
      seen.push(features.map((f) => String(f.properties?.name ?? '')))
    }, 60_000)
    await new Promise((r) => setTimeout(r, 20))
    stop()
    expect(seen).toEqual([['ESR16 KUNGSÄNGEN']])
  })
})
