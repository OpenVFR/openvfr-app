/**
 * NOTAM availability: telling "the NOTAM list could not be loaded" apart
 * from "there are no NOTAMs", and keeping the last good list.
 *
 * A failed request (service 503, no connection, any other error) is never
 * shown as an empty list. The UI says "NOTAMs unavailable, try again" and,
 * when an earlier request succeeded, keeps showing that list with its age.
 * Shared by web and native (aerodrome card, NOTAM lists, briefs).
 */
import { fetchNotams, NotamWindowUnsupportedError, NotamNoIcaoError, notamsNotConfigured, type NotamItem, type NotamWindow } from './fetchNotam'

export interface NotamAvailability {
  /** The latest request failed: the list shown (if any) is the last good one, not a fresh answer. */
  unavailable: boolean
  /** When the list shown was fetched (ms epoch); null when no list has ever arrived. */
  fetchedAt:   number | null
}

/** "just now", "12 min ago", "2 h 05 min ago". */
export function fmtListAge(fetchedAt: number, now: number = Date.now()): string {
  const min = Math.max(0, Math.round((now - fetchedAt) / 60_000))
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  const h = Math.floor(min / 60)
  const m = min % 60
  return m === 0 ? `${h} h ago` : `${h} h ${String(m).padStart(2, '0')} min ago`
}

/**
 * What to tell the pilot when the latest NOTAM request failed; null when it did not. With a last good list:
 * "NOTAMs unavailable, try again. Showing the list from 12 min ago."
 */
export function notamUnavailableText(a: NotamAvailability, now: number = Date.now()): string | null {
  if (!a.unavailable) return null
  if (notamsNotConfigured()) return 'NOTAMs are not set up on this server: check NOTAMs elsewhere before flight.'
  const base = 'NOTAMs unavailable, try again.'
  return a.fetchedAt != null ? `${base} Showing the list from ${fmtListAge(a.fetchedAt, now)}.` : base
}

// ── Per-aerodrome lists with the last good answer ────────────────────────────

export interface AerodromeNotamState extends NotamAvailability {
  /** Fresh list when available; else the last good list for this aerodrome, or [] when there never was one. */
  notams: NotamItem[]
}

/** Last good list per ICAO, for this app session. Capped: a long session can open many aerodromes. */
const lastGood = new Map<string, { notams: NotamItem[]; at: number }>()
const MAX_KEPT = 50

function keep(icao: string, notams: NotamItem[], at: number): void {
  lastGood.delete(icao)  // re-insert: Map order is then oldest-first
  lastGood.set(icao, { notams, at })
  while (lastGood.size > MAX_KEPT) lastGood.delete(lastGood.keys().next().value as string)
}

/** For tests. */
export function clearAerodromeNotamCache(): void {
  lastGood.clear()
}

/**
 * fetchNotams with a result state instead of an empty list on failure: 'unavailable' carries the last good list
 * for the aerodrome (and when it was fetched). An aborted request and an aerodrome without an ICAO code
 * (NotamNoIcaoError, not an outage) still throw.
 */
export async function fetchAerodromeNotamsState(
  icao: string | null | undefined,
  baseUrl = '',
  signal?: AbortSignal,
  headers?: Record<string, string>,
  now: () => number = Date.now,
  /** Another time than now. Its last good list is kept under `key`, apart from the list for now. */
  period?: { window: NotamWindow; key: string; /** On a server without windows take the list for now. */ orNow?: boolean },
): Promise<AerodromeNotamState> {
  const key = `${(icao ?? '').trim().toUpperCase()}${period ? `|${period.key}` : ''}`
  try {
    const { notams } = await fetchNotams(icao, baseUrl, signal, headers, period?.window).catch((err: unknown) => {
      if (period?.orNow && err instanceof NotamWindowUnsupportedError) return fetchNotams(icao, baseUrl, signal, headers)
      throw err
    })
    const at = now()
    keep(key, notams, at)
    return { notams, unavailable: false, fetchedAt: at }
  } catch (err) {
    if (err instanceof NotamNoIcaoError || (err as { name?: string } | null)?.name === 'AbortError') throw err
    const prev = lastGood.get(key)
    return { notams: prev?.notams ?? [], unavailable: true, fetchedAt: prev?.at ?? null }
  }
}
