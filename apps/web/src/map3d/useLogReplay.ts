/**
 * Replay of a recorded flight in the 3D view: a virtual aircraft at the
 * recorded position and altitude, in recorded time times a speed factor.
 * Steps REPLAY_HZ times a second only while playing.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flownAtTime, type Flown3dPoint } from '@open-vfr/shared/scene3d/pathMesh'
import type { GpsPosition } from '@open-vfr/shared/gpsTypes'
import type { Player3d } from './player'

export const REPLAY_SPEEDS = [10, 30, 120] as const
const REPLAY_HZ = 4

function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60)
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`
}

export function useLogReplay(points: readonly Flown3dPoint[] | null, enabled: boolean): Player3d | null {
  const total = points?.length ? points[points.length - 1]!.elapsedMs : 0
  const [st, setSt] = useState<{ on: boolean; playing: boolean; t: number }>({ on: false, playing: false, t: 0 })
  const [speed, setSpeed] = useState<(typeof REPLAY_SPEEDS)[number]>(30)
  const speedRef = useRef(speed)
  speedRef.current = speed
  // another log, or leaving: start over
  useEffect(() => { setSt({ on: false, playing: false, t: 0 }) }, [points])
  useEffect(() => {
    if (!st.playing || total <= 0) return
    const id = window.setInterval(() => setSt((s) => {
      const t = s.t + (1000 / REPLAY_HZ) * speedRef.current
      return t >= total ? { ...s, t: total, playing: false } : { ...s, t }
    }), 1000 / REPLAY_HZ)
    return () => clearInterval(id)
  }, [st.playing, total])
  const p = st.on && points ? flownAtTime(points, st.t) : null
  const position = useMemo<GpsPosition | null>(() => (p
    ? { lat: p.lat, lng: p.lng, altFt: p.altFt, speedKts: p.speedKts, trackDeg: p.trackDeg, accuracy: 0, ...(Number.isFinite(p.altFt) ? {} : { noAlt: true as const }) }
    : null), [p?.lat, p?.lng, p?.altFt, p?.trackDeg, p?.speedKts]) // eslint-disable-line react-hooks/exhaustive-deps
  const play = useCallback(() => setSt((s) => ({ on: true, playing: true, t: s.t >= total ? 0 : s.t })), [total])
  const pause = useCallback(() => setSt((s) => ({ ...s, playing: false })), [])
  const stop = useCallback(() => setSt({ on: false, playing: false, t: 0 }), [])
  const seek = useCallback((t: number) => setSt((s) => ({ on: true, playing: s.playing, t: Math.max(0, Math.min(total, t)) })), [total])
  const nextSpeed = useCallback(() => setSpeed((v) => REPLAY_SPEEDS[(REPLAY_SPEEDS.indexOf(v) + 1) % REPLAY_SPEEDS.length]!), [])
  if (!enabled || !points || points.length < 2) return null
  return {
    position, playing: st.playing, active: st.on,
    value: st.t, max: total, step: 1000,
    valueLabel: `${fmtElapsed(st.t)} / ${fmtElapsed(total)}${p && Number.isFinite(p.altFt) ? ` · ${Math.round(p.altFt / 100) * 100} ft` : ''}`,
    speedLabel: `${speed}×`, play, pause, stop, seek, nextSpeed,
    labels: { play: 'Replay the flight', hint: 'Replay the flight', pause: 'Pause replay', stop: 'Stop replay', position: 'Time in the flight' },
    aheadLabel: (at) => `in ${fmtElapsed(at - st.t)}`,
  }
}
