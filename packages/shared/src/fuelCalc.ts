/**
 * Fuel plan calculator.
 *
 * All internal quantities use standard aviation units:
 *   distances  — nautical miles (NM)
 *   altitudes  — feet (ft AMSL)
 *   rates      — fpm (climb/descent) or kts (speed)
 *   fuel       — litres (L)   internal storage matches AircraftProfileDocType
 *   time       — minutes
 *
 * The aircraft profile stores all fuel quantities in litres; callers convert
 * for display as needed.
 */

import { distanceNm, bearingDeg, groundSpeedKts } from './routeCalc'
import type { RouteWaypoint } from './routeCalc'
import type { LegOverride, AircraftProfileDocType } from './types'
import { iasToTas } from './airspeed'

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export type FuelPlan = {
  /** Fixed taxi/start fuel from aircraft profile. */
  taxiFuelL: number
  /** Fuel burned during all climb phases (aggregate). */
  climbFuelL: number
  /** Fuel burned at cruise power. */
  cruiseFuelL: number
  /** Fuel burned during all descent phases (aggregate). */
  descentFuelL: number
  /** Total enroute fuel = climb + cruise + descent. */
  enrouteFuelL: number
  /** Contingency reserve (% of enroute, from aircraft profile). */
  contingencyFuelL: number
  contingencyPct: number
  /** Holding reserve. */
  holdingFuelL: number
  holdingMin: number
  /** Diversion reserve at cruise burn (profile `diversionMin`, default 30 min). */
  diversionFuelL: number
  /** Minutes the diversion reserve covers. */
  diversionMin: number
  /** Fixed landing/alternate reserve from aircraft profile. */
  landingFuelL: number
  /** Final reserve at cruise burn (profile `finalReserveMin`, 0 = none). */
  finalReserveFuelL: number
  finalReserveMin: number
  /** Unusable fuel from the profile: information only, not in the available fuel. */
  unusableFuelL: number
  /** Grand total minimum required fuel (all items summed). */
  totalMinFuelL: number
  /** Maximum tank capacity from aircraft profile (0 = not set). */
  availableFuelL: number
  /** Total enroute time in minutes (sum of leg times at GS). */
  enrouteMins: number
  /** Total time in climb phases (minutes). */
  climbMins: number
  /** Total time in descent phases (minutes). */
  descentMins: number
  /** Time at cruise power (minutes) = enroute − climb − descent. */
  cruiseMins: number
  /** Legs with no speed (no profile cruise speed, no leg override) while other legs have one: flown at the
   *  average ground speed of the others, so the plan is an estimate. Absent / 0 = every leg had a speed. */
  legsWithoutSpeed?: number
}

/** One flight between take-off and the next landing to refuel. Indices are route waypoint indices. */
export type FuelHop = {
  fromIdx: number
  toIdx:   number
  plan:    FuelPlan
}

/** Waypoint index ranges split at intermediate fuel stops: [[0, s1], [s1, s2], ..., [sN, last]]. */
export function fuelHopRanges(waypoints: readonly { fuelStop?: boolean }[]): [number, number][] {
  const out: [number, number][] = []
  let start = 0
  for (let i = 1; i < waypoints.length - 1; i++) {
    if (waypoints[i]!.fuelStop) { out.push([start, i]); start = i }
  }
  if (waypoints.length >= 2) out.push([start, waypoints.length - 1])
  return out
}

/**
 * Fuel plan per hop: the route split at waypoints marked `fuelStop`, each hop
 * planned on its own (taxi, climb from the ground, descent to land, reserves)
 * with full tanks at its start. A route without fuel stops is one hop.
 */
export function computeTripFuelPlans(
  waypoints:    RouteWaypoint[],
  legOverrides: LegOverride[],
  profile:      AircraftProfileDocType,
  legWinds?:    ({ dirDeg: number; speedKts: number } | null | undefined)[],
): FuelHop[] {
  return fuelHopRanges(waypoints).map(([a, b]) => ({
    fromIdx: a,
    toIdx:   b,
    plan: computeFuelPlan(waypoints.slice(a, b + 1), legOverrides.slice(a, b), profile, legWinds?.slice(a, b)),
  }))
}

