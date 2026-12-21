/**
 * The 3D view as one component under MapView: its options, the route preview,
 * the scene and the on-map controls. Kept out of MapView so that the preview's
 * position (several updates a second) and the 3D state re-render only this
 * component, never the whole map screen (AGENTS.md, "fast-changing data does
 * not belong in screen state").
 */
import { memo } from 'react'
import type * as maplibregl from 'maplibre-gl'
import type { GpsPosition } from '@open-vfr/shared/gpsTypes'
import type { RouteWaypoint } from '@open-vfr/shared/routeCalc'
import type { LegOverride } from '@open-vfr/shared/types'
import { useView3dSettings } from '../db/useSettings'
import { useScene3d, type AlertLike, type TrafficLike } from './useScene3d'
import { useRoutePreview, routePreviewPlayer } from './useRoutePreview'
import { useLogReplay } from './useLogReplay'
import type { Flown3dPoint } from '@open-vfr/shared/scene3d/pathMesh'
import type { FlightLogRoute } from '@open-vfr/shared/flightLogRoute'
import Scene3dControls from './Scene3dControls'

export interface Scene3dViewProps {
  map: maplibregl.Map | null
  visibility: Readonly<Record<string, boolean>>
  ceilingFt: number
  waypoints: readonly RouteWaypoint[]
  legOverrides: readonly LegOverride[]
  defaultAltFt: number
  cruiseKts: number
  /** Flying (GPS or simulator): the own position is followed instead of a preview. */
  flying: boolean
  position: GpsPosition | null
  alerts: readonly AlertLike[]
  satellite: boolean
  traffic: readonly TrafficLike[]
  /** A flight log shown on the map: its recorded track and the route planned for it. Replaces the working route. */
  log: { points: readonly Flown3dPoint[]; route: FlightLogRoute | null } | null
  onExit: () => void
}

const NO_WPS: never[] = []

function Scene3dView(p: Scene3dViewProps) {
  const [settings, setSettings] = useView3dSettings()
  const showLog = !p.flying && !!p.log
  // With a log shown, its own planned route is drawn (or none), not the working route.
  const waypoints = showLog ? p.log!.route?.waypoints ?? NO_WPS : p.waypoints
  const legOverrides = showLog ? p.log!.route?.legOverrides ?? NO_WPS : p.legOverrides
  const preview = useRoutePreview(waypoints, legOverrides, p.defaultAltFt, p.cruiseKts, !p.flying && !showLog)
  const replay = useLogReplay(showLog ? p.log!.points : null, showLog)
  const player = showLog ? replay : !p.flying && waypoints.length >= 2 ? routePreviewPlayer(preview) : null
  const state = useScene3d({
    map: p.map,
    enabled: true,
    settings,
    visibility: p.visibility,
    ceilingFt: p.ceilingFt,
    waypoints,
    legOverrides,
    defaultAltFt: p.defaultAltFt,
    flying: p.flying,
    tracked: p.flying ? p.position : player?.position ?? null,
    alerts: p.alerts,
    satellite: p.satellite,
    traffic: p.traffic,
    flown: p.flying ? null : p.log?.points ?? null,
  })
  if (!p.map) return null
  return (
    <Scene3dControls
      state={state}
      settings={settings}
      onSettings={setSettings}
      preview={player}
      flying={p.flying}
      onExit={p.onExit}
    />
  )
}

export default memo(Scene3dView)
