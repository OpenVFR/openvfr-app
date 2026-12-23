/**
 * useTrackRate -- how fast the track turns (deg/s, right positive), from the position fixes alone (GPS or a
 * simulator), and whether it may be shown. Shared by the GPS turn indicator and the turn rate bar of the attitude
 * indicator, so both always say the same. Changes state at most once per fix, and only for a visible change.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { fixSequence, trackRateDegS, turnHealth, turnIndicatorAngleDeg, type AidFix, type TurnHealth } from '@open-vfr/shared/attitude'
import type { GpsPosition } from '../utils/gpsTypes'

/** Smallest change shown, in degrees of the turn indicator's tilt (each redraw repaints the window). */
const DRAW_STEP_DEG = 0.5
/** A missing rate (a gap in the fixes) keeps showing the last one this long. */
const RATE_HOLD_MS = 3_000

export function useTrackRate(position: GpsPosition | null): { rate: number | null; speedKts: number; health: TurnHealth } {
  const fixesRef = useRef<readonly AidFix[]>([])
  const lastFixRef = useRef(0)
  const lastRateAtRef = useRef(0)
  const [rate, setRate] = useState<number | null>(null)
  const [speedKts, setSpeedKts] = useState(0)

  useEffect(() => {
    if (!position) return
    const t = position.fixTimeMs ?? Date.now()
    // Repeats and slightly older fixes are dropped; a clock step back starts a new history.
    const history = fixSequence(fixesRef.current, t)
    if (!history) return
    lastFixRef.current = Date.now()
    const fixes = [...history.filter((f) => t - f.tMs <= 6_000), { tMs: t, speedKts: position.speedKts, trackDeg: position.trackDeg }]
    fixesRef.current = fixes
    // From the newest fix back to the most recent one at least 2 s older: the shortest span that gives a usable
    // rate (least lag), whatever the spacing of the fixes.
    const newest = fixes[fixes.length - 1]
    let older: AidFix | undefined
    for (let i = fixes.length - 2; i >= 0; i--) if (newest.tMs - fixes[i].tMs >= 2_000) { older = fixes[i]; break }
    const r = older ? trackRateDegS([older, newest]) : null
    if (r != null) lastRateAtRef.current = Date.now()
    setRate((p) => {
      // A short gap keeps the last rate (for up to RATE_HOLD_MS) instead of flickering to WAIT.
      if (r == null) return p != null && Date.now() - lastRateAtRef.current < RATE_HOLD_MS ? p : null
      return p != null && Math.abs(turnIndicatorAngleDeg(r) - turnIndicatorAngleDeg(p)) < DRAW_STEP_DEG ? p : r
    })
    setSpeedKts(Math.round(position.noSpeed ? 0 : position.speedKts))
  }, [position])

  // Health at every change, and once a second (a lost fix must show even when nothing re-renders this). The timer
  // reads the current values from a ref, so it is not restarted by every fix.
  const [health, setHealth] = useState<TurnHealth>('no-data')
  const live = useRef({ speedKts, rate })
  live.current = { speedKts, rate }
  const evaluate = useCallback(() => {
    const { speedKts: v, rate: r } = live.current
    setHealth(turnHealth({ nowMs: Date.now(), lastFixMs: lastFixRef.current, speedKts: v, rateKnown: r != null }))
  }, [])
  useEffect(evaluate, [evaluate, speedKts, rate])
  useEffect(() => {
    const id = setInterval(evaluate, 1000)
    return () => clearInterval(id)
  }, [evaluate])

  return { rate, speedKts, health }
}
