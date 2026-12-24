/**
 * fetchWx — METAR/TAF fetch + METAR decoder.
 * Shared between web and native. Pass baseUrl='' for web (relative URL via
 * Vite proxy); pass API_BASE for native (absolute URL via adb reverse or prod).
 */

import { fetchWithRetry } from './fetchWithRetry'
import { fetchWind, type WindAloft } from './fetchWind'

export interface WxResult {
  metar: string | null
  taf:   string | null
}

export async function fetchWx(
  icao: string,
  baseUrl = '',
  signal?: AbortSignal,
  headers?: Record<string, string>,
): Promise<WxResult> {
  // The API only serves real 4-letter ICAO codes (400 otherwise; it trims and upper-cases first, so do the
  // same). Some dataset aerodromes carry a longer pseudo-ICAO (e.g. ESTAGA); fail here instead of sending a
  // request that is certain to 400.
  const code = icao.trim().toUpperCase()
  if (!/^[A-Z]{4}$/.test(code)) throw Object.assign(new Error(`Weather fetch failed: not an ICAO code (${icao})`), { notAnIcao: true })
  const url = `${baseUrl}/api/weather?icao=${encodeURIComponent(code)}`
  // Retries transient network blips / 502-504 -- see fetchWithRetry.ts.
  const resp = await fetchWithRetry(url, { signal, headers })
  if (!resp.ok) throw Object.assign(new Error(`Weather fetch failed: HTTP ${resp.status}`), { status: resp.status })
  return resp.json() as Promise<WxResult>
}

/** Did this error mean "could not reach / use the weather service" (no connection, server down or overloaded) rather than
 *  "asked about something that has no report" (a pseudo-ICAO, a 4xx)? Drives the "no internet" message, so a pilot never reads
 *  an outage as "no weather reported". */
export function isConnectivityError(err: unknown): boolean {
  const e = err as { name?: string; status?: number; notAnIcao?: boolean }
  if (e?.name === 'AbortError' || e?.notAnIcao) return false
  if (typeof e?.status === 'number') return e.status >= 500 || e.status === 429 || e.status === 408
  return true // fetch rejected without a response: offline / DNS / timeout
}

// ── Nearest-station fallback ─────────────────────────────────────────────────
// Nearest available report: small/uncontrolled aerodromes rarely have their own AWOS/ATIS station, so
// when the requested ICAO has neither a METAR nor a TAF, fall through to the
// closest candidate that does. Sequential (not parallel) by design -- this
// only ever fires for the minority of airports with no local report, and
// sequential keeps it to one extra request at a time instead of a burst of
// N parallel /api/weather calls per popup open.

export interface WxStationCandidate {
  icao:   string
  /** Great-circle distance from the originally-requested aerodrome, NM. */
  distNm: number
}

export interface WxWithSource extends WxResult {
  /** ICAO the returned metar/taf actually came from -- equals the
   *  requested `icao` unless a fallback candidate had to be used. */
  sourceIcao: string
  /** Distance from the requested aerodrome to `sourceIcao`, NM -- null when
   *  the requested aerodrome's own report was used (no fallback needed). */
  distNm: number | null
  /** Nothing was found AND a request failed for connectivity reasons (see isConnectivityError): "no data" here means "could not check", not "no report exists". */
  fetchFailed?: boolean
}

// Sequential (not parallel) candidate search shared by fetchWxNearest (which
// tries an "own" ICAO first) and fetchWxNearestForPoint (an arbitrary point
// along a route with no ICAO of its own to try) -- factored out so both
// stay in lockstep on the abort/error-tolerance behaviour below instead of
// two independently-maintained copies of the same loop.
async function fetchFirstAvailable(
  candidates: WxStationCandidate[],
  baseUrl: string,
  signal: AbortSignal | undefined,
  headers: Record<string, string> | undefined,
  maxCandidates: number,
  state?: { failed: boolean },
): Promise<{ wx: WxResult; icao: string; distNm: number } | null> {
  for (const cand of candidates.slice(0, maxCandidates)) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    try {
      const wx = await fetchWx(cand.icao, baseUrl, signal, headers)
      if (wx.metar || wx.taf) return { wx, icao: cand.icao, distNm: cand.distNm }
    } catch (err) {
      if ((err as Error).name === 'AbortError') throw err
      // Candidate fetch failed (network/HTTP) -- try the next-nearest one.
      if (state && isConnectivityError(err)) state.failed = true
    }
  }
  return null
}

