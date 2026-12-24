/**
 * Layout of the in-flight alert stack: which items get a full card and which
 * collapse into a one-line chip.
 *
 * A stack of equally loud cards hides the map and teaches the pilot to ignore
 * all of them. So:
 *   - red alerts always get a full card (never hidden);
 *   - yellow alerts and notes share the card slots (default 2 total), alerts
 *     first, but only while no red alert is up (then they are chips);
 *   - events (entered/left an airspace, ceiling filter), blue advisories and
 *     everything that did not fit become one-line chips;
 *   - only a few chips are listed, the rest is a "+N more" count.
 */

export type AlertSeverity = 'red' | 'yellow' | 'blue'
/** alert: a hazard that persists while true. event: something that happened.
 *  note: pilot-authored or planning text. */
export type AlertTier = 'alert' | 'event' | 'note'

export const MAX_ALERT_CARDS = 2
export const MAX_ALERT_CHIPS = 4

const SEVERITY_ORDER: Record<AlertSeverity, number> = { red: 0, yellow: 1, blue: 2 }

/**
 * How many full cards fit above the profile / instruments. The map is the
 * primary instrument: alerts must not cover it. Red alerts ignore this
 * (layoutAlertStack always gives them a card); everything else becomes a
 * one-line chip once the map area is short. null = not measured yet.
 */
export function alertCardBudget(mapAreaHeightPx: number | null): number {
  if (mapAreaHeightPx == null) return MAX_ALERT_CARDS
  if (mapAreaHeightPx < 260) return 0
  if (mapAreaHeightPx < 420) return 1
  return MAX_ALERT_CARDS
}

/** State of the position source, shown as the first line of the stack. */
export type GpsState = 'lost' | 'noAlt'

export const GPS_STATE_TEXT: Record<GpsState, { title: string; detail: string }> = {
  lost:  { title: 'GPS signal lost', detail: 'last known position, alerts not current' },
  noAlt: { title: 'No GPS altitude', detail: 'alerts judged on position only; no flight log' },
}

/** Data the position alerts are missing (a country's file did not load), shown like the GPS state. */
export type MissingAlertData = 'airspace' | 'obstacles'

export function missingAlertDataText(missing: readonly MissingAlertData[]): string | null {
  if (missing.length === 0) return null
  const what = missing.length > 1 ? 'Airspace and obstacle data' : missing[0] === 'airspace' ? 'Airspace data' : 'Obstacle data'
  return `${what} not loaded: alerts are incomplete`
}

export type StackLayout<T> = { cards: T[]; chips: T[]; overflow: number }

export function layoutAlertStack<T extends { severity: AlertSeverity; tier: AlertTier }>(
  items: readonly T[],
  maxCards: number = MAX_ALERT_CARDS,
  maxChips: number = MAX_ALERT_CHIPS,
): StackLayout<T> {
  // Array#sort is stable: equal severity keeps the order the caller gave.
  const sorted = [...items].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
  const cardSet = new Set<T>()
  for (const it of sorted) if (it.tier === 'alert' && it.severity === 'red') cardSet.add(it)
  // With a red hazard up, the yellows are one line each: the red card is the one to read, and the map stays visible.
  if (cardSet.size === 0) {
    for (const tier of ['alert', 'note'] as const) {
      for (const it of sorted) {
        if (cardSet.size >= maxCards) break
        if (it.tier !== tier || cardSet.has(it)) continue
        if (it.severity === 'blue') continue
        cardSet.add(it)
      }
    }
  }
  const cards = sorted.filter(it => cardSet.has(it))
  const rest  = sorted.filter(it => !cardSet.has(it))
  return { cards, chips: rest.slice(0, maxChips), overflow: Math.max(0, rest.length - maxChips) }
}

export const GROUP_CARD_LINES = 2

/**
 * Lines of a merged airspace card: inside first, then the order given, at most
 * GROUP_CARD_LINES, and `+N more` for the rest (the card's title already names
 * all of them). `status` is the per-app wording of one alert's state.
 */
export function airspaceGroupLines<A extends { inside: boolean; name: string; lower: string; upper: string }>(
  alerts: readonly A[],
  status: (a: A) => string,
): string {
  const ordered = [...alerts].sort((a, b) => Number(b.inside) - Number(a.inside))
  const lines = ordered.slice(0, GROUP_CARD_LINES).map(a => `${a.name}  ${a.lower} \u2013 ${a.upper}  ${status(a)}`)
  if (ordered.length > GROUP_CARD_LINES) lines.push(`+${ordered.length - GROUP_CARD_LINES} more`)
  return lines.join('\n')
}
