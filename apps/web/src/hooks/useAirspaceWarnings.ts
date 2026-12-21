/**
 * useAirspaceWarnings — proactive airspace penetration alerts.
 *
 * Loads the airspace of the safety set (route + position + home countries) and
 * again when that set changes. On each position update it:
 *   1. Checks if the aircraft is currently INSIDE any airspace polygon
 *      (and the aircraft altitude is within the vertical limits).
 *   2. Projects the aircraft forward by LOOKAHEAD_MIN minutes at current
 *      ground speed (minimum LOOKAHEAD_MIN_SPEED_KTS) and samples points
 *      along that path, a 15-degree fan either side of it, and the GPS
 *      accuracy ring around the fix (@open-vfr/shared/lookahead), checking
 *      if any of them would be inside any airspace. Sampling the path
 *      (rather than just the endpoint) catches narrow airspaces that the
 *      aircraft would cross entirely within the lookahead window, and
 *      oblique approaches where the single endpoint misses laterally.
 *   3. Vertical limits are compared per reference: FL limits on pressure
 *      altitude (GPS + 500 ft margin when none), AGL limits lifted by the
 *      terrain under the aircraft (@open-vfr/shared/airspaceAltitude).
 *
 * Returns an array of AirspaceAlert objects, sorted by severity (red first).
 * Each alert carries a stable `key` so the banner can animate it in/out.
 *
 * Dismiss: calling dismiss(key) mutes that airspace for as long as it keeps being
 * detected; it can alert again once it has been absent for a while
 * (@open-vfr/shared/alertDismiss).
 *
 * Altitude check: an alert only fires when:
 *   altFt >= lower_ft  AND  altFt <= upper_ft
 * (i.e. the aircraft is vertically inside the airspace volume).
 */

import { useState, useEffect, useRef, useCallback } from 'react'
import { updateClimbRate, type ClimbState } from '@open-vfr/shared/climbRate'
import { filterDismissed } from '@open-vfr/shared/alertDismiss'
import { airspaceEnded } from '@open-vfr/shared/airspaceInForce'
import { onPlannedCourse } from '@open-vfr/shared/plannedCourse'
import { airspaceSeverity, applyAirspaceLevel, DEFAULT_AIRSPACE_LEVELS, type AirspaceAlertLevels } from '@open-vfr/shared/airspaceAlertLevel'
import type { RouteWaypoint } from '../utils/routeCalc'
import type { GpsPosition } from '../utils/gpsTypes'
import { altitudeForLimit, effectiveLimitFt, effectiveCeilingFt, limitMarginFt, insideBand } from '@open-vfr/shared/airspaceAltitude'
import { corridorMaxFt } from '@open-vfr/shared/mefGrid'
import { useMefGrids } from './useMefGrids'
import { pointInPolygon } from '@open-vfr/shared/airspaceGeometry'
import { lookaheadPath, accuracyRing } from '@open-vfr/shared/lookahead'
import { collapseSubAreas } from '@open-vfr/shared/subAreas'
import { loadSafetyCountryGeojson } from '@open-vfr/shared/countryData'
import { useSafetyCountries } from '../utils/countryData'
import { airspaceDisplayClass } from '@open-vfr/shared/airspaceColors'

// ── Config ──────────────────────────────────────────────────────────────────
const LOOKAHEAD_MIN_SPEED   = 60     // assume at least 60 kts when projecting ahead
export const DEFAULT_LOOKAHEAD_MIN = 5

// ── Severity classification ─────────────────────────────────────────────────
export type WarningSeverity = 'red' | 'yellow' | 'blue'

const SEVERITY_ORDER: Record<WarningSeverity, number> = { red: 0, yellow: 1, blue: 2 }

// Prohibited/restricted/danger/TRA and class A red; clearance airspace (B, C, D,
// controlled of unknown class) yellow; E/F, zones and activity areas blue (shared with native).
const getSeverity = (cls: string): WarningSeverity => airspaceSeverity(cls)

// ── Warning type ────────────────────────────────────────────────────────────
export type AirspaceAlert = {
  /** Stable identifier: airspace name + severity (used as React key + dismiss token). */
  key:      string
  name:     string
  cls:      string
  type:     string
  lower:    string  // human label e.g. "SFC"
  upper:    string  // human label e.g. "FL095"
  lower_ft: number
  upper_ft: number
  severity: WarningSeverity
  /** True = aircraft is currently inside; false = lookahead penetration. */
  inside:   boolean
  /**
   * Present when this is a vertical-closure warning rather than a horizontal
   * penetration warning. 'floor' = climbing into the base of the airspace;
   * 'ceiling' = descending into the top. `gapFt` is the vertical distance
   * remaining to the boundary at the time the alert was generated.
   */
  verticalClosure?: 'floor' | 'ceiling'
  gapFt?:           number
}

