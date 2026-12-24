/**
 * When the weather along the route is fetched again: it used to be fetched once per route, so a route left open
 * overnight was judged by last evening's reports.
 */
export const ROUTE_WX_REFRESH_MS = 20 * 60_000

/** The station list after a refresh: a station whose request failed keeps what it had (its age is judged where it is used). */
export function mergeRefreshed<T extends { icao: string; metar: string | null; taf: string | null }>(prev: readonly T[], next: readonly T[]): T[] {
  const old = new Map(prev.map((s) => [s.icao, s]))
  return next.map((s) => (s.metar == null && s.taf == null ? old.get(s.icao) ?? s : s))
}
