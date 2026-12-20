/**
 * Expiry of the transient entry/exit notifications (useAirspaceNotifications,
 * useNotamNotifications). Returns `items` itself when nothing has expired, so a
 * functional setState bails out: returning a fresh array every second re-rendered
 * the whole map screen once a second, with or without a notification on screen.
 */
export function pruneExpired<T extends { expiresAt: number }>(items: T[], nowMs: number): T[] {
  const next = items.filter(n => n.expiresAt > nowMs)
  return next.length === items.length ? items : next
}
