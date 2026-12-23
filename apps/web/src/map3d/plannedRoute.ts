/** The planned route as the 3D view uses it: one object that only changes when the route's content does. */
import { useMemo } from 'react'
import { routePath3d, type Path3dPoint } from '@open-vfr/shared/scene3d/pathMesh'
import type { RouteWaypoint } from '@open-vfr/shared/routeCalc'
import type { LegOverride } from '@open-vfr/shared/types'

export interface PlannedRoute {
  waypoints: readonly RouteWaypoint[]
  /** Planned level of each leg, ft. */
  levelsFt: readonly number[]
  /** The route at its planned altitudes (`at` in NM); empty for fewer than two points. */
  path: readonly Path3dPoint[]
}

/** Keyed by content: a sync that hands back an equal route as new arrays must not rebuild geometry or restart a preview. */
export function usePlannedRoute(waypoints: readonly RouteWaypoint[], legOverrides: readonly LegOverride[], defaultAltFt: number): PlannedRoute {
  const key = JSON.stringify([waypoints.map((w) => [w.lng, w.lat, w.elevationFt ?? null]), legOverrides.map((o) => o?.altFt ?? null), defaultAltFt])
  return useMemo(() => ({
    waypoints,
    levelsFt: waypoints.slice(1).map((_, i) => legOverrides[i]?.altFt ?? defaultAltFt),
    path: routePath3d(waypoints, legOverrides, defaultAltFt),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key is the content of all three
  }), [key])
}
