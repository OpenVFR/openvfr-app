/**
 * Crosswind at the aerodromes where the route takes off or lands (departure,
 * destination, fuel stops) against the aircraft's maximum demonstrated
 * crosswind.
 *
 * Per aerodrome the best runway end is the one with the smallest crosswind
 * among ends without a tailwind (or the smallest crosswind of all when every
 * end has a tailwind). Gusts count: the check uses the gust speed when the
 * report has one. Variable or calm wind is not checked.
 *
 * The wind is the current METAR for a use within the next hour (or without a
 * planned time), else the TAF for the time the aircraft is there: the worst
 * wind it gives from an hour before to an hour after, TEMPO and PROB included.
 */
import { computeRunwayWind, type RunwayThresholdInput } from './runwayWind'
import { decodeMetar, METAR_WIND_MAX_AGE_MS, parseMetarWind, type ParsedWind } from './fetchWx'
import { parseTaf, tafWindsDuring, type TafPeriodKind } from './parseTaf'
import { parseMetarTempC } from './runwayPerformance'

/** Surface wind from a whole METAR (its wind group, e.g. 24012G22KT), or null. */
export function metarSurfaceWind(raw: string | null | undefined): ParsedWind | null {
  if (!raw) return null
  const tok = raw.split(/\s+/).find(t => /^(\d{3}|VRB)\d{2,3}(G\d{2,3})?(KT|MPS)$/i.test(t))
  return tok ? parseMetarWind(tok) : null
}

/**
 * What the pre-flight checks take from the aerodromes' own reports, keyed by upper-case ICAO: the surface wind
 * and temperature of the METAR, and the TAF. A station whose METAR comes from a neighbour (`sourceIcao` differs) is left out: its
 * wind is not that aerodrome's, and a crosswind or density altitude check on it would be wrong.
 */
export function ownSurfaceConditions(
  stations: Iterable<{ icao: string; metar?: string | null; taf?: string | null; sourceIcao?: string | null }>,
  nowMs: number = Date.now(),
): { surfaceWinds: Map<string, ParsedWind>; surfaceTempsC: Map<string, number>; surfaceTafs: Map<string, string> | undefined } {
  const surfaceWinds = new Map<string, ParsedWind>()
  const surfaceTempsC = new Map<string, number>()
  const surfaceTafs = new Map<string, string>()
  let any = false
  for (const st of stations) {
    any = true
    if (st.sourceIcao && st.sourceIcao !== st.icao) continue
    if (st.taf) surfaceTafs.set(st.icao.toUpperCase(), st.taf)
    if (!st.metar) continue
    // Last night's report is no "current wind" (a report without a readable time is kept: it was just fetched).
    const { obsMs } = decodeMetar(st.metar, nowMs)
    if (obsMs != null && nowMs - obsMs > METAR_WIND_MAX_AGE_MS) continue
    const w = metarSurfaceWind(st.metar)
    if (w) surfaceWinds.set(st.icao.toUpperCase(), w)
    const t = parseMetarTempC(st.metar)
    if (t != null) surfaceTempsC.set(st.icao.toUpperCase(), t)
  }
  // No stations at all: the weather is not loaded yet, which is not "no forecast".
  return { surfaceWinds, surfaceTempsC, surfaceTafs: any ? surfaceTafs : undefined }
}

/** A wind to check, and where it comes from. */
export interface SurfaceWind { wind: ParsedWind; source: 'metar' | 'taf'; kind?: TafPeriodKind }

export interface CrosswindUse {
  icao: string
  /** 'departure' | 'destination' | 'fuel stop' — for the message. */
  role: string
  /** When the aircraft is there; null without a planned time. */
  atMs: number | null
  winds: readonly SurfaceWind[]
  /** Runway directions closed by NOTAM: not a runway to land on or take off from. */
  endClosed?: (end: string) => boolean
}

const HOUR_MS = 3_600_000
/** A METAR stands for this long; later uses need the forecast. */
export const METAR_HORIZON_MS = HOUR_MS

/** The winds to check for one use of an aerodrome; null when neither a report nor a forecast covers it. */
export function windsForUse(i: { metar?: ParsedWind; taf?: string; atMs: number | null; nowMs: number }): SurfaceWind[] | null {
  const metar: SurfaceWind[] | null = i.metar ? [{ wind: i.metar, source: 'metar' }] : null
  if (i.atMs === null) return metar
  if (metar && i.atMs - i.nowMs <= METAR_HORIZON_MS) return metar
  // The TAF's day and hour fields are read from now, when it was fetched.
  const periods = i.taf ? parseTaf(i.taf, i.nowMs) : null
  const winds = periods && tafWindsDuring(periods, i.atMs, i.atMs - HOUR_MS, i.atMs + HOUR_MS)
  // A forecast without a readable wind is no answer.
  return winds && winds.length > 0 ? winds.map(w => ({ ...w, source: 'taf' as const })) : null
}

