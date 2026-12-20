/**
 * Notepad data: freehand ink pages for jotting down clearances, ATIS, QNH,
 * frequencies and the like in flight. Kept on this device only (AsyncStorage),
 * never synced, until the pilot clears it.
 *
 * Signing out (or another account signing in) wipes the notes like the other
 * private local data: on a shared club tablet the next pilot must not read
 * them (utils/userScope.ts).
 *
 * Coordinates are stored in page units: a page takes the size of the writing
 * area when its first stroke is drawn (`w`/`h`), and is drawn fitted into
 * whatever area is there later (rotation, split screen), so nothing written
 * is ever cut off.
 *
 * Pruning: empty pages are never stored (saveNotepad drops them on the way to
 * disk). Memory keeps a blank page while the pad is open (the page being
 * written on); closing the pad drops them from memory too.
 *
 * Everything above the storage section is pure, so it is unit-tested without
 * a device (notepad.test.ts). isNewPoint, strokePath and liveBox are
 * worklets: the pen calls them on the UI thread while a stroke is drawn.
 */
import AsyncStorage from '@react-native-async-storage/async-storage'
import { createValueStore } from './valueStore'

export interface NoteStroke {
  /** Pen width in page units. */
  w: number
  /** Flat x,y pairs in page units: [x0, y0, x1, y1, ...]. One pair is a dot. */
  p: number[]
}

/** Faint background printed on a page: writing lines, nothing, or a
 *  labelled form for an ATIS or a clearance. */
export type NoteTemplate = 'lines' | 'blank' | 'atis' | 'clearance'
export const NOTE_TEMPLATES: readonly NoteTemplate[] = ['lines', 'blank', 'atis', 'clearance']
export const TEMPLATE_LABEL: Record<NoteTemplate, string> = { lines: 'Lines', blank: 'Blank', atis: 'ATIS', clearance: 'Clearance' }
/** Row labels of the form templates, one per writing line (top to bottom). */
export const TEMPLATE_ROWS: Record<NoteTemplate, readonly string[]> = {
  lines: [],
  blank: [],
  atis: ['INFO', 'TIME', 'RWY', 'WIND', 'VIS', 'WX', 'CLOUD', 'T / DP', 'QNH', 'TL', 'REMARKS'],
  clearance: ['CLEARED TO', 'ROUTE', 'ALT / FL', 'DEPARTURE', 'FREQ', 'SQUAWK', 'NOTES'],
}

export interface NotePage {
  id: string
  tpl: NoteTemplate
  /** Size of the writing area when the first stroke was drawn; 0 until then. */
  w: number
  h: number
  /** Time of the first stroke (ms), shown so the pilot can tell how old an
   *  ATIS or clearance is. Cleared with the page. */
  startedAt: number | null
  strokes: NoteStroke[]
}

export interface NotepadDoc {
  pages: NotePage[]
  /** Index of the page shown when the notepad opens. */
  current: number
}

export const NOTEPAD_KEY = 'ovfr:notepad'
/** Each page under its own key: `ovfr:notepad:p:<page id>`. */
const NOTEPAD_PAGE_PREFIX = 'ovfr:notepad:p:'
/** Points closer than this (page units, ~dp) to the previous one are dropped:
 *  touch screens report many sub-pixel moves that only bloat the path. */
export const MIN_POINT_GAP = 1.5
/** Hard caps so a corrupted or runaway document can never exhaust memory or
 *  make every save large. A handwritten stroke needs a few hundred points; a
 *  page full of handwriting a few hundred strokes. */
export const MAX_PAGES = 50
export const MAX_STROKES_PER_PAGE = 1000
const MAX_POINTS_PER_STROKE = 1500

let idSeq = 0
function newPageId(now = Date.now()): string {
  idSeq = (idSeq + 1) % 1e6
  return `${now.toString(36)}-${idSeq.toString(36)}`
}

export function emptyPage(now = Date.now(), tpl: NoteTemplate = 'lines'): NotePage {
  return { id: newPageId(now), tpl, w: 0, h: 0, startedAt: null, strokes: [] }
}

