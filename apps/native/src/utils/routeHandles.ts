/**
 * Which route drag handles (WaypointDragAnnotation / LegMidpointAnnotation in
 * AviationMap) are mounted.
 *
 * Without the edit lock every point and leg has a handle. With it, only the
 * unlocked (flight) or selected (ground) leg, its two end points and the
 * unlocked point do. While a moved point is previewed, the midpoint handles of
 * the two legs it changes go (those legs are drawn as a preview instead).
 *
 * The handle that is held always stays mounted, whatever the lock says:
 * removing a native ViewAnnotation during its own gesture loses the drag-end
 * event, so the drop never happens and the preview stays on the map. In flight
 * the unlock runs out after LEG_UNLOCK_MS, which can fall in the middle of a
 * drag that started inside the window.
 */

/** A route handle: a point (`wp`) or a leg midpoint (`leg`). */
export type RouteHandle = { kind: 'wp' | 'leg'; index: number } | null

export interface HandleLock {
  editLocked: boolean
  /** Leg whose midpoint and two end points have handles while locked. */
  unlockedLeg?: number | null
  /** Route point that has a handle while locked. */
  unlockedPoint?: number | null
  /** Handle under the finger, from the grab until the release (or until the drag is abandoned). */
  held: RouteHandle
  /** Handle whose move is being previewed (set once the finger has moved past the slop). */
  previewed: RouteHandle
}

const isHandle = (h: RouteHandle, kind: 'wp' | 'leg', index: number) => h?.kind === kind && h.index === index

export function legHandleMounted(leg: number, s: HandleLock): boolean {
  if (isHandle(s.held, 'leg', leg)) return true
  if (s.previewed?.kind === 'wp' && (leg === s.previewed.index - 1 || leg === s.previewed.index)) return false
  return !s.editLocked || s.unlockedLeg === leg
}

export function pointHandleMounted(wp: number, s: HandleLock): boolean {
  if (isHandle(s.held, 'wp', wp)) return true
  return !s.editLocked || wp === s.unlockedPoint || (s.unlockedLeg != null && (wp === s.unlockedLeg || wp === s.unlockedLeg + 1))
}
