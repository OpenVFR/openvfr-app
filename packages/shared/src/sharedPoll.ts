/**
 * Shared poller: one timer and one request stream per key, however many
 * components subscribe. The last result is kept after the last subscriber
 * leaves, so a component that mounts again (tab switch, section reopened)
 * gets it at once and a fresh request is made only when it is older than the
 * interval.
 */
interface Entry<T> {
  listeners: Set<(d: T, at: number) => void>
  errorListeners: Set<(err: unknown) => void>
  data: T | undefined
  at: number
  timer: ReturnType<typeof setTimeout> | ReturnType<typeof setInterval> | null
  fetcher: () => Promise<T>
  intervalMs: number
  run: () => Promise<void>
  /** A request is out: no second one for the same key meanwhile. */
  inFlight: boolean
  /** The latest request failed (after the last good data): replayed to a new subscriber. */
  lastError: { err: unknown } | null
}

/** A hidden browser tab polls nothing (battery, radio); it catches up on return (see below). Native has no `document`. */
const pageHidden = (): boolean => typeof document !== 'undefined' && document.hidden
let visibilityHooked = false
function hookVisibility(): void {
  if (visibilityHooked || typeof document === 'undefined') return
  visibilityHooked = true
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return
    // Back on screen: every poll whose data is older than its interval asks at once.
    for (const e of entries.values()) if (!e.inFlight && Date.now() - e.at >= e.intervalMs) void e.run()
  })
}

const entries = new Map<string, Entry<unknown>>()
/** Last result per key, kept for a later subscriber. Capped: keys can come from region sets and routes, and each result is a whole list. */
const lastKnown = new Map<string, { data: unknown; at: number }>()
const MAX_KEPT = 20
function keep(key: string, data: unknown, at: number): void {
  lastKnown.delete(key)  // re-insert: Map order is then oldest-first
  lastKnown.set(key, { data, at })
  while (lastKnown.size > MAX_KEPT) lastKnown.delete(lastKnown.keys().next().value as string)
}

export function subscribePoll<T>(
  key: string,
  fetcher: () => Promise<T>,
  intervalMs: number,
  /** The data and when it was fetched (ms epoch): a kept result is older than the subscription. */
  onData: (d: T, at: number) => void,
  /** Called when a request fails (the last good data stays valid). Also replayed at subscription when the latest
   *  request for the key already failed: then it is NOT a new failure, and it comes synchronously, after onData
   *  with the kept data (if any). Both replays happen before subscribePoll returns. */
  onError?: (err: unknown) => void,
): () => void {
  let e = entries.get(key) as Entry<T> | undefined
  if (!e) {
    const kept = lastKnown.get(key)
    const created: Entry<T> = { listeners: new Set(), errorListeners: new Set(), data: kept?.data as T | undefined, at: kept?.at ?? 0, timer: null, fetcher, intervalMs, inFlight: false, lastError: null, run: async () => {} }
    const run = async () => {
      if (pageHidden() || created.inFlight) return
      created.inFlight = true
      const startedAt = Date.now()
      // A result that came while this request was out, from an entry that was dropped and made again. This entry's listeners have
      // not had it: give it to them, or they wait a whole interval. True when there was one: this request's own outcome is older news.
      const tookNewer = (): boolean => {
        const newer = lastKnown.get(key)
        if (!newer || newer.at <= startedAt) return false
        created.data = newer.data as T
        created.at = newer.at
        created.lastError = null
        if (entries.get(key) === created) created.listeners.forEach((l) => l(created.data as T, created.at))
        return true
      }
      try {
        const d = await created.fetcher()
        if (tookNewer()) return
        created.data = d
        created.at = Date.now()
        created.lastError = null
        keep(key, d, created.at)
        if (entries.get(key) === created) created.listeners.forEach((l) => l(d, created.at))
      } catch (err) {
        console.warn(`[poll ${key.slice(0, 40)}] failed:`, err)
        if (tookNewer()) return
        created.lastError = { err }
        if (entries.get(key) === created) created.errorListeners.forEach((l) => l(err))
      } finally {
        created.inFlight = false
      }
    }
    created.run = run
    hookVisibility()
    entries.set(key, created as Entry<unknown>)
    e = created
    // Next request one interval after the last result, however long ago the last subscriber left.
    const wait = Math.max(0, intervalMs - (Date.now() - created.at))
    if (wait === 0) void run()
    created.timer = setTimeout(() => {
      void run()
      // Not when the data is newer than an interval (a catch-up run on return to the tab just fetched it).
      created.timer = setInterval(() => { if (Date.now() - created.at >= intervalMs - 1000) void run() }, intervalMs)
    }, wait === 0 ? intervalMs : wait)
  }
  e.fetcher = fetcher
  e.listeners.add(onData)
  if (onError) e.errorListeners.add(onError)
  if (e.data !== undefined) onData(e.data, e.at)
  if (e.lastError && onError) onError(e.lastError.err)
  return () => {
    const cur = entries.get(key) as Entry<T> | undefined
    if (!cur) return
    cur.listeners.delete(onData)
    if (onError) cur.errorListeners.delete(onError)
    if (cur.listeners.size === 0) {
      // clearInterval also clears a timeout (one id space), so this covers both phases.
      if (cur.timer) clearInterval(cur.timer as ReturnType<typeof setInterval>)
      entries.delete(key)
    }
  }
}

/** Asks now (a "try again" button), unless a request for the key is already out. Nothing when nobody subscribes. */
export function pollNow(key: string): Promise<void> {
  return entries.get(key)?.run() ?? Promise.resolve()
}
