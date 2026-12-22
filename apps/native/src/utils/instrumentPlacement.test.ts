import { describe, it, expect } from 'vitest'
import {
  ALERT_ROOM, DEFAULT_INSTRUMENT_PLACE, clampToArea, instrumentArea, placeToPosition, positionToPlace,
} from './instrumentPlacement'

const phone = { mapW: 411, mapH: 560, size: 140, gap: 8, bottom: 42, columnW: 56, controlsRow: false, rowBottom: 48, rowW: 0,
  alerts: { x0: 16, x1: 347 } }

describe('instrumentArea', () => {
  it('portrait: clear of the button column, the bottom pills and the usual alerts', () => {
    const a = instrumentArea(phone)
    expect(a.maxX + phone.size).toBeLessThanOrEqual(phone.mapW - phone.columnW - phone.gap)
    expect(a.maxY + phone.size).toBe(phone.mapH - phone.bottom)
    expect(a.minY).toBe(phone.gap + ALERT_ROOM)
  })
  it('controls in a row: starts below the row when there is height for it', () => {
    const a = instrumentArea({ ...phone, mapW: 860, mapH: 440, controlsRow: true, rowW: 300 })
    expect(a.minY).toBeGreaterThanOrEqual(48)
    expect(a.maxX + phone.size).toBe(860 - 56 - 8)
  })
  it('short map with a row: only beside the row, and not at all sideways until the row is measured', () => {
    const short = { ...phone, mapW: 860, mapH: 200, size: 110, controlsRow: true }
    const a = instrumentArea({ ...short, rowW: 300 })
    expect(a.maxX + 110).toBeLessThanOrEqual(860 - 300)
    const unknown = instrumentArea({ ...short, rowW: 0 })
    expect(unknown.maxX).toBe(unknown.minX)
  })
  it('no height for the alerts above it: stays beside the centred cards, at the nearer side', () => {
    const a = instrumentArea({ ...phone, mapW: 860, mapH: 255, size: 110, controlsRow: true, rowW: 230, alerts: { x0: 250, x1: 610 } })
    expect(clampToArea(300, 100, a).x + 110).toBeLessThanOrEqual(250)
    expect(clampToArea(560, 100, a).x).toBeGreaterThanOrEqual(610)
    expect(clampToArea(20, 100, a).x).toBe(20)
    const p = placeToPosition(positionToPlace(560, 100, a), a)
    expect(p.x).toBe(618)
  })
  it('tall enough for alerts and instrument: no part of the width is closed', () => {
    expect(instrumentArea({ ...phone, mapW: 860, mapH: 440, controlsRow: true, rowW: 230, alerts: { x0: 250, x1: 610 } }).hole).toBeNull()
  })
  it('never yields an inverted area', () => {
    const a = instrumentArea({ ...phone, mapW: 120, mapH: 100 })
    expect(a.maxX).toBeGreaterThanOrEqual(a.minX)
    expect(a.maxY).toBeGreaterThanOrEqual(a.minY)
  })
})

describe('instrument place', () => {
  const a = instrumentArea(phone)
  it('default is bottom left', () => {
    expect(placeToPosition(null, a)).toEqual({ x: a.minX, y: a.maxY })
    expect(placeToPosition(DEFAULT_INSTRUMENT_PLACE, a)).toEqual({ x: a.minX, y: a.maxY })
  })
  it('round-trips a drop, and clamps one outside', () => {
    expect(placeToPosition(positionToPlace(100, 200, a), a)).toEqual({ x: 100, y: 200 })
    expect(positionToPlace(-500, 9999, a)).toEqual({ fx: 0, fy: 1 })
    expect(clampToArea(9999, -1, a)).toEqual({ x: a.maxX, y: a.minY })
  })
  it('stays inside when the map gets shorter', () => {
    const shorter = instrumentArea({ ...phone, mapH: 330 })
    const p = placeToPosition(positionToPlace(a.maxX, a.maxY, a), shorter)
    expect(p).toEqual({ x: shorter.maxX, y: shorter.maxY })
  })
  it('keeps the earlier fraction along an axis with no room', () => {
    const flat = { minX: 8, maxX: 200, minY: 50, maxY: 50, hole: null }
    expect(positionToPlace(8, 50, flat, { fx: 1, fy: 0.3 })).toEqual({ fx: 0, fy: 0.3 })
  })
  it('ignores a damaged stored value', () => {
    expect(placeToPosition({ fx: NaN, fy: 'x' as unknown as number }, a)).toEqual({ x: a.minX, y: a.maxY })
  })
})