export async function fetchWxNearest(
  icao: string,
  nearby: WxStationCandidate[],
  baseUrl = '',
  signal?: AbortSignal,
  headers?: Record<string, string>,
  maxCandidates = 6,
): Promise<WxWithSource> {
  // Wrapped in try/catch same as each candidate below -- some aerodromes in
  // the dataset carry a non-standard, longer-than-4-letter pseudo-ICAO for
  // small private strips without a real ICAO code (e.g. "ESTAGA" for
  // Trelleborg/Tågarp). The backend validates /^[A-Z]{4}$/ and 400s those,
  // which fetchWx() turns into a thrown Error -- previously that threw
  // straight out of fetchWxNearest entirely, skipping the fallback search
  // altogether and surfacing a bare "Weather unavailable" instead of the
  // nearest real station's actual METAR/TAF. A malformed/unfetchable OWN
  // icao should fall through to candidates exactly like a malformed/
  // unfetchable CANDIDATE icao already does, not abort the whole search.
  let own: WxResult | null = null
  const state = { failed: false }
  try {
    own = await fetchWx(icao, baseUrl, signal, headers)
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err
    if (isConnectivityError(err)) state.failed = true
  }
  if (own && (own.metar || own.taf)) return { ...own, sourceIcao: icao, distNm: null }

  const found = await fetchFirstAvailable(nearby, baseUrl, signal, headers, maxCandidates, state)
  if (found) return { ...found.wx, sourceIcao: found.icao, distNm: found.distNm }
  // Nothing found anywhere nearby -- report against the originally-requested
  // ICAO so callers show "no data" for the right identifier.
  return { metar: null, taf: null, sourceIcao: icao, distNm: null, fetchFailed: state.failed }
}

/**
 * Same nearest-report search as fetchWxNearest, but for an arbitrary point
 * along a route (e.g. a regular-interval wind sample) that has no ICAO of
 * its own to try first -- goes straight to the candidate list. Returns null
 * (not a "no data" sentinel object) when nothing is found, since callers
 * here (fetchWxResolvedForPoint) need to distinguish "no real station" from
 * "found one, empty report" to decide whether to fall through to model wind.
 */
export async function fetchWxNearestForPoint(
  nearby: WxStationCandidate[],
  baseUrl = '',
  signal?: AbortSignal,
  headers?: Record<string, string>,
  maxCandidates = 6,
): Promise<WxWithSource | null> {
  const found = await fetchFirstAvailable(nearby, baseUrl, signal, headers, maxCandidates)
  if (!found) return null
  return { ...found.wx, sourceIcao: found.icao, distNm: found.distNm }
}

// ── Model-wind fallback (tier below the nearest-station search) ───────────
// A METAR station's OWN wind observation stops being locally representative
// well before its vis/ceiling/QNH/temperature do -- surface wind can differ
// meaningfully over just 20-30 NM (local terrain, sea breeze, a front
// passing between the two points), whereas a station 60-100 NM away is
// often still a perfectly reasonable stand-in for "is it VFR here" on
// vis/ceiling. So this fallback is deliberately split in two:
//
//  1. No real METAR/TAF anywhere within fetchWxNearest's search radius at
//     all -- everything (vis/ceiling/wind/QNH/temp) is missing, so
//     @open-vfr/shared/fetchWind's Open-Meteo model wind (GLOBAL coverage,
//     same source already powering the ambient wind-arrows map layer and
//     GoFlyingPanel) fills in wind only, at the exact requested coordinates.
//  2. A real METAR/TAF WAS found, but the station is farther than
//     WIND_LOCAL_MAX_NM -- vis/ceiling/QNH/temp/cloud from that station are
//     still shown (nothing better exists for those), but the WIND is
//     replaced by the same model estimate, since a same-instant observation
//     from that far away is not obviously better than -- and is often worse
//     than -- a model value AT the actual requested coordinates.
//
// Either way this only ever fills in wind. modelWind is never used to
// override vis/ceiling/cloud/QNH/temperature, which stay whatever the real
// station (if any) reported.