export function emptyDoc(): NotepadDoc {
  return { pages: [emptyPage()], current: 0 }
}

export const pageHasInk = (p: NotePage) => p.strokes.length > 0

/** Whether (x, y) should become the next point of a stroke that has `n`
 *  points ending at (lx, ly): not past the point cap, and not within
 *  MIN_POINT_GAP of the last point. */
export function isNewPoint(n: number, lx: number, ly: number, x: number, y: number): boolean {
  'worklet'
  if (n >= MAX_POINTS_PER_STROKE) return false
  if (n === 0) return true
  const dx = x - lx, dy = y - ly
  return dx * dx + dy * dy >= MIN_POINT_GAP * MIN_POINT_GAP
}

export function r1(v: number): number {
  'worklet'
  return Math.round(v * 10) / 10
}

/**
 * SVG path for a stroke, smoothed with quadratic curves through the midpoints
 * of consecutive points (passes through the first and last point). A single
 * point becomes a zero-length line, which a round line cap draws as a dot.
 * Optional transform: each coordinate becomes v * k - o (the live stroke is
 * drawn in a small box around itself, in screen units).
 *
 * The live stroke builds the same path incrementally (Notepad.tsx): the part
 * before the final `L` only ever grows by one `Q` segment per new point.
 */
export function strokePath(p: readonly number[], k = 1, ox = 0, oy = 0): string {
  'worklet'
  const n = p.length >> 1
  if (n === 0) return ''
  const X = (i: number) => r1(p[2 * i] * k - ox)
  const Y = (i: number) => r1(p[2 * i + 1] * k - oy)
  if (n === 1) return `M${X(0)} ${Y(0)}l0 0.01`
  if (n === 2) return `M${X(0)} ${Y(0)}L${X(1)} ${Y(1)}`
  let d = `M${X(0)} ${Y(0)}`
  for (let i = 1; i < n - 1; i++) {
    const mx = r1(((p[2 * i] + p[2 * i + 2]) / 2) * k - ox), my = r1(((p[2 * i + 1] + p[2 * i + 3]) / 2) * k - oy)
    d += `Q${X(i)} ${Y(i)} ${mx} ${my}`
  }
  return d + `L${X(n - 1)} ${Y(n - 1)}`
}

/** The screen box the live stroke is drawn in: its bounds grown outward to a
 *  grid of `step`, so the box (a layout change) rarely changes. */
export function liveBox(minX: number, minY: number, maxX: number, maxY: number, step: number, cw: number, ch: number): { l: number; t: number; w: number; h: number } {
  'worklet'
  const l = Math.max(0, Math.floor((minX - step / 2) / step) * step)
  const t = Math.max(0, Math.floor((minY - step / 2) / step) * step)
  const r = Math.min(cw, Math.ceil((maxX + step / 2) / step) * step)
  const b = Math.min(ch, Math.ceil((maxY + step / 2) / step) * step)
  return { l, t, w: Math.max(1, r - l), h: Math.max(1, b - t) }
}

// Strokes are immutable, so derived data is cached per stroke object.
const pathCache = new WeakMap<NoteStroke, string>()
const boundsCache = new WeakMap<NoteStroke, readonly [number, number, number, number]>()

/** The stroke's path, computed once per stroke. */
export function strokeD(s: NoteStroke): string {
  let d = pathCache.get(s)
  if (d === undefined) { d = strokePath(s.p); pathCache.set(s, d) }
  return d
}

/** All strokes as a few paths: one per pen width, the strokes' subpaths
 *  joined. Few SVG elements, not one per stroke (each costs UI-thread time
 *  on Android). */
export function mergedPaths(strokes: readonly NoteStroke[]): { w: number; d: string }[] {
  const byW = new Map<number, string[]>()
  for (const s of strokes) {
    const list = byW.get(s.w)
    if (list) list.push(strokeD(s)); else byW.set(s.w, [strokeD(s)])
  }
  return [...byW].map(([w, ds]) => ({ w, d: ds.join('') }))
}

