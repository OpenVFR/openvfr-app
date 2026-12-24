/**
 * usePlannedAhead (native) -- is the planned takeoff still ahead? Turns false on its own
 * at the takeoff time, also on a screen nothing else re-renders.
 * Mirrors apps/web/src/hooks/usePlannedAhead.ts.
 */
import { useEffect, useState } from 'react'
import { isPlannedAhead } from '@open-vfr/shared/notamPeriod'

/** Long waits are cut up: timers have a maximum, and drift while the device sleeps. */
const MAX_WAIT_MS = 10 * 60_000

export function usePlannedAhead(takeoffMs: number | null | undefined): boolean {
  const [tick, setTick] = useState(0)
  const ahead = isPlannedAhead(takeoffMs, Date.now())
  useEffect(() => {
    if (!ahead || takeoffMs == null) return
    const t = setTimeout(() => setTick((n) => n + 1), Math.min(Math.max(takeoffMs - Date.now(), 0) + 50, MAX_WAIT_MS))
    return () => clearTimeout(t)
  }, [takeoffMs, ahead, tick])
  return ahead
}