/** Beyond this distance a station's own wind observation is no longer
 *  treated as representative of the requested aerodrome -- a rough
 *  "local surface wind" radius, not a hard aviation standard. Deliberately
 *  much tighter than WX_FALLBACK_MAX_NM (the vis/ceiling/etc. search
 *  radius in AerodromePopup.tsx), since wind degrades with distance faster
 *  than the rest of a METAR does. */
export const WIND_LOCAL_MAX_NM = 25

export interface WxResolved extends WxWithSource {
  /** Open-Meteo model-based surface wind at the requested aerodrome's own
   *  coordinates. Populated when either (a) no real METAR/TAF was found
   *  anywhere, or (b) one was found but `distNm` exceeds WIND_LOCAL_MAX_NM
   *  -- never used to override or blend with vis/ceiling/cloud/QNH/temp.
   *  Null if the model fetch itself failed too (offline, Open-Meteo outage). */
  modelWind: WindAloft | null
}

export async function fetchWxResolved(
  icao: string,
  lat: number,
  lng: number,
  nearby: WxStationCandidate[],
  baseUrl = '',
  signal?: AbortSignal,
  headers?: Record<string, string>,
  maxCandidates = 6,
): Promise<WxResolved> {
  const wx = await fetchWxNearest(icao, nearby, baseUrl, signal, headers, maxCandidates)
  const stationTooFarForWind = wx.distNm != null && wx.distNm > WIND_LOCAL_MAX_NM
  const needsModelWind = (!wx.metar && !wx.taf) || stationTooFarForWind
  if (!needsModelWind) return { ...wx, modelWind: null }

  try {
    const modelWind = await fetchWind(lat, lng, null, baseUrl, signal)
    return { ...wx, modelWind }
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err
    return { ...wx, modelWind: null } // offline/Open-Meteo outage -- no wind at all, not fatal
  }
}

export interface WxPointResolved {
  metar:        string | null
  taf:          string | null
  /** null when no real station was found anywhere nearby -- distinguishes
   *  "model wind, no station at all" from fetchWxResolved's icao-echo
   *  behaviour, since a bare point has no icao of its own to echo. */
  sourceIcao:   string | null
  sourceDistNm: number | null
  modelWind:    WindAloft | null
}

/**
 * Same nearest-station-or-model-wind tiering as fetchWxResolved, but for an
 * arbitrary point along a route (e.g. a regular-interval wind sample
 * between aerodromes) instead of a specific aerodrome's own coordinates --
 * skips the "try my own icao first" step since a bare point has none.
 */
export async function fetchWxResolvedForPoint(
  lat: number,
  lng: number,
  nearby: WxStationCandidate[],
  baseUrl = '',
  signal?: AbortSignal,
  headers?: Record<string, string>,
  maxCandidates = 6,
): Promise<WxPointResolved> {
  const found = await fetchWxNearestForPoint(nearby, baseUrl, signal, headers, maxCandidates)
  const stationTooFarForWind = found != null && found.distNm != null && found.distNm > WIND_LOCAL_MAX_NM
  const needsModelWind = found == null || stationTooFarForWind

  if (!needsModelWind && found) {
    return { metar: found.metar, taf: found.taf, sourceIcao: found.sourceIcao, sourceDistNm: found.distNm, modelWind: null }
  }

  const base = {
    metar:        found?.metar ?? null,
    taf:          found?.taf ?? null,
    sourceIcao:   found?.sourceIcao ?? null,
    sourceDistNm: found?.distNm ?? null,
  }
  try {
    const modelWind = await fetchWind(lat, lng, null, baseUrl, signal)
    return { ...base, modelWind }
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err
    return { ...base, modelWind: null } // offline/Open-Meteo outage -- no wind at all, not fatal
  }
}

