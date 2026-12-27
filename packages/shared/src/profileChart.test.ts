import { describe, it, expect } from 'vitest'
import {
  profileChartLayout, profileYMax, groupGroundSymbols, limitingRank, profileSymbolPriority, obstacleOpacity, obstacleShownOnChart, obstacleDisplayNm, isLimitingObstacle, altitudeTicks, formatAltitudeTick, formatAltitudeFt, distanceTicks,
  polylinePath, groundAreaPath, belowMsaRuns, nearestSampleIndex, clampProfileZoom, maxBitmapPlotW, MAX_CHART_BITMAP_BYTES, scrollAfterZoom, MAX_PROFILE_PX_PER_NM, profileYMin, altitudeTicksFrom,
} from './profileChart'

const margin = { top: 10, right: 10, bottom: 30, left: 40 }

describe('profileChartLayout', () => {
  it('fits a short route into the viewport', () => {
    const l = profileChartLayout({ viewportW: 450, height: 200, margin, totalNm: 10, yMax: 5000, minPxPerNm: 30 })
    expect(l.plotW).toBe(400)
    expect(l.plotH).toBe(160)
    expect(l.contentW).toBe(450)
    expect(l.scrollable).toBe(false)
    expect(l.xOf(0)).toBe(40)
    expect(l.xOf(10)).toBe(440)
    expect(l.yOf(0)).toBe(170)
    expect(l.yOf(5000)).toBe(10)
    expect(l.nmAtX(240)).toBe(5)
    expect(l.nmAtX(-100)).toBe(0)
    expect(l.nmAtX(9999)).toBe(10)
  })
  it('grows past the viewport for a long route', () => {
    const l = profileChartLayout({ viewportW: 450, height: 200, margin, totalNm: 100, yMax: 5000, minPxPerNm: 30 })
    expect(l.plotW).toBe(3000)
    expect(l.contentW).toBe(3050)
    expect(l.scrollable).toBe(true)
  })
  it('survives a zero-length route', () => {
    const l = profileChartLayout({ viewportW: 450, height: 200, margin, totalNm: 0, yMax: 5000, minPxPerNm: 30 })
    expect(l.xOf(3)).toBe(40)
    expect(l.nmAtX(100)).toBe(0)
  })
})

describe('profileYMax', () => {
  it('leaves 25 % (at least 1000 ft) above the planned altitude, rounded up', () => {
    expect(profileYMax(3500, [])).toBe(5000)   // +1000 ft wins
    expect(profileYMax(4500, [])).toBe(6000)   // 5625 -> 6000
    expect(profileYMax(12000, [])).toBe(15000) // +25 % wins
  })
  it('clears high terrain and never goes below 3000', () => {
    expect(profileYMax(1500, [{ elevFt: 4000 }])).toBe(5000)
    expect(profileYMax(0, [])).toBe(3000)
  })
})

describe('altitudeTicks', () => {
  it('uses round steps', () => {
    expect(altitudeTicks(6000)).toEqual([0, 1000, 2000, 3000, 4000, 5000, 6000])
    expect(altitudeTicks(3000)).toEqual([0, 500, 1000, 1500, 2000, 2500, 3000])
    expect(altitudeTicks(12000)).toEqual([0, 2000, 4000, 6000, 8000, 10000, 12000])
  })
  it('never steps below 500 ft', () => {
    expect(altitudeTicks(1000)).toEqual([0, 500, 1000])
  })
})

describe('formatAltitudeTick / formatAltitudeFt', () => {
  it('labels the QNH altitude scale in feet, never as flight levels', () => {
    expect(formatAltitudeTick(0)).toBe('0 ft')
    expect(formatAltitudeTick(500)).toBe('500')
    expect(formatAltitudeTick(1000)).toBe('1000')
    expect(formatAltitudeTick(4500)).toBe('4500')
    expect(formatAltitudeTick(12000)).toBe('12000')
  })
  it('formats readouts with the unit', () => {
    expect(formatAltitudeFt(3499.6)).toBe('3500 ft')
    expect(formatAltitudeFt(156)).toBe('156 ft')
  })
})

describe('distanceTicks', () => {
  it('lands on round numbers and leaves the unit-label strip free', () => {
    expect(distanceTicks(36)).toEqual([0, 5, 10, 15, 20, 25, 30])
    expect(distanceTicks(100)).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90])
    expect(distanceTicks(100, 4)).toEqual([0, 20, 40, 60, 80])
  })
  it('never steps below 1', () => {
    expect(distanceTicks(3)).toEqual([0, 1, 2])
  })
  it('handles an empty axis', () => {
    expect(distanceTicks(0)).toEqual([0])
  })
})

