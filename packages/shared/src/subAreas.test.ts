import { describe, it, expect } from 'vitest'
import { dropCoveredSubAreas, mergeSiblingSubAreas, collapseSubAreas } from './subAreas'
import { pointInPolygon } from './airspaceGeometry'

const sq = (x0: number, y0: number, x1: number, y1: number) =>
  ({ type: 'Polygon' as const, coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]] })
const mk = (name: string, geometry: ReturnType<typeof sq>, upper_ft = 2000) =>
  ({ name, cls: 'R', type: 'R', lower_ft: 0, upper_ft, geometry })

describe('dropCoveredSubAreas', () => {
  const parent = mk('ESR121 REVINGE', sq(0, 0, 10, 10))
  it('drops children tiling the parent (shared edges)', () => {
    const out = dropCoveredSubAreas([parent, mk('ESR121A REVINGE', sq(0, 0, 5, 10)), mk('ESR121B REVINGE', sq(5, 0, 10, 10))])
    expect(out.map((f) => f.name)).toEqual(['ESR121 REVINGE'])
  })
  it('keeps a child outside the parent', () => {
    expect(dropCoveredSubAreas([parent, mk('ESR121C REVINGE', sq(20, 20, 30, 30))])).toHaveLength(2)
  })
  it('keeps a child with different limits', () => {
    expect(dropCoveredSubAreas([parent, mk('ESR121A REVINGE', sq(0, 0, 5, 10), 4500)])).toHaveLength(2)
  })
  it('keeps siblings with no parent (merging them is mergeSiblingSubAreas)', () => {
    expect(dropCoveredSubAreas([mk('ESR5A BODEN', sq(0, 0, 5, 5)), mk('ESR5B BODEN', sq(5, 0, 9, 5))])).toHaveLength(2)
  })
})

describe('mergeSiblingSubAreas', () => {
  // Real ESR121A/B REVINGE outlines (AIRAC 2612): two areas with a shared edge, no parent.
  const a = { type: 'Polygon' as const, coordinates: [[[13.604444, 55.769444], [13.491944, 55.644722], [13.464444, 55.681111], [13.436111, 55.768611], [13.604444, 55.769444]]] }
  const b = { type: 'Polygon' as const, coordinates: [[[13.700556, 55.774722], [13.679167, 55.635833], [13.638611, 55.638889], [13.608889, 55.640833], [13.491944, 55.644722], [13.604444, 55.769444], [13.700556, 55.774722]]] }
  it('merges adjoining same-limits siblings into one area', () => {
    const out = mergeSiblingSubAreas([mk('ESR121B REVINGE', b), mk('ESR121A REVINGE', a), mk('ESR123 SANDBY', sq(13.39, 55.68, 13.46, 55.77), 1500)])
    expect(out.map((f) => f.name)).toEqual(['ESR121 REVINGE (A, B)', 'ESR123 SANDBY'])
    const g = out[0].geometry
    expect(pointInPolygon(55.72, 13.5, g)).toBe(true)    // in A
    expect(pointInPolygon(55.70, 13.65, g)).toBe(true)   // in B
    expect(pointInPolygon(55.60, 13.65, g)).toBe(false)
  })
  it('keeps siblings apart from each other separate', () => {
    expect(mergeSiblingSubAreas([mk('ESR5A BODEN', sq(0, 0, 5, 5)), mk('ESR5B BODEN', sq(8, 0, 9, 5))])).toHaveLength(2)
  })
  it('keeps adjoining siblings with different limits separate', () => {
    expect(mergeSiblingSubAreas([mk('ESR5A BODEN', sq(0, 0, 5, 5)), mk('ESR5B BODEN', sq(5, 0, 9, 5), 4500)])).toHaveLength(2)
  })
  it('collapse: a parent covering its children still wins', () => {
    const parent = mk('ESR121 REVINGE', sq(0, 0, 10, 10))
    const out = collapseSubAreas([parent, mk('ESR121A REVINGE', sq(0, 0, 5, 10)), mk('ESR121B REVINGE', sq(5, 0, 10, 10))])
    expect(out.map((f) => f.name)).toEqual(['ESR121 REVINGE'])
  })
})