function strokeBounds(s: NoteStroke): readonly [number, number, number, number] {
  let b = boundsCache.get(s)
  if (!b) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (let i = 0; i + 1 < s.p.length; i += 2) {
      const x = s.p[i], y = s.p[i + 1]
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    b = [minX, minY, maxX, maxY]
    boundsCache.set(s, b)
  }
  return b
}

/** Fit scale for a page of pageW x pageH in a canvas: top-left aligned
 *  (handwriting starts at the top), never enlarged beyond 1:1 so a page
 *  written on a phone does not balloon on a tablet. */
export function fitScale(pageW: number, pageH: number, canvasW: number, canvasH: number): number {
  if (!(pageW > 0) || !(pageH > 0) || !(canvasW > 0) || !(canvasH > 0)) return 1
  return Math.min(1, canvasW / pageW, canvasH / pageH)
}

/** Furthest point of a stroke to the right and bottom (page units). The pen
 *  width is left out: strokes are clamped to the writing area, and counting
 *  half the pen would grow the page a little with every stroke at an edge. */
export function strokeExtent(s: NoteStroke): { x: number; y: number } {
  const [, , maxX, maxY] = strokeBounds(s)
  return { x: Math.max(0, maxX), y: Math.max(0, maxY) }
}

/** Squared distance from (px, py) to the segment a-b. */
function segDist2(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay
  const len2 = dx * dx + dy * dy
  let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2
  t = t < 0 ? 0 : t > 1 ? 1 : t
  const cx = ax + t * dx - px, cy = ay + t * dy - py
  return cx * cx + cy * cy
}

/** Whether segments a-b and c-d cross. */
function segsCross(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): boolean {
  const o = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) => (qx - px) * (ry - py) - (qy - py) * (rx - px)
  const d1 = o(cx, cy, dx, dy, ax, ay), d2 = o(cx, cy, dx, dy, bx, by)
  const d3 = o(ax, ay, bx, by, cx, cy), d4 = o(ax, ay, bx, by, dx, dy)
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
}

/** Squared distance between segments a-b and c-d (0 when they cross). */
function segSegDist2(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): number {
  if (segsCross(ax, ay, bx, by, cx, cy, dx, dy)) return 0
  return Math.min(
    segDist2(ax, ay, cx, cy, dx, dy), segDist2(bx, by, cx, cy, dx, dy),
    segDist2(cx, cy, ax, ay, bx, by), segDist2(dx, dy, ax, ay, bx, by),
  )
}

/**
 * Indices of the strokes an eraser moving from a to b (radius r, page units)
 * touches: any segment (or the dot) of the stroke within reach of the
 * eraser's path. A stroke whose bounding box is out of reach is skipped
 * without looking at its points.
 */
export function strokesHit(strokes: readonly NoteStroke[], ax: number, ay: number, bx: number, by: number, r: number): number[] {
  const hit: number[] = []
  const minX = Math.min(ax, bx) - r, maxX = Math.max(ax, bx) + r, minY = Math.min(ay, by) - r, maxY = Math.max(ay, by) + r
  strokes.forEach((s, i) => {
    const p = s.p, pad = s.w / 2
    const [sx0, sy0, sx1, sy1] = strokeBounds(s)
    if (sx1 < minX - pad || sx0 > maxX + pad || sy1 < minY - pad || sy0 > maxY + pad) return
    const rr = (r + pad) ** 2
    if (p.length === 2) { if (segDist2(p[0], p[1], ax, ay, bx, by) <= rr) hit.push(i); return }
    for (let k = 0; k + 3 < p.length; k += 2) {
      const x1 = p[k], y1 = p[k + 1], x2 = p[k + 2], y2 = p[k + 3]
      // Cheap reject: segment box entirely outside the eraser's box.
      if (Math.max(x1, x2) < minX - pad || Math.min(x1, x2) > maxX + pad || Math.max(y1, y2) < minY - pad || Math.min(y1, y2) > maxY + pad) continue
      if (segSegDist2(ax, ay, bx, by, x1, y1, x2, y2) <= rr) { hit.push(i); return }
    }
  })
  return hit
}