describe('paths', () => {
  const xOf = (nm: number) => nm * 10
  const yOf = (ft: number) => 100 - ft / 10
  it('builds a polyline', () => {
    expect(polylinePath([{ distNm: 0, altFt: 0 }, { distNm: 1, altFt: 500 }], xOf, yOf)).toBe('M0.0,100.0 L10.0,50.0')
    expect(polylinePath([{ distNm: 0, altFt: 0 }], xOf, yOf)).toBe('')
  })
  it('closes the ground area to 0 ft', () => {
    expect(groundAreaPath([{ distNm: 0, elevFt: 100 }, { distNm: 2, elevFt: 300 }], xOf, yOf, 2))
      .toBe('M0.0,100.0 L0.0,90.0 L20.0,70.0 L20.0,100.0 Z')
  })
})

describe('belowMsaRuns', () => {
  const distNms = [0, 5, 10, 15, 20, 25, 30, 35, 40]
  it('returns each below-MSA stretch with its safe neighbours', () => {
    const plannedAlts = [3000, 3000, 3000, 1000, 1000, 3000, 3000, 3000, 3000]
    const runs = belowMsaRuns({ distNms, plannedAlts, getMsa: () => 2000, totalNm: 40 })
    expect(runs).toEqual([[
      { distNm: 10, altFt: 3000 }, { distNm: 15, altFt: 1000 }, { distNm: 20, altFt: 1000 }, { distNm: 25, altFt: 3000 },
    ]])
  })
  it('ignores the climb-out and approach near the endpoints', () => {
    const plannedAlts = [0, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 0]
    expect(belowMsaRuns({ distNms, plannedAlts, getMsa: () => 2000, totalNm: 40 })).toEqual([])
  })
})

describe('nearestSampleIndex', () => {
  it('finds the closest sample', () => {
    expect(nearestSampleIndex([0, 1, 2, 3], 1.4)).toBe(1)
    expect(nearestSampleIndex([0, 1, 2, 3], 1.6)).toBe(2)
    expect(nearestSampleIndex([0, 1, 2, 3], -5)).toBe(0)
    expect(nearestSampleIndex([0, 1, 2, 3], 50)).toBe(3)
    expect(nearestSampleIndex([], 1)).toBe(-1)
  })
})

describe('profileSymbolPriority', () => {
  it('the highest tip wins, near or far; the rest only breaks a tie', () => {
    expect(profileSymbolPriority(520, 1.9, false, true)).toBeGreaterThan(profileSymbolPriority(519, 0, true))
    expect(profileSymbolPriority(400, 1.9, true, true)).toBeGreaterThan(profileSymbolPriority(400, 0, false))   // obstacle
    expect(profileSymbolPriority(400, 1.9, true)).toBeGreaterThan(profileSymbolPriority(400, 0, true, true))    // measured
    expect(profileSymbolPriority(400, 0.3, true)).toBeGreaterThan(profileSymbolPriority(400, 1.8, true))        // nearer
  })
})

describe('groupGroundSymbols', () => {
  const counts = (...a: Parameters<typeof groupGroundSymbols>) => new Map([...groupGroundSymbols(...a)].map(([id, m]) => [id, m.length]))
  const sym = (id: string, x: number, priority: number, extra = {}) => ({ id, x, halfW: 8, tipFt: priority, priority, ...extra })
  const total = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0)

  it('symbols with room stand alone', () => {
    expect([...counts([sym('a', 0, 1), sym('b', 50, 1)])]).toEqual([['a', 1], ['b', 1]])
  })
  it('a crowd is its highest member with the count', () => {
    expect([...counts([sym('low', 50, 200), sym('high', 55, 600), sym('mid', 60, 400)])]).toEqual([['high', 3]])
  })
  const sets = (id: string, x: number, tipFt: number, labelled = false) => sym(id, x, limitingRank(tipFt, labelled), { tipFt, setsMsa: true })
  it('an obstacle setting the MSA goes first and stands for lower ones, but a higher one beside it is drawn too', () => {
    expect([...counts([sym('lower', 50, 500), sets('sets', 52, 600)])]).toEqual([['sets', 2]])
    expect([...counts([sym('higher', 50, 5000), sym('lower', 54, 500), sets('sets', 52, 600)])]).toEqual([['sets', 2], ['higher', 1]])
  })
  it('a wind farm where all set the MSA: none overlap, none is lost, the labelled (highest) one is drawn', () => {
    const farm = Array.from({ length: 70 }, (_, i) => sets(`t${i}`, 100 + i, i === 30 ? 620 : 600 + (i % 7), i === 30))
    const g = counts(farm)
    const xs = farm.filter((f) => g.has(f.id)).map((f) => f.x).sort((a, b) => a - b)
    for (let i = 1; i < xs.length; i++) expect(xs[i]! - xs[i - 1]!).toBeGreaterThanOrEqual(16)
    expect(g.has('t30')).toBe(true)
    expect(total(g)).toBe(70)
  })
  it('never counts one in a lower symbol', () => {
    const all = Array.from({ length: 200 }, (_, i) => { const tip = 200 + ((i * 37) % 101) * 10; return i % 5 ? sym(`s${i}`, (i * 53) % 400, tip, { yields: i % 2 === 0 }) : sets(`s${i}`, (i * 53) % 400, tip) })
    const g = counts(all, [{ x: 100, halfW: 6 }, { x: 300, halfW: 6 }])
    for (const s of all) if (!g.has(s.id)) expect(all.some((o) => g.has(o.id) && o.tipFt >= s.tipFt && Math.abs(o.x - s.x) <= 40)).toBe(true)
    expect(total(g)).toBe(200)
  })
  it('a landmark gives way to an aerodrome symbol but stays counted, or drawn when no group is near; an obstacle never does', () => {
    const at = [{ x: 20, halfW: 6 }]
    expect([...counts([sym('church', 20, 100, { yields: true }), sym('mast', 50, 300)], at)]).toEqual([['mast', 2]])
    expect([...counts([sym('church', 20, 100, { yields: true }), sym('mast', 200, 300)], at)]).toEqual([['mast', 1], ['church', 1]])
    expect([...counts([sym('mast', 20, 300)], at)]).toEqual([['mast', 1]])
    expect([...counts([sym('tall church', 20, 400, { yields: true }), sym('mast', 50, 300)], at)]).toEqual([['mast', 1], ['tall church', 1]])
  })
})

