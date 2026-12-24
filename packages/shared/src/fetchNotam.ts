/**
 * fetchNotams — NOTAM fetch + date formatter.
 * Shared between web and native. Pass baseUrl='' for web; API_BASE for native.
 */

import { fetchWithRetry } from './fetchWithRetry'
import type { NotamVertical } from './notamVertical'

export type NotamPolygonGeometry =
  | { type: 'Polygon'; coordinates: number[][][] }
  | { type: 'MultiPolygon'; coordinates: number[][][][] }

/** Structured ICAO NOTAM message fields (raw upstream strings, trimmed). */
export interface NotamIcaoFields {
  type:        string | null  // N (new) / R (replace) / C (cancel)
  issued:      string | null
  traffic:     string | null  // I / V / IV / K
  purpose:     string | null
  scope:       string | null  // A / E / W / AE / AW / K
  lowerFl:     string | null  // Q-line lower FL, "000"
  upperFl:     string | null  // Q-line upper FL, "999"
  coordinates: string | null  // DDMMNDDDMME
  radius:      string | null  // NM as given, "005"
  location:    string | null  // A)
  schedule:    string | null  // D)
  lowerLimit:  string | null  // F)
  upperLimit:  string | null  // G)
  estimated:   boolean        // C) marked EST
}

export interface NotamItem {
  id:             string
  // NMS-API's own globally-unique internal id, NOT the human-readable
  // published NOTAM number (that's `id` above). Different issuing
  // authorities reuse the same series+number+year (confirmed live: a
  // German EDWW NOTAM and an unrelated Italian one were both published as
  // "M3011/26") -- use nmsId for React keys / Set membership / dedup /
  // dismiss-state tracking, never `id` for that purpose, or a same-numbered
  // NOTAM from a different country silently collides with/shadows another.
  // `id` stays correct for DISPLAY (the number a pilot actually recognizes).
  nmsId:          string
  text:           string
  effective:      string | null
  expires:        string | null
  classification: string | null
  // The ICAO location/FIR code this NOTAM is filed under (e.g. "ESD873",
  // "ESAA" for a whole-FIR notice) -- present upstream on every NMS-API
  // record but previously dropped before reaching either client. Used to
  // give a regional-NOTAM list row a real "where" without opening it.
  icaoLocation:   string | null
  // ICAO NOTAM Code, e.g. "QMRLC" (runway closed) -- decode with
  // @open-vfr/shared/notamQCode's notamTitle(). Optional: older API
  // deployments/cached responses predate it; null when upstream had none.
  qCode?:         string | null
  // FIR the NOTAM is filed in (e.g. "ESAA"), and whether it covers that
  // whole FIR (Q-line radius 999) -- the only geographic scope a
  // positionless NOTAM has. See notamRelevance.ts. Optional: older API
  // deployments predate them.
  affectedFir?:   string | null
  firWide?:       boolean
  // Structured ICAO message fields for the Raw/Full text views -- see
  // notamIcaoFormat.ts. Optional for the same reason.
  icao?:          NotamIcaoFields | null
  // Real multi-vertex area geometry straight from NMS-API's own GeoJSON
  // feature.geometry (see apps/api/src/notam.ts's extractNotamPolygon()) --
  // present only for NOTAMs whose subject area is an actual polygon, e.g.
  // cross-border military exercise areas. Takes priority over lat/lon/
  // radiusNm below when both would otherwise apply.
  polygon: NotamPolygonGeometry | null
  // Vertical limits, one floor/ceiling pair per drawn area -- see
  // notamVertical.ts. Optional: older API deployments predate it.
  vertical?: NotamVertical | null
  // A border/coastline edge of `polygon` is drawn straight (see
  // notamTextGeometry's `approximate`). Optional / absent otherwise.
  areaApproximate?: boolean
  // Separate positions listed in the text (see notamTextGeometry's `points`).
  points?: { lat: number; lon: number }[]
  // Geo fields (see apps/api/src/notam.ts) -- present only when NMS-API
  // supplied a coordinates+radius pair, used to render an ad-hoc circle for
  // NOTAMs without a corresponding charted airspace polygon.
  lat:      number | null
  lon:      number | null
  radiusNm: number | null
}