/** How old a note is, short enough for the header: "<1m", "25m", "2h05". */
export function ageLabel(startedAt: number | null, now = Date.now()): string | null {
  if (startedAt == null || !Number.isFinite(startedAt)) return null
  const min = Math.floor(Math.max(0, now - startedAt) / 60_000)
  if (min < 1) return '<1m'
  if (min < 60) return `${min}m`
  return `${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}`
}

/** UTC clock time "14:32Z" of a page's first stroke. */
export function startedLabel(ms: number | null): string | null {
  if (ms == null || !Number.isFinite(ms)) return null
  const d = new Date(ms)
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  return `${hh}:${mm}Z`
}

/** Y positions of the writing lines in an area `h` high. */
export function ruleYs(h: number, gap: number): number[] {
  const ys: number[] = []
  for (let y = gap; y < h; y += gap) ys.push(y)
  return ys
}

/**
 * Drops empty pages (keeps at least one) and clamps `current` so it still
 * points at the page the pilot was on, or the nearest one left. Run on close
 * so paging forward a few times never leaves a trail of blank pages.
 */
export function pruneEmptyPages(doc: NotepadDoc): NotepadDoc {
  const keepIdx: number[] = []
  doc.pages.forEach((p, i) => { if (pageHasInk(p)) keepIdx.push(i) })
  if (keepIdx.length === doc.pages.length) return doc
  if (keepIdx.length === 0) return { pages: [doc.pages[Math.min(doc.current, doc.pages.length - 1)] ?? emptyPage()], current: 0 }
  let current = keepIdx.findIndex(i => i >= doc.current)
  if (current < 0 || keepIdx[current] !== doc.current) {
    // The current page was empty: go to the last written page before it, else the first after it.
    const before = keepIdx.filter(i => i < doc.current)
    current = before.length ? keepIdx.indexOf(before[before.length - 1]) : 0
  }
  return { pages: keepIdx.map(i => doc.pages[i]), current }
}

function finite(v: unknown): v is number { return typeof v === 'number' && Number.isFinite(v) }

/** `current` read from storage, clamped to the pages there are. */
function clampCurrent(cur: unknown, n: number): number {
  return finite(cur) ? Math.max(0, Math.min(n - 1, Math.floor(cur))) : 0
}

/** One stored page, read defensively (null when it is not a page at all). */
function parsePage(rp: unknown): NotePage | null {
  if (!rp || typeof rp !== 'object') return null
  const o = rp as Record<string, unknown>
  const strokes: NoteStroke[] = []
  if (Array.isArray(o.strokes)) {
    for (const rs of o.strokes.slice(0, MAX_STROKES_PER_PAGE)) {
      const s = rs as Record<string, unknown> | null
      if (!s || !Array.isArray(s.p) || !finite(s.w) || s.w <= 0) continue
      const p = s.p.slice(0, MAX_POINTS_PER_STROKE * 2)
      if (p.length < 2 || p.length % 2 !== 0 || !p.every(finite)) continue
      strokes.push({ w: s.w, p: p as number[] })
    }
  }
  return {
    id: typeof o.id === 'string' && o.id ? o.id : newPageId(),
    tpl: NOTE_TEMPLATES.includes(o.tpl as NoteTemplate) ? o.tpl as NoteTemplate : 'lines',
    w: finite(o.w) && o.w > 0 ? o.w : 0,
    h: finite(o.h) && o.h > 0 ? o.h : 0,
    startedAt: finite(o.startedAt) && strokes.length ? o.startedAt : null,
    strokes,
  }
}

/** Reads a whole document in one string (the first storage format, still read
 *  once to migrate) defensively: anything malformed is dropped rather than
 *  thrown, so a bad write can never stop the notepad from opening. */
export function parseNotepad(raw: string | null | undefined): NotepadDoc {
  if (!raw) return emptyDoc()
  let data: unknown
  try { data = JSON.parse(raw) } catch { return emptyDoc() }
  if (!data || typeof data !== 'object' || !Array.isArray((data as { pages?: unknown }).pages)) return emptyDoc()
  const pages: NotePage[] = []
  for (const rp of (data as { pages: unknown[] }).pages.slice(0, MAX_PAGES)) {
    const pg = parsePage(rp)
    if (pg) pages.push(pg)
  }
  if (!pages.length) return emptyDoc()
  return { pages, current: clampCurrent((data as { current?: unknown }).current, pages.length) }
}

