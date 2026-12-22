import { describe, it, expect } from 'vitest'
import {
  recenterNeeded, chooseAutoZoom, createFocusTracker, followCountdownSecs, screenOffset, metersPerDp,
  distNm, angleDiff, AUTO_ZOOM_PREFERRED,
} from './followZoom'

const P = (lat: number, lng: number) => ({ lat, lng })
// Roughly Sweden.
const A = P(55.7, 13.2)
const east = (p: { lat: number; lng: number }, nm: number) => P(p.lat, p.lng + nm / (60 * Math.cos((p.lat * Math.PI) / 180)))
const north = (p: { lat: number; lng: number }, nm: number) => P(p.lat + nm / 60, p.lng)

describe('geometry helpers', () => {
  it('distNm is about one minute of latitude per NM', () => {
    expect(distNm(A, north(A, 5))).toBeCloseTo(5, 1)
  })
  it('angleDiff wraps', () => {
    expect(angleDiff(350, 10)).toBe(20)
    expect(angleDiff(10, 350)).toBe(20)
    expect(angleDiff(0, 180)).toBe(180)
  })
  it('a point north of centre is above it with north up and to the left with east up', () => {
    const p = north(A, 1)
    expect(screenOffset(A, p, 12, 0).y).toBeLessThan(0)
    expect(Math.abs(screenOffset(A, p, 12, 0).x)).toBeLessThan(1e-6)
    const r = screenOffset(A, p, 12, 90)   // east is up, so north is to the left
    expect(r.x).toBeLessThan(0)
    expect(Math.abs(r.y)).toBeLessThan(1)
  })
  it('metersPerDp halves per zoom level', () => {
    expect(metersPerDp(50, 12)).toBeCloseTo(metersPerDp(50, 11) / 2, 6)
  })
})

describe('recenterNeeded', () => {
  const base = { zoom: 12, viewW: 400, viewH: 800 }
  it('always moves when there is no previous position', () => {
    expect(recenterNeeded({ ...base, last: null, pos: A, targetBearing: 0 })).toBe(true)
  })
  it('stays put for a small movement and unchanged heading', () => {
    const last = { ...A, bearing: 0 }
    expect(recenterNeeded({ ...base, last, pos: north(A, 0.05), targetBearing: 5 })).toBe(false)
  })
  it('moves after enough distance on screen', () => {
    const last = { ...A, bearing: 0 }
    expect(recenterNeeded({ ...base, last, pos: north(A, 1), targetBearing: 0 })).toBe(true)
  })
  it('moves after a heading change of 15 degrees', () => {
    const last = { ...A, bearing: 0 }
    expect(recenterNeeded({ ...base, last, pos: A, targetBearing: 16 })).toBe(true)
    expect(recenterNeeded({ ...base, last, pos: A, targetBearing: 10 })).toBe(false)
  })
  it('a smaller view lowers the distance threshold', () => {
    const last = { ...A, bearing: 0 }
    const pos = north(A, 0.4)
    const big = recenterNeeded({ zoom: 12, viewW: 1200, viewH: 1200, last, pos, targetBearing: 0 })
    const small = recenterNeeded({ zoom: 12, viewW: 200, viewH: 200, last, pos, targetBearing: 0 })
    expect(small || !big).toBe(true)
  })
})

