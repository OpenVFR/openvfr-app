/**
 * The 3D view as one component under MapView: its options, the route preview,
 * the scene and the on-map controls. Kept out of MapView so that the preview's
 * position (several updates a second) and the 3D state re-render only this
 * component, never the whole map screen (AGENTS.md, "fast-changing data does
 * not belong in screen state").
 */
import { memo, useEffect, useMemo } from 'react'
import type * as maplibregl from 'maplibre-gl'
import type { GpsPosition } from '@open-vfr/shared/gpsTypes'
import type { RouteWaypoint } from '@open-vfr/shared/routeCalc'
import type { LegOverride } from '@open-vfr/shared/types'
import type { FlightLogRoute } from '@open-vfr/shared/flightLogRoute'
import { flownPath3d, type Flown3dPoint, type Path3dPoint } from '@open-vfr/shared/scene3d/pathMesh'
import type { AlertLike, TrafficLike } from '@open-vfr/shared/scene3d/sceneTags'
import { useView3dSettings } from '../db/useSettings'
import { usePlannedRoute } from './plannedRoute'
import Scene3dControls from './Scene3dControls'
import css from './Scene3dControls.module.css'
import Scene3dStatus from './Scene3dStatus'
import { useAirspaceStatus } from './useAirspaceStatus'
import { useLogReplay } from './useLogReplay'
import { useRoutePreview, routePreviewPlayer } from './useRoutePreview'
import { useScene3d } from './useScene3d'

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
  /** The 3D view could not be started: the map is back to 2D. */
  onFailed: () => void
}

const NONE: never[] = []

function Scene3dView(p: Scene3dViewProps) {
  const [settings, setSettings] = useView3dSettings()
  const log = p.flying ? null : p.log
  // With a log shown, its own planned route is drawn (or none), not the working route.
  const route = usePlannedRoute(log ? log.route?.waypoints ?? NONE : p.waypoints, log ? log.route?.legOverrides ?? NONE : p.legOverrides, p.defaultAltFt)
  const flown = useMemo<readonly Path3dPoint[][]>(() => (log ? flownPath3d(log.points) : NONE), [log])
  const preview = useRoutePreview(p.flying || log ? NONE : route.path, p.cruiseKts)
  const replay = useLogReplay(log?.points ?? null, !!log)
  const player = log ? replay : !p.flying && route.path.length >= 2 ? routePreviewPlayer(preview) : null
  const state = useScene3d({
    map: p.map,
    settings,
    visibility: p.visibility,
    ceilingFt: p.ceilingFt,
    route,
    flying: p.flying,
    tracked: p.flying ? p.position : player?.position ?? null,
    alerts: p.alerts,
    satellite: p.satellite,
    traffic: p.traffic,
    flown,
  })
  const playerPath = useMemo(() => (log ? flown : [route.path]), [log, flown, route.path])
  const status = useAirspaceStatus(p.map, !p.flying && settings.volumes, state.volumes, playerPath, player?.active ? player.value : null, settings.exaggeration)
  const { failed } = state, { onFailed } = p
  useEffect(() => { if (failed) onFailed() }, [failed, onFailed])
  if (!p.map || failed) return null
  return (
    <>
      {status && <Scene3dStatus status={status} aheadLabel={(at) => player?.aheadLabel(at) ?? ''} onGoTo={(at) => { player?.pause(); player?.seek(at) }} />}
      <Scene3dControls
        state={state}
        settings={settings}
        onSettings={setSettings}
        player={player}
        flying={p.flying}
        noAltitude={p.flying && !!p.position?.noAlt}
        onExit={p.onExit}
      />
    </>
  )
}

/** Said on the 2D map after a start that failed. */
export function Scene3dFailed({ onClose }: { onClose: () => void }) {
  return (
    <div className={`${css.note} ${css.failed}`} role="alert">
      The 3D view could not be started in this browser.
      <button type="button" className={css.btn} onClick={onClose}>OK</button>
    </div>
  )
}

export default memo(Scene3dView)
