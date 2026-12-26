import { describe, expect, it, vi } from 'vitest'
import { fadeDistancesM } from './glLayer'
import { overridePaint } from './sceneMap'
import { fixSlack, standsStill } from './standing'
import { airspaceReach, refocusM } from './useAirspaceVolumes'

describe('airspace reach', () => {
  const walk = (...zooms: number[]) => { let r = null as ReturnType<typeof airspaceReach> | null; return zooms.map((z) => (r = airspaceReach(z, r)).radiusM / 1000) }
  it('grows at once and shrinks half a level later', () => {
    expect(walk(11, 9.5, 10, 9.5, 10, 10.5)).toEqual([120, 220, 220, 220, 220, 120])
    expect(walk(8, 9, 8.5, 9.5, 10, 10.5)).toEqual([400, 400, 400, 220, 220, 120])
    expect(walk(8, 12)).toEqual([400, 120])
  })
  it('stays the same when asked twice (a render may run twice)', () => {
    for (const z of [8, 9, 10, 10.5]) { const a = airspaceReach(z, airspaceReach(8)); expect(airspaceReach(z, a)).toBe(a) }
  })
  it('airspace has faded before the edge of what is built, also with the focus a step behind the view', () => {
    for (const [z, centreM] of [[11, 40_000], [9.5, 120_000], [8, 400_000]] as const) {
      const { radiusM } = airspaceReach(z), step = refocusM(radiusM)
      expect(fadeDistancesM(centreM, radiusM - step)[1]).toBeLessThan(centreM + radiusM - step)
    }
  })
})

describe('standing', () => {
  const at = { lat: 47, lng: 11 }
  it('the wandering of a standing receiver is no move, for the 2D and the 3D aircraft alike', () => {
    const near = { lat: 47.0001, lng: 11 } // 11 m
    expect(standsStill(at, { ...near, speedKts: 2 })).toBe(true)
    expect(standsStill(at, { ...near, speedKts: 80 })).toBe(false)
    expect(standsStill(at, { ...near, speedKts: 80, noSpeed: true })).toBe(true)
    expect(standsStill(at, { lat: 47.001, lng: 11, speedKts: 0 })).toBe(false)
    expect(fixSlack({ ...near, speedKts: 80 }).m).toBeLessThan(1)
  })
})

describe('overridePaint', () => {
  function fakeMap() {
    type L = { id: string; type: string; paint: Record<string, unknown> }
    let layers: L[] = [], style: (() => void)[] = []
    const fire = () => { for (const f of [...style]) f() }
    return {
      add: (id: string, opacity: unknown) => { layers.push({ id, type: 'symbol', paint: { 'icon-opacity': opacity } }); fire() },
      drop: (id: string) => { layers = layers.filter((l) => l.id !== id) },
      paint: (id: string) => layers.find((l) => l.id === id)!.paint['icon-opacity'],
      getLayersOrder: () => layers.map((l) => l.id),
      getLayer: (id: string) => layers.find((l) => l.id === id),
      getPaintProperty: (id: string, p: string) => layers.find((l) => l.id === id)!.paint[p],
      setPaintProperty: vi.fn((id: string, p: string, v: unknown) => { layers.find((l) => l.id === id)!.paint[p] = v; fire() }),
      on: (_: string, f: () => void) => { style.push(f) }, off: (_: string, f: () => void) => { style = style.filter((q) => q !== f) },
    }
  }
  it('also covers a layer taken away and added again under the same id, and puts everything back', () => {
    const m = fakeMap()
    m.add('landmarks-icon@de', 0.8); m.add('other', 1)
    const undo = overridePaint(m as never, (id) => id.startsWith('landmarks'), () => ({ 'icon-opacity': () => 0 }))
    expect([m.paint('landmarks-icon@de'), m.paint('other')]).toEqual([0, 1])
    m.drop('landmarks-icon@de'); m.add('landmarks-icon@de', 0.8)
    expect(m.paint('landmarks-icon@de')).toBe(0)
    expect(m.setPaintProperty).toHaveBeenCalledTimes(2)
    undo()
    expect(m.paint('landmarks-icon@de')).toBe(0.8)
    m.add('landmarks-icon@at', 1)
    expect(m.paint('landmarks-icon@at')).toBe(1)
  })
  it('a country added meanwhile is a copy of a hidden layer: it gets the style\'s own value back, not 0', () => {
    const m = fakeMap()
    m.add('obstacles-circle', 0.9)
    const undo = overridePaint(m as never, (id) => id.startsWith('obstacles'), () => ({ 'icon-opacity': (own) => (own as number) / 3 }))
    m.add('obstacles-circle@at', m.paint('obstacles-circle'))
    expect(m.paint('obstacles-circle@at')).toBeCloseTo(0.3)
    undo()
    expect([m.paint('obstacles-circle'), m.paint('obstacles-circle@at')]).toEqual([0.9, 0.9])
  })
})
