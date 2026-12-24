/**
 * usePlannedNotamPeriod -- works out the planned flight's period (takeoff time,
 * route, winds: the same times as the pre-flight check) and sets it for every
 * NOTAM view. None in flight, without a route, or once the takeoff has passed.
 * Called once, by the map screen.
 * Mirrors apps/web/src/hooks/usePlannedNotamPeriod.ts.
 */
import { useEffect, useMemo } from 'react'
import { effectiveLegWind } from '@open-vfr/shared/legWind'
import { plannedPeriod } from '@open-vfr/shared/notamPeriod'
import { setPlannedPeriod } from '@open-vfr/shared/notamView'
import { legWindQueries, routeEtasMs } from '@open-vfr/shared/routeEtas'
import { ROUTE_SETTLE_MS } from '@open-vfr/shared/routeSettle'
import type { AircraftProfileDocType, LegOverride, RouteWaypoint } from '../types/db'
import { useLegForecastWind } from './useLegForecastWind'
import { useGlobalWind, useTakeoffTime } from './usePlanningSettings'
import { usePlannedAhead } from './usePlannedAhead'

const NO_ROUTE: RouteWaypoint[] = []

export function usePlannedNotamPeriod(waypoints: RouteWaypoint[], legOverrides: LegOverride[], aircraft: AircraftProfileDocType | null | undefined, flying: boolean): void {
  const [takeoffTime] = useTakeoffTime()
  const [globalWind] = useGlobalWind()
  const depMs = takeoffTime?.getTime() ?? 0
  const ahead = usePlannedAhead(takeoffTime?.getTime())
  const on = !flying && waypoints.length >= 2 && ahead
  const queries = useMemo(() => legWindQueries(on ? waypoints : NO_ROUTE, legOverrides, aircraft, depMs), [on, waypoints, legOverrides, aircraft, depMs])
  // Forecasts are cached: the plan screen asks for the same ones.
  const { winds } = useLegForecastWind(queries, on && !globalWind)
  const period = useMemo(
    () => plannedPeriod(on
      ? routeEtasMs({ waypoints, legOverrides, aircraft, legWinds: queries.map((_, i) => effectiveLegWind(legOverrides[i], globalWind, winds[i])), depMs })
      : null),
    [on, waypoints, legOverrides, aircraft, queries, globalWind, winds, depMs],
  )
  useEffect(() => {
    if (!period) { setPlannedPeriod(null); return }
    // A dragged point changes the times many times a second.
    const t = setTimeout(() => setPlannedPeriod(period), ROUTE_SETTLE_MS)
    return () => clearTimeout(t)
  }, [period])
  useEffect(() => () => setPlannedPeriod(null), [])
}