export interface NotamResult {
  notams: NotamItem[]
  /** Set by the server when the list is for an asked window, not for now. */
  window?: { from: string; to: string }
}

/** NOTAMs in force at some moment of this time (epoch ms), instead of now. */
export interface NotamWindow { fromMs: number; toMs: number }

/**
 * How far ahead the apps ask for NOTAMs that have not started: a pilot checks before the flight, not during it, and a
 * closure from 08:30 must show at 08:00. Whatever draws or alerts an area picks the ones in force itself
 * (notamsInWindow); lists say when each one starts (notamStatus).
 */
export const NOTAM_AHEAD_H = 48

/** The time asked for: a window, else now and the hours ahead. */
const timeParams = (w: NotamWindow | undefined) => (w
  ? `from=${encodeURIComponent(new Date(w.fromMs).toISOString())}&to=${encodeURIComponent(new Date(w.toMs).toISOString())}`
  : `ahead=${NOTAM_AHEAD_H}`)

export class NotamWindowUnsupportedError extends Error {}

let serverOnlyKnowsNow = false
/** True when the last answer did not repeat the time asked for: an API that only knows the NOTAMs in force now. */
export function notamsOnlyForNow(): boolean { return serverOnlyKnowsNow }

/** An older server ignores the time and answers for now. For a window that is no answer to the question; without one it is
 *  used, and what depends on the hours ahead says so (notamsOnlyForNow). */
function checkWindow(r: NotamResult, w: NotamWindow | undefined, what: string): NotamResult {
  serverOnlyKnowsNow = !r.window
  if (w && !r.window) throw new NotamWindowUnsupportedError(`${what}: this server cannot look at another time than now`)
  return r
}

/** The aerodrome has no real ICAO code, so the per-airport NOTAM lookup does not apply (not an outage). */
export class NotamNoIcaoError extends Error {
  constructor(icao: string) {
    super(`NOTAM lookup needs a 4-letter ICAO code (${icao})`)
    this.name = 'NotamNoIcaoError'
  }
}

/**
 * The NOTAM service answered 503 (after fetchWithRetry's retries) or 501 (NOTAMs are not set up on this server):
 * the list was NOT loaded. Callers must show "NOTAMs unavailable" (and keep any earlier list with its age), never
 * "no NOTAMs".
 */
export class NotamUnavailableError extends Error {
  constructor(what: string, readonly status = 503) {
    super(`${what} unavailable: HTTP ${status}`)
    this.name = 'NotamUnavailableError'
  }
  /** 501: the server has no NOTAM source at all (not a passing outage: "try again" would not help). */
  get notConfigured(): boolean { return this.status === 501 }
}

// Whether this server has NOTAMs at all, as last answered by any NOTAM endpoint (a server-wide setting, so one
// flag serves every list): the "unavailable" notes then say so instead of offering "try again".
let serverNotConfigured = false
/** True when the last NOTAM answer was 501 (no NOTAM source on this server). */
export function notamsNotConfigured(): boolean { return serverNotConfigured }

/** Throws NotamUnavailableError for 502 / 503 / 501 and records whether the server has NOTAMs at all. */
function checkNotamStatus(resp: Response, what: string): void {
  if (resp.status === 501) { serverNotConfigured = true; throw new NotamUnavailableError(what, 501) }
  if (resp.ok) serverNotConfigured = false
  if (resp.status === 502 || resp.status === 503) throw new NotamUnavailableError(what)
}

