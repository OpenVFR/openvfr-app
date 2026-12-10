/**
 * The air traffic service units of the airspace an aerodrome lies in, for the
 * aerodrome card: the approach, control or information unit a pilot calls
 * before reaching the aerodrome (the TMA's approach unit over an uncontrolled
 * field, the information unit of a TIZ or RMZ). The AIP lists these with the
 * airspace, not with the aerodrome, so they are kept apart from the
 * aerodrome's own frequencies and labelled with the airspace they belong to.
 *
 * Input: the airspaces containing the aerodrome (airspaceQuery's
 * queryAirspaceAtPoint). Only areas whose floor is low enough to matter for
 * a flight to or from the aerodrome are used, lowest first; a frequency the
 * aerodrome already lists is not repeated. The rows are in reading order (tower, approach, radar, area control ...).
 */

import type { AirspaceQueryFeature } from './airspaceQuery'
import { sortFrequencies } from './radioFrequencies'

export interface AirspaceUnitFrequency {
  service: string
  freq_mhz: number
  callsign: string
  /** A condition from the AIP ("When Såtenäs APP open"); absent when the channel always applies. */
  note?: string
  /** The airspace the unit serves, e.g. "GÖTEBORG TMA" (class "C"). */
  airspace: string
  airspaceClass: string
  lower: string
}

/** Areas with a floor up to this far above the aerodrome count (a TMA starting at 1500-4500 ft over a field is flown into on departure). */
export const UNIT_FLOOR_MARGIN_FT = 5000
/** At most this many rows: the units of the lowest areas. */
export const MAX_UNIT_ROWS = 6

export function airspaceUnitFrequencies(
  airspaces: AirspaceQueryFeature[],
  elevationFt: number | null | undefined,
  ownFrequencies: { freq_mhz: number }[] = [],
): AirspaceUnitFrequency[] {
  const own = new Set(ownFrequencies.map((f) => Math.round(f.freq_mhz * 1000)))
  const seen = new Set<number>()
  const ceiling = (elevationFt ?? 0) + UNIT_FLOOR_MARGIN_FT
  const out: AirspaceUnitFrequency[] = []
  for (const a of [...airspaces].sort((x, y) => x.lower_ft - y.lower_ft)) {
    if (a.lower_ft > ceiling) continue
    for (const f of sortFrequencies(a.frequencies ?? [])) {
      if (f.freq_mhz == null) continue
      const k = Math.round(f.freq_mhz * 1000)
      if (own.has(k) || seen.has(k)) continue
      seen.add(k)
      out.push({ service: f.service, freq_mhz: f.freq_mhz, callsign: f.callsign, ...(f.note ? { note: f.note } : {}), airspace: a.name, airspaceClass: a.class, lower: a.lower })
      if (out.length >= MAX_UNIT_ROWS) break
    }
    if (out.length >= MAX_UNIT_ROWS) break
  }
  return sortFrequencies(out)
}
