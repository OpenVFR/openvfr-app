/**
 * Dismissal that lasts as long as the hazard does.
 *
 * A fixed re-arm timer brings a dismissed alert straight back while the pilot
 * is still next to the same hazard. Here a dismissed key stays muted for as
 * long as it keeps being detected; only after it has been absent for
 * `rearmMs` (the hazard was left behind) is it allowed to alert again. The
 * grace period also stops a hazard at the edge of its trigger area from
 * re-alerting on a GPS wobble.
 */

/** Hazard must be gone this long before a dismissed alert can come back. */
export const DISMISS_GONE_REARM_MS = 60_000

/**
 * `dismissed` maps key to the last time the hazard was seen (or the dismissal
 * time). Mutates it. Returns `found` without the muted entries.
 */
export function filterDismissed<T extends { key: string }>(
  dismissed: Map<string, number>,
  found: readonly T[],
  now: number,
  rearmMs: number = DISMISS_GONE_REARM_MS,
  /** What a dismissal mutes; by default the alert's own key. */
  muteKey: (f: T) => string = (f) => f.key,
): T[] {
  if (dismissed.size === 0) return found as T[]
  const seen = new Set<string>()
  for (const f of found) seen.add(muteKey(f))
  for (const [key, ts] of dismissed) {
    if (seen.has(key)) dismissed.set(key, now)
    else if (now - ts >= rearmMs) dismissed.delete(key)
  }
  return found.filter(f => !dismissed.has(muteKey(f)))
}

type AirspaceDismissable = { key: string; inside: boolean; severity: string }

const insideKey = (key: string) => `${key}::inside`

/**
 * Mute key of an airspace alert. Being inside a red area (restricted, danger, prohibited) is another situation than
 * having it ahead: closing the "ahead" card, meaning to turn, must not silence the entry.
 */
export function airspaceMuteKey(a: AirspaceDismissable): string {
  return a.inside && a.severity === 'red' ? insideKey(a.key) : a.key
}

/** Records the pilot closing an airspace alert: `inside` tells which state the card showed. */
export function dismissAirspaceAlert(dismissed: Map<string, number>, key: string, inside: boolean, now: number): void {
  dismissed.set(key, now)
  if (inside) dismissed.set(insideKey(key), now)
}