export async function fetchNotams(
  icao: string | null | undefined,      // an aerodrome without an ICAO code (data from other sources) has none
  baseUrl = '',
  signal?: AbortSignal,
  headers?: Record<string, string>,
  window?: NotamWindow,
): Promise<NotamResult> {
  // The API only serves real 4-letter ICAO codes (400 otherwise; it trims and upper-cases first, so do the
  // same). Some dataset aerodromes carry a longer pseudo-ICAO (e.g. ESTAGA): no request, a distinct error.
  const code = (icao ?? '').trim().toUpperCase()
  if (!/^[A-Z]{4}$/.test(code)) throw new NotamNoIcaoError(icao ?? '')
  const url = `${baseUrl}/api/notam?icao=${encodeURIComponent(code)}&${timeParams(window)}`
  // Retries transient network blips / 502-504 -- see fetchWithRetry.ts. A 503 that persists past the retries is
  // an outage: it throws NotamUnavailableError, so a list that was not loaded never reads as "no NOTAMs".
  const resp = await fetchWithRetry(url, { signal, headers })
  checkNotamStatus(resp, 'NOTAM service')
  if (!resp.ok) throw new Error(`NOTAM fetch failed: HTTP ${resp.status}`)
  return checkWindow(await resp.json() as NotamResult, window, 'NOTAM service')
}

/**
 * FIR-wide/regional NOTAMs (restricted/danger areas, navaid outages, AIRAC
 * amendments, military notices) -- not tied to any single airport ICAO.
 * See apps/api/src/notam.ts's getRegionalNotams() for the server-side
 * rationale (icaoLocation=ESAA is not in any per-airport lookup).
 */
export async function fetchRegionalNotams(
  baseUrl = '',
  signal?: AbortSignal,
  headers?: Record<string, string>,
  // Region codes to scope to (see ./notamRegionScope's notamRegionsFor()).
  // Empty/omitted = unscoped.
  regions?: string[],
  window?: NotamWindow,
): Promise<NotamResult> {
  const scope = regions && regions.length > 0
    ? `regions=${encodeURIComponent([...new Set(regions)].sort().join(','))}&`
    : ''
  const url = `${baseUrl}/api/notam/regional?${scope}${timeParams(window)}`
  const resp = await fetchWithRetry(url, { signal, headers })
  // Not loaded is not empty: the poller keeps its last list and the UI says the service is unavailable.
  checkNotamStatus(resp, 'Regional NOTAM service')
  if (!resp.ok) throw new Error(`Regional NOTAM fetch failed: HTTP ${resp.status}`)
  return checkWindow(await resp.json() as NotamResult, window, 'Regional NOTAM service')
}

/**
 * Bulk per-aerodrome active NOTAM texts -- { [icao]: string[] }, one request
 * for every allow-listed airport at once (see apps/api/src/notam.ts's
 * getAerodromeNotamTexts()). Used by the map's ATC status ring to apply
 * keyword-based ATC-closed / hours-changed heuristics (see ./atcStatus)
 * without one /api/notam request per towered airport.
 */
export async function fetchAerodromeNotamTexts(
  baseUrl = '',
  signal?: AbortSignal,
  headers?: Record<string, string>,
  // Region codes whose aerodromes to include (see ./notamRegionScope's
  // regionsForIcaos()). Empty/omitted = the server default (Sweden).
  regions?: string[],
): Promise<Record<string, string[]>> {
  const scope = regions && regions.length > 0
    ? `?regions=${encodeURIComponent([...new Set(regions)].sort().join(','))}`
    : ''
  const url = `${baseUrl}/api/notam/aerodrome-texts${scope}`
  const resp = await fetchWithRetry(url, { signal, headers })
  // Not loaded is not empty: callers keep the hints they have (an empty map would clear every ATC hint).
  checkNotamStatus(resp, 'Aerodrome NOTAM texts')
  if (!resp.ok) throw new Error(`Aerodrome NOTAM texts fetch failed: HTTP ${resp.status}`)
  return resp.json() as Promise<Record<string, string[]>>
}

export function fmtNotamDate(iso: string | null): string | null {
  if (!iso) return null
  try {
    const d = new Date(iso)
    if (isNaN(d.getTime())) return iso
    const day   = d.getUTCDate().toString().padStart(2, '0')
    const month = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getUTCMonth()]
    const hh    = d.getUTCHours().toString().padStart(2, '0')
    const mm    = d.getUTCMinutes().toString().padStart(2, '0')
    const year  = d.getUTCFullYear() === new Date().getUTCFullYear() ? '' : ` ${d.getUTCFullYear()}`
    return `${day} ${month}${year} ${hh}:${mm}Z`
  } catch {
    return iso
  }
}
