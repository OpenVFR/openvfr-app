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
import { useRoutePreview } from './useRoutePreview'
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
  onExit: () => void
}

function Scene3dView(p: Scene3dViewProps) {
  const [settings, setSettings] = useView3dSettings()
  const preview = useRoutePreview(p.waypoints, p.legOverrides, p.defaultAltFt, p.cruiseKts, !p.flying)
  const state = useScene3d({
    map: p.map,
    enabled: true,
    settings,
    visibility: p.visibility,
    ceilingFt: p.ceilingFt,
    waypoints: p.waypoints,
    legOverrides: p.legOverrides,
    defaultAltFt: p.defaultAltFt,
    flying: p.flying,
    tracked: p.flying ? p.position : preview.position,
    alerts: p.alerts,
    satellite: p.satellite,
    traffic: p.traffic,
  })
  if (!p.map) return null
  return (
    <Scene3dControls
      state={state}
      settings={settings}
      onSettings={setSettings}
      preview={!p.flying && p.waypoints.length >= 2 ? preview : null}
      flying={p.flying}
      onExit={p.onExit}
    />
  )
}

export default memo(Scene3dView)
