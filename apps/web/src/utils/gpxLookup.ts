import { distanceNm, type RouteWaypoint } from './routeCalc'

/** A GPX point is replaced by the known point of the same name only within this distance (NM). */
export const GPX_MATCH_NM = 1

/**
 * The route point for an imported GPX point: the aerodrome / navaid /
 * reporting point of the same identifier when it lies where the file puts it
 * (its exact position and name), else the file's own point. Identifiers are
 * not unique (a reporting point "N" exists beside many control zones), so a
 * match by name alone could move a point to another place far away.
 */
export function resolveGpxPoint(
  wp: RouteWaypoint,
  lookup: ReadonlyMap<string, RouteWaypoint>,
): RouteWaypoint {
  const key = wp.name?.trim().toUpperCase()
  const known = key ? lookup.get(key) : undefined
  if (!known || distanceNm(known, wp) > GPX_MATCH_NM) return wp
  return wp.note ? { ...known, note: wp.note } : known
}