describe('chooseAutoZoom', () => {
  const view = { viewW: 400, viewH: 800, bearing: 0 }
  it('zooms in to the closest scale (our 1:35k) when the focus is next to the aircraft', () => {
    const r = chooseAutoZoom({ ...view, pos: A, focus: north(A, 0.2), near: true })
    expect(r).not.toBeNull()
    expect(r!.zoom).toBeGreaterThan(zoomForScale(A.lat, 35_000) - 0.2)
    expect(r!.zoom).toBeLessThanOrEqual(zoomForScale(A.lat, 35_000) + 1e-9)
    expect(r!.centre).not.toBeNull()
  })
  it('zooms out as the focus gets farther, never below the preferred zoom', () => {
    const near = chooseAutoZoom({ ...view, pos: A, focus: north(A, 2), near: false })
    const far = chooseAutoZoom({ ...view, pos: A, focus: north(A, 8), near: false })
    expect(near).not.toBeNull()
    expect(far === null || far.zoom <= near!.zoom).toBe(true)
    if (far) expect(far.zoom).toBeGreaterThanOrEqual(AUTO_ZOOM_PREFERRED)
  })
  it('returns null when even the widest zoom cannot hold the focus', () => {
    expect(chooseAutoZoom({ ...view, pos: A, focus: north(A, 100), near: false })).toBeNull()
  })
  it('keeps the camera on the aircraft away from the field', () => {
    const r = chooseAutoZoom({ ...view, pos: A, focus: north(A, 2), near: false })
    expect(r!.centre).toBeNull()
  })
  it('a look-ahead offset moves where the focus must fit', () => {
    // Focus south of the aircraft with north up: the aircraft sits low, so less room below.
    const without = chooseAutoZoom({ ...view, pos: A, focus: north(A, -3), near: false })
    const withOff = chooseAutoZoom({ ...view, pos: A, focus: north(A, -3), near: false, aheadOffsetDp: 200 })
    expect(without).not.toBeNull()
    expect(withOff === null || withOff.zoom <= without!.zoom).toBe(true)
  })
})

describe('focus tracker', () => {
  const tk = () => createFocusTracker()
  const parked = { speedKts: 0, parkedKts: 15 }
  const flying = { speedKts: 90, parkedKts: 15 }
  it('has no focus on the ground before anything is known', () => {
    const t = tk()
    // Parked at the field: the field itself is the (close-up) focus.
    const r = t.update({ pos: A, route: [], ...parked })
    expect(r?.nearNm).toBe(1)
  })
  it('keeps the departure as focus while flying away, with the wider radius after leaving', () => {
    const t = tk()
    t.update({ pos: A, route: [], ...parked })
    const early = t.update({ pos: north(A, 0.5), route: [], ...flying })
    expect(early?.nearNm).toBe(1)
    const left = t.update({ pos: north(A, 6), route: [], ...flying })
    expect(left?.nearNm).toBe(5)
    expect(distNm(left!.focus, A)).toBeLessThan(0.1)
  })
  it('uses the destination for an A to B route', () => {
    const t = tk()
    const route = [A, north(A, 30)]
    t.update({ pos: A, route, ...parked })
    const r = t.update({ pos: north(A, 3), route, ...flying })
    expect(distNm(r!.focus, route[1])).toBeLessThan(0.1)
    expect(r!.nearNm).toBe(5)
  })
  it('uses the start when the flight began at the route destination', () => {
    const t = tk()
    const route = [A, north(A, 30)]
    t.update({ pos: route[1], route, ...parked })
    const r = t.update({ pos: north(route[1], -3), route, ...flying })
    expect(distNm(r!.focus, route[0])).toBeLessThan(0.1)
  })
  it('a local flight (start = finish) focuses the start once left', () => {
    const t = tk()
    const route = [A, north(A, 10), A]
    t.update({ pos: A, route, ...parked })
    expect(t.update({ pos: north(A, 7), route, ...flying })?.nearNm).toBe(5)
  })
  it('key changes with the focus', () => {
    const t = tk()
    const r1 = t.update({ pos: A, route: [A, north(A, 30)], ...parked })
    const r2 = t.update({ pos: A, route: [A, east(A, 30)], ...parked })
    expect(r1!.key).not.toBe(r2!.key)
  })
  it('reset forgets the departure', () => {
    const t = tk()
    t.update({ pos: A, route: [], ...parked })
    t.reset()
    const far = north(A, 20)
    const r = t.update({ pos: far, route: [], ...flying })
    expect(distNm(r!.focus, far)).toBeLessThan(0.1)   // the old departure is gone
  })
})

describe('followCountdownSecs', () => {
  it('counts whole seconds up and ends at zero', () => {
    expect(followCountdownSecs(15_000, 0)).toBe(15)
    expect(followCountdownSecs(15_000, 14_001)).toBe(1)
    expect(followCountdownSecs(15_000, 15_000)).toBeNull()
    expect(followCountdownSecs(null, 0)).toBeNull()
  })
})

