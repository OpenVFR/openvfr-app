/**
 * Route preview: a virtual aircraft that flies the planned route at its
 * planned altitudes (the 3D route line), for looking at a flight in 3D before
 * it happens. Not a flight mode: no alerts, no flight log, no GPS.
 *
 * Steps PREVIEW_HZ times a second only while playing; paused or stopped it
 * does nothing.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { routePath3d, type Path3dPoint } from '@open-vfr/shared/scene3d/pathMesh'
import { bearingDeg } from '@open-vfr/shared/routeCalc'
import type { GpsPosition } from '@open-vfr/shared/gpsTypes'
import type { RouteWaypoint } from '@open-vfr/shared/routeCalc'
import type { LegOverride } from '@open-vfr/shared/types'

export const PREVIEW_SPEEDS = [1, 5, 20] as const
export type PreviewSpeed = (typeof PREVIEW_SPEEDS)[number]
const PREVIEW_HZ = 8

/** Position on the 3D path at `d` NM along it. */
export function pointAlong(pts: readonly Path3dPoint[], d: number): { lng: number; lat: number; altFt: number; trackDeg: number } | null {
  if (pts.length < 2) return null
  let i = 0
  while (i + 2 < pts.length && (pts[i + 1]!.distNm ?? 0) <= d) i++
  // skip zero-length steps (level changes at a turning point) for the track
  let a = pts[i]!, b = pts[i + 1]!
  const da = a.distNm ?? 0, db = b.distNm ?? 0
  const f = db > da ? Math.min(1, Math.max(0, (d - da) / (db - da))) : 1
  const lng = a.lng + (b.lng - a.lng) * f, lat = a.lat + (b.lat - a.lat) * f
  const altM = a.altM + (b.altM - a.altM) * f
  let j = i
  while (j + 1 < pts.length && pts[j]!.lng === pts[j + 1]!.lng && pts[j]!.lat === pts[j + 1]!.lat) j++
  a = pts[Math.min(j, pts.length - 2)]!; b = pts[Math.min(j + 1, pts.length - 1)]!
  return { lng, lat, altFt: altM / 0.3048, trackDeg: bearingDeg(a, b) }
}

export interface RoutePreview {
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

  const p = state.on ? pointAlong(pts, state.d) : null
  const position: GpsPosition | null = p ? { lat: p.lat, lng: p.lng, altFt: p.altFt, speedKts: cruiseKts, trackDeg: p.trackDeg, accuracy: 0 } : null

  return {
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
