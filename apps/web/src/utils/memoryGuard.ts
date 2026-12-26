/**
 * Phones with little memory (iPhone 8: 2 GB) end the page while hillshade or the 3D view is on; Safari then loads it again by
 * itself, with the same layers, until the pilot gives up. No browser tells a page how much memory there is or why it was
 * ended, so: what is heavy and on is noted for the tab while the page is in view, and the note is taken away whenever the page
 * is left in an orderly way. A note found at the start means that the page before this one died with those on.
 */
export type HeavyFeature = 'hillshade' | 'contours' | 'terrainColor' | '3d'

const NOTE_KEY = 'openvfr.heavyInView'
const TIGHT_KEY = 'openvfr.memoryTight'
const LABELS: Readonly<Record<HeavyFeature, string>> = { hillshade: 'Hillshade', contours: 'Contour lines', terrainColor: 'Terrain colour', '3d': 'the 3D view' }

/** A finger-operated device: phones and tablets, which have the least memory. */
const isTouch = (): boolean => typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches

/** What was on when the page before this one in the tab died; empty after an orderly end. The note is used up. */
export function readCrashNote(session: Pick<Storage, 'getItem' | 'removeItem'>): HeavyFeature[] {
  try {
    const raw = session.getItem(NOTE_KEY)
    session.removeItem(NOTE_KEY)
    const list: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(list) ? list.filter((f): f is HeavyFeature => typeof f === 'string' && f in LABELS) : []
  } catch { return [] }
}

let crashed: ReadonlySet<HeavyFeature> | null = null
/** Read once per page load; every caller gets the same answer. */
export function crashedWith(): ReadonlySet<HeavyFeature> {
  if (crashed) return crashed
  let list: HeavyFeature[] = []
  try { list = readCrashNote(window.sessionStorage) } catch { /* storage not allowed: no guard */ }
  if (list.length > 0 && isTouch()) try { window.localStorage.setItem(TIGHT_KEY, '1') } catch { /* as above */ }
  return (crashed = new Set(list))
}

/** How much the map may keep in memory: 'tight' once a page on this phone or tablet has died with something heavy on. */
export function memoryBudget(): 'full' | 'touch' | 'tight' {
  if (!isTouch()) return 'full'
  crashedWith()
  try { return window.localStorage.getItem(TIGHT_KEY) ? 'tight' : 'touch' } catch { return 'touch' }
}

/** Zoom levels of tiles MapLibre keeps besides the ones in view (its default: 5). */
export const tileCacheZoomLevels = (budget = memoryBudget()): number | undefined => ({ full: undefined, touch: 2, tight: 1 })[budget]

/** Most device pixels per CSS pixel to draw the 3D view with. */
export const max3dPixelRatio = (budget = memoryBudget()): number => ({ full: Infinity, touch: 1.5, tight: 1 })[budget]

export function crashNotice(list: ReadonlySet<HeavyFeature>): { title: string; text: string } | null {
  if (list.size === 0) return null
  const names = [...list].map((f) => LABELS[f])
  const what = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]!
  return {
    title: 'The map was started again',
    text: `The browser ended the page, probably for lack of memory. ${what[0]!.toUpperCase()}${what.slice(1)} ${names.length > 1 ? 'are' : 'is'} off now; you can switch ${names.length > 1 ? 'them' : 'it'} on again.`,
  }
}

/** Keeps the note for what is `on` until the returned function is called. */
export function watchHeavy(on: readonly HeavyFeature[]): () => void {
  if (on.length === 0) return () => {}
  const drop = () => { try { window.sessionStorage.removeItem(NOTE_KEY) } catch { /* no storage */ } }
  // Out of view a phone ends pages as a matter of course: that says nothing about memory.
  const note = () => {
    if (document.visibilityState !== 'visible') { drop(); return }
    try { window.sessionStorage.setItem(NOTE_KEY, JSON.stringify(on)) } catch { /* no storage */ }
  }
  note()
  document.addEventListener('visibilitychange', note)
  window.addEventListener('pagehide', drop)
  window.addEventListener('pageshow', note)
  return () => {
    document.removeEventListener('visibilitychange', note)
    window.removeEventListener('pagehide', drop)
    window.removeEventListener('pageshow', note)
    drop()
  }
}