import { ownshipUpdateNeeded } from './followZoom'
describe('ownshipUpdateNeeded', () => {
  const a = { lat: 60, lng: 17, speedKts: 90, trackDeg: 90 }
  const east = (m: number) => ({ ...a, lng: a.lng + m / (111_320 * Math.cos(60 * Math.PI / 180)) })
  it('always updates the first fix', () => expect(ownshipUpdateNeeded(null, a, 11)).toBe(true))
  it('skips a second of flight at cruise zoom (about 1 dp)', () => expect(ownshipUpdateNeeded(a, east(46), 11)).toBe(false))
  it('updates once it has moved several dp at that zoom', () => expect(ownshipUpdateNeeded(a, east(200), 11)).toBe(true))
  it('updates every second at close zoom', () => expect(ownshipUpdateNeeded(a, east(46), 15)).toBe(true))
  it('updates on a turn, a speed change or crossing the trajectory speed', () => {
    expect(ownshipUpdateNeeded(a, { ...a, trackDeg: 93 }, 11)).toBe(true)
    expect(ownshipUpdateNeeded(a, { ...a, speedKts: 100 }, 11)).toBe(true)
    expect(ownshipUpdateNeeded({ ...a, speedKts: 3 }, { ...a, speedKts: 6 }, 11)).toBe(true)
  })
  it('ignores jitter in track below 2 degrees', () => expect(ownshipUpdateNeeded(a, { ...a, trackDeg: 91 }, 11)).toBe(false))
})

import { followOffset, zoomForScale, FOLLOW_EDGE_DP, AVOID_MARGIN_DP } from './followZoom'
import { computeMapScale } from './mapScale'

describe('follow offset', () => {
  const view = { viewW: 600, viewH: 1000 }
  it('track up: aircraft at the bottom edge', () => {
    expect(followOffset({ ...view, orientation: 'track', trackDeg: 90, airborne: true })).toEqual({ x: 0, y: 500 - FOLLOW_EDGE_DP })
  })
  it('course up: also at the bottom edge', () => {
    expect(followOffset({ ...view, orientation: 'course', trackDeg: 30, airborne: true }).x).toBe(0)
  })
  it('north up flying east: near the left edge', () => {
    expect(followOffset({ ...view, orientation: 'north', trackDeg: 90, airborne: true })).toEqual({ x: -225, y: 0 })
  })
  it('north up flying north: low on the screen', () => {
    expect(followOffset({ ...view, orientation: 'north', trackDeg: 0, airborne: true })).toEqual({ x: 0, y: 375 })
  })
  it('centred on the ground', () => {
    expect(followOffset({ ...view, orientation: 'track', trackDeg: 0, airborne: false })).toEqual({ x: 0, y: 0 })
  })
})

describe('zoomForScale', () => {
  it('round-trips with the map scale label', () => {
    const z = zoomForScale(55.6, 350_000)
    expect(computeMapScale(55.6, z, true, 100).ratio).toBe('1:350k')
  })
  it('a wider scale is a lower zoom', () => {
    expect(zoomForScale(55, 500_000)).toBeLessThan(zoomForScale(55, 250_000))
  })
})

import { createStopTracker, nearAnyPoint, STOPPED_CONFIRM_MS } from './followZoom'

