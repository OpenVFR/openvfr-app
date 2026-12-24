/**
 * The state of a virtual aircraft that runs along a path: started, playing, where it is, how fast. Steps `hz` times a
 * second only while playing; paused or stopped it does nothing. What it means (a route, a recording) is the caller's.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

export interface VirtualPlayer {
  /** Started, playing or paused. */
  on: boolean
  playing: boolean
  value: number
  /** One of `speeds`. */
  speed: number
  play: () => void
  pause: () => void
  stop: () => void
  seek: (v: number) => void
  nextSpeed: () => void
}

const STOPPED = { on: false, playing: false, value: 0 }

/** The value one step later, and whether it still plays (it stops at the end). */
export function stepPlayer(value: number, step: number, end: number): { value: number; playing: boolean } {
  return value + step >= end ? { value: end, playing: false } : { value: value + step, playing: true }
}

export function useVirtualPlayer({ path, end, perSecond, hz, speeds, startSpeed }: {
  /** The same object while the path is unchanged; another one ends the run. */
  path: unknown
  end: number
  /** How far it moves in a second at speed 1. */
  perSecond: number
  hz: number
  speeds: readonly number[]
  startSpeed: number
}): VirtualPlayer {
  const [st, setSt] = useState(STOPPED)
  const [speed, setSpeed] = useState(startSpeed)
  const speedRef = useRef(speed)
  speedRef.current = speed

  useEffect(() => { setSt(STOPPED) }, [path])
  useEffect(() => {
    if (!st.playing || end <= 0) return
    const id = window.setInterval(() => setSt((s) => ({ ...s, ...stepPlayer(s.value, (perSecond * speedRef.current) / hz, end) })), 1000 / hz)
    return () => clearInterval(id)
  }, [st.playing, end, perSecond, hz])

  return {
    ...st, speed,
    play: useCallback(() => setSt((s) => ({ on: true, playing: true, value: s.value >= end ? 0 : s.value })), [end]),
    pause: useCallback(() => setSt((s) => ({ ...s, playing: false })), []),
    stop: useCallback(() => setSt(STOPPED), []),
    seek: useCallback((v: number) => setSt((s) => ({ on: true, playing: s.playing, value: Math.max(0, Math.min(end, v)) })), [end]),
    nextSpeed: useCallback(() => setSpeed((v) => speeds[(speeds.indexOf(v) + 1) % speeds.length]!), [speeds]),
  }
}