// ── Geometry helpers ─────────────────────────────────────────────────────────


// ── Internal airspace record (loaded once) ──────────────────────────────────
type AirspaceFeature = {
  /** name::cls::lower-upper: limits included so same-named sectors (CTR + TMA) stay distinct. */
  key:      string
  name:     string
  cls:      string
  type:     string
  lower:    string
  upper:    string
  lower_ft: number
  upper_ft: number
  geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon
}

export type AlertPosition = GpsPosition & {
  /** Pressure altitude (1013.25) for FL limits; the web has no barometer, so normally absent. */
  altStdFt?: number | null
  /** Ground elevation (ft AMSL) under the aircraft; lifts AGL limits. Absent: raw AGL value. */
  terrainFt?: number | null
}

// ── Hook ─────────────────────────────────────────────────────────────────────
export function useAirspaceWarnings(
  position: AlertPosition | null,
  lookaheadMin: number = DEFAULT_LOOKAHEAD_MIN,
  verticalFt: number = 500,
  /** While flying the planned route, drop yellow/blue warnings (red hazards always stay). */
  suppressOnCourse: boolean = false,
  routeWaypoints: readonly RouteWaypoint[] = [],
  /** Per-category alert level (alert / info chip / ignore). */
  airspaceLevels: AirspaceAlertLevels = DEFAULT_AIRSPACE_LEVELS,
): {
  alerts:  AirspaceAlert[]
  dismiss: (key: string) => void
} {
  const [features, setFeatures] = useState<AirspaceFeature[]>([])
  const [alerts,   setAlerts]   = useState<AirspaceAlert[]>([])
  const mefGrids = useMefGrids()
  const mefGridsRef = useRef(mefGrids)
  mefGridsRef.current = mefGrids

  // Map from key → timestamp when dismissed; cleaned up lazily.
  const dismissedRef = useRef<Map<string, number>>(new Map())

  // Previous altitude sample — used to derive climb/descent rate.
  const prevAltRef = useRef<ClimbState | null>(null)
  // Airspaces the aircraft was inside last tick (vertical hysteresis).
  const insideRef  = useRef<Set<string>>(new Set())

  // Last-committed result signature -- skip setAlerts() when the computed
  // set is identical to what's already in state. This hook (not to be
  // confused with the similarly-named useAirspaceNotifications.ts) drives
  // the "CLASS C ... AHEAD"-style banner directly, and was missed in the
  // 2026-09-13 change-detection pass applied to useAirfieldProximity/
  // useObstructionWarnings/useAirspaceNotifications -- it was firing a
  // fresh setAlerts(found) array every single position tick right at the
  // exact airspace-transition moment that reproduced "Maximum update depth
  // exceeded" during Simulate mode. Mirrors native's identical fix.
  const lastSigRef = useRef<string>('')

  // ── Load airspace GeoJSON once ────────────────────────────────────────────
  // The safety set (route + position + home, with a border margin for the lookahead), not the countries in view:
  // panning the map in flight must not reload and re-parse the airspace. A load for an earlier set that answers late
  // is dropped.
  const { key: countriesKey } = useSafetyCountries()
  useEffect(() => {
    let cancelled = false
    loadSafetyCountryGeojson('airspace')
      .then((fc: GeoJSON.FeatureCollection) => {
        if (cancelled) return
        const arr: AirspaceFeature[] = []
        for (const f of fc.features) {
          const g = f.geometry
          if (g.type !== 'Polygon' && g.type !== 'MultiPolygon') continue
          const p = f.properties as Record<string, unknown>
          if (airspaceEnded(p)) continue   // judged at load time, see airspaceInForce
          const type     = String(p['type']  ?? '')
          const cls      = airspaceDisplayClass(String(p['class'] ?? ''), type)
          const name     = String(p['name']  ?? '')
          const lower    = String(p['lower'] ?? '')
          const upper    = String(p['upper'] ?? '')
          const lower_ft = Number(p['lower_ft'] ?? 0)
          const upper_ft = Number(p['upper_ft'] ?? 99900)
          // Skip unclassified / class-G open FIR (no practical restriction)
          if (!cls && !type) continue
          arr.push({ key: `${name}::${cls}::${lower_ft}-${upper_ft}`, name, cls, type, lower, upper, lower_ft, upper_ft, geometry: g })
        }
        // Parent + lettered sub-areas (ESR121 / ESR121B) and adjoining siblings
        // (ESR121A + ESR121B) are one hazard: warn once. Merged areas are renamed.
        setFeatures(collapseSubAreas(arr).map(f => ({ ...f, key: `${f.name}::${f.cls}::${f.lower_ft}-${f.upper_ft}` })))
      })
      .catch(() => { /* silently ignore offline */ })
    return () => { cancelled = true }
  }, [countriesKey])

  // ── Evaluate alerts on each position change ───────────────────────────────
  useEffect(() => {
    if (!position || features.length === 0) {
      if (lastSigRef.current !== '') {
        lastSigRef.current = ''
        setAlerts([])
      }
      return
    }

    const { lat, lng, altFt, speedKts, trackDeg, accuracy } = position
    const now = Date.now()
    // Per-limit own altitude and limit value: FL limits on pressure altitude
    // when available (else GPS altitude + a 500 ft margin), AGL limits lifted
    // by the terrain under the aircraft.
    const ownAlt = { qnhFt: altFt, stdFt: position.altStdFt ?? null }
    const terrainFt = position.terrainFt ?? null
    const loAlt = (f: AirspaceFeature) => altitudeForLimit(f.lower, ownAlt)
    const hiAlt = (f: AirspaceFeature) => altitudeForLimit(f.upper, ownAlt)
    const loLim = (f: AirspaceFeature) => effectiveLimitFt(f.lower, f.lower_ft, terrainFt)
    // AGL ceiling with unknown terrain: lifted by the highest terrain within 1 NM (MEF grid), never the raw value (that errs late).
    const terrainMaxFt = terrainFt == null ? corridorMaxFt(mefGridsRef.current, lat, lng, 1) : null
    const hiLim = (f: AirspaceFeature) => effectiveCeilingFt(f.upper, f.upper_ft, terrainFt, terrainMaxFt)
    const loBuf = (f: AirspaceFeature) => verticalFt + limitMarginFt(f.lower, ownAlt)
    const hiBuf = (f: AirspaceFeature) => verticalFt + limitMarginFt(f.upper, ownAlt)

    // ── Derive climb rate from previous position tick ─────────────────────
    // Smoothed (a raw one-second altitude difference reads hundreds of fpm of jitter in level flight and made the
    // "approaching floor/ceiling" alerts flap), and unmoved by effect re-runs that are not new fixes.
    prevAltRef.current = position.noAlt === true ? null : updateClimbRate(prevAltRef.current, altFt, now)
    const climbRateFpm = prevAltRef.current?.rateFpm ?? 0

    // Minimum meaningful climb/descent rate — below this treat as level.
    const VERT_THRESHOLD_FPM = 100

    // Lookahead path — sample LOOKAHEAD_SAMPLES evenly-spaced points from
    // (1/N × lookDist) to (lookDist) along the current track.  Checking only
    // the endpoint misses narrow or small airspaces that the aircraft would
    // cross entirely within the lookahead window.
    const speedForLook = Math.max(speedKts, LOOKAHEAD_MIN_SPEED)
    const lookDistNm   = (lookaheadMin / 60) * speedForLook
    // On-track samples, a 15-degree fan either side, and the GPS accuracy ring
    // around the fix -- see @open-vfr/shared/lookahead.
    const aheadSamples = [...lookaheadPath(lat, lng, trackDeg, lookDistNm), ...accuracyRing(lat, lng, accuracy)]

    const found: AirspaceAlert[] = []
    const nowInside = new Set<string>()

    for (const f of features) {
      const altLo = loAlt(f), altHi = hiAlt(f)
      const lowerFt = loLim(f), upperFt = hiLim(f)
      // No GPS altitude: the vertical position is unknown, so never judge it (0 ft would hide every raised
      // area). Alert on the horizontal position alone.
      const altInBand = position.noAlt === true || insideBand(altLo, altHi, lowerFt, upperFt, insideRef.current.has(f.key))

      // ── Case 1: altitude inside band — check for horizontal penetration ──
      if (altInBand) {
        const key = f.key
        if (pointInPolygon(lat, lng, f.geometry)) nowInside.add(f.key)
        const insideCurrent = pointInPolygon(lat, lng, f.geometry)
        const insideAhead   = !insideCurrent &&
          aheadSamples.some(p => pointInPolygon(p.lat, p.lng, f.geometry))

        if (insideCurrent || insideAhead) {
          found.push({
            key,
            name:     f.name,
            cls:      f.cls,
            type:     f.type,
            lower:    f.lower,
            upper:    f.upper,
            lower_ft: f.lower_ft,
            upper_ft: f.upper_ft,
            severity: getSeverity(f.cls),
            inside:   insideCurrent,
          })
        }
        continue
      }

      // ── Case 2: altitude outside band — check for vertical closure ───────
      // Only warn if the aircraft is horizontally inside or approaching the polygon.
      const horizMatch =
        pointInPolygon(lat, lng, f.geometry) ||
        aheadSamples.some(p => pointInPolygon(p.lat, p.lng, f.geometry))
      if (!horizMatch) continue

      // Approaching floor from below (climbing) — time-based projection OR
      // within static verticalFt buffer of the floor.
      const floorBuf = loBuf(f)
      if (
        altLo < lowerFt &&
        (
          (climbRateFpm > VERT_THRESHOLD_FPM && altLo + climbRateFpm * lookaheadMin >= lowerFt) ||
          (floorBuf > 0 && (lowerFt - altLo) <= floorBuf)
        )
      ) {
        const vKey = `${f.key}::floor`
        found.push({
          key:            vKey,
          name:           f.name,
          cls:            f.cls,
          type:           f.type,
          lower:          f.lower,
          upper:          f.upper,
          lower_ft:       f.lower_ft,
          upper_ft:       f.upper_ft,
          severity:       getSeverity(f.cls),
          inside:         false,
          verticalClosure: 'floor',
          gapFt:          Math.round(lowerFt - altLo),
        })
      }

      // Approaching ceiling from above (descending) — time-based projection OR
      // within static verticalFt buffer of the ceiling.
      const ceilBuf = hiBuf(f)
      if (
        altHi > upperFt &&
        (
          (climbRateFpm < -VERT_THRESHOLD_FPM && altHi + climbRateFpm * lookaheadMin <= upperFt) ||
          (ceilBuf > 0 && (altHi - upperFt) <= ceilBuf)
        )
      ) {
        const vKey = `${f.key}::ceiling`
        found.push({
          key:            vKey,
          name:           f.name,
          cls:            f.cls,
          type:           f.type,
          lower:          f.lower,
          upper:          f.upper,
          lower_ft:       f.lower_ft,
          upper_ft:       f.upper_ft,
          severity:       getSeverity(f.cls),
          inside:         false,
          verticalClosure: 'ceiling',
          gapFt:          Math.round(altHi - upperFt),
        })
      }
    }

    // Sort: inside-now first, then vertical-closure, then by severity, then by lower_ft
    // Per-category level: ignored categories are dropped, quiet ones become blue chips.
    const classFiltered = found.flatMap((a): AirspaceAlert[] => {
      const r = applyAirspaceLevel(a, airspaceLevels)
      return r ? [r] : []
    })
    const onCourse = suppressOnCourse && onPlannedCourse({ lat, lng, trackDeg, speedKts }, routeWaypoints)
    const candidates = onCourse ? classFiltered.filter(a => a.severity === 'red') : classFiltered
    const shown = filterDismissed(dismissedRef.current, candidates, now)
    shown.sort((a, b) => {
      if (a.inside !== b.inside) return a.inside ? -1 : 1
      const sd = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]
      if (sd !== 0) return sd
      return a.lower_ft - b.lower_ft
    })

    insideRef.current = nowInside

    const sig = shown.map(a => `${a.key}:${a.inside}:${a.verticalClosure ?? ''}:${a.gapFt ?? ''}`).join('|')
    if (sig !== lastSigRef.current) {
      lastSigRef.current = sig
      setAlerts(shown)
    }
  }, [position, features, lookaheadMin, verticalFt, suppressOnCourse, routeWaypoints, airspaceLevels])

  const dismiss = useCallback((key: string) => {
    dismissedRef.current.set(key, Date.now())
    setAlerts(prev => prev.filter(a => a.key !== key))
  }, [])

  return { alerts, dismiss }
}
