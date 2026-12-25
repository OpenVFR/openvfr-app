import { createExpression, featureFilter, latest } from '@maplibre/maplibre-gl-style-spec'
import { describe, expect, it, vi } from 'vitest'
import { CONTOUR_LABEL_FILTER, CONTOUR_LABEL_TEXT, CONTOUR_LINE_WIDTH } from './contourStyle'
import { iosUnsafeCaseConditions } from './iosSafeExpression'
import { summitLayers, summitText } from './summitLayers'

const spec = latest as unknown as Record<string, Record<string, unknown>>
const at = (expr: unknown, prop: unknown, zoom: number, properties: Record<string, unknown>): unknown => {
  const e = createExpression(expr as never, prop as never)
  if (e.result !== 'success') throw new Error(JSON.stringify(e.value))
  return e.value.evaluate({ zoom } as never, { type: 'LineString', properties } as never)
}
const label = (zoom: number, p: Record<string, unknown>) => String(at(CONTOUR_LABEL_TEXT, spec.layout_symbol!['text-field'], zoom, p))
const width = (p: Record<string, unknown>) => at(CONTOUR_LINE_WIDTH, spec.paint_line!['line-width'], 10, p)
const labelled = (p: Record<string, unknown>) => featureFilter(CONTOUR_LABEL_FILTER as never, 'layers[0].filter').filter({ zoom: 11 } as never, { type: 2, properties: p } as never)

describe('contour lines', () => {
  it('in feet: every line labelled, the thousands thick and labelled first', () => {
    expect([1000, 1500, 250].map((elev_ft) => width({ elev_ft }))).toEqual([2.2, 1.1, 1.1])
    expect([label(10, { elev_ft: 2000 }), label(10, { elev_ft: 1500 }), label(11, { elev_ft: 1500 })]).toEqual(['2000 ft', '', '1500 ft'])
    expect(labelled({ elev_ft: 750 })).toBe(true)
  })
  it('the older archives in metres as before: 250 m lines thick and labelled', () => {
    expect([250, 1000, 300, 50].map((elev_m) => width({ elev_m }))).toEqual([2.2, 2.2, 1.1, 1.1])
    expect([250, 300].map((elev_m) => labelled({ elev_m }))).toEqual([true, false])
    expect([label(10, { elev_m: 750 }), label(12, { elev_m: 750 })]).toEqual(['750 m', '750 m'])
  })
  it('survives the way through iOS', () => {
    for (const e of [CONTOUR_LINE_WIDTH, CONTOUR_LABEL_TEXT]) expect(iosUnsafeCaseConditions(e as never)).toEqual([])
  })
})

describe('summits', () => {
  const p = { ft: '12,461 ft', m: '3,798 m', tf: 'Großglockner\n12,461 ft', tm: 'Großglockner\n3,798 m' }
  it('the height alone when zoomed out, in the units of the pilot', () => {
    const text = (distance: 'nm' | 'km', zoom: number) => String(at(summitText({ distance }), spec.layout_symbol!['text-field'], zoom, p))
    expect([text('nm', 9), text('nm', 10), text('km', 9)]).toEqual([p.ft, p.tf, p.m])
  })
  it('hidden when switched off', () => {
    expect(summitLayers({ distance: 'nm' }, false).every((l) => l.layout.visibility === 'none')).toBe(true)
  })
})

describe('ground at a tapped point', () => {
  it('names higher terrain around only where it is clearly higher', async () => {
    vi.resetModules()
    let max: number | null = 6100
    vi.doMock('./mefGrid', () => ({ corridorMaxFt: () => max }))
    const { groundHere } = await import('./groundHere')
    const here = (ft: number | null) => groundHere(ft, [], 47, 11, { distance: 'nm' })
    expect(here(5310)).toEqual({ ground: 'Ground 5,310 ft', around: 'Highest within 1 NM 6,100 ft' })
    expect(here(5990).around).toBeNull()
    expect(here(null)).toEqual({ ground: null, around: 'Highest within 1 NM 6,100 ft' })
    max = null
    expect(here(5310).around).toBeNull()
    vi.doUnmock('./mefGrid')
  })
})