describe('stop tracker', () => {
  it('first slow fix counts as stopped (flying mode started on the ground)', () => {
    const t = createStopTracker()
    expect(t.update({ speedKts: 0, altFt: 100, nowMs: 0 })).toBe(true)
    expect(t.update({ speedKts: 0, altFt: 100, nowMs: 1000 })).toBe(false)
  })
  it('after a flight: slow with a steady altitude for the confirm time', () => {
    const t = createStopTracker()
    t.update({ speedKts: 80, altFt: 1000, nowMs: 0 })
    let fired = false
    for (let s = 1; s <= 12; s++) fired = t.update({ speedKts: 3, altFt: 100 + (s % 2) * 10, nowMs: s * 1000 }) || fired
    expect(fired).toBe(true)
  })
  it('a slow hover with a changing altitude is not stopped', () => {
    const t = createStopTracker()
    t.update({ speedKts: 80, altFt: 1000, nowMs: 0 })
    let fired = false
    for (let s = 1; s <= 30; s++) fired = t.update({ speedKts: 5, altFt: 1000 - s * 15, nowMs: s * 1000 }) || fired
    expect(fired).toBe(false)
  })
  it('fires once until flying again', () => {
    const t = createStopTracker()
    t.update({ speedKts: 80, altFt: 0, nowMs: 0 })
    let n = 0
    for (let s = 1; s <= 40; s++) if (t.update({ speedKts: 0, altFt: 0, nowMs: s * 1000 })) n++
    expect(n).toBe(1)
    t.update({ speedKts: 80, altFt: 0, nowMs: 50_000 })
    for (let s = 51; s <= 51 + STOPPED_CONFIRM_MS / 1000 + 1; s++) if (t.update({ speedKts: 0, altFt: 0, nowMs: s * 1000 })) n++
    expect(n).toBe(2)
  })
  it('nearAnyPoint', () => {
    const p = { lat: 55.6, lng: 13.2 }
    expect(nearAnyPoint(p, [{ lat: 55.62, lng: 13.2 }], 1.5)).toBe(true)
    expect(nearAnyPoint(p, [{ lat: 55.65, lng: 13.2 }], 1.5)).toBe(false)
  })
})

describe('followOffset avoid box', () => {
  // The map area of a 10" tablet in flight (profile and gauges below it), dp.
  const view = { viewW: 600, viewH: 650 }
  // An instrument 200 dp square in the bottom-left corner, 8 dp from the edges.
  const box = { x0: -300 + 8, y0: 325 - 8 - 200, x1: -300 + 8 + 200, y1: 325 - 8 }
  it('north up, flying north-east: the aircraft would sit under the box, so it moves just above it', () => {
    const free = followOffset({ ...view, orientation: 'north', trackDeg: 45, airborne: true })
    expect(free.x).toBeGreaterThan(box.x0); expect(free.x).toBeLessThan(box.x1)
    expect(free.y).toBeGreaterThan(box.y0); expect(free.y).toBeLessThan(box.y1)
    const moved = followOffset({ ...view, orientation: 'north', trackDeg: 45, airborne: true, avoid: box })
    expect(moved).toEqual({ x: free.x, y: box.y0 - AVOID_MARGIN_DP })
  })
  it('leaves spots clear of the box alone (track up, north up flying west)', () => {
    expect(followOffset({ ...view, orientation: 'track', trackDeg: 45, airborne: true, avoid: box }))
      .toEqual(followOffset({ ...view, orientation: 'track', trackDeg: 45, airborne: true }))
    expect(followOffset({ ...view, orientation: 'north', trackDeg: 270, airborne: true, avoid: box }))
      .toEqual(followOffset({ ...view, orientation: 'north', trackDeg: 270, airborne: true }))
  })
  it('box at the top: the aircraft moves below it, never off the top of the map', () => {
    const top = { x0: -100, y0: -325 + 8, x1: 100, y1: -325 + 208 }
    expect(followOffset({ ...view, orientation: 'north', trackDeg: 180, airborne: true, avoid: top }))
      .toEqual({ x: 0, y: top.y1 + AVOID_MARGIN_DP })
  })
  it('box as tall as a short map: the aircraft moves to the side with more room', () => {
    const short = { viewW: 800, viewH: 200 }
    const left = { x0: -150, y0: -80, x1: 10, y1: 60 }
    expect(followOffset({ ...short, orientation: 'track', trackDeg: 0, airborne: true, avoid: left }))
      .toEqual({ x: 10 + AVOID_MARGIN_DP, y: 52 })
    const right = { x0: -10, y0: -80, x1: 150, y1: 60 }
    expect(followOffset({ ...short, orientation: 'track', trackDeg: 0, airborne: true, avoid: right }))
      .toEqual({ x: -10 - AVOID_MARGIN_DP, y: 52 })
  })
})