export interface CrosswindExceedance {
  icao:        string
  role:        string
  runway:      string
  crosswindKt: number
  limitKt:     number
  /** Wind as reported, e.g. "240/18G28". */
  windText:    string
  source:      'metar' | 'taf'
  /** TAF group the wind is from. */
  kind:        TafPeriodKind | null
  atMs:        number | null
}

/** Runway thresholds per ICAO from the aerodromes GeoJSON (`runways[].thresholds`). */
export function thresholdsByIcao(fc: { features: { properties: Record<string, unknown> | null }[] }): Map<string, RunwayThresholdInput[]> {
  const out = new Map<string, RunwayThresholdInput[]>()
  for (const f of fc.features) {
    const p = f.properties ?? {}
    const icao = String(p['icao'] ?? '').toUpperCase()
    if (!icao) continue
    let rwys = p['runways']
    if (typeof rwys === 'string') { try { rwys = JSON.parse(rwys) } catch { rwys = [] } }
    if (!Array.isArray(rwys)) continue
    const ths: RunwayThresholdInput[] = []
    for (const r of rwys as { thresholds?: unknown }[]) {
      if (!Array.isArray(r?.thresholds)) continue
      for (const t of r.thresholds as Record<string, unknown>[]) {
        ths.push({
          designator: String(t['designator'] ?? ''),
          mag_brg:    typeof t['mag_brg'] === 'number' ? t['mag_brg'] as number : null,
          true_brg:   typeof t['true_brg'] === 'number' ? t['true_brg'] as number : null,
          lat:        typeof t['lat'] === 'number' ? t['lat'] as number : null,
          lon:        typeof t['lon'] === 'number' ? t['lon'] as number : null,
        })
      }
    }
    if (ths.length > 0) out.set(icao, ths)
  }
  return out
}

function windText(w: ParsedWind): string {
  const dir = w.dirDeg == null ? 'VRB' : String(Math.round(w.dirDeg)).padStart(3, '0')
  return `${dir}/${Math.round(w.speedKt)}${w.gustKt ? `G${Math.round(w.gustKt)}` : ''} kt`
}

/** The end with the least crosswind among those without a tailwind (or of all, when every end has one). */
function bestEnd(ends: readonly RunwayThresholdInput[], wind: ParsedWind): { designator: string; crosswindKt: number } | null {
  if (wind.calm || wind.variable || wind.dirDeg == null) return null
  const speed = Math.max(wind.speedKt, wind.gustKt ?? 0)
  const known = computeRunwayWind([...ends], { ...wind, speedKt: speed }).filter(e => e.crosswindKt != null && e.headwindKt != null)
  if (known.length === 0) return null
  const noTail = known.filter(e => e.headwindKt! >= 0)
  const best = (noTail.length > 0 ? noTail : known).reduce((a, b) => (b.crosswindKt! < a.crosswindKt! ? b : a))
  return { designator: best.designator, crosswindKt: best.crosswindKt! }
}

/** Uses whose worst wind is at or above the limit on the best open runway. */
export function crosswindExceedances(
  uses:        readonly CrosswindUse[],
  thresholds:  ReadonlyMap<string, RunwayThresholdInput[]>,
  limitKt:     number,
): CrosswindExceedance[] {
  if (!(limitKt > 0)) return []
  const out: CrosswindExceedance[] = []
  for (const u of uses) {
    const icao = u.icao.toUpperCase()
    const ends = (thresholds.get(icao) ?? []).filter(t => !u.endClosed?.(t.designator))
    let worst: CrosswindExceedance | null = null
    for (const { wind, source, kind } of u.winds) {
      const best = bestEnd(ends, wind)
      if (best && (!worst || best.crosswindKt > worst.crosswindKt)) {
        worst = { icao, role: u.role, runway: best.designator, crosswindKt: best.crosswindKt, limitKt, windText: windText(wind), source, kind: kind ?? null, atMs: u.atMs }
      }
    }
    // At the limit counts, as crosswindLimitStatus does ('over' from limit up): the map and the popup said "over"
    // while this gave no pre-flight warning for a crosswind exactly at the limit.
    if (!worst || worst.crosswindKt < limitKt) continue
    // A round trip on the same report: once.
    if (worst.source === 'metar' && out.some(o => o.icao === icao && o.source === 'metar' && o.runway === worst!.runway)) continue
    out.push(worst)
  }
  return out
}
