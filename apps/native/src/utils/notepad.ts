/**
 * Notepad data: freehand ink pages for jotting down clearances, ATIS, QNH,
 * frequencies and the like in flight. Kept on this device only (AsyncStorage),
 * never synced, until the pilot clears it.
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

export interface NoteStroke {
  /** Pen width in page units. */
  w: number
  /** Flat x,y pairs in page units: [x0, y0, x1, y1, ...]. One pair is a dot. */
  p: number[]
}

export interface NotePage {
  id: string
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

export function emptyPage(now = Date.now()): NotePage {
  return { id: newPageId(now), w: 0, h: 0, startedAt: null, strokes: [] }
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
 */
export function strokePath(p: readonly number[]): string {
  'worklet'
  const n = p.length >> 1
  if (n === 0) return ''
  if (n === 1) return `M${r1(p[0])} ${r1(p[1])}l0 0.01`
  if (n === 2) return `M${r1(p[0])} ${r1(p[1])}L${r1(p[2])} ${r1(p[3])}`
  let d = `M${r1(p[0])} ${r1(p[1])}`
  for (let i = 1; i < n - 1; i++) {
    const x = p[2 * i], y = p[2 * i + 1]
    const mx = (x + p[2 * i + 2]) / 2, my = (y + p[2 * i + 3]) / 2
    d += `Q${r1(x)} ${r1(y)} ${r1(mx)} ${r1(my)}`
  }
  return d + `L${r1(p[2 * n - 2])} ${r1(p[2 * n - 1])}`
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

/** Reads a stored document defensively: anything malformed is dropped rather
 *  than thrown, so a bad write can never stop the notepad from opening. */
export function parseNotepad(raw: string | null | undefined): NotepadDoc {
  if (!raw) return emptyDoc()
  let data: unknown
  try { data = JSON.parse(raw) } catch { return emptyDoc() }
  if (!data || typeof data !== 'object' || !Array.isArray((data as { pages?: unknown }).pages)) return emptyDoc()
  const pages: NotePage[] = []
  for (const rp of (data as { pages: unknown[] }).pages.slice(0, MAX_PAGES)) {
    if (!rp || typeof rp !== 'object') continue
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
    pages.push({
      id: typeof o.id === 'string' && o.id ? o.id : newPageId(),
      w: finite(o.w) && o.w > 0 ? o.w : 0,
      h: finite(o.h) && o.h > 0 ? o.h : 0,
      startedAt: finite(o.startedAt) && strokes.length ? o.startedAt : null,
      strokes,
    })
  }
  if (!pages.length) return emptyDoc()
  const cur = (data as { current?: unknown }).current
  const current = finite(cur) ? Math.max(0, Math.min(pages.length - 1, Math.floor(cur))) : 0
  return { pages, current }
}

/** Compact JSON: coordinates rounded to 0.1 page units. */
export function serializeNotepad(doc: NotepadDoc): string {
  return JSON.stringify({
    v: 1,
    current: doc.current,
    pages: doc.pages.map(pg => ({
      id: pg.id, w: r1(pg.w), h: r1(pg.h), startedAt: pg.startedAt,
      strokes: pg.strokes.map(s => ({ w: s.w, p: s.p.map(r1) })),
    })),
  })
}

export async function loadNotepad(): Promise<NotepadDoc> {
  try { return parseNotepad(await AsyncStorage.getItem(NOTEPAD_KEY)) } catch { return emptyDoc() }
}

/** Saves the document; a failed write keeps the notes in memory (next save retries). */
export async function saveNotepad(doc: NotepadDoc): Promise<void> {
  const pruned = pruneEmptyPages(doc)
  if (pruned.pages.length === 1 && !pageHasInk(pruned.pages[0])) {
    await AsyncStorage.removeItem(NOTEPAD_KEY).catch(() => {})
    return
  }
  await AsyncStorage.setItem(NOTEPAD_KEY, serializeNotepad(pruned)).catch(() => {})
}