/** Compact JSON of one page: coordinates rounded to 0.1 page units. */
function serializePage(pg: NotePage): string {
  return JSON.stringify({
    id: pg.id, tpl: pg.tpl, w: r1(pg.w), h: r1(pg.h), startedAt: pg.startedAt,
    strokes: pg.strokes.map(s => ({ w: s.w, p: s.p.map(r1) })),
  })
}

// ── Storage format: an index plus one key per page ───────────────────────────
// A stroke rewrites only its own page, not every page of the pad.

export const pageKey = (id: string) => `${NOTEPAD_PAGE_PREFIX}${id}`
const isNotepadKey = (k: string) => k === NOTEPAD_KEY || k.startsWith(NOTEPAD_PAGE_PREFIX)

/** The index: page order and the page shown on opening. */
function serializeIndex(doc: NotepadDoc): string {
  return JSON.stringify({ v: 2, current: doc.current, pages: doc.pages.map(p => p.id) })
}

/** Reads the index of the per-page format; null for anything else (the first
 *  single-value format, or garbage). */
export function parseIndex(raw: string): { ids: string[]; current: unknown } | null {
  let o: { v?: unknown; current?: unknown; pages?: unknown }
  try { o = JSON.parse(raw) } catch { return null }
  if (!o || typeof o !== 'object' || o.v !== 2 || !Array.isArray(o.pages)) return null
  return { ids: (o.pages as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, MAX_PAGES), current: o.current }
}

export interface SavedState { index: string | null; pages: Map<string, NotePage> }

/**
 * What a save must write: pages whose object changed since the last save,
 * removal of pages no longer in the document, and the index when it changed.
 * Pages are immutable (every edit makes a new object), so identity says
 * whether a page changed.
 */
export function planSave(prev: SavedState, doc: NotepadDoc): { set: Record<string, string>; remove: string[]; next: SavedState } {
  const set: Record<string, string> = {}
  const pages = new Map<string, NotePage>()
  for (const pg of doc.pages) {
    pages.set(pg.id, pg)
    if (prev.pages.get(pg.id) !== pg) set[pageKey(pg.id)] = serializePage(pg)
  }
  const remove = [...prev.pages.keys()].filter(id => !pages.has(id)).map(pageKey)
  const index = serializeIndex(doc)
  if (index !== prev.index) set[NOTEPAD_KEY] = index
  return { set, remove, next: { index, pages } }
}

/** Builds the document from a parsed index and its stored pages; a missing
 *  or corrupt page is skipped. */
export function docFromIndex(idx: { ids: string[]; current: unknown }, pageRaws: Record<string, string | null | undefined>): NotepadDoc {
  const pages: NotePage[] = []
  for (const id of idx.ids) {
    const raw = pageRaws[pageKey(id)]
    if (!raw) continue
    let data: unknown
    try { data = JSON.parse(raw) } catch { continue }
    const pg = parsePage(data)
    if (pg) pages.push({ ...pg, id })
  }
  if (!pages.length) return emptyDoc()
  return { pages, current: clampCurrent(idx.current, pages.length) }
}

// ── In-memory state for this app run ─────────────────────────────────────────
// The document stays in memory once loaded (reopening is instant), and the
// undo history and the finger setting survive closing and reopening the pad.
// All of it is dropped on wipe (sign-out, account switch).

export interface UndoEntry {
  /** The page as it was before the change, at its index then. */
  prev: NotePage
  index: number
  /** 'page' = the change replaced this page; 'delete' = the page was removed. */
  kind: 'page' | 'delete'
}

export const notepadState: { doc: NotepadDoc | null; undo: UndoEntry[]; fingerOff: boolean } = { doc: null, undo: [], fingerOff: false }

/** Whether any page has ink: drives the dot on the map's notepad button. */
export const notepadHasNotes = createValueStore(false)

/** 'readFailed': the stored notes could not be read, so nothing is written
 *  (writing would orphan them) until a later read succeeds. 'writeFailed':
 *  the latest change is only in memory; it is retried. */
