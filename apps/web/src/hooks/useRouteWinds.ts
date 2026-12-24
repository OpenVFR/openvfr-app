/**
 * useRouteWinds — the effective wind on every leg of the route, in one place so
 * the route table, fuel plan and pre-flight check all agree.
 *
 * Per leg: manual leg override → manual global wind → forecast (evaluated at the leg midpoint, altitude and expected time).
 */

import { useMemo } from 'react'
import { effectiveLegWind } from '@open-vfr/shared/legWind'
import { legWindQueries } from '@open-vfr/shared/routeEtas'
import type { WindAloft } from '@open-vfr/shared/fetchWind'
import type { LegOverride } from '../db/index'
import type { GlobalWind } from '../db/useSettings'
import type { RouteWaypoint } from '../utils/routeCalc'
import { useLegForecastWind } from './useLegForecastWind'

export interface RouteWinds {
  /** Effective wind per leg (override → global → forecast); null when none is known. */
  effective: (WindAloft | null)[]
  /** Forecast wind per leg (ignores overrides/global). */
  forecast: (WindAloft | null)[]
  loading: boolean
  error: boolean
  refresh: () => void
}

export function useRouteWinds(
  waypoints: RouteWaypoint[],
  legOverrides: LegOverride[],
  defaultAltFt: number | undefined,
  defaultSpeedKts: number | undefined,
  takeoffTime: Date | null,
  globalWind: GlobalWind | null,
): RouteWinds {
  const queries = useMemo(
    () => legWindQueries(waypoints, legOverrides, { cruiseAltFt: defaultAltFt, cruiseIas: defaultSpeedKts }, (takeoffTime ?? new Date()).getTime()),
    [waypoints, legOverrides, defaultAltFt, defaultSpeedKts, takeoffTime],
  )

  const { winds: forecast, loading, error, refresh } = useLegForecastWind(queries, !globalWind)

  const effective = useMemo(() => queries.map((_, i): WindAloft | null => effectiveLegWind(legOverrides[i], globalWind, forecast[i])), [queries, legOverrides, globalWind, forecast])

  return { effective, forecast, loading, error, refresh }
}