describe('obstacleOpacity', () => {
  it('is full near the line and fades to 65 % at the display limit (2 NM, or the abeam limit if smaller)', () => {
    expect(obstacleOpacity(0.4, 5)).toBe(1)
    expect(obstacleOpacity(1, 5)).toBe(1)
    expect(obstacleOpacity(2, 5)).toBeCloseTo(0.65)
    expect(obstacleOpacity(1.5, 5)).toBeCloseTo(0.825)
    expect(obstacleOpacity(4, 5)).toBeCloseTo(0.65)   // a limiting obstacle farther out stays at the floor
    expect(obstacleOpacity(2, 1)).toBe(1)
  })
})

describe('obstacleShownOnChart', () => {
  it('shows what is near the route and hides what is farther unless it sets the MSA', () => {
    expect(obstacleShownOnChart(0.5, false, 5)).toBe(true)
    expect(obstacleShownOnChart(2, false, 5)).toBe(true)
    expect(obstacleShownOnChart(2.1, false, 5)).toBe(false)
    expect(obstacleShownOnChart(4.5, false, 5)).toBe(false)
    expect(obstacleShownOnChart(4.5, true, 5)).toBe(true)    // limiting: always shown
  })
  it('never looks farther than the abeam limit', () => {
    expect(obstacleDisplayNm(5)).toBe(2)
    expect(obstacleDisplayNm(1)).toBe(1)
    expect(obstacleShownOnChart(1.5, false, 1)).toBe(false)
  })
})

describe('isLimitingObstacle', () => {
  it('is true when tip + clearance rounds up to the MSA', () => {
    expect(isLimitingObstacle(2650, 500, 3200)).toBe(true)   // 3150 -> 3200
    expect(isLimitingObstacle(2650, 500, 3300)).toBe(false)
    expect(isLimitingObstacle(0, 500, 3000)).toBe(false)
    expect(isLimitingObstacle(2650, 500, 0)).toBe(false)
  })
})

