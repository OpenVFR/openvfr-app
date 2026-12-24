/**
 * usePlannedNotamPeriod -- works out the planned flight's period (takeoff time,
 * route, winds: the same times as the pre-flight check) and sets it for every
 * NOTAM view. None in flight, without a route, or once the takeoff has passed.
 * Called once, by the map screen.
 */
import { useEffect, useMemo } from 'react'
import { plannedPeriod } from '@open-vfr/shared/notamPeriod'
import { setPlannedPeriod } from '@open-vfr/shared/notamView'
import { routeEtasMs } from '@open-vfr/shared/routeEtas'
import { ROUTE_SETTLE_MS } from '@open-vfr/shared/routeSettle'
import { useGlobalWind, useTakeoffTime } from '../db/useSettings'
import type { AircraftProfileDocType, LegOverride } from '../db/index'
import type { RouteWaypoint } from '../utils/routeCalc'
import { useRouteWinds } from './useRouteWinds'
import { usePlannedAhead } from './usePlannedAhead'

const NO_ROUTE: RouteWaypoint[] = []

export function usePlannedNotamPeriod(waypoints: RouteWaypoint[], legOverrides: LegOverride[], aircraft: AircraftProfileDocType | undefined, flying: boolean): void {
  const [takeoffTime] = useTakeoffTime()
  const [globalWind] = useGlobalWind()
  const ahead = usePlannedAhead(takeoffTime?.getTime())
  const on = !flying && waypoints.length >= 2 && ahead
  // Forecasts are cached: the plan panel asks for the same ones.
  const { effective } = useRouteWinds(on ? waypoints : NO_ROUTE, legOverrides, aircraft?.cruiseAltFt || undefined, aircraft?.cruiseIas || undefined, takeoffTime, globalWind)
  const period = useMemo(
    () => plannedPeriod(on ? routeEtasMs({ waypoints, legOverrides, aircraft, legWinds: effective, depMs: takeoffTime!.getTime() }) : null),
    [on, waypoints, legOverrides, aircraft, effective, takeoffTime],
  )
  useEffect(() => {
    if (!period) { setPlannedPeriod(null); return }
    // A dragged point changes the times many times a second.
    const t = setTimeout(() => setPlannedPeriod(period), ROUTE_SETTLE_MS)
    return () => clearTimeout(t)
  }, [period])
  useEffect(() => () => setPlannedPeriod(null), [])
}
