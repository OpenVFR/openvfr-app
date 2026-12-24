/**
 * Crosswind at the aerodromes where the route takes off or lands (departure,
 * destination, fuel stops) against the aircraft's maximum demonstrated
 * crosswind.
 *
 * Per aerodrome the best runway end is the one with the smallest crosswind
 * among ends without a tailwind (or the smallest crosswind of all when every
 * end has a tailwind). Gusts count: the check uses the gust speed when the
 * report has one. Variable or calm wind is not checked.
 */
import { computeRunwayWind, type RunwayThresholdInput } from './runwayWind'
import { decodeMetar, METAR_WIND_MAX_AGE_MS, parseMetarWind, type ParsedWind } from './fetchWx'
import { parseMetarTempC } from './runwayPerformance'

/** Surface wind from a whole METAR (its wind group, e.g. 24012G22KT), or null. */
export function metarSurfaceWind(raw: string | null | undefined): ParsedWind | null {
  if (!raw) return null
  const tok = raw.split(/\s+/).find(t => /^(\d{3}|VRB)\d{2,3}(G\d{2,3})?(KT|MPS)$/i.test(t))
  return tok ? parseMetarWind(tok) : null
}

/**
 * What the pre-flight checks take from the aerodromes' own METARs, keyed by upper-case ICAO: the surface wind
 * and the temperature. A station whose METAR comes from a neighbour (`sourceIcao` differs) is left out: its
 * wind is not that aerodrome's, and a crosswind or density altitude check on it would be wrong.
 */
export function ownSurfaceConditions(
  stations: Iterable<{ icao: string; metar?: string | null; sourceIcao?: string | null }>,
  nowMs: number = Date.now(),
): { surfaceWinds: Map<string, ParsedWind>; surfaceTempsC: Map<string, number> } {
  const surfaceWinds = new Map<string, ParsedWind>()
  const surfaceTempsC = new Map<string, number>()
  for (const st of stations) {
    if (!st.metar || (st.sourceIcao && st.sourceIcao !== st.icao)) continue
    // Last night's report is no "current wind" (a report without a readable time is kept: it was just fetched).
    const { obsMs } = decodeMetar(st.metar, nowMs)
    if (obsMs != null && nowMs - obsMs > METAR_WIND_MAX_AGE_MS) continue
    const w = metarSurfaceWind(st.metar)
    if (w) surfaceWinds.set(st.icao.toUpperCase(), w)
    const t = parseMetarTempC(st.metar)
    if (t != null) surfaceTempsC.set(st.icao.toUpperCase(), t)
  }
  return { surfaceWinds, surfaceTempsC }
}

export interface LandingPoint {
  icao: string
  /** 'departure' | 'destination' | 'fuel stop' — for the message. */
  role: string
}

export interface CrosswindExceedance {
  icao:        string
  role:        string
  runway:      string
  crosswindKt: number
  limitKt:     number
  /** Wind as reported, e.g. "240/18G28". */
  windText:    string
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

export function crosswindExceedances(
  points:      readonly LandingPoint[],
  winds:       ReadonlyMap<string, ParsedWind>,
  thresholds:  ReadonlyMap<string, RunwayThresholdInput[]>,
  limitKt:     number,
): CrosswindExceedance[] {
  if (!(limitKt > 0)) return []
  const out: CrosswindExceedance[] = []
  const seen = new Set<string>()
  for (const pt of points) {
    const icao = pt.icao.toUpperCase()
    if (seen.has(icao)) continue
    seen.add(icao)
    const wind = winds.get(icao)
    const ths = thresholds.get(icao)
    if (!wind || wind.calm || wind.variable || wind.dirDeg == null || !ths) continue
    const speed = Math.max(wind.speedKt, wind.gustKt ?? 0)
    const ends = computeRunwayWind(ths, { ...wind, speedKt: speed })
      .filter(e => e.crosswindKt != null && e.headwindKt != null)
    if (ends.length === 0) continue
    const noTail = ends.filter(e => e.headwindKt! >= 0)
    const pool = noTail.length > 0 ? noTail : ends
    const best = pool.reduce((a, b) => (b.crosswindKt! < a.crosswindKt! ? b : a))
    // At the limit counts, as crosswindLimitStatus does ('over' from limit up): the map and the popup said "over"
    // while this gave no pre-flight warning for a crosswind exactly at the limit.
    if (best.crosswindKt! >= limitKt) {
      out.push({ icao, role: pt.role, runway: best.designator, crosswindKt: best.crosswindKt!, limitKt, windText: windText(wind) })
    }
  }
  return out
}
