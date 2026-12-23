/**
 * Route preview: a virtual aircraft that flies the planned route at its
 * planned altitudes (the 3D route line), for looking at a flight in 3D before
 * it happens. Not a flight mode: no alerts, no flight log, no GPS.
 *
 * Steps PREVIEW_HZ times a second only while playing; paused or stopped it
 * does nothing.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { pointAlongPath, type Path3dPoint } from '@open-vfr/shared/scene3d/pathMesh'
import type { GpsPosition } from '@open-vfr/shared/gpsTypes'
import type { Player3d } from './player'

export const PREVIEW_SPEEDS = [1, 5, 20] as const
export type PreviewSpeed = (typeof PREVIEW_SPEEDS)[number]
const PREVIEW_HZ = 8

export interface RoutePreview {
  position: GpsPosition | null
  playing: boolean
  /** NM along the route. */
  distNm: number
  totalNm: number
  cruiseKts: number
  speed: PreviewSpeed
  play: () => void
  pause: () => void
  stop: () => void
  seek: (distNm: number) => void
  setSpeed: (s: PreviewSpeed) => void
}

/** The preview as the generic player the 3D controls show. */
export function routePreviewPlayer(p: RoutePreview): Player3d {
  return {
    position: p.position, playing: p.playing, active: !!p.position,
    value: p.distNm, max: Math.max(0.1, p.totalNm), step: 0.1,
    valueLabel: `${Math.round(p.distNm)} / ${Math.round(p.totalNm)} NM`,
    speedLabel: `${p.speed}×`,
    labels: {
      play: 'Play route preview', hint: 'Fly the planned route in 3D', pause: 'Pause route preview', stop: 'Stop route preview',
      position: 'Position along the route',
    },
    aheadLabel: (at) => {
      const nm = at - p.distNm
      return `${nm.toFixed(1)} NM · ${Math.max(1, Math.round((nm / p.cruiseKts) * 60))} min`
    },
    play: p.play, pause: p.pause, stop: p.stop, seek: p.seek,
    nextSpeed: () => p.setSpeed(PREVIEW_SPEEDS[(PREVIEW_SPEEDS.indexOf(p.speed) + 1) % PREVIEW_SPEEDS.length]!),
  }
}

/** `path`: the route at its planned altitudes (plannedRoute.ts), the same array while it is unchanged; empty = no preview. */
export function useRoutePreview(path: readonly Path3dPoint[], cruiseKts: number): RoutePreview {
  const totalNm = path[path.length - 1]?.at ?? 0
  const [state, setState] = useState<{ on: boolean; playing: boolean; d: number }>({ on: false, playing: false, d: 0 })
  const [speed, setSpeed] = useState<PreviewSpeed>(5)
  const speedRef = useRef(speed)
  speedRef.current = speed

  useEffect(() => {
    if (!state.playing || totalNm <= 0) return
    const id = window.setInterval(() => {
      setState((s) => {
        const d = s.d + (cruiseKts * speedRef.current) / 3600 / PREVIEW_HZ
        return d >= totalNm ? { ...s, d: totalNm, playing: false } : { ...s, d }
      })
    }, 1000 / PREVIEW_HZ)
    return () => clearInterval(id)
  }, [state.playing, totalNm, cruiseKts])

  // A changed route or leaving 3D ends the preview.
  useEffect(() => { setState({ on: false, playing: false, d: 0 }) }, [path])

  const position = useMemo<GpsPosition | null>(() => {
    const p = state.on ? pointAlongPath(path, state.d) : null
    return p ? { lat: p.lat, lng: p.lng, altFt: p.altFt, speedKts: cruiseKts, trackDeg: p.trackDeg, accuracy: 0 } : null
  }, [path, state.on, state.d, cruiseKts])

  return {
    position,
    playing: state.playing,
    distNm: state.d,
    totalNm,
    cruiseKts,
    speed,
    play: useCallback(() => setState((s) => ({ on: true, playing: true, d: s.d >= totalNm ? 0 : s.d })), [totalNm]),
    pause: useCallback(() => setState((s) => ({ ...s, playing: false })), []),
    stop: useCallback(() => setState({ on: false, playing: false, d: 0 }), []),
    seek: useCallback((d: number) => setState((s) => ({ on: true, playing: s.playing, d: Math.max(0, Math.min(totalNm, d)) })), [totalNm]),
    setSpeed,
  }
}
