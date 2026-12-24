/**
 * "Set level" with one tap. The level needs two still seconds (checkLevel), but the tap itself moves the device and the
 * sensors may only just have started, so a refusal for that is not the end: it is tried again until the device is
 * steady, or for LEVEL_WAIT_MS. A refusal that waiting does not change (turning, lying flat) ends it at once.
 *
 * The timer runs only while a tap is waiting.
 */
import type { LevelRefusal } from '@open-vfr/shared/attitude'

export const LEVEL_WAIT_MS = 15_000
const RETRY_MS = 250
const PASSES: Record<LevelRefusal, boolean> = { 'no-sample': true, moving: true, 'no-gravity': true, turning: false, flat: false }

export type LevelWaitEvent = { state: 'set' } | { state: 'waiting' } | { state: 'refused'; reason: LevelRefusal }

/** `attempt` sets the level and returns null, or says why it could not. */
export function createLevelWait(attempt: () => LevelRefusal | null, onEvent: (e: LevelWaitEvent) => void) {
  let timer: ReturnType<typeof setInterval> | null = null
  const cancel = () => { if (timer) { clearInterval(timer); timer = null } }
  const start = () => {
    cancel()
    const until = Date.now() + LEVEL_WAIT_MS
    let last: LevelRefusal = 'moving'
    /** True when it is over. */
    const step = (): boolean => {
      // First the time: after a pause in the background an old tap must not set a level.
      if (Date.now() > until) { onEvent({ state: 'refused', reason: last }); return true }
      const reason = attempt()
      if (reason == null) { onEvent({ state: 'set' }); return true }
      last = reason
      if (!PASSES[reason]) { onEvent({ state: 'refused', reason }); return true }
      return false
    }
    if (step()) return
    onEvent({ state: 'waiting' })
    timer = setInterval(() => { if (step()) cancel() }, RETRY_MS)
  }
  return { start, cancel }
}