export type NotepadStorageStatus = 'ok' | 'readFailed' | 'writeFailed'
export const notepadStorageStatus = createValueStore<NotepadStorageStatus>('ok')

/** Bumped by a wipe: results of loads and saves started before it are dropped. */
let generation = 0
let loading: Promise<NotepadDoc> | null = null
/** What storage holds, as far as this app run knows (set on load and save). */
let saved: SavedState = { index: null, pages: new Map() }
/** Storage may hold page keys this run does not know (after a failed write,
 *  or pages skipped on load): sweep them out on the next successful save. */
let sweepNeeded = false
/** Newest document waiting to be written; one write runs at a time. */
let pending: NotepadDoc | null = null
let running: Promise<void> | null = null
/** Last document whose write failed: retried on close and in the background. */
let dirty: NotepadDoc | null = null

const RETRY_MS = 1000
const sleep = (ms: number) => new Promise<void>(res => setTimeout(res, ms))

type ReadResult = { ok: true; doc: NotepadDoc } | { ok: false }

async function readStored(): Promise<ReadResult> {
  let raw: string | null
  try { raw = await AsyncStorage.getItem(NOTEPAD_KEY) } catch { return { ok: false } }
  if (!raw) { saved = { index: null, pages: new Map() }; return { ok: true, doc: emptyDoc() } }
  const idx = parseIndex(raw)
  if (!idx) {
    // First format (the whole pad in one value) or garbage: written back in
    // the per-page format on the next save, which replaces this value.
    saved = { index: null, pages: new Map() }
    sweepNeeded = true
    return { ok: true, doc: parseNotepad(raw) }
  }
  let pageRaws: Record<string, string | null>
  try { pageRaws = idx.ids.length ? await AsyncStorage.getMany(idx.ids.map(pageKey)) : {} } catch { return { ok: false } }
  const doc = docFromIndex(idx, pageRaws)
  saved = { index: raw, pages: new Map(doc.pages.map(p => [p.id, p])) }
  if (doc.pages.filter(pageHasInk).length < idx.ids.length) sweepNeeded = true
  return { ok: true, doc }
}

/**
 * Loads the stored document once per app run (shared by every caller). A
 * failed read is not cached: the next call reads again. If notes were
 * written in memory meanwhile, they are kept after the stored pages.
 */
export function loadNotepad(): Promise<NotepadDoc> {
  if (notepadState.doc && notepadStorageStatus.get() !== 'readFailed') return Promise.resolve(notepadState.doc)
  if (!loading) {
    const gen = generation
    loading = readStored()
      .then(r => {
        if (gen !== generation) return notepadState.doc ?? emptyDoc()   // wiped meanwhile: never bring old notes back
        if (!r.ok) { notepadStorageStatus.set('readFailed'); return notepadState.doc ?? emptyDoc() }
        let doc = r.doc
        const unsaved = notepadState.doc?.pages.filter(pageHasInk) ?? []
        if (unsaved.length) {
          const stored = doc.pages.filter(pageHasInk)
          const pages = [...stored, ...unsaved].slice(0, MAX_PAGES)
          doc = { pages, current: Math.min(stored.length, pages.length - 1) }
        }
        notepadState.doc = doc
        notepadStorageStatus.set('ok')
        notepadHasNotes.set(doc.pages.some(pageHasInk))
        if (unsaved.length) void saveNotepad(doc)
        return doc
      })
      .finally(() => { loading = null })
  }
  return loading
}

/** Whether notes are stored, from the index alone (cheap: for the map
 *  button's dot at start, before anything else is loaded). */
export async function peekHasNotes(): Promise<void> {
  const gen = generation
  let has = false
  try {
    const raw = await AsyncStorage.getItem(NOTEPAD_KEY)
    // Empty pages are never stored, so any page in the index has ink; the
    // first format was only ever stored with ink.
    has = !!raw && (parseIndex(raw)?.ids.length ?? 1) > 0
  } catch { return }
  if (gen === generation && !notepadState.doc) notepadHasNotes.set(has)
}

