/**
 * How often an open flight log's track is written to the local database.
 *
 * Each flush rewrites the whole track (one JSON string per log), so a fixed
 * 10 s interval made the cost of a flight grow with the square of its length:
 * about 1 MB serialised and written every 10 s three hours in. The interval
 * grows with the track instead (10 s for the first half hour, at most 60 s),
 * which keeps the write rate roughly constant in bytes. The hook also flushes
 * when the page is hidden, so a closed tab or a sleeping phone loses little.
 */
export const FLUSH_MIN_MS = 10_000
export const FLUSH_MAX_MS = 60_000
/** Track points (1 per second) per millisecond of interval: 1800 points -> 10 s. */
const POINTS_PER_MS = 1800 / FLUSH_MIN_MS

export function flushIntervalMs(trackPoints: number): number {
  return Math.min(FLUSH_MAX_MS, Math.max(FLUSH_MIN_MS, Math.round(trackPoints / POINTS_PER_MS)))
}