// ── METAR decoder ─────────────────────────────────────────────────────────────

export interface MetarDecoded {
  time:       string | null
  wind:       string | null
  vis:        string | null
  clouds:     string | null
  temp:       string | null
  qnh:        string | null
  wx:         string | null
  flightRule: 'VFR' | 'MVFR' | 'IFR' | 'LIFR' | null
  /** Numeric visibility in metres (9999 for CAVOK/10km+), null if unparseable.
   *  Exposed alongside the raw `.vis` token so callers doing per-metric
   *  colour-coding (e.g. a per-metric tile grid) don't have to
   *  re-derive it from the raw token themselves. */
  visM:       number | null
  /** Numeric ceiling in feet (lowest BKN/OVC base), null if no ceiling
   *  (CAVOK/clear or only FEW/SCT reported) — same reasoning as `.visM`. */
  ceilingFt:  number | null
  /** Observation time resolved to an epoch ms against `referenceMs` (day-of-
   *  month + HH:MM from the DDHHMMZ group has no year/month of its own) --
   *  null if the raw METAR carried no recognisable time group. Powers an
   *  "Xm ago" freshness readout next to the raw observation time. */
  obsMs:      number | null
}

/**
 * Resolves a METAR/TAF DDHHMMZ group (day-of-month + hour + minute, no
 * year/month of its own) against a reference timestamp, rolling into the
 * previous month if the day would otherwise land more than a few days in
 * the future -- mirrors parseTaf.ts's own resolveDayHour, duplicated here
 * (not imported) since parseTaf already depends on this file and importing
 * back would create a cycle for a ~10-line date calc.
 */
function resolveObsDayHourMin(day: number, hour: number, minute: number, referenceMs: number): number {
  const ref = new Date(referenceMs)
  let year = ref.getUTCFullYear()
  let month = ref.getUTCMonth()
  const candidate = Date.UTC(year, month, day, hour, minute)
  const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000
  if (candidate > referenceMs + THREE_DAYS_MS) {
    // e.g. observation day "28" evaluated on the 2nd of the next month.
    month -= 1
    if (month < 0) { month = 11; year -= 1 }
    return Date.UTC(year, month, day, hour, minute)
  }
  return candidate
}

/** A report older than this is not "current" (a METAR is issued every 30-60 min): not used for runway, crosswind or QNH. */
export const METAR_WIND_MAX_AGE_MS = 2 * 60 * 60 * 1000