describe('profile zoom', () => {
  const base = { viewportW: 440, height: 200, margin, totalNm: 100, yMax: 5000, minPxPerNm: 1 }
  it('zoom 1 is the unchanged layout; zoom widens the plot', () => {
    const a = profileChartLayout(base), b = profileChartLayout({ ...base, zoom: 3 })
    expect(a.plotW).toBe(390)
    expect(b.plotW).toBe(1170)
    expect(b.scrollable).toBe(true)
  })
  it('clamps below 1 and above the max px/NM', () => {
    expect(clampProfileZoom(0.2, 390, 100)).toBe(1)
    expect(clampProfileZoom(1e6, 390, 100)).toBeCloseTo((MAX_PROFILE_PX_PER_NM * 100) / 390)
    expect(clampProfileZoom(NaN, 390, 100)).toBe(1)
  })
  it('on a phone the chart never becomes a bitmap Android refuses (100 MB), however long the route and deep the zoom', () => {
    for (const [ratio, viewportW, height] of [[2.625, 411, 190], [3.5, 411, 190], [3.5, 411, 420], [4, 360, 700], [2, 1280, 500]] as const) {
      const maxPlotW = maxBitmapPlotW(height, ratio, 50)
      for (const totalNm of [5, 60, 90, 360, 780, 3000]) for (const zoom of [1, 3, 1e6]) {
        const l = profileChartLayout({ viewportW, height, margin, totalNm, yMax: 5000, minPxPerNm: 30, zoom, maxPlotW })
        expect(l.contentW * ratio * height * ratio * 4).toBeLessThanOrEqual(MAX_CHART_BITMAP_BYTES + 1)
        expect(l.contentW).toBeGreaterThanOrEqual(viewportW)
      }
    }
    // ordinary routes keep their width
    expect(profileChartLayout({ viewportW: 411, height: 190, margin, totalNm: 150, yMax: 5000, minPxPerNm: 30, maxPlotW: maxBitmapPlotW(190, 3.5, 50) }).plotW).toBe(4500)
  })
  it('says which zoom it really applied: a taller panel allows less width than was asked for', () => {
    const at = (height: number, zoom: number) => profileChartLayout({ viewportW: 411, height, margin, totalNm: 100, yMax: 5000, minPxPerNm: 30, zoom, maxPlotW: maxBitmapPlotW(height, 3.5, 50) })
    const low = at(150, 2.5), tall = at(400, 2.5)
    expect(low.zoom).toBeCloseTo(2.5)
    expect(tall.zoom).toBeLessThan(2.5)
    for (const l of [low, tall]) expect(l.basePlotW * l.zoom).toBeCloseTo(l.plotW)
    // one step out from what is drawn makes the chart narrower at once
    expect(at(400, tall.zoom / 1.5).plotW).toBeLessThan(tall.plotW)
  })
  it('keeps the anchored route position under the same viewport x', () => {
    const sl = scrollAfterZoom({ scrollLeft: 100, anchorPx: 200, plotLeft: 40, oldPlotW: 800, newPlotW: 1600, viewportW: 440, newContentW: 1650 })
    const nmBefore = (100 + 200 - 40) / 800, nmAfter = (sl + 200 - 40) / 1600
    expect(nmAfter).toBeCloseTo(nmBefore)
  })
  it('never scrolls outside the content', () => {
    expect(scrollAfterZoom({ scrollLeft: 0, anchorPx: 0, plotLeft: 40, oldPlotW: 800, newPlotW: 400, viewportW: 440, newContentW: 450 })).toBeGreaterThanOrEqual(0)
    expect(scrollAfterZoom({ scrollLeft: 5000, anchorPx: 400, plotLeft: 40, oldPlotW: 800, newPlotW: 800, viewportW: 440, newContentW: 850 })).toBe(410)
  })
})

import { liveAltitudeWindow } from './profileChart'
describe('liveAltitudeWindow', () => {
  it('level flight low down: window from the ground, aircraft near the top', () => {
    expect(liveAltitudeWindow(1500, 0)).toEqual({ yMin: 0, yMax: 3500 })
  })
  it('level flight high: window grows with altitude and follows it up', () => {
    const w = liveAltitudeWindow(5000, 0)
    expect(w.yMin).toBeLessThanOrEqual(1500)
    expect(w.yMax).toBeGreaterThanOrEqual(6000)
  })
  it('a climb leaves room above, a descent room below', () => {
    const climb = liveAltitudeWindow(3000, 700), desc = liveAltitudeWindow(3000, -700)
    expect(climb.yMax - 3000).toBeGreaterThan(desc.yMax - 3000)
    expect(3000 - desc.yMin).toBeGreaterThan(3000 - climb.yMin)
  })
  it('never goes below ground and keeps at least 2000 ft of span', () => {
    const w = liveAltitudeWindow(100, -1500)
    expect(w.yMin).toBe(0)
    expect(w.yMax - w.yMin).toBeGreaterThanOrEqual(2000)
  })
})

describe('profileYMin / altitudeTicksFrom', () => {
  it('is 0 without ground data or near the coast', () => {
    expect(profileYMin([], [], 5000)).toBe(0)
    expect(profileYMin([20, 100], [1500], 5000)).toBe(0)
  })
  it('lifts the floor over high ground, 500 ft below the lowest ground or plan', () => {
    expect(profileYMin([2300, 2600], [3500], 8000)).toBe(1500)
    expect(profileYMin([2300, 2600], [2000], 8000)).toBe(1500)
  })
  it('keeps at least 2000 ft of scale', () => {
    expect(profileYMin([4800], [], 5000)).toBe(3000)
  })
  it('starts the ticks at the floor', () => {
    expect(altitudeTicksFrom(5000, 0)).toEqual(altitudeTicks(5000))
    const t = altitudeTicksFrom(5000, 1500)
    expect(t[0]).toBe(1500)
    expect(t.slice(1).every((v) => v > 1500)).toBe(true)
  })
})
