/**
 * Route preview: a virtual aircraft that flies the planned route at its
 * planned altitudes (the 3D route line), for looking at a flight in 3D before
 * it happens. Not a flight mode: no alerts, no flight log, no GPS.
 */
import { useMemo } from 'react'
import { pointAlongPath, type Path3dPoint } from '@open-vfr/shared/scene3d/pathMesh'
import type { GpsPosition } from '@open-vfr/shared/gpsTypes'
import type { Player3d } from './player'
import { useVirtualPlayer, type VirtualPlayer } from './useVirtualPlayer'

const PREVIEW_SPEEDS = [1, 5, 20] as const
const PREVIEW_HZ = 8

/** What the controls show for a preview at `run.value` NM. */
export function previewPlayer(run: VirtualPlayer, position: GpsPosition | null, totalNm: number, cruiseKts: number): Player3d {
  const { playing, value, speed, play, pause, stop, seek, nextSpeed } = run
  return {
    position, playing, active: !!position,
    value, max: Math.max(0.1, totalNm), step: 0.1,
    valueLabel: `${Math.round(value)} / ${Math.round(totalNm)} NM`,
    speedLabel: `${speed}×`,
    labels: {
      play: 'Play route preview', hint: 'Fly the planned route in 3D', pause: 'Pause route preview', stop: 'Stop route preview',
      position: 'Position along the route',
    },
    aheadLabel: (at) => `${(at - value).toFixed(1)} NM · ${Math.max(1, Math.round(((at - value) / cruiseKts) * 60))} min`,
    play, pause, stop, seek, nextSpeed,
  }
}

/** `path`: the route at its planned altitudes (plannedRoute.ts), the same array while it is unchanged; null when it is too short. */
export function useRoutePreview(path: readonly Path3dPoint[], cruiseKts: number): Player3d | null {
  const totalNm = path[path.length - 1]?.at ?? 0
  const run = useVirtualPlayer({ path, end: totalNm, perSecond: cruiseKts / 3600, hz: PREVIEW_HZ, speeds: PREVIEW_SPEEDS, startSpeed: 5 })
  const position = useMemo<GpsPosition | null>(() => {
    const p = run.on ? pointAlongPath(path, run.value) : null
    return p ? { lat: p.lat, lng: p.lng, altFt: p.altFt, speedKts: cruiseKts, trackDeg: p.trackDeg, accuracy: 0 } : null
  }, [path, run.on, run.value, cruiseKts])
  return path.length < 2 ? null : previewPlayer(run, position, totalNm, cruiseKts)
}
