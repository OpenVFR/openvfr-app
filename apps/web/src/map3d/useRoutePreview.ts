/**
 * Route preview: a virtual aircraft that flies the planned route at its
 * planned altitudes (the 3D route line), for looking at a flight in 3D before
 * it happens. Not a flight mode: no alerts, no flight log, no GPS.
 *
 * Steps PREVIEW_HZ times a second only while playing; paused or stopped it
 * does nothing.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { routePath3d, pointAlongPath, type Path3dPoint } from '@open-vfr/shared/scene3d/pathMesh'
import type { GpsPosition } from '@open-vfr/shared/gpsTypes'
import type { RouteWaypoint } from '@open-vfr/shared/routeCalc'
import type { LegOverride } from '@open-vfr/shared/types'
import type { Player3d } from './player'

export { pointAlongPath as pointAlong }
export const PREVIEW_SPEEDS = [1, 5, 20] as const
export type PreviewSpeed = (typeof PREVIEW_SPEEDS)[number]
const PREVIEW_HZ = 8

export interface RoutePreview {
  /** The planned path (stable while the route is unchanged). */
  path: readonly Path3dPoint[]
  position: GpsPosition | null
  playing: boolean
  /** NM along the route. */
  distNm: number
  totalNm: number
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
    kind: 'route', position: p.position, playing: p.playing, active: !!p.position,
    value: p.distNm, max: Math.max(0.1, p.totalNm), step: 0.1,
    valueLabel: `${Math.round(p.distNm)} / ${Math.round(p.totalNm)} NM`,
    speedLabel: `${p.speed}×`, playLabel: 'Fly the planned route in 3D',
    play: p.play, pause: p.pause, stop: p.stop, seek: p.seek,
    nextSpeed: () => p.setSpeed(PREVIEW_SPEEDS[(PREVIEW_SPEEDS.indexOf(p.speed) + 1) % PREVIEW_SPEEDS.length]!),
  }
}

export function useRoutePreview(
  waypoints: readonly RouteWaypoint[],
  legOverrides: readonly LegOverride[],
  defaultAltFt: number,
  cruiseKts: number,
  enabled: boolean,
): RoutePreview {
  // keyed by content: a sync that hands back an equal route as new arrays must not restart the preview
  const key = enabled ? JSON.stringify([waypoints.map((w) => [w.lng, w.lat, w.elevationFt ?? null]), legOverrides.map((o) => o?.altFt ?? null), defaultAltFt]) : ''
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const pts = useMemo(() => (enabled ? routePath3d(waypoints, legOverrides, defaultAltFt) : []), [key])
  const totalNm = pts.length ? pts[pts.length - 1]!.distNm ?? 0 : 0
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
  useEffect(() => { setState({ on: false, playing: false, d: 0 }) }, [pts])

  const p = state.on ? pointAlongPath(pts, state.d) : null
  const position: GpsPosition | null = p ? { lat: p.lat, lng: p.lng, altFt: p.altFt, speedKts: cruiseKts, trackDeg: p.trackDeg, accuracy: 0 } : null

  return {
    path: pts,
    position,
    playing: state.playing,
    distNm: state.d,
    totalNm,
    speed,
    play: useCallback(() => setState((s) => ({ on: true, playing: true, d: s.d >= totalNm ? 0 : s.d })), [totalNm]),
    pause: useCallback(() => setState((s) => ({ ...s, playing: false })), []),
    stop: useCallback(() => setState({ on: false, playing: false, d: 0 }), []),
    seek: useCallback((d: number) => setState((s) => ({ on: true, playing: s.playing, d: Math.max(0, Math.min(totalNm, d)) })), [totalNm]),
    setSpeed,
  }
}
