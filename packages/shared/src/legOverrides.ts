/**
 * Leg settings (level, speed, manual wind) when the route's points change. They are stored by leg index, so an edit
 * that moves the points must move them too: kept by index, reversing a route or typing a new one flew the old route's
 * levels on other legs.
 */
import type { RouteWaypoint } from './routeCalc'
import type { LegOverride } from './types'

const same = (a: RouteWaypoint, b: RouteWaypoint) => Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lng - b.lng) < 1e-6

/** Settings for a replaced or reordered route: a leg between the same two points (either way) keeps its own, every other leg starts without. */
export function carryLegOverrides(prevPoints: readonly RouteWaypoint[], prev: readonly LegOverride[], points: readonly RouteWaypoint[]): LegOverride[] {
  const used = new Set<number>()
  return points.slice(1).map((b, i) => {
    const a = points[i]!
    const k = prevPoints.findIndex((p, j) => {
      const q = prevPoints[j + 1]
      return !!q && !used.has(j) && ((same(p, a) && same(q, b)) || (same(p, b) && same(q, a)))
    })
    if (k < 0) return {}
    used.add(k)
    return prev[k] ?? {}
  })
}

/** Settings after removing point `idx` of `pointCount`: the leg into it stays (it now runs to the next point), the leg out of it goes; the last point takes its only leg along. */
export function legOverridesWithout(prev: readonly LegOverride[], idx: number, pointCount: number): LegOverride[] {
  const next = [...prev]
  next.splice(idx === pointCount - 1 ? Math.max(0, idx - 1) : idx, 1)
  return next
}
