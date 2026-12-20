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
 * Everything here except the load/save pair is pure, so it is unit-tested
 * without a device (notepad.test.ts). pushPoint and strokePath are worklets:
 * the pen calls them on the UI thread while a stroke is drawn.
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
export const NOTEPAD_PAGE_PREFIX = 'ovfr:notepad:p:'
/** Points closer than this (page units, ~dp) to the previous one are dropped:
 *  touch screens report many sub-pixel moves that only bloat the path. */
export const MIN_POINT_GAP = 1.5
/** Hard caps so a corrupted or runaway document can never exhaust memory. */
export const MAX_PAGES = 50
export const MAX_STROKES_PER_PAGE = 2000
export const MAX_POINTS_PER_STROKE = 4000

let idSeq = 0
export function newPageId(now = Date.now()): string {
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

/** Appends (x, y) to a flat point list unless it is within MIN_POINT_GAP of
 *  the last point. Mutates and returns whether a point was added. */
export function pushPoint(pts: number[], x: number, y: number): boolean {
  'worklet'
  const n = pts.length
  if (n >= MAX_POINTS_PER_STROKE * 2) return false
  if (n >= 2) {
    const dx = x - pts[n - 2], dy = y - pts[n - 1]
    if (dx * dx + dy * dy < MIN_POINT_GAP * MIN_POINT_GAP) return false
  }
  pts.push(x, y)
  return true
}

function r1(v: number): number {
  'worklet'
  return Math.round(v * 10) / 10
}

/**
 * SVG path for a stroke, smoothed with quadratic curves through the midpoints
 * of consecutive points (passes through the first and last point). A single
 * point becomes a zero-length line, which a round line cap draws as a dot.
 * Optional transform: each coordinate becomes v * k - o (the live stroke is
 * drawn in a small box around itself, in screen units).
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

/** Scale + offset that fits a page of pageW x pageH into a canvas, top-left
 *  aligned (handwriting starts at the top), never enlarged beyond 1:1 so a
 *  page written on a phone does not balloon on a tablet. */
export function fitPage(pageW: number, pageH: number, canvasW: number, canvasH: number): { scale: number; ox: number; oy: number } {
  if (!(pageW > 0) || !(pageH > 0) || !(canvasW > 0) || !(canvasH > 0)) return { scale: 1, ox: 0, oy: 0 }
  const scale = Math.min(1, canvasW / pageW, canvasH / pageH)
  return { scale, ox: 0, oy: 0 }
}

/** Right and bottom edge a stroke reaches, pen width included (page units). */
export function strokeExtent(s: NoteStroke): { x: number; y: number } {
  let x = 0, y = 0
  for (let i = 0; i + 1 < s.p.length; i += 2) {
    if (s.p[i] > x) x = s.p[i]
    if (s.p[i + 1] > y) y = s.p[i + 1]
  }
  return { x: x + s.w / 2, y: y + s.w / 2 }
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
 * eraser's path.
 */
export function strokesHit(strokes: readonly NoteStroke[], ax: number, ay: number, bx: number, by: number, r: number): number[] {
  const hit: number[] = []
  const minX = Math.min(ax, bx) - r, maxX = Math.max(ax, bx) + r, minY = Math.min(ay, by) - r, maxY = Math.max(ay, by) + r
  strokes.forEach((s, i) => {
    const p = s.p, pad = s.w / 2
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

/** One stored page, read defensively (null when it is not a page at all). */
export function parsePage(rp: unknown): NotePage | null {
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
  const cur = (data as { current?: unknown }).current
  const current = finite(cur) ? Math.max(0, Math.min(pages.length - 1, Math.floor(cur))) : 0
  return { pages, current }
}

/** Compact JSON of one page: coordinates rounded to 0.1 page units. */
export function serializePage(pg: NotePage): string {
  return JSON.stringify({
    id: pg.id, tpl: pg.tpl, w: r1(pg.w), h: r1(pg.h), startedAt: pg.startedAt,
    strokes: pg.strokes.map(s => ({ w: s.w, p: s.p.map(r1) })),
  })
}

// ── Storage: an index plus one key per page ──────────────────────────────────
// A stroke rewrites only its own page (a few KB), not every page of the pad.

export const pageKey = (id: string) => `${NOTEPAD_PAGE_PREFIX}${id}`

/** The index: page order and the page shown on opening. */
export function serializeIndex(doc: NotepadDoc): string {
  return JSON.stringify({ v: 2, current: doc.current, pages: doc.pages.map(p => p.id) })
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

/** Builds the document from a stored index and its pages; a missing or
 *  corrupt page is skipped. */
export function docFromStorage(indexRaw: string, pageRaws: Record<string, string | null | undefined>): NotepadDoc {
  let idx: { current?: unknown; pages?: unknown }
  try { idx = JSON.parse(indexRaw) } catch { return emptyDoc() }
  const ids = Array.isArray(idx?.pages) ? (idx.pages as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, MAX_PAGES) : []
  const pages: NotePage[] = []
  for (const id of ids) {
    const raw = pageRaws[pageKey(id)]
    if (!raw) continue
    let data: unknown
    try { data = JSON.parse(raw) } catch { continue }
    const pg = parsePage(data)
    if (pg) pages.push({ ...pg, id })
  }
  if (!pages.length) return emptyDoc()
  const cur = idx.current
  return { pages, current: finite(cur) ? Math.max(0, Math.min(pages.length - 1, Math.floor(cur))) : 0 }
}

// ── In-memory state for this app run ─────────────────────────────────────────
// The document stays in memory once loaded (reopening is instant) and the undo
// history survives closing and reopening the pad. Both are dropped on wipe.

export interface UndoEntry {
  /** The page as it was before the change, at its index then. */
  prev: NotePage
  index: number
  /** 'page' = the change replaced this page; 'delete' = the page was removed. */
  kind: 'page' | 'delete'
}

export const notepadState: { doc: NotepadDoc | null; undo: UndoEntry[] } = { doc: null, undo: [] }

/** Whether any page has ink: drives the dot on the map's notepad button. */
export const notepadHasNotes = createValueStore(false)

let loading: Promise<NotepadDoc> | null = null

/** Loads the stored document once per app run (shared by every caller). */
export function loadNotepad(): Promise<NotepadDoc> {
  if (notepadState.doc) return Promise.resolve(notepadState.doc)
  if (!loading) {
    loading = readStored()
      .then(d => {
        if (!notepadState.doc) notepadState.doc = d
        notepadHasNotes.set(notepadState.doc.pages.some(pageHasInk))
        return notepadState.doc
      })
      .finally(() => { loading = null })
  }
  return loading
}

let writeChain: Promise<void> = Promise.resolve()
/** What storage holds, as far as this app run knows (set on load and save). */
let saved: SavedState = { index: null, pages: new Map() }

async function readStored(): Promise<NotepadDoc> {
  try {
    const raw = await AsyncStorage.getItem(NOTEPAD_KEY)
    if (!raw) return emptyDoc()
    let v: unknown = null
    try { v = (JSON.parse(raw) as { v?: unknown })?.v } catch { /* parsed below */ }
    if (v !== 2) {
      // First format: the whole pad in one value. Move it to per-page keys.
      const doc = parseNotepad(raw)
      saved = { index: null, pages: new Map() }
      void saveNotepad(doc)
      return doc
    }
    const ids = (JSON.parse(raw) as { pages?: unknown }).pages
    const keys = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string').map(pageKey) : []
    const doc = docFromStorage(raw, keys.length ? await AsyncStorage.getMany(keys) : {})
    saved = { index: raw, pages: new Map(doc.pages.map(p => [p.id, p])) }
    return doc
  } catch {
    return emptyDoc()
  }
}

/**
 * Saves the document; a failed write keeps the notes in memory (the next save
 * retries). Called at the end of every stroke, so an app killed right after
 * writing keeps the note. Writes run one after another, so an older document
 * can never land after a newer one.
 */
export function saveNotepad(doc: NotepadDoc): Promise<void> {
  const pruned = pruneEmptyPages(doc)
  notepadHasNotes.set(pruned.pages.some(pageHasInk))
  const empty = pruned.pages.length === 1 && !pageHasInk(pruned.pages[0])
  writeChain = writeChain.then(async () => {
    if (empty) {
      const keys = [NOTEPAD_KEY, ...[...saved.pages.keys()].map(pageKey)]
      await AsyncStorage.removeMany(keys)
      saved = { index: null, pages: new Map() }
      return
    }
    const plan = planSave(saved, pruned)
    // Pages first, index last: a crash in between leaves the old index, which
    // still points at pages that exist.
    if (Object.keys(plan.set).length) {
      const { [NOTEPAD_KEY]: index, ...pages } = plan.set
      if (Object.keys(pages).length) await AsyncStorage.setMany(pages)
      if (index) await AsyncStorage.setItem(NOTEPAD_KEY, index)
    }
    if (plan.remove.length) await AsyncStorage.removeMany(plan.remove)
    saved = plan.next
  }).catch(() => { saved = { index: null, pages: new Map() } })   // unknown state: next save writes everything
  return writeChain
}

/** Removes every stored notepad key (sign-out, account switch). */
export function wipeNotepadStorage(): Promise<void> {
  // After any write still in flight, so it cannot put a page back.
  writeChain = writeChain.then(async () => {
    const keys = (await AsyncStorage.getAllKeys()).filter(k => k === NOTEPAD_KEY || k.startsWith(NOTEPAD_PAGE_PREFIX))
    if (keys.length) await AsyncStorage.removeMany(keys)
    saved = { index: null, pages: new Map() }
  })
  return writeChain
}

/** Forgets the notes in memory (the stored copy is removed by the caller with
 *  the other private keys). */
export function wipeNotepadMemory(): void {
  notepadState.doc = null
  notepadState.undo = []
  notepadHasNotes.set(false)
}