export function decodeMetar(raw: string, referenceMs = Date.now()): MetarDecoded {
  const tokens = raw.split(/\s+/)

  const timeTok = tokens.find((t) => /^\d{6}Z$/.test(t))
  const time = timeTok ? timeTok.slice(2, 6).replace(/(\d{2})(\d{2})/, '$1:$2') + 'Z' : null
  const obsMs = timeTok
    ? resolveObsDayHourMin(parseInt(timeTok.slice(0, 2), 10), parseInt(timeTok.slice(2, 4), 10), parseInt(timeTok.slice(4, 6), 10), referenceMs)
    : null

  const windTok = tokens.find((t) => /^(\d{3}|VRB)\d{2}(G\d{2})?(KT|MPS)$/i.test(t))
  let wind: string | null = null
  if (windTok) {
    wind = /^000(00|KT|MPS)/i.test(windTok) ? 'CALM' : windTok.toUpperCase()
  }

  // Visibility: metres ("4000", "9999NDV"), or statute miles ("10SM", "1/2SM", "M1/4SM", "1 1/2SM" as two tokens).
  const visIdx = tokens.findIndex((t) => /^\d{4}(NDV)?$/.test(t) || /^M?(\d+|\d+\/\d+)SM$/.test(t))
  const visTok = visIdx >= 0 ? tokens[visIdx]! : null
  const wholeMiles = visTok && /^\d+\/\d+SM$/.test(visTok) && visIdx > 0 && /^\d$/.test(tokens[visIdx - 1]!) ? parseInt(tokens[visIdx - 1]!, 10) : 0
  const vis = visTok ? (wholeMiles ? `${wholeMiles} ${visTok}` : visTok) : null

  const cavok = tokens.includes('CAVOK')
  const cloudGroups = tokens.filter((t) => /^(FEW|SCT|BKN|OVC)\d{3}(CB|TCU)?$/i.test(t))
  const clouds = cavok ? 'CAVOK' : cloudGroups.length > 0 ? cloudGroups.join(' ') : null

  const tempTok = tokens.find((t) => /^M?\d{2}\/M?\d{2}$/.test(t))
  const temp = tempTok ?? null

  const qnhTok = tokens.find((t) => /^[QA]\d{4}$/.test(t))
  const qnh = qnhTok ?? null

  const wxCodes = tokens.filter((t) =>
    /^[-+]?(DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PO|SQ|FC|SS|DS|TS|SH|FZ|MI|BC|DR|BL)(DZ|RA|SN|SG|PL|GR|GS|UP|BR|FG)?$/.test(t),
  )
  const wx = wxCodes.length > 0 ? wxCodes.join(' ') : null

  let flightRule: MetarDecoded['flightRule'] = null
  const ceilingGroup  = cloudGroups.find((g) => /^(BKN|OVC)/.test(g))
  // Vertical visibility (fog, sky obscured) is a ceiling: "VV002" = 200 ft, "VV///" = not measurable (taken as 0).
  const vvTok         = tokens.find((t) => /^VV(\d{3}|\/\/\/)$/.test(t))
  const vvFt          = vvTok ? (/\d{3}/.test(vvTok) ? parseInt(vvTok.slice(2), 10) * 100 : 0) : null
  const cloudCeiling  = ceilingGroup ? parseInt(ceilingGroup.slice(3, 6), 10) * 100 : null
  const ceilingFt     = vvFt != null && (cloudCeiling == null || vvFt < cloudCeiling) ? vvFt : cloudCeiling
  const visM          = cavok ? 9999 : visTok ? visToMetres(visTok, wholeMiles) : null
  if (cavok) {
    flightRule = 'VFR'
  } else if (visM == null) {
    // No readable visibility: never "unlimited" by default. A ceiling below 3000 ft still bounds the category
    // (it can only be that bad or worse), so a low ceiling is never lost; otherwise no category.
    flightRule = ceilingFt != null && ceilingFt < 3000 ? flightRuleFromCeilingVis(ceilingFt, null) : null
  } else {
    flightRule = flightRuleFromCeilingVis(ceilingFt, visM)
  }

  return { time, wind, vis, clouds, temp, qnh, wx, flightRule, visM, ceilingFt, obsMs }
}

// ── Chart-oriented structured parses of the same raw METAR groups ──────────
// decodeMetar() above deliberately keeps .wind/.clouds as raw METAR token
// strings (e.g. "27015G25KT", "BKN025 SCT100 OVC250") because that raw form
// is also displayed as plain text elsewhere (e.g. WeatherAlongRouteSheet).
// VerticalProfile/VirtualRadar's wind-arrow and cloud-layer rendering needs a
// structured shape instead — shared here (not duplicated per-platform) since
// it's pure parsing with zero UI/RN/DOM dependency, same as decodeMetar itself.

export interface ParsedWind {
  /** True heading the wind is blowing FROM, degrees. Null for VRB/CALM. */
  dirDeg: number | null
  speedKt: number
  gustKt: number | null
  variable: boolean
  calm: boolean
}

