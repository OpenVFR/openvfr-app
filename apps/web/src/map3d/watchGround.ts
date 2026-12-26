/**
 * The ground under the 3D view's shapes, asked for again while some of it cannot be read. Every reader (airspace, route,
 * flown track, status card) goes through here, so that a tile that never decodes or a lost connection costs a few reads an
 * hour, not a rebuild every 20 seconds.
 */
import { RETRY_MISSING_MS } from '@open-vfr/shared/countryData'
import { groundElevationsM } from './terrainDem3d'

const RETRY_MAX_MS = 10 * 60_000

/** 20 s, then twice as long after every failure, 10 minutes at most. */
export const retryDelayMs = (attempt: number): number => Math.min(RETRY_MAX_MS, RETRY_MISSING_MS * 2 ** attempt)

/** Runs `run` once after the delay for `attempt` (0 = first failure); offline it waits for the connection, and runs as soon
 *  as that is back. Returns the cancel. */
export function retryLater(attempt: number, run: () => void): () => void {
  let timer = 0
  const cancel = () => { clearTimeout(timer); window.removeEventListener('online', go) }
  const go = () => { cancel(); run() }
  window.addEventListener('online', go)
  timer = window.setTimeout(() => { if (navigator.onLine !== false) go() }, retryDelayMs(attempt))
  return cancel
}

/**
 * Reads the ground (m) under `lngLat` (lng, lat pairs) and hands it to `onGround`: NaN where it is not known, null when
 * nothing could be read at all. `complete` is false while some of it could not be read; then only the open points are asked
 * for again, and `onGround` hears of it only when that brought something new. Returns the stop.
 */
export function watchGround(
  lngLat: ArrayLike<number>, what: string, onGround: (ground: Float32Array | null, complete: boolean) => void, maxZoom?: number,
): () => void {
  const ac = new AbortController()
  let ground: Float32Array | null = null
  let attempt = 0
  let cancelRetry = () => {}

  /** One read; the news for onGround (undefined: none) and what went wrong. */
  const read = async (): Promise<{ news?: Float32Array | null; unread: unknown }> => {
    let unread: unknown = null
    try {
      const open: number[] = []
      if (ground) for (let i = 0; i < ground.length; i++) if (!Number.isFinite(ground[i]!)) open.push(i)
      const pts = ground ? open.flatMap((i) => [lngLat[2 * i]!, lngLat[2 * i + 1]!]) : lngLat
      const got = await groundElevationsM(pts, ac.signal, (err) => { unread ??= err }, maxZoom)
      if (!ground) return { news: got, unread }
      if (!unread || got.some(Number.isFinite)) {
        const all = ground.slice()
        open.forEach((i, k) => { all[i] = got[k]! })
        return { news: all, unread }
      }
      return { unread }
    } catch (err) {
      return { ...(ground ? {} : { news: null }), unread: err ?? new Error('terrain not readable') }
    }
  }
  const run = async (): Promise<void> => {
    const { news, unread } = await read()
    if (ac.signal.aborted) return
    if (unread) {
      if (attempt === 0) console.warn(`[3d] terrain under the ${what} not read, trying again`, unread)
      cancelRetry = retryLater(attempt++, () => void run())
    }
    if (news !== undefined) { ground = news; onGround(news, !unread) }
  }
  void run()
  return () => { ac.abort(); cancelRetry() }
}
