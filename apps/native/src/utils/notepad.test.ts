/** Notepad page model (path smoothing, fitting, pruning, eraser hits, defensive parsing) and its storage
 *  (per-page keys, failed reads and writes, write coalescing, wipe races) against an in-memory AsyncStorage. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

// ── in-memory AsyncStorage with switchable failures ─────────────────────────
const mem = vi.hoisted(() => ({
  store: new Map<string, string>(),
  fail: { get: false, set: false, keys: false },
  getDelay: 0,
  setManyCalls: 0,
}))
vi.mock('@react-native-async-storage/async-storage', () => {
  const boom = () => { throw new Error('storage error') }
  const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
  return { default: {
    getItem: async (k: string) => { if (mem.getDelay) await wait(mem.getDelay); if (mem.fail.get) boom(); return mem.store.get(k) ?? null },
    getMany: async (ks: string[]) => { if (mem.fail.get) boom(); return Object.fromEntries(ks.map(k => [k, mem.store.get(k) ?? null])) },
    setItem: async (k: string, v: string) => { if (mem.fail.set) boom(); mem.store.set(k, v) },
    setMany: async (e: Record<string, string>) => { mem.setManyCalls++; if (mem.fail.set) boom(); for (const [k, v] of Object.entries(e)) mem.store.set(k, v) },
    removeMany: async (ks: string[]) => { if (mem.fail.set) boom(); for (const k of ks) mem.store.delete(k) },
    getAllKeys: async () => { if (mem.fail.keys) boom(); return [...mem.store.keys()] },
  } }
})

import {
  NOTEPAD_KEY, ageLabel, docFromIndex, emptyPage, fitScale, isNewPoint, liveBox, mergedPaths, pageKey, parseIndex, parseNotepad,
  planSave, pruneEmptyPages, ruleYs, startedLabel, strokeD, strokeExtent, strokePath, strokesHit, MIN_POINT_GAP,
  type NotePage, type NotepadDoc,
} from './notepad'

const inked = (id: string, p = [0, 0, 10, 10]): NotePage => ({ ...emptyPage(), id, w: 400, h: 600, startedAt: 1, strokes: [{ w: 3, p }] })
const blank = (id: string): NotePage => ({ ...emptyPage(), id })

describe('isNewPoint', () => {
  it('takes the first point and drops points closer than the minimum gap', () => {
    expect(isNewPoint(0, 0, 0, 10, 10)).toBe(true)
    expect(isNewPoint(1, 10, 10, 10 + MIN_POINT_GAP / 2, 10)).toBe(false)
    expect(isNewPoint(1, 10, 10, 20, 10)).toBe(true)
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
  it('only grows by one Q segment before the final L per new point (the live stroke builds it that way)', () => {
    const a = strokePath([0, 0, 10, 0, 10, 10]), b = strokePath([0, 0, 10, 0, 10, 10, 20, 10])
    const prefix = (d: string) => d.slice(0, d.lastIndexOf('L'))
    expect(prefix(b).startsWith(prefix(a))).toBe(true)
    expect(prefix(b).slice(prefix(a).length)).toBe('Q10 10 15 10')
  })
})

describe('liveBox', () => {
  it('snaps the bounds outward to the grid and stays inside the canvas', () => {
    expect(liveBox(100, 100, 120, 130, 96, 1000, 1000)).toEqual({ l: 0, t: 0, w: 192, h: 192 })
    expect(liveBox(900, 900, 990, 990, 96, 1000, 1000)).toEqual({ l: 768, t: 768, w: 232, h: 232 })
  })
})

describe('mergedPaths', () => {
  it('joins strokes of one width into one path, one path per width', () => {
    const s1 = { w: 3, p: [0, 0, 10, 0] }, s2 = { w: 3, p: [5, 5] }, s3 = { w: 5, p: [1, 1, 2, 2] }
    const m = mergedPaths([s1, s2, s3])
    expect(m).toEqual([{ w: 3, d: 'M0 0L10 0M5 5l0 0.01' }, { w: 5, d: 'M1 1L2 2' }])
  })
  it('caches each stroke path', () => {
    const s = { w: 3, p: [0, 0, 10, 0] }
    expect(strokeD(s)).toBe(strokeD(s))
  })
})

describe('fitScale', () => {
  it('keeps 1:1 when the page fits', () => { expect(fitScale(400, 600, 800, 1000)).toBe(1) })
  it('shrinks a portrait page into a landscape area', () => { expect(fitScale(400, 800, 800, 400)).toBe(0.5) })
  it('falls back to 1:1 for an unsized page', () => { expect(fitScale(0, 0, 800, 400)).toBe(1) })
})

describe('strokeExtent', () => {
  it('is the furthest point, without the pen width (no page growth from strokes at the edge)', () => {
    expect(strokeExtent({ w: 4, p: [10, 50, 300, 20] })).toEqual({ x: 300, y: 50 })
  })
})

describe('ruleYs', () => {
  it('lists the lines inside the area', () => { expect(ruleYs(200, 56)).toEqual([56, 112, 168]) })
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

describe('storage format', () => {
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
  it('round-trips and skips a missing page', () => {
    const plan = planSave({ index: null, pages: new Map() }, { pages: [a, b], current: 1 })
    const idx = parseIndex(plan.set[NOTEPAD_KEY])!
    const back = docFromIndex(idx, plan.set)
    expect(back.pages.map(p => p.id)).toEqual(['a', 'b'])
    expect(back.current).toBe(1)
    const { [pageKey('a')]: _gone, ...rest } = plan.set
    expect(docFromIndex(idx, rest).pages.map(p => p.id)).toEqual(['b'])
  })
  it('does not take the first format or garbage for an index', () => {
    expect(parseIndex(JSON.stringify({ v: 1, pages: [inked('a')] }))).toBeNull()
    expect(parseIndex('{nope')).toBeNull()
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

// ── storage behaviour: a fresh module per test (its state is per app run) ────
describe('storage', () => {
  type Mod = typeof import('./notepad')
  let m: Mod
  const storedIds = () => JSON.parse(mem.store.get(NOTEPAD_KEY) ?? '{"pages":[]}').pages as string[]
  const seed = (doc: NotepadDoc) => {
    const plan = planSave({ index: null, pages: new Map() }, doc)
    for (const [k, v] of Object.entries(plan.set)) mem.store.set(k, v)
  }

  beforeEach(async () => {
    mem.store.clear()
    mem.fail = { get: false, set: false, keys: false }
    mem.getDelay = 0
    mem.setManyCalls = 0
    vi.resetModules()
    m = await import('./notepad')
  })

  it('loads per-page storage and says whether there are notes from the index alone', async () => {
    seed({ pages: [inked('a'), inked('b')], current: 1 })
    await m.peekHasNotes()
    expect(m.notepadHasNotes.get()).toBe(true)
    const d = await m.loadNotepad()
    expect(d.pages.map(p => p.id)).toEqual(['a', 'b'])
    expect(d.current).toBe(1)
  })

  it('migrates the first format on the next save', async () => {
    mem.store.set(NOTEPAD_KEY, JSON.stringify({ v: 1, current: 0, pages: [inked('a')] }))
    const d = await m.loadNotepad()
    await m.saveNotepad(d)
    expect(storedIds()).toEqual(['a'])
    expect(mem.store.has(pageKey('a'))).toBe(true)
  })

  it('after a failed read writes nothing, and keeps notes written meanwhile once a read succeeds', async () => {
    seed({ pages: [inked('a')], current: 0 })
    const before = new Map(mem.store)
    mem.fail.get = true
    await m.loadNotepad()
    expect(m.notepadStorageStatus.get()).toBe('readFailed')
    const fresh: NotepadDoc = { pages: [inked('n')], current: 0 }
    m.notepadState.doc = fresh
    await m.saveNotepad(fresh)
    await m.saveNotepad({ pages: [blank('x')], current: 0 })      // an "empty pad" save must not remove anything either
    expect(mem.store).toEqual(before)
    m.notepadState.doc = fresh
    mem.fail.get = false
    const d = await m.loadNotepad()
    expect(m.notepadStorageStatus.get()).toBe('ok')
    expect(d.pages.map(p => p.id)).toEqual(['a', 'n'])
    await new Promise(r => setTimeout(r, 0))
    await m.saveNotepad(d)
    expect(storedIds()).toEqual(['a', 'n'])
  })

  it('retries a failed write, reports it, and saves it later', async () => {
    mem.fail.set = true
    await m.saveNotepad({ pages: [inked('a')], current: 0 })      // first try + one retry after a second
    expect(m.notepadStorageStatus.get()).toBe('writeFailed')
    expect(mem.store.size).toBe(0)
    mem.fail.set = false
    await m.retryPendingSave()
    expect(m.notepadStorageStatus.get()).toBe('ok')
    expect(storedIds()).toEqual(['a'])
  }, 5000)

  it('writes only the newest of several queued saves', async () => {
    const p1 = inked('a', [0, 0, 1, 1]), p2 = inked('a', [0, 0, 2, 2]), p3 = inked('a', [0, 0, 3, 3])
    void m.saveNotepad({ pages: [p1], current: 0 })
    void m.saveNotepad({ pages: [p2], current: 0 })
    await m.saveNotepad({ pages: [p3], current: 0 })
    expect(mem.setManyCalls).toBe(2)                              // the first, then only the newest
    expect(JSON.parse(mem.store.get(pageKey('a'))!).strokes[0].p).toEqual([0, 0, 3, 3])
  })

  it('sweeps page keys it does not know about on the next save, and removes them all for an empty pad', async () => {
    seed({ pages: [inked('a')], current: 0 })
    mem.store.set(NOTEPAD_KEY, JSON.stringify({ v: 2, current: 0, pages: ['a', 'corrupt'] }))
    mem.store.set(pageKey('corrupt'), '{nope')
    mem.store.set(pageKey('orphan'), '{}')
    const d = await m.loadNotepad()
    await m.saveNotepad({ ...d, pages: [...d.pages, inked('b')] })
    expect([...mem.store.keys()].filter(k => k.startsWith('ovfr:notepad:p:')).sort()).toEqual([pageKey('a'), pageKey('b')])
    mem.store.set(pageKey('orphan2'), '{}')
    await m.saveNotepad({ pages: [blank('z')], current: 0 })
    expect([...mem.store.keys()]).toEqual([])
  })

  it('never brings notes back that a wipe dropped while they were loading', async () => {
    seed({ pages: [inked('a')], current: 0 })
    mem.getDelay = 20
    const loading = m.loadNotepad()
    m.wipeNotepadMemory()
    await loading
    expect(m.notepadState.doc).toBeNull()
    expect(m.notepadHasNotes.get()).toBe(false)
  })

  it('wipe removes the known keys when listing fails, and later saves still work', async () => {
    seed({ pages: [inked('a')], current: 0 })
    await m.loadNotepad()
    mem.fail.keys = true
    m.wipeNotepadMemory()
    await m.wipeNotepadStorage()
    expect(mem.store.size).toBe(0)
    mem.fail.keys = false
    await m.saveNotepad({ pages: [inked('b')], current: 0 })
    expect(storedIds()).toEqual(['b'])
  })
})