export function parseMetarWind(raw: string | null): ParsedWind | null {
  if (!raw) return null
  if (raw === 'CALM') return { dirDeg: null, speedKt: 0, gustKt: null, variable: false, calm: true }
  const m = /^(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?(KT|MPS)$/i.exec(raw)
  if (!m) return null
  const [, dirTok, spdTok, gustTok, unit] = m as unknown as [string, string, string, string | undefined, string]
  const toKt = (v: number) => unit.toUpperCase() === 'MPS' ? Math.round(v * 1.94384) : v
  return {
    dirDeg:   dirTok === 'VRB' ? null : parseInt(dirTok, 10),
    speedKt:  toKt(parseInt(spdTok, 10)),
    gustKt:   gustTok ? toKt(parseInt(gustTok, 10)) : null,
    variable: dirTok === 'VRB',
    calm:     false,
  }
}

export interface ParsedCloudLayer {
  cover: 'FEW' | 'SCT' | 'BKN' | 'OVC'
  baseFt: number
  /** Convective cloud reported in this group (e.g. `BKN030CB`). Absent for
   *  ordinary layers, so existing equality checks on plain layers hold. */
  type?: 'CB' | 'TCU'
}

/** Lowest BKN/OVC layer base, or null if there isn't one (FEW/SCT-only or
 *  clear skies don't constitute a "ceiling" by definition). Factored out so
 *  parseTaf's hourly timeline builder can derive a ceiling from its own
 *  per-segment ParsedCloudLayer[] the same way decodeMetar does inline. */
export function ceilingFromClouds(clouds: ParsedCloudLayer[]): number | null {
  const layer = clouds.find((l) => l.cover === 'BKN' || l.cover === 'OVC')
  return layer ? layer.baseFt : null
}

/** A METAR visibility token in metres: "4000", "9999NDV", "10SM", "1/2SM", "M1/4SM" (less than: the fraction itself), plus whole miles before a fraction. */
export function visToMetres(tok: string, wholeMiles = 0): number | null {
  if (/^\d{4}(NDV)?$/.test(tok)) return parseInt(tok, 10)
  const m = /^M?(?:(\d+)|(\d+)\/(\d+))SM$/.exec(tok)
  if (!m) return null
  const miles = m[1] != null ? parseInt(m[1], 10) : wholeMiles + parseInt(m[2]!, 10) / parseInt(m[3]!, 10)
  return Math.round(miles * 1609)
}

/** VFR/MVFR/IFR/LIFR from ceiling and visibility, used by decodeMetar and by
 *  parseTaf's hourly timeline (each hour slice needs its own bucket). A null
 *  value does not limit: callers decide what an unreadable value means
 *  (decodeMetar gives no category without visibility unless the ceiling is low). */
export function flightRuleFromCeilingVis(
  ceilingFt: number | null,
  visM: number | null,
): 'VFR' | 'MVFR' | 'IFR' | 'LIFR' {
  const ceilingHft = ceilingFt ?? 99999
  const visMForRule = visM ?? 99999
  if (ceilingHft < 500 || visMForRule < 1600) return 'LIFR'
  if (ceilingHft < 1000 || visMForRule < 4800) return 'IFR'
  if (ceilingHft < 3000 || visMForRule < 8000) return 'MVFR'
  return 'VFR'
}

/** Returns [] for CAVOK/clear (correctly means "draw no layers"), not null,
 *  so call sites can .map() without an extra null-check. */
export function parseMetarClouds(raw: string | null): ParsedCloudLayer[] {
  if (!raw || raw === 'CAVOK') return []
  const groups = raw.split(/\s+/)
  const layers: ParsedCloudLayer[] = []
  for (const g of groups) {
    const m = /^(FEW|SCT|BKN|OVC)(\d{3})(CB|TCU)?$/i.exec(g)
    if (!m) continue
    const layer: ParsedCloudLayer = { cover: m[1]!.toUpperCase() as ParsedCloudLayer['cover'], baseFt: parseInt(m[2]!, 10) * 100 }
    if (m[3]) layer.type = m[3].toUpperCase() as 'CB' | 'TCU'
    layers.push(layer)
  }
  return layers
}