// ---------------------------------------------------------------------------
// Internal performance model
// (mirrors the linear ICAO model used in virtualRadarCalc.ts)
// ---------------------------------------------------------------------------

const DEFAULT_ALT_FT = 3500
/** Diversion reserve (min at cruise burn) when the profile has none. */
export const DEFAULT_DIVERSION_MIN = 30

/** Rate of climb (fpm) at a given altitude. Returns 0 when perf data absent. */
function rocAtAlt(alt: number, profile: AircraftProfileDocType): number {
  if (profile.rocSlFpm <= 0 || profile.serviceCeilingFt <= 0) return 0
  const frac   = Math.min(1, Math.max(0, alt / profile.serviceCeilingFt))
  const minRoc = profile.rocCeilingFpm > 0 ? profile.rocCeilingFpm : 50
  return Math.max(minRoc, profile.rocSlFpm * (1 - frac))
}

/** Average rate of climb between two altitudes. */
function avgRocBetween(fromFt: number, toFt: number, profile: AircraftProfileDocType): number {
  return (rocAtAlt(fromFt, profile) + rocAtAlt(toFt, profile)) / 2
}

/** Climb fuel burn (L/h) at an altitude: sea-level climb burn (or cruise burn), scaled towards the ceiling burn when set. */
function climbBurnAt(alt: number, profile: AircraftProfileDocType): number {
  const sl = profile.climbFuelLhr > 0 ? profile.climbFuelLhr : profile.fuelBurnLhr
  const ceil = profile.climbFuelCeilingLhr ?? 0
  if (ceil <= 0 || profile.serviceCeilingFt <= 0) return sl
  const frac = Math.min(1, Math.max(0, alt / profile.serviceCeilingFt))
  return sl + (ceil - sl) * frac
}

/** Average climb fuel burn between two altitudes (linear model, so the mean of the ends). */
function avgClimbBurnBetween(fromFt: number, toFt: number, profile: AircraftProfileDocType): number {
  return (climbBurnAt(fromFt, profile) + climbBurnAt(toFt, profile)) / 2
}

/** True when the profile has the fields needed for climb time calculation. Climb fuel burn is optional (falls back to cruise burn). */
function hasClimbPerf(profile: AircraftProfileDocType): boolean {
  return profile.rocSlFpm > 0 && profile.climbIas > 0
}