async function removeAllStored(): Promise<void> {
  const keys = (await AsyncStorage.getAllKeys()).filter(isNotepadKey)
  if (keys.length) await AsyncStorage.removeMany(keys)
}

/** Writes one document; false when storage refused it. */
async function writeDoc(doc: NotepadDoc, gen: number): Promise<boolean> {
  if (gen !== generation) return true                        // wiped: drop
  const pruned = pruneEmptyPages(doc)
  try {
    if (pruned.pages.length === 1 && !pageHasInk(pruned.pages[0])) {
      // Empty pad: remove every notepad key, also ones this run never knew.
      await removeAllStored()
      saved = { index: null, pages: new Map() }
      sweepNeeded = false
      return true
    }
    const plan = planSave(saved, pruned)
    // Pages first, index last: a crash in between leaves the old index, which
    // still points at pages that exist.
    const { [NOTEPAD_KEY]: index, ...pages } = plan.set
    if (Object.keys(pages).length) await AsyncStorage.setMany(pages)
    if (index) await AsyncStorage.setItem(NOTEPAD_KEY, index)
    if (plan.remove.length) await AsyncStorage.removeMany(plan.remove)
    saved = plan.next
    if (sweepNeeded) {
      const keep = new Set(pruned.pages.map(p => pageKey(p.id)))
      const orphans = (await AsyncStorage.getAllKeys()).filter(k => k.startsWith(NOTEPAD_PAGE_PREFIX) && !keep.has(k))
      if (orphans.length) await AsyncStorage.removeMany(orphans)
      sweepNeeded = false
    }
    return true
  } catch {
    // Unknown what landed: the next save rewrites every page, then sweeps
    // page keys that are no longer in the pad.
    saved = { index: null, pages: new Map() }
    sweepNeeded = true
    return false
  }
}

async function drain(): Promise<void> {
  while (pending) {
    const doc = pending
    pending = null
    const gen = generation
    let ok = await writeDoc(doc, gen)
    if (!ok && !pending) { await sleep(RETRY_MS); if (!pending) ok = await writeDoc(doc, gen) }
    if (gen !== generation) continue
    if (ok) {
      if (!pending) { dirty = null; if (notepadStorageStatus.get() === 'writeFailed') notepadStorageStatus.set('ok') }
    } else if (!pending) {
      dirty = doc
      notepadStorageStatus.set('writeFailed')
    }
  }
}

/**
 * Saves the document: called at the end of every stroke, so an app killed
 * right after writing keeps the note. One write runs at a time and only the
 * newest waiting document is written next (quick strokes do not queue up a
 * write each). A failed write is retried once; if that fails too the status
 * says so and the document is retried on close and when the app goes to the
 * background (retryPendingSave). Nothing is written after a failed read.
 */
export function saveNotepad(doc: NotepadDoc): Promise<void> {
  notepadHasNotes.set(doc.pages.some(pageHasInk))
  if (notepadStorageStatus.get() === 'readFailed') return Promise.resolve()
  pending = doc
  if (!running) running = drain().finally(() => { running = null })
  return running
}

/** Writes the last document whose save failed, if any. */
export function retryPendingSave(): Promise<void> {
  return dirty ? saveNotepad(dirty) : Promise.resolve()
}

/** Forgets the notes in memory (sign-out, account switch). Loads and saves
 *  still in flight are dropped (generation). */
export function wipeNotepadMemory(): void {
  generation++
  notepadState.doc = null
  notepadState.undo = []
  notepadState.fingerOff = false
  pending = null
  dirty = null
  notepadHasNotes.set(false)
  notepadStorageStatus.set('ok')
}

/** Removes every stored notepad key (sign-out, account switch), after a
 *  write still in flight. If listing the keys fails, removes the known ones. */
export function wipeNotepadStorage(): Promise<void> {
  const known = [NOTEPAD_KEY, ...[...saved.pages.keys()].map(pageKey)]
  return (running ?? Promise.resolve())
    .then(removeAllStored)
    .catch(() => AsyncStorage.removeMany(known).catch(() => {}))
    .finally(() => { saved = { index: null, pages: new Map() }; sweepNeeded = false })
}
