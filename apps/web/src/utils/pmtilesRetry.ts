/**
 * Retry, health and warm-up for the PMTiles archives the map reads with HTTP Range requests (main.tsx wires it in).
 *
 * Why this exists. Every map tile is one or more small range reads of a large archive. Archives the edge cache cannot hold
 * (the per-country basemap is close to the 512 MB cache limit) are read from object storage on every read, a few hundred
 * milliseconds each, and a new area needs the header, a directory and the tile one after the other. A read that fails
 * (a dropped connection, a busy host) used to be retried once at once; a second failure left that tile blank until the
 * person moved the map, with no sign that anything was wrong.
 *
 * What it does.
 *  - `retryPmtiles`: a failed read is tried again after 0.4 s, 1.5 s and 4 s (the archive's cached header is thrown away
 *    first, because the library keeps a failed header read for the life of the page). A read the map cancelled (the
 *    person panned away) is never retried, and while the device is offline nothing waits: the read fails at once and
 *    `reloadPmtilesSources` redoes it when the connection returns.
 *  - Health: which archives are failing right now. `failed` or `slow` states feed the notice in MapDataNotice.tsx; a
 *    short hiccup (one failed attempt) shows nothing.
 *  - `warmPmtilesArchives`: the header and root directory of the active country's archives are read as soon as the
 *    country is known, so the first tile does not wait for them.
 *
 * Pure of React and MapLibre so the tests can run it in node: the delay, the clock and the network are injected.
 */

export const RETRY_DELAYS_MS = [400, 1500, 4000] as const

/** Failed attempts of one read before the notice appears: one failed attempt is a hiccup, not worth a banner. */
const NOTICE_AFTER_FAILED_ATTEMPTS = 2

export type PmtilesHealth = 'ok' | 'slow' | 'failed'

interface ArchiveState {
  /** Failed attempts of the read in progress (reset by a success). */
  failedAttempts: number
  /** Every attempt of a read failed. */
  gaveUp: boolean
}

const archives = new Map<string, ArchiveState>()
const listeners = new Set<() => void>()
let snapshot: PmtilesHealth = 'ok'

function recompute(): void {
  let next: PmtilesHealth = 'ok'
  for (const s of archives.values()) {
    if (s.gaveUp) { next = 'failed'; break }
    if (s.failedAttempts >= NOTICE_AFTER_FAILED_ATTEMPTS) next = 'slow'
  }
  if (next === snapshot) return
  snapshot = next
  listeners.forEach(l => l())
}

/** useSyncExternalStore pair. */
export function subscribePmtilesHealth(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function getPmtilesHealth(): PmtilesHealth {
  return snapshot
}

/** Tests only: forget every archive's state. */
export function resetPmtilesHealth(): void {
  archives.clear()
  recompute()
}

export function isAbortError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: string }).name === 'AbortError'
}

function sleepFor(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const t = setTimeout(done, ms)
    function done() { clearTimeout(t); signal?.removeEventListener('abort', done); resolve() }
    signal?.addEventListener('abort', done, { once: true })
  })
}

export interface RetryOptions {
  /** The archive this read belongs to: health is tracked per archive. */
  archive: string
  /** The map cancelled the read (the person moved on): stops retrying. */
  signal?: AbortSignal
  /** Throw the archive's cached header away (the library keeps a failed header read for the life of the page). */
  evict: () => void
  delaysMs?: readonly number[]
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  isOnline?: () => boolean
}

/** Runs `read`; on failure evicts the archive's cached header and tries again after each delay. Throws the last error. */
export async function retryPmtiles<T>(read: () => Promise<T>, opts: RetryOptions): Promise<T> {
  const delays = opts.delaysMs ?? RETRY_DELAYS_MS
  const sleep = opts.sleep ?? sleepFor
  const isOnline = opts.isOnline ?? (() => typeof navigator === 'undefined' || navigator.onLine !== false)
  const state = archives.get(opts.archive) ?? { failedAttempts: 0, gaveUp: false }
  archives.set(opts.archive, state)
  // This read's own failed attempts: taken back when the map cancels it, so a read abandoned mid-retry does not leave
  // the archive (and the notice) at 'slow' until some later read of the same archive happens to succeed.
  let mine = 0
  const withdraw = () => {
    state.failedAttempts = Math.max(0, state.failedAttempts - mine)
    mine = 0
    recompute()
  }
  for (let attempt = 0; ; attempt++) {
    try {
      const out = await read()
      // Only a read that returns clears the archive: a cancelled one says nothing about the host.
      state.failedAttempts = 0
      state.gaveUp = false
      recompute()
      return out
    } catch (err) {
      if (isAbortError(err) || opts.signal?.aborted) { withdraw(); throw err }
      opts.evict()
      state.failedAttempts++
      mine++
      // Offline: no point waiting; the reload on reconnect redoes it. The notice stays hidden offline (MapDataNotice).
      if (attempt >= delays.length || !isOnline()) {
        state.gaveUp = true
        recompute()
        throw err
      }
      recompute()
      await sleep(delays[attempt], opts.signal)
      if (opts.signal?.aborted) { withdraw(); throw err }
    }
  }
}

/** The structural part of the pmtiles library's Protocol and PMTiles this needs (so tests need no browser). */
export interface WarmableProtocol {
  tiles: Map<string, unknown>
  add(archive: WarmableArchive): void
}
export interface WarmableArchive {
  getHeader(): Promise<unknown>
}

/**
 * Reads the header (and with it the root directory, one 16 KB read) of each archive and registers it with the protocol, so
 * the map's first tile request finds it loaded. Never throws and never retries: a failed warm-up costs nothing, the first
 * real tile request does what it always did. `make` builds the archive object for a URL.
 */
export async function warmPmtilesArchives(
  protocol: WarmableProtocol,
  urls: string[],
  make: (url: string) => WarmableArchive,
): Promise<number> {
  let warmed = 0
  await Promise.all(urls.map(async url => {
    if (protocol.tiles.has(url)) return // the map got there first: its instance is the one to keep
    const archive = make(url)
    try {
      await archive.getHeader()
      // Re-check: the map may have created its own instance while the header was read.
      if (!protocol.tiles.has(url)) { protocol.add(archive); warmed++ }
    } catch { /* see above */ }
  }))
  return warmed
}

/** Ids of the style's vector sources that read a PMTiles archive (the ones to reload when the connection is back). */
export function pmtilesSourceIds(sources: Record<string, { type?: string; url?: string }> | undefined): string[] {
  return Object.entries(sources ?? {})
    .filter(([, s]) => s.type === 'vector' && typeof s.url === 'string' && s.url.startsWith('pmtiles://'))
    .map(([id]) => id)
}

/** Delay before the automatic reload after every attempt failed: 15 s, then doubling to at most 2 minutes. */
export function recoveryDelayMs(episode: number): number {
  return Math.min(15_000 * 2 ** Math.max(0, episode), 120_000)
}
