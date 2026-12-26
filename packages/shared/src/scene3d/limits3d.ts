/**
 * limits3d — where an airspace limit sits in 3D space, in metres above mean
 * sea level, for drawing airspace as volumes over a terrain model.
 *
 * The published limit keeps its own reference (see airspaceAltitude):
 *   "GND" / "SFC"     → the ground (the volume reaches into the terrain)
 *   "1500ft AGL"      → that height above the ground under each point
 *   "4500ft MSL"      → as published
 *   "FL095"           → the 1013.25 hPa pressure surface, placed with a QNH
 *   "UNL"             → a fixed top (UNLIMITED_M)
 *
 * A flight level drawn without a QNH is drawn as if QNH were 1013.25 hPa and
 * marked `approx`; so is every level when temperature is ignored, which is
 * the case here (ISA). The picture is for orientation, not for clearance.
 */
import { limitIsAgl, limitIsFlightLevel } from '../airspaceAltitude'

export const FT_TO_M = 0.3048
/** Top used for UNL / unlimited ceilings (FL660). */
export const UNLIMITED_M = 66000 * FT_TO_M
/** Where a GND / SFC floor is drawn: below sea level, so the wall meets the terrain everywhere (the terrain hides the rest). */
export const GROUND_FLOOR_M = -300

export type Limit3dKind = 'ground' | 'agl' | 'amsl'

export interface Limit3d {
  kind: Limit3dKind
  /** amsl: metres AMSL; agl: metres above the ground; ground: 0. */
  m: number
  /** A flight level placed on standard pressure because no QNH was known. */
  approx: boolean
  /** A UNL / unlimited ceiling. */
  unlimited?: true
  /** No height is published that can be read. `kind` is 'ground' then, which only holds for a floor. */
  unknown?: true
}

const ISA_SL_HPA = 1013.25
const BARO_K = 0.190284
const BARO_FT = 145366.45

/** Pressure (hPa) of a pressure altitude (ft) in the ISA. */
export function pressureAtPressureAltitudeHpa(pressureAltFt: number): number {
  return ISA_SL_HPA * Math.pow(1 - pressureAltFt / BARO_FT, 1 / BARO_K)
}

/**
 * Altitude AMSL (ft) of the surface where the pressure altitude is
 * `pressureAltFt`, given the QNH (ISA temperature). Roughly FL×100 + 27–30 ft
 * per hPa the QNH is above 1013.25.
 */
export function flightLevelToAltitudeFt(pressureAltFt: number, qnhHpa: number): number {
  const p = pressureAtPressureAltitudeHpa(pressureAltFt)
  return BARO_FT * (1 - Math.pow(p / qnhHpa, BARO_K))
}

/** Plausible QNH, else null (a bad value must not move the picture by hundreds of feet). */
function usableQnh(qnhHpa: number | null | undefined): number | null {
  return qnhHpa != null && Number.isFinite(qnhHpa) && qnhHpa >= 940 && qnhHpa <= 1080 ? qnhHpa : null
}

/**
 * Where one published limit sits. `limitFt` is the numeric value stored with
 * the feature (`lower_ft` / `upper_ft`); `text` the published string
 * (`lower` / `upper`).
 */
export function limit3d(
  text: string | null | undefined,
  limitFt: number | null | undefined,
  qnhHpa: number | null | undefined,
): Limit3d {
  const s = String(text ?? '').trim()
  const ft = typeof limitFt === 'number' && Number.isFinite(limitFt) ? limitFt : null
  if (/\b(UNL|UNLTD|UNLIMITED)\b/i.test(s)) return { kind: 'amsl', m: UNLIMITED_M, approx: false, unlimited: true }
  if (limitIsAgl(s)) {
    // "GND" / "SFC" (or "0ft AGL") is the ground itself.
    if (ft == null || ft <= 0) return { kind: 'ground', m: 0, approx: false }
    return { kind: 'agl', m: ft * FT_TO_M, approx: false }
  }
  if (ft == null) return { kind: 'ground', m: 0, approx: true, unknown: true }
  if (limitIsFlightLevel(s)) {
    const qnh = usableQnh(qnhHpa)
    const altFt = qnh == null ? ft : flightLevelToAltitudeFt(ft, qnh)
    return { kind: 'amsl', m: altFt * FT_TO_M, approx: qnh == null }
  }
  return { kind: 'amsl', m: ft * FT_TO_M, approx: false }
}

/**
 * Height (m AMSL) of a limit over ground at `groundM` (m AMSL). GND / SFC
 * floors go below sea level (the terrain hides the part under it). An AGL
 * limit with unknown ground is drawn over sea level (too low over land: the
 * caller marks it approximate).
 */
export function limitHeightM(l: Limit3d, groundM: number | null): number {
  switch (l.kind) {
    case 'ground': return GROUND_FLOOR_M
    case 'agl': return (groundM ?? 0) + l.m
    default: return l.m
  }
}

/** True when the limit needs the terrain height under each point (AGL limits). */
export function limitNeedsGround(l: Limit3d): boolean {
  return l.kind === 'agl'
}
