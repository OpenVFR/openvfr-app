/**
 * Flight-log ownership across browser tabs.
 *
 * A log being recorded has `endedAt === 0` until it closes. When the app
 * starts it closes such "orphaned" logs left behind by a tab that was closed
 * or crashed mid-flight. Without a way to tell an orphan from a log that
 * another open tab is still recording, opening a second tab during a flight
 * closed the live log (or deleted it when its first track flush had not
 * happened yet), and the recording tab's later flushes then went nowhere.
 *
 * The recording tab holds a Web Lock named after the log for as long as it
 * records it; locks are shared by all tabs of the origin and released by the
 * browser when a tab closes or crashes. Recovery skips logs whose lock is
 * held. Where the Web Locks API is missing, a log written to recently is
 * treated as live instead.
 */

const LOCK_PREFIX = 'openvfr-flight-log:'

/** Without Web Locks: a log updated within this time may still be recording. */
export const ORPHAN_MIN_AGE_MS = 15 * 60_000
/** With Web Locks: a log this new is left alone even unlocked (its tab inserts the row before it takes the lock). */
export const NEW_LOG_GRACE_MS = 2 * 60_000

interface LockManagerLike {
  request(name: string, cb: () => Promise<void>): Promise<unknown>
  query(): Promise<{ held?: { name?: string }[] }>
}

function lockManager(): LockManagerLike | null {
  const nav = (globalThis as { navigator?: { locks?: LockManagerLike } }).navigator
  return nav?.locks ?? null
}

/** Hold the recording lock for log `id`; call the returned function to release it. */
export function holdFlightLogLock(id: string): () => void {
  const locks = lockManager()
  if (!locks) return () => {}
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  locks.request(LOCK_PREFIX + id, () => held).catch(() => { /* best effort */ })
  return () => release()
}

/**
 * Run `cb` once no tab holds log `id`'s lock (at once when none does): the
 * browser grants the request when the recording tab releases it, closes or
 * crashes. false (nothing queued) without Web Locks.
 */
export function whenFlightLogReleased(id: string, cb: () => Promise<void>): boolean {
  const locks = lockManager()
  if (!locks) return false
  locks.request(LOCK_PREFIX + id, () => cb().catch(() => { /* best effort */ })).catch(() => { /* best effort */ })
  return true
}

/** Ids of the logs some tab is recording now, or null when the browser cannot tell. */
export async function liveFlightLogIds(): Promise<Set<string> | null> {
  const locks = lockManager()
  if (!locks) return null
  try {
    const { held = [] } = await locks.query()
    const ids = new Set<string>()
    for (const l of held) if (l.name?.startsWith(LOCK_PREFIX)) ids.add(l.name.slice(LOCK_PREFIX.length))
    return ids
  } catch {
    return null
  }
}

/** What startup recovery does with a log that has `endedAt === 0`. */
export function orphanedLogAction(
  log: { id: string; updatedAt?: number; trackLength: number },
  liveIds: Set<string> | null,
  now: number,
): 'keep' | 'remove' | 'close' {
  if (liveIds ? liveIds.has(log.id) || now - (log.updatedAt ?? 0) < NEW_LOG_GRACE_MS : now - (log.updatedAt ?? 0) < ORPHAN_MIN_AGE_MS) return 'keep'
  return log.trackLength === 0 ? 'remove' : 'close'
}
