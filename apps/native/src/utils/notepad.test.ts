/** Notepad page model: path smoothing, point thinning, fitting, pruning and defensive parsing. */
import { describe, expect, it, vi } from 'vitest'

vi.mock('@react-native-async-storage/async-storage', () => ({ default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() } }))

import {
  NOTEPAD_KEY, ageLabel, strokesHit, MIN_POINT_GAP, emptyPage, fitPage, docFromStorage, pageKey, parseNotepad, planSave, pruneEmptyPages, pushPoint, startedLabel, strokeExtent, strokePath,
  type NotePage, type NotepadDoc,
} from './notepad'

const inked = (id: string): NotePage => ({ ...emptyPage(), id, w: 400, h: 600, startedAt: 1, strokes: [{ w: 3, p: [0, 0, 10, 10] }] })
const blank = (id: string): NotePage => ({ ...emptyPage(), id })

describe('pushPoint', () => {
  it('drops points closer than the minimum gap', () => {
    const p: number[] = []
    expect(pushPoint(p, 10, 10)).toBe(true)
    expect(pushPoint(p, 10 + MIN_POINT_GAP / 2, 10)).toBe(false)
    expect(pushPoint(p, 20, 10)).toBe(true)
    expect(p).toEqual([10, 10, 20, 10])
  })
})

describe('strokePath', () => {
  it('draws a dot for a single point and a line for two', () => {
    expect(strokePath([5, 6])).toBe('M5 6l0 0.01')
    expect(strokePath([0, 0, 10, 5])).toBe('M0 0L10 5')
  })
  it('smooths through midpoints and ends on the last point', () => {
    expect(strokePath([0, 0, 10, 0, 10, 10])).toBe('M0 0Q10 0 10 5L10 10')
  })
  it('is empty for no points', () => { expect(strokePath([])).toBe('') })
  it('applies scale and offset', () => { expect(strokePath([10, 20, 30, 40], 2, 5, 10)).toBe('M15 30L55 70') })
})

describe('fitPage', () => {
  it('keeps 1:1 when the page fits', () => { expect(fitPage(400, 600, 800, 1000).scale).toBe(1) })
  it('shrinks a portrait page into a landscape area', () => { expect(fitPage(400, 800, 800, 400).scale).toBe(0.5) })
  it('falls back to 1:1 for an unsized page', () => { expect(fitPage(0, 0, 800, 400).scale).toBe(1) })
})

describe('strokeExtent', () => {
  it('is the furthest point plus half the pen', () => { expect(strokeExtent({ w: 4, p: [10, 50, 300, 20] })).toEqual({ x: 302, y: 52 }) })
})

describe('strokesHit', () => {
  const strokes = [
    { w: 2, p: [0, 0, 10, 0] },          // short line at the top left
    { w: 2, p: [0, 100, 400, 100] },     // long line: no points in its middle
    { w: 2, p: [300, 300] },             // a dot
  ]
  it('finds a stroke whose points the eraser passes', () => { expect(strokesHit(strokes, 5, -20, 5, 20, 5)).toEqual([0]) })
  it('finds a long line crossed between its points', () => { expect(strokesHit(strokes, 200, 90, 200, 110, 4)).toEqual([1]) })
  it('finds a dot under the eraser', () => { expect(strokesHit(strokes, 305, 300, 305, 300, 6)).toEqual([2]) })
  it('misses what is out of reach', () => { expect(strokesHit(strokes, 200, 200, 210, 200, 10)).toEqual([]) })
})

describe('ageLabel', () => {
  const t0 = Date.UTC(2026, 0, 1, 10, 0)
  it('reads in minutes, then hours', () => {
    expect(ageLabel(t0, t0 + 20_000)).toBe('<1m')
    expect(ageLabel(t0, t0 + 25 * 60_000)).toBe('25m')
    expect(ageLabel(t0, t0 + 125 * 60_000)).toBe('2h05')
  })
  it('is null without a start', () => { expect(ageLabel(null)).toBeNull() })
})

describe('startedLabel', () => {
  it('formats UTC clock time', () => { expect(startedLabel(Date.UTC(2026, 0, 1, 9, 5))).toBe('09:05Z') })
  it('is null without a start', () => { expect(startedLabel(null)).toBeNull() })
})

