import { describe, it, expect } from 'vitest'
import { cellBox, cellId, cellsQueryString, holdCells, MAX_TRAFFIC_CELLS, parseCellsParam, trafficCells, trafficQueryString } from './trafficCells'

describe('traffic cells', () => {
  it('names 1-degree cells by their south-west corner, also west/south of 0', () => {
    expect(cellId(55.6, 13.0)).toBe('55_13')
    expect(cellId(48.9, -3.2)).toBe('48_-4')
    expect(cellBox('48_-4')).toEqual([48, -4, 49, -3])
    expect(cellBox('x')).toBeNull()
    expect(cellBox('95_0')).toBeNull()
  })

  it('own position covers ~50 NM around it', () => {
    // Malmo 55.6N 13.0E: 50 NM = 0.83 deg lat, ~1.47 deg lng
    const c = trafficCells({ position: { lat: 55.6, lng: 13.0 } })
    expect(c).toEqual(expect.arrayContaining(['54_11', '55_13', '56_14']))
    expect(c).not.toContain('58_13')
  })

  it('the view counts only from VIEW_MIN_ZOOM', () => {
    const view = [12.1, 55.1, 12.9, 55.9] as const
    expect(trafficCells({ view, zoom: 7 })).toEqual([])
    // 0.2 deg margin: 11.9..13.1 E, 54.9..56.1 N -> 3 x 3 cells
    expect(trafficCells({ view, zoom: 10 })).toEqual(['54_11', '54_12', '54_13', '55_11', '55_12', '55_13', '56_11', '56_12', '56_13'])
  })

  it('the route is covered along every leg', () => {
    const c = trafficCells({ route: [{ lat: 55.6, lng: 13.0 }, { lat: 57.7, lng: 12.0 }] })
    expect(c).toEqual(expect.arrayContaining(['55_12', '56_12', '57_11']))
  })

  it('never more than MAX_TRAFFIC_CELLS: the view is dropped first', () => {
    const c = trafficCells({ position: { lat: 55.6, lng: 13 }, view: [-20, 35, 40, 70], zoom: 8 })
    expect(c.length).toBe(MAX_TRAFFIC_CELLS)
    expect(c).toContain('55_13')
  })

  it('round-trips through the query parameter and rejects bad input', () => {
    expect(cellsQueryString(['55_12', '55_13'])).toBe('?cells=55_12%2C55_13')
    expect(parseCellsParam('55_13,55_12,55_12')).toEqual(['55_12', '55_13'])
    expect(parseCellsParam('')).toBeNull()
    expect(parseCellsParam('55_13,bad')).toEqual({ error: 'Bad cell id: bad' })
    expect(parseCellsParam(Array.from({ length: MAX_TRAFFIC_CELLS + 1 }, (_, i) => `${i % 90}_${Math.floor(i / 90)}`).join(','))).toHaveProperty('error')
  })

  it('holds cells that left the view for a while', () => {
    const held = new Map<string, number>()
    expect(holdCells(['55_12'], held, 0)).toEqual(['55_12'])
    expect(holdCells(['55_13'], held, 30_000)).toEqual(['55_12', '55_13'])
    expect(holdCells(['55_13'], held, 61_000)).toEqual(['55_13'])
  })
})

describe('holdCells over the cap', () => {
  it('keeps every wanted cell (position, route) and fills up with the most recently held', () => {
    const held = new Map<string, number>()
    const old = Array.from({ length: MAX_TRAFFIC_CELLS }, (_, i) => `10_${i}`)   // sort before the wanted ones
    holdCells(old, held, 0)
    const wanted = ['70_1', '70_2']
    const r = holdCells(wanted, held, 1000)
    expect(r).toHaveLength(MAX_TRAFFIC_CELLS)
    expect(r).toEqual(expect.arrayContaining(wanted))
  })
})

describe('trafficQueryString', () => {
  it('sends cells and regions together (an older API only knows regions)', () => {
    expect(trafficQueryString(['55_12'], ['se', 'dk'])).toBe('?cells=55_12&regions=dk%2Cse')
    expect(trafficQueryString([], ['se'])).toBe('?regions=se')
    expect(trafficQueryString(undefined, undefined)).toBe('')
  })
})
