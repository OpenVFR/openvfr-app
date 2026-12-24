/**
 * Replay of a recorded flight in the 3D view: a virtual aircraft at the
 * recorded position and altitude, in recorded time times a speed factor.
 */
import { useMemo } from 'react'
import { flownAtTime, type Flown3dPoint } from '@open-vfr/shared/scene3d/pathMesh'
import type { GpsPosition } from '@open-vfr/shared/gpsTypes'
import type { Player3d } from './player'
import { useVirtualPlayer } from './useVirtualPlayer'

const REPLAY_SPEEDS = [10, 30, 120] as const
const REPLAY_HZ = 4

function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60)
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`
}

export function useLogReplay(points: readonly Flown3dPoint[] | null): Player3d | null {
  const total = points?.length ? points[points.length - 1]!.elapsedMs : 0
  const run = useVirtualPlayer({ path: points, end: total, perSecond: 1000, hz: REPLAY_HZ, speeds: REPLAY_SPEEDS, startSpeed: 30 })
  const { on, playing, value, speed, play, pause, stop, seek, nextSpeed } = run
  const p = on && points ? flownAtTime(points, value) : null
  const position = useMemo<GpsPosition | null>(() => (p
    ? { lat: p.lat, lng: p.lng, altFt: p.altFt, speedKts: p.speedKts, trackDeg: p.trackDeg, accuracy: 0, ...(Number.isFinite(p.altFt) ? {} : { noAlt: true as const }) }
    : null), [p?.lat, p?.lng, p?.altFt, p?.trackDeg, p?.speedKts]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!points || points.length < 2) return null
  return {
    position, playing, active: on,
    value, max: total, step: 1000,
    valueLabel: `${fmtElapsed(value)} / ${fmtElapsed(total)}${p && Number.isFinite(p.altFt) ? ` · ${Math.round(p.altFt / 100) * 100} ft` : ''}`,
    speedLabel: `${speed}×`, play, pause, stop, seek, nextSpeed,
    labels: { play: 'Replay the flight', hint: 'Replay the flight', pause: 'Pause replay', stop: 'Stop replay', position: 'Time in the flight' },
    aheadLabel: (at) => `in ${fmtElapsed(at - value)}`,
  }
}