/** True when the profile has the fields needed for descent time calculation. Descent fuel burn is optional (falls back to cruise burn). */
function hasDescentPerf(profile: AircraftProfileDocType): boolean {
  return profile.descentFpm > 0
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

const EMPTY_PLAN: FuelPlan = {
  taxiFuelL: 0, climbFuelL: 0, cruiseFuelL: 0, descentFuelL: 0,
  enrouteFuelL: 0, contingencyFuelL: 0, contingencyPct: 0,
  holdingFuelL: 0, holdingMin: 0, diversionFuelL: 0, diversionMin: DEFAULT_DIVERSION_MIN, landingFuelL: 0,
  finalReserveFuelL: 0, finalReserveMin: 0, unusableFuelL: 0,
  totalMinFuelL: 0, availableFuelL: 0,
  enrouteMins: 0, climbMins: 0, descentMins: 0, cruiseMins: 0,
}

/**
 * Compute the full fuel plan for a planned route given an aircraft profile.
 *
 * The altitude model is identical to the VirtualRadar step-function:
 *   Departure @ 0 ft → climb to leg-1 cruise level → … → descend to 0 ft.
 *
 * Climb and descent times are computed from the aircraft performance model
 * across the entire route (not per-leg), then subtracted from the total
 * enroute time to give cruise time.  This matches the projectFlightPath
 * approach and is appropriate for pre-flight fuel planning.
 *
 * If climb/descent perf data is absent (rocSlFpm = 0 etc.), all enroute
 * time is treated as cruise at `fuelBurnLhr` (simple burn-rate model). A
 * missing climb / descent fuel burn falls back to the cruise burn.
 *
 * Speeds in the profile and leg overrides are INDICATED; time and the wind
 * triangle use true airspeed (airspeed.ts) at the leg altitude. The distance
 * flown in climb and descent is taken off the cruise distance.
 *
 * Wind corrections use the bearing + wind-correction-angle method consistent
 * with the PLOG ETE calculation in RoutePlan.tsx.
 */
export function computeFuelPlan(
  waypoints:    RouteWaypoint[],
  legOverrides: LegOverride[],
  profile:      AircraftProfileDocType,
  /** Effective wind per leg (override > global > forecast). Used for legs whose override has no wind. */
  legWinds?:    ({ dirDeg: number; speedKts: number } | null | undefined)[],
): FuelPlan {
  if (waypoints.length < 2) {
    return {
      ...EMPTY_PLAN,
      contingencyPct: profile.contingencyPct,
      holdingMin:     profile.holdingMin,
      availableFuelL: profile.maxFuelL,
      unusableFuelL:  Math.max(0, profile.unusableFuelL ?? 0),
    }
  }

  const nLegs = waypoints.length - 1

  // ── 1. Per-leg planned cruise altitudes ────────────────────────────────────
  const legAlts: number[] = Array.from({ length: nLegs }, (_, i) =>
    legOverrides[i]?.altFt ?? (profile.cruiseAltFt || DEFAULT_ALT_FT)
  )

  // Altitude sequence: departure (0 ft) → per-leg cruise levels → arrival (0 ft)
  const altSeq = [0, ...legAlts, 0]

  // ── 2. Total climb / descent time across the full route ────────────────────
  let totalClimbMins   = 0
  let climbFuelSumL    = 0
  let totalDescentMins = 0
  let climbDistNm      = 0
  let descentDistNm    = 0

  for (let i = 0; i < altSeq.length - 1; i++) {
    const delta = altSeq[i + 1]! - altSeq[i]!
    if (delta > 0) {
      if (hasClimbPerf(profile)) {
        const avgRoc = avgRocBetween(altSeq[i]!, altSeq[i + 1]!, profile)
        if (avgRoc > 0) {
          const mins = delta / avgRoc
          totalClimbMins += mins
          climbFuelSumL  += (mins / 60) * avgClimbBurnBetween(altSeq[i]!, altSeq[i + 1]!, profile)
          climbDistNm    += (mins / 60) * iasToTas(profile.climbIas, (altSeq[i]! + altSeq[i + 1]!) / 2)
        }
      }
      // If no climb perf data: climb time = 0; treated as cruise burn (conservative)
    } else if (delta < 0) {
      if (hasDescentPerf(profile)) {
        const mins = Math.abs(delta) / profile.descentFpm
        totalDescentMins += mins
        const descIas = profile.descentIas > 0 ? profile.descentIas : profile.cruiseIas
        descentDistNm    += (mins / 60) * iasToTas(descIas, (altSeq[i]! + altSeq[i + 1]!) / 2)
      }
    }
  }

  // ── 3. Total enroute time at ground speed per leg ──────────────────────────
  let totalCruiseOnlyMins = 0   // whole route flown at cruise speed (before climb/descent distance is removed)
  let totalDistNm = 0
  let hasAnySpeed = false
  let noSpeedDistNm = 0
  let legsWithoutSpeed = 0
  let tasSum = 0          // true airspeeds of the legs with a speed (for legs without one when those cover no distance)

  for (let i = 0; i < nLegs; i++) {
    const from = waypoints[i]!
    const to   = waypoints[i + 1]!
    const dist = distanceNm(from, to)
    const ovr  = legOverrides[i] ?? {}
    const iasLeg = ovr.speedKts ?? profile.cruiseIas

    if (iasLeg <= 0) { noSpeedDistNm += dist; legsWithoutSpeed++; continue }  // no speed data: added below at the others' average
    hasAnySpeed = true
    const ias = iasToTas(iasLeg, legAlts[i]!)   // true airspeed at the leg altitude
    tasSum += ias

    // Ground speed with wind correction (identical to RoutePlan.tsx ETE logic).
    const wDirDeg = ovr.windDir ?? legWinds?.[i]?.dirDeg
    const wSpdKts = ovr.windSpd ?? legWinds?.[i]?.speedKts
    const gs = groundSpeedKts(ias, bearingDeg(from, to), wDirDeg != null && wSpdKts != null ? { dirDeg: wDirDeg, speedKts: wSpdKts } : null)

    totalCruiseOnlyMins += (dist / gs) * 60
    totalDistNm += dist
  }

  // If no leg has speed data, time-based items are zero but fixed items remain.
  if (!hasAnySpeed) {
    return {
      ...EMPTY_PLAN,
      taxiFuelL:      profile.taxiFuelL,
      landingFuelL:   profile.landingFuelL,
      totalMinFuelL:  profile.taxiFuelL + profile.landingFuelL,
      availableFuelL: profile.maxFuelL,
      contingencyPct: profile.contingencyPct,
      holdingMin:     profile.holdingMin,
      unusableFuelL:  Math.max(0, profile.unusableFuelL ?? 0),
    }
  }

  // Legs without a speed still have to be flown: at the average ground speed of the legs that have one (never
  // dropped, which under-reported the trip fuel with no notice). The plan says how many legs were estimated.
  // When the legs with a speed cover no distance (duplicate points), there is no ground speed to borrow: their
  // average true airspeed, without wind.
  if (noSpeedDistNm > 0) {
    if (totalDistNm > 0) {
      totalCruiseOnlyMins += totalCruiseOnlyMins * (noSpeedDistNm / totalDistNm)
    } else {
      const tas = tasSum / (nLegs - legsWithoutSpeed)                   // hasAnySpeed: at least one leg has one
      totalCruiseOnlyMins += (noSpeedDistNm / tas) * 60
    }
    totalDistNm += noSpeedDistNm
  }

  // ── 4. Partition enroute time and compute fuel ────────────────────────────
  // Cruise covers the distance left after climb and descent (clamped: a route
  // too short for the climb/descent has no cruise), at the route's average cruise GS.
  const avgCruiseGs = totalDistNm / (totalCruiseOnlyMins / 60)
  const cruiseDistNm = Math.max(0, totalDistNm - climbDistNm - descentDistNm)
  const cruiseMins = avgCruiseGs > 0 ? (cruiseDistNm / avgCruiseGs) * 60 : 0
  const totalEnrouteMins = totalClimbMins + totalDescentMins + cruiseMins

  // Fuel per phase — fall back to cruise burn if phase-specific burn is not set.
  const climbFuelL = climbFuelSumL
  const descentFuelL = (totalDescentMins / 60) * (
    profile.descentFuelLhr > 0 ? profile.descentFuelLhr : profile.fuelBurnLhr
  )
  const cruiseFuelL  = (cruiseMins / 60) * profile.fuelBurnLhr

  const enrouteFuelL     = climbFuelL + cruiseFuelL + descentFuelL
  const contingencyFuelL = enrouteFuelL * (profile.contingencyPct / 100)
  const holdingFuelL     = (profile.holdingMin / 60) * profile.fuelBurnLhr
  const diversionMin     = profile.diversionMin && profile.diversionMin > 0 ? profile.diversionMin : DEFAULT_DIVERSION_MIN
  const diversionFuelL   = (diversionMin / 60) * profile.fuelBurnLhr
  const taxiFuelL        = profile.taxiFuelL
  const landingFuelL     = profile.landingFuelL
  const finalReserveMin  = Math.max(0, profile.finalReserveMin ?? 0)
  const finalReserveFuelL = (finalReserveMin / 60) * profile.fuelBurnLhr

  const totalMinFuelL =
    taxiFuelL + enrouteFuelL + contingencyFuelL +
    holdingFuelL + diversionFuelL + landingFuelL + finalReserveFuelL

  return {
    taxiFuelL,
    climbFuelL,
    cruiseFuelL,
    descentFuelL,
    enrouteFuelL,
    contingencyFuelL,
    contingencyPct:  profile.contingencyPct,
    holdingFuelL,
    holdingMin:      profile.holdingMin,
    diversionFuelL,
    diversionMin,
    landingFuelL,
    finalReserveFuelL,
    finalReserveMin,
    unusableFuelL:   Math.max(0, profile.unusableFuelL ?? 0),
    totalMinFuelL,
    availableFuelL:  profile.maxFuelL,
    enrouteMins:     totalEnrouteMins,
    climbMins:       totalClimbMins,
    descentMins:     totalDescentMins,
    cruiseMins,
    ...(legsWithoutSpeed > 0 ? { legsWithoutSpeed } : {}),
  }
}