describe('pruneEmptyPages', () => {
  it('keeps one page when all are blank', () => {
    const d = pruneEmptyPages({ pages: [blank('a'), blank('b')], current: 1 })
    expect(d.pages.map(p => p.id)).toEqual(['b'])
    expect(d.current).toBe(0)
  })
  it('keeps the current written page selected', () => {
    const d = pruneEmptyPages({ pages: [inked('a'), blank('b'), inked('c'), blank('d')], current: 2 })
    expect(d.pages.map(p => p.id)).toEqual(['a', 'c'])
    expect(d.pages[d.current].id).toBe('c')
  })
  it('moves from a blank current page to the last written page before it', () => {
    const d = pruneEmptyPages({ pages: [inked('a'), inked('b'), blank('c')], current: 2 })
    expect(d.pages[d.current].id).toBe('b')
  })
  it('returns the same object when nothing is blank', () => {
    const doc: NotepadDoc = { pages: [inked('a')], current: 0 }
    expect(pruneEmptyPages(doc)).toBe(doc)
  })
})

describe('per-page storage', () => {
  const a = inked('a'), b = inked('b')
  it('writes every page and the index the first time, then only what changed', () => {
    const first = planSave({ index: null, pages: new Map() }, { pages: [a, b], current: 0 })
    expect(Object.keys(first.set).sort()).toEqual([NOTEPAD_KEY, pageKey('a'), pageKey('b')].sort())
    const b2 = { ...b, strokes: [...b.strokes, { w: 3, p: [1, 1] }] }
    const second = planSave(first.next, { pages: [a, b2], current: 0 })
    expect(Object.keys(second.set)).toEqual([pageKey('b')])     // page a untouched, index unchanged
    expect(second.remove).toEqual([])
  })
  it('removes deleted pages and rewrites the index', () => {
    const first = planSave({ index: null, pages: new Map() }, { pages: [a, b], current: 1 })
    const next = planSave(first.next, { pages: [a], current: 0 })
    expect(next.remove).toEqual([pageKey('b')])
    expect(Object.keys(next.set)).toEqual([NOTEPAD_KEY])
  })
  it('round-trips through storage and skips a missing page', () => {
    const plan = planSave({ index: null, pages: new Map() }, { pages: [a, b], current: 1 })
    const back = docFromStorage(plan.set[NOTEPAD_KEY], plan.set)
    expect(back.pages.map(p => p.id)).toEqual(['a', 'b'])
    expect(back.current).toBe(1)
    const { [pageKey('a')]: _gone, ...rest } = plan.set
    expect(docFromStorage(plan.set[NOTEPAD_KEY], rest).pages.map(p => p.id)).toEqual(['b'])
  })
})

describe('parseNotepad', () => {
  it('reads the first storage format (one value for the whole pad)', () => {
    const raw = JSON.stringify({ v: 1, current: 1, pages: [inked('a'), inked('b')] })
    const back = parseNotepad(raw)
    expect(back.current).toBe(1)
    expect(back.pages.map(p => p.id)).toEqual(['a', 'b'])
    expect(back.pages[0].strokes[0].p).toEqual([0, 0, 10, 10])
  })
  it('never throws on garbage and drops malformed strokes', () => {
    expect(parseNotepad('{nope').pages).toHaveLength(1)
    expect(parseNotepad('null').pages).toHaveLength(1)
    const d = parseNotepad(JSON.stringify({ current: 9, pages: [{ id: 'x', w: 100, h: 100, startedAt: 5, strokes: [
      { w: 3, p: [1, 2, 3] }, { w: -1, p: [1, 2] }, { w: 3, p: [1, 'a'] }, { w: 3, p: [1, 2, 3, 4] },
    ] }] }))
    expect(d.current).toBe(0)
    expect(d.pages[0].strokes).toEqual([{ w: 3, p: [1, 2, 3, 4] }])
  })
  it('keeps a known background and falls back to lines', () => {
    const d = parseNotepad(JSON.stringify({ pages: [{ id: 'a', tpl: 'atis', strokes: [] }, { id: 'b', tpl: 'nonsense', strokes: [] }] }))
    expect(d.pages.map(p => p.tpl)).toEqual(['atis', 'lines'])
  })
  it('clears the start time of a page without strokes', () => {
    const d = parseNotepad(JSON.stringify({ pages: [{ id: 'x', startedAt: 5, strokes: [] }] }))
    expect(d.pages[0].startedAt).toBeNull()
  })
})
