/**
 * usePositionAlerts (native) — combined replacement for what used to be four
 * separate hooks, each with its own position-tick useEffect + setState:
 *   - useAirspaceWarnings      (proactive penetration/closure alerts)
 *   - useObstructionWarnings   (fixed-obstacle proximity)
 *   - useAirfieldProximity     (unplanned-aerodrome proximity)
 *   - useAirspaceNotifications (silent entry/exit toasts)
 *
 * Why combined: each of the four was already individually guarded (a
 * last-committed-signature check that skips setState when nothing actually
 * changed for THAT hook — see git history on the four originals). That
 * fixed the single-Class-C-transition repro. It did NOT fix two Class C
 * airspaces transitioning simultaneously: that tick genuinely changes both
 * useAirspaceWarnings' alerts AND useAirspaceNotifications' notifications
 * at once, so MapScreen still took two independent setState-triggered
 * commits for one GPS tick — correct behavior per-hook, but every
 * additional independent position-driven hook in MapScreen (this file used
 * to have four; MapScreen also runs useNearbyFrequencies/useWind/
 * useAltitudeSource/useTerrainElevation/useLivePlog on the same position)
 * stacks another potential commit onto the same tick. Under Simulate
 * mode's own per-tick loop that stacking was enough to trip React's
 * "Maximum update depth exceeded" safety limit — not an infinite loop in
 * any single hook, just too many legitimately-independent commits queued
 * from one input change. Consolidating these four into one evaluation
 * pass + one setState (only when at least one category actually changed)
 * cuts the worst-case commits-per-tick from this group from 4 to 1.
 *
 * Bonus: useAirspaceWarnings and useAirspaceNotifications previously each
 * fetched the airspace file independently (two separate GeoJSON
 * parses of the same file, module-scope-cached in one but not the other).
 * Combined into a single fetch+cache here.
 *
 * All four hooks' individual algorithms, thresholds, and dismiss/re-arm
 * semantics are preserved exactly — see each concept's inline comments
 * below for the original hook it was extracted from.
 */

import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import type { GpsPosition } from '../utils/gpsTypes'
import { buildObstructionPoints, obstructionTipFt, groupObstructionAlerts, dismissObstructionGroup, filterDismissedObstructions, obstructionAlertsSig, obstructionReachNm, obstructionThreatDistNm, obstructionRiskAltFt, OBSTRUCTION_VERTICAL_BUFFER_FT, type ObstructionMember, type ObstructionMute, type ObstructionPoint } from '@open-vfr/shared/obstructionPoints'
import { missingCountriesOf } from '@open-vfr/shared/countryData'
import { airspaceMuteKey, dismissAirspaceAlert, filterDismissed } from '@open-vfr/shared/alertDismiss'
import { airspaceEnded } from '@open-vfr/shared/airspaceInForce'
import { updateClimbRate, type ClimbState } from '@open-vfr/shared/climbRate'
import { onPlannedCourse } from '@open-vfr/shared/plannedCourse'
import { airspaceSeverity, applyAirspaceLevel, DEFAULT_AIRSPACE_LEVELS, noticeWanted, type AirspaceAlertLevels } from '@open-vfr/shared/airspaceAlertLevel'
import { useMefGrids } from './useMefGrids'
import type { RouteWaypoint } from '@open-vfr/shared/types'
import { anyPointInArea, pointInArea, pointsBox } from '@open-vfr/shared/airspaceGeometry'
import { lookaheadPath, accuracyRing } from '@open-vfr/shared/lookahead'
import { collapseSubAreas } from '@open-vfr/shared/subAreas'
import { airspaceKeysOnRoute } from '@open-vfr/shared/voiceAlerts'
import { useSettled, ROUTE_SETTLE_MS } from './useSettled'
import { airspaceDisplayClass } from '@open-vfr/shared/airspaceColors'
import { createSafetyTileDerived, useTileDerived } from '../utils/tileDerived'
import { loadSafetyGeoJson } from '../utils/geoJsonCache'
import { altitudeForLimit, effectiveLimitFt, effectiveCeilingFt, limitMarginFt, insideBand } from '@open-vfr/shared/airspaceAltitude'
import { cautiousGroundFt, corridorMaxFt } from '@open-vfr/shared/mefGrid'

// ── Airspace warnings config (useAirspaceWarnings) ─────────────────────────
const LOOKAHEAD_MIN_SPEED = 60
export const DEFAULT_LOOKAHEAD_MIN = 5

// ── Obstruction config (useObstructionWarnings) ────────────────────────────
const OBS_MAX_ALERTS         = 5
const NM_PER_DEG_LAT         = 60.0

// ── Airfield proximity config (useAirfieldProximity) ───────────────────────
const AF_LATERAL_NM    = 1.0
const AF_VERTICAL_FT   = 1_500
const AF_DEG_PER_NM    = 1 / 60
const AF_ROUTE_MATCH_NM = 0.5

// ── Notification config (useAirspaceNotifications) ─────────────────────────
const NOTIFICATION_TTL_MS = 9_000
const NOTIFICATION_MAX_QUEUE = 8

// ── Shared types ────────────────────────────────────────────────────────────
export type WarningSeverity = 'red' | 'yellow' | 'blue'

export type AirspaceAlert = {
  key: string; name: string; cls: string; type: string
  lower: string; upper: string; lower_ft: number; upper_ft: number
  severity: WarningSeverity; inside: boolean
  verticalClosure?: 'floor' | 'ceiling'; gapFt?: number
}

export type ObstructionAlert = {
  key: string; kind: string; name: string
  elevationFt: number; tipFt: number; distNm: number
  /** Tip height is the per-kind estimate, not a recorded value. */
  estimated: boolean
  /** Obstacles of this kind in range (alerts are grouped per kind). */
  count: number
  members: ObstructionMember[]
}

export type AirfieldProximityAlert = {
  key: string; icao: string; name: string
  distNm: number; elevationFt: number; primaryFreq: string | null
}

export type NotificationDirection = 'entered' | 'left'
export type AirspaceNotification = {
  id: string
  /** The airspace (same key as AirspaceAlert.key). */
  key: string
  name: string; cls: string; type: string
  lower: string; upper: string
  direction: NotificationDirection; severity: WarningSeverity; expiresAt: number
}

// Prohibited/restricted/danger/TRA and class A red; clearance airspace (B, C, D,
// controlled of unknown class) yellow; the rest blue (shared with web).

// ── Feature record types ────────────────────────────────────────────────────
type AirspaceFeature = {
  key: string; name: string; cls: string; type: string
  lower: string; upper: string; lower_ft: number; upper_ft: number
  geometry: { type: 'Polygon'; coordinates: number[][][] }
           | { type: 'MultiPolygon'; coordinates: number[][][][] }
}
type ObstaclePoint = ObstructionPoint
type AerodromeFeature = {
  key: string; icao: string; name: string; lat: number; lng: number
  elevationFt: number; primaryFreq: string | null
}

// ── Data files, each cached per versioned URL (utils/tileDerived) and shared
// with the other screens that read them. A new file version or another country
// is a new URL and so a new load; the hook re-runs its loads on a data tick. ──
const loadAirspace = createSafetyTileDerived('airspace', (fc): { features: AirspaceFeature[]; complete: boolean } => {
  const arr: AirspaceFeature[] = []
  for (const f of fc.features) {
    const g = f.geometry
    if (g.type !== 'Polygon' && g.type !== 'MultiPolygon') continue
    const p = f.properties as Record<string, unknown>
    if (airspaceEnded(p)) continue   // judged at load time, see airspaceInForce
    const type = String(p.type ?? ''); const cls = airspaceDisplayClass(String(p.class ?? ''), type)
    if (!cls && !type) continue
    const name = String(p.name ?? '')
    const lower = String(p.lower ?? ''), upper = String(p.upper ?? '')
    const lower_ft = Number(p.lower_ft ?? 0), upper_ft = Number(p.upper_ft ?? 99900)
    arr.push({
      // Limits are part of the key: same-named sectors (TMA/CTA sectors with
      // different bands) must alert and dismiss independently.
      key: `${name}::${cls}::${lower_ft}-${upper_ft}`, name, cls, type,
      lower, upper, lower_ft, upper_ft,
      geometry: g as AirspaceFeature['geometry'],
    })
  }
  // Parent + lettered sub-areas (ESR121 / ESR121B) and adjoining siblings
  // (ESR121A + ESR121B) are one hazard: warn once. Merged areas are renamed.
  const features = collapseSubAreas(arr).map(f => ({ ...f, key: `${f.name}::${f.cls}::${f.lower_ft}-${f.upper_ft}` }))
  return { features, complete: missingCountriesOf(fc).length === 0 }
})

const loadAerodromeFeatures = createSafetyTileDerived('aerodromes', (fc): AerodromeFeature[] => {
  const arr: AerodromeFeature[] = []
  for (const f of fc.features) {
    if (f.geometry.type !== 'Point') continue
    const p        = f.properties as Record<string, unknown>
    const icao     = String(p['icao'] ?? '')
    const name     = String(p['name'] ?? '')
    const elevFt   = Number(p['elevation_ft'] ?? 0)
    const [lng, lat] = (f.geometry as GeoJSON.Point).coordinates
    const key = icao || name
    if (!key) continue
    const rawFreqs = p['frequencies']
    const freqs: Array<{ service?: string; freq_mhz?: number }> =
      Array.isArray(rawFreqs) ? rawFreqs
      : typeof rawFreqs === 'string' ? JSON.parse(rawFreqs)
      : []
    const rawContacts = p['contacts']
    const contacts: Array<{ type?: string; address?: string }> =
      Array.isArray(rawContacts) ? rawContacts
      : typeof rawContacts === 'string' ? JSON.parse(rawContacts)
      : []
    const PRIMARY_ORDER = ['TWR', 'AFIS', 'INFO', 'APP', 'GROUND', 'CTAF', 'UNICOM', 'RDO', 'RADIO']
    let primaryFreq: string | null = null
    for (const svc of PRIMARY_ORDER) {
      const match = freqs.find(fq => fq.service === svc && fq.freq_mhz != null)
      if (match) { primaryFreq = match.freq_mhz!.toFixed(3); break }
    }
    if (!primaryFreq && freqs.length > 0 && freqs[0].freq_mhz != null) {
      primaryFreq = freqs[0].freq_mhz!.toFixed(3)
    }
    if (!primaryFreq) {
      const rc = contacts.find(c => c.type === 'RADIO' && c.address)
      if (rc) { const mhz = parseFloat(rc.address!); if (!isNaN(mhz)) primaryFreq = mhz.toFixed(3) }
    }
    arr.push({ key, icao, name, lat, lng, elevationFt: elevFt, primaryFreq })
  }
  return arr
})
const loadObstacleFc = () => loadSafetyGeoJson('obstacles')
const loadLandmarkFc = () => loadSafetyGeoJson('landmarks')   // optional dataset: absent = no landmarks
const NO_AIRSPACE: AirspaceFeature[] = []
const NO_AERODROMES: AerodromeFeature[] = []

function approxDistNm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = (lat2 - lat1) * NM_PER_DEG_LAT
  const cosLat = Math.cos((lat1 + lat2) * 0.5 * Math.PI / 180)
  const dLng = (lng2 - lng1) * NM_PER_DEG_LAT * cosLat
  return Math.sqrt(dLat * dLat + dLng * dLng)
}

export type PositionAlerts = {
  airspaceAlerts:        AirspaceAlert[]
  obstructionAlerts:     ObstructionAlert[]
  airfieldAlerts:        AirfieldProximityAlert[]
  airspaceNotifications: AirspaceNotification[]
  dismissAirspace:        (key: string) => void
  dismissObstruction:     (key: string) => void
  dismissAirfield:        (key: string) => void
  clearAllNotifications:  () => void
  /** A country's airspace / obstacle file is not loaded: the alerts are incomplete. */
  airspaceMissing:  boolean
  obstaclesMissing: boolean
}

export type AlertPosition = GpsPosition & {
  /** Pressure altitude (1013.25) for FL limits; absent → QNH/GPS altFt is used for all limits. */
  altStdFt?: number | null
  /** True when altFt rests on an unverified QNH → closure warnings get a wider buffer. */
  altQnhUncertain?: boolean
  /** Ground elevation (ft AMSL) under the aircraft, lifts AGL limits; absent → raw AGL value. */
  terrainFt?: number | null
}

const MISSING_AFTER_MS = 5_000

/** True once `on` has held for `ms`. */
function useLasting(on: boolean, ms: number): boolean {
  const [lasting, setLasting] = useState(false)
  useEffect(() => {
    if (!on) { setLasting(false); return }
    const timer = setTimeout(() => setLasting(true), ms)
    return () => clearTimeout(timer)
  }, [on, ms])
  return lasting
}

export function usePositionAlerts(
  position:       AlertPosition | null,
  routeWaypoints: RouteWaypoint[],
  lookaheadMin:   number = DEFAULT_LOOKAHEAD_MIN,
  verticalFt:     number = 500,
  /** While flying the planned route, drop yellow/blue airspace warnings (red hazards always stay). */
  suppressOnCourse: boolean = false,
  /** Per-category alert level (alert / info chip / ignore). */
  airspaceLevels: AirspaceAlertLevels = DEFAULT_AIRSPACE_LEVELS,
): PositionAlerts {
  const airspaceData      = useTileDerived(loadAirspace)
  const airspaceFeatures  = airspaceData?.features ?? NO_AIRSPACE
  // Obstacles + landmarks; unknown heights use the per-kind estimate.
  const obstacleFc        = useTileDerived(loadObstacleFc)
  const landmarkFc        = useTileDerived(loadLandmarkFc)
  // Only worth a line in the stack when it lasts: a normal load is over before MISSING_AFTER_MS.
  const airspaceMissing   = useLasting(!airspaceData?.complete, MISSING_AFTER_MS)
  const obstaclesMissing  = useLasting(!obstacleFc || missingCountriesOf(obstacleFc).length > 0, MISSING_AFTER_MS)
  const mefGrids                                  = useMefGrids()
  const obstacleFeatures = useMemo<ObstaclePoint[]>(() => buildObstructionPoints(obstacleFc, landmarkFc, mefGrids), [obstacleFc, landmarkFc, mefGrids])
  const aerodromeFeatures = useTileDerived(loadAerodromeFeatures) ?? NO_AERODROMES

  const [airspaceAlerts, setAirspaceAlerts]               = useState<AirspaceAlert[]>([])
  const [obstructionAlerts, setObstructionAlerts]         = useState<ObstructionAlert[]>([])
  const [airfieldAlerts, setAirfieldAlerts]               = useState<AirfieldProximityAlert[]>([])
  const [airspaceNotifications, setAirspaceNotifications] = useState<AirspaceNotification[]>([])

  const airspaceDismissedRef    = useRef<Map<string, number>>(new Map())
  const obstructionDismissedRef = useRef<Map<string, ObstructionMute>>(new Map())
  // What the cards last showed: closing one mutes that situation (see alertDismiss, filterDismissedObstructions).
  const airspaceShownRef        = useRef<AirspaceAlert[]>([])
  const obstructionShownRef     = useRef<{ groups: ObstructionAlert[]; altFt: number | null }>({ groups: [], altFt: null })
  const airfieldDismissedRef    = useRef<Map<string, number>>(new Map())
  const prevAltRef              = useRef<ClimbState | null>(null)
  const obsClimbRef             = useRef<ClimbState | null>(null)
  const insideRef               = useRef<Set<string>>(new Set())
  const notifInitializedRef     = useRef(false)

  const airspaceSigRef    = useRef('')
  const obstructionSigRef = useRef('')
  const airfieldSigRef    = useRef('')

  // Feature sets: loaded above through useTileDerived (per versioned URL, reloaded on a data tick).


  // ── Prune expired notifications every second (unrelated to position ticks,
  // kept as its own interval — see useAirspaceNotifications.ts original) ───
  // Only ticks while a notification is showing: an always-on 1 s timer woke the
  // JS thread every second for nothing (battery).
  const hasNotifications = airspaceNotifications.length > 0
  useEffect(() => {
    if (!hasNotifications) return
    const timer = setInterval(() => {
      const now = Date.now()
      setAirspaceNotifications(prev => {
        const next = prev.filter(n => n.expiresAt > now)
        return next.length === prev.length ? prev : next
      })
    }, 1_000)
    return () => clearInterval(timer)
  }, [hasNotifications])

  // ── Single combined evaluation pass per position tick ───────────────────
  // Computes all four categories, then commits at most ONE state update per
  // category that actually changed — but critically, all category updates
  // for this tick are issued synchronously in the same effect invocation,
  // so React 18's automatic batching coalesces them into one commit
  // regardless of how many of the four categories changed.
  useEffect(() => {
    if (!position) {
      if (airspaceSigRef.current !== '') { airspaceSigRef.current = ''; setAirspaceAlerts([]) }
      if (obstructionSigRef.current !== '') { obstructionSigRef.current = ''; setObstructionAlerts([]) }
      if (airfieldSigRef.current !== '') { airfieldSigRef.current = ''; setAirfieldAlerts([]) }
      if (notifInitializedRef.current) {
        insideRef.current = new Set()
        notifInitializedRef.current = false
        setAirspaceNotifications([])
      }
      return
    }

    const { lat, lng, altFt, speedKts, trackDeg, accuracy } = position
    const noAltitude = position.noAlt === true
    const ownAlt = { qnhFt: altFt, stdFt: position.altStdFt ?? null, qnhUncertain: position.altQnhUncertain === true }
    const terrainFt = position.terrainFt ?? null
    // Per-limit own altitude: FL limits compare on 1013.25, ft MSL limits on QNH.
    const loAlt = (f: AirspaceFeature) => altitudeForLimit(f.lower, ownAlt)
    const hiAlt = (f: AirspaceFeature) => altitudeForLimit(f.upper, ownAlt)
    // Per-limit published value as an altitude: AGL limits lifted by the terrain.
    const loLim = (f: AirspaceFeature) => effectiveLimitFt(f.lower, f.lower_ft, terrainFt)
    // AGL ceiling with unknown terrain: lifted by the highest terrain within 1 NM (MEF grid), never the raw value (that errs late).
    const terrainMaxFt = terrainFt == null ? corridorMaxFt(mefGrids, lat, lng, 1) : null
    // The elevation model is low at summits: a ceiling above ground is lifted by the cautious value, a floor never.
    const ceilingTerrainFt = terrainFt == null ? null : cautiousGroundFt(terrainFt, mefGrids, lat, lng)
    const hiLim = (f: AirspaceFeature) => effectiveCeilingFt(f.upper, f.upper_ft, ceilingTerrainFt, terrainMaxFt)
    // Extra closure buffer when the own altitude is not in the limit's reference.
    const loBuf = (f: AirspaceFeature) => verticalFt + limitMarginFt(f.lower, ownAlt)
    const hiBuf = (f: AirspaceFeature) => verticalFt + limitMarginFt(f.upper, ownAlt)
    const now = Date.now()

    // ── Airspace warnings (useAirspaceWarnings algorithm) ─────────────────
    if (airspaceFeatures.length > 0) {
      // Smoothed, like the obstruction check below: a raw one-second altitude difference is mostly jitter.
      prevAltRef.current = noAltitude ? null : updateClimbRate(prevAltRef.current, altFt, now)
      const climbRateFpm = prevAltRef.current?.rateFpm ?? 0

      const speedForLook = Math.max(speedKts, LOOKAHEAD_MIN_SPEED)
      const lookDistNm   = (lookaheadMin / 60) * speedForLook
      // Projected path (on-track and a 15-degree fan either side) plus the GPS accuracy ring around
      // the fix -- see @open-vfr/shared/lookahead for why both.
      const ahead = [...lookaheadPath(lat, lng, trackDeg, lookDistNm), ...accuracyRing(lat, lng, accuracy)]

      const aheadBox = pointsBox(ahead)

      const found: AirspaceAlert[] = []
      for (const f of airspaceFeatures) {
        const altLo = loAlt(f), altHi = hiAlt(f)
        const lowerFt = loLim(f), upperFt = hiLim(f)
        // No GPS altitude: unknown, not 0 ft. Judge the horizontal position only (a 0 ft reading would hide every raised area).
        const altInBand = noAltitude || insideBand(altLo, altHi, lowerFt, upperFt, insideRef.current.has(f.key))
        if (altInBand) {
          const key = f.key
          const insideCurrent = pointInArea(lat, lng, f.geometry)
          const insideAhead   = !insideCurrent && anyPointInArea(ahead, aheadBox, f.geometry)
          if (!insideCurrent && !insideAhead) continue
          found.push({ key, name: f.name, cls: f.cls, type: f.type,
            lower: f.lower, upper: f.upper, lower_ft: f.lower_ft, upper_ft: f.upper_ft,
            severity: airspaceSeverity(f.cls), inside: insideCurrent })
          continue
        }
        const horizMatch = pointInArea(lat, lng, f.geometry) || anyPointInArea(ahead, aheadBox, f.geometry)
        if (!horizMatch) continue
        if (altLo < lowerFt) {
          const buf = loBuf(f)
          const timeBasedTrigger = climbRateFpm > 100 && altLo + climbRateFpm * lookaheadMin >= lowerFt
          const bufferTrigger = buf > 0 && (lowerFt - altLo) <= buf
          if (timeBasedTrigger || bufferTrigger) {
            const key = `${f.key}::floor`
            found.push({ key, name: f.name, cls: f.cls, type: f.type,
              lower: f.lower, upper: f.upper, lower_ft: f.lower_ft, upper_ft: f.upper_ft,
              severity: airspaceSeverity(f.cls), inside: false,
              verticalClosure: 'floor', gapFt: Math.round(lowerFt - altLo) })
          }
        }
        if (altHi > upperFt) {
          const buf = hiBuf(f)
          const timeBasedTrigger = climbRateFpm < -100 && altHi + climbRateFpm * lookaheadMin <= upperFt
          const bufferTrigger = buf > 0 && (altHi - upperFt) <= buf
          if (timeBasedTrigger || bufferTrigger) {
            const key = `${f.key}::ceiling`
            found.push({ key, name: f.name, cls: f.cls, type: f.type,
              lower: f.lower, upper: f.upper, lower_ft: f.lower_ft, upper_ft: f.upper_ft,
              severity: airspaceSeverity(f.cls), inside: false,
              verticalClosure: 'ceiling', gapFt: Math.round(altHi - upperFt) })
          }
        }
      }
      // A dismissed airspace stays muted while it is still detected (see alertDismiss).
      // Per-category level: ignored categories are dropped, quiet ones become blue chips.
      const classFiltered = found.flatMap((a): AirspaceAlert[] => {
        const r = applyAirspaceLevel(a, airspaceLevels)
        return r ? [r] : []
      })
      const onCourse = suppressOnCourse && onPlannedCourse({ lat, lng, trackDeg, speedKts }, routeWaypoints)
      const candidates = onCourse ? classFiltered.filter(a => a.severity === 'red') : classFiltered
      const shown = filterDismissed(airspaceDismissedRef.current, candidates, now, undefined, airspaceMuteKey)
      airspaceShownRef.current = shown
      shown.sort((a, b) => {
        if (a.inside !== b.inside) return a.inside ? -1 : 1
        const sv = { red: 0, yellow: 1, blue: 2 }
        if (sv[a.severity] !== sv[b.severity]) return sv[a.severity] - sv[b.severity]
        return a.lower_ft - b.lower_ft
      })
      const sig = shown.map(a => `${a.key}:${a.inside}:${a.verticalClosure ?? ''}:${a.gapFt ?? ''}`).join('|')
      if (sig !== airspaceSigRef.current) {
        airspaceSigRef.current = sig
        setAirspaceAlerts(shown)
      }

      // ── Airspace entry/exit notifications (useAirspaceNotifications) ────
      // Hysteresis: once inside, stay inside until clearly out of the band, so
      // an aircraft level at a floor/ceiling does not flap entered/left.
      const prevInside = insideRef.current
      const current = new Set<string>()
      for (const f of airspaceFeatures) {
        if (!noticeWanted(f.cls, f.type, airspaceLevels)) continue
        if (!noAltitude && !insideBand(loAlt(f), hiAlt(f), loLim(f), hiLim(f), prevInside.has(f.key))) continue
        if (pointInArea(lat, lng, f.geometry)) current.add(f.key)
      }
      if (!notifInitializedRef.current) {
        insideRef.current = current
        notifInitializedRef.current = true
      } else {
        const fresh: AirspaceNotification[] = []
        for (const key of current) {
          if (!prevInside.has(key)) {
            const f = airspaceFeatures.find(x => x.key === key)
            if (!f) continue
            fresh.push({ id: `${key}::${now}::entered`, key, name: f.name, cls: f.cls, type: f.type,
              lower: f.lower, upper: f.upper, direction: 'entered', severity: airspaceSeverity(f.cls),
              expiresAt: now + NOTIFICATION_TTL_MS })
          }
        }
        for (const key of prevInside) {
          if (!current.has(key)) {
            const f = airspaceFeatures.find(x => x.key === key)
            if (!f) continue
            fresh.push({ id: `${key}::${now}::left`, key, name: f.name, cls: f.cls, type: f.type,
              lower: f.lower, upper: f.upper, direction: 'left', severity: airspaceSeverity(f.cls),
              expiresAt: now + NOTIFICATION_TTL_MS })
          }
        }
        insideRef.current = current
        if (fresh.length > 0) {
          setAirspaceNotifications(prev => {
            const freshKeys = new Set(fresh.map(n => n.name + '::' + n.cls + '::' + n.lower + '-' + n.upper))
            const kept = prev.filter(n => !freshKeys.has(n.name + '::' + n.cls + '::' + n.lower + '-' + n.upper))
            return [...fresh, ...kept].slice(0, NOTIFICATION_MAX_QUEUE)
          })
        }
      }
    }

    // ── Obstruction warnings (useObstructionWarnings algorithm) ──────────
    if (obstacleFeatures.length > 0) {
      const found: ObstructionAlert[] = []
      // Only obstacles in the forward corridor (none while nearly stationary).
      const reachNm = obstructionReachNm(speedKts)
      // A fix without altitude carries altFt 0: restart the rate (as the airspace check does) instead of reading a
      // dive to sea level and the climb back from it as the aircraft's vertical speed.
      obsClimbRef.current = noAltitude ? null : updateClimbRate(obsClimbRef.current, altFt, now)
      const climbRateFpm = obsClimbRef.current?.rateFpm ?? 0
      const own = { lat, lng, trackDeg, speedKts, accuracyM: accuracy }
      for (const obs of obstacleFeatures) {
        if (Math.abs(obs.lat - lat) > reachNm / NM_PER_DEG_LAT * 1.2) continue
        const distNm = obstructionThreatDistNm(own, obs)
        if (distNm == null) continue
        const tipFt = obstructionTipFt(obs, terrainFt)
        if (!noAltitude && obstructionRiskAltFt(altFt, climbRateFpm, distNm, speedKts) > tipFt + OBSTRUCTION_VERTICAL_BUFFER_FT) continue
        found.push({ key: obs.key, kind: obs.kind, name: obs.name || obs.kind.replace('_', ' '),
          elevationFt: obs.groundKnown ? obs.elevFt : Math.round(terrainFt ?? 0), tipFt, estimated: obs.estimated, distNm, count: 1, members: [] })
      }
      // One alert per kind; closing it covers the obstacles it showed, not every later one of the kind.
      const alertAltFt = noAltitude ? null : altFt
      const grouped = filterDismissedObstructions(obstructionDismissedRef.current, groupObstructionAlerts(found), alertAltFt, now)
        .slice(0, OBS_MAX_ALERTS)
      obstructionShownRef.current = { groups: grouped, altFt: alertAltFt }
      const sig = obstructionAlertsSig(grouped)
      if (sig !== obstructionSigRef.current) {
        obstructionSigRef.current = sig
        setObstructionAlerts(grouped)
      }
    }

    // ── Airfield proximity (useAirfieldProximity algorithm) ──────────────
    // Only with a planned route (2+ waypoints): without one a deliberate approach
    // cannot be told from a fly-by, so every aerodrome would warn.
    if (aerodromeFeatures.length > 0 && routeWaypoints.length >= 2) {
      const routeOnAero = new Set<string>()
      for (const ad of aerodromeFeatures) {
        for (const wp of routeWaypoints) {
          if (approxDistNm(ad.lat, ad.lng, wp.lat, wp.lng) <= AF_ROUTE_MATCH_NM) {
            routeOnAero.add(ad.key)
            break
          }
        }
      }
      const found: AirfieldProximityAlert[] = []
      for (const ad of aerodromeFeatures) {
        if (routeOnAero.has(ad.key)) continue
        if (Math.abs(lat - ad.lat) > AF_LATERAL_NM * AF_DEG_PER_NM * 1.5) continue
        if (Math.abs(lng - ad.lng) > AF_LATERAL_NM * AF_DEG_PER_NM * 2.5) continue
        const distNm = approxDistNm(lat, lng, ad.lat, ad.lng)
        if (distNm > AF_LATERAL_NM) continue
        if (!noAltitude && Math.abs(altFt - ad.elevationFt) > AF_VERTICAL_FT) continue
        found.push({ key: ad.key, icao: ad.icao, name: ad.name,
          distNm: Math.round(distNm * 10) / 10, elevationFt: ad.elevationFt, primaryFreq: ad.primaryFreq })
      }
      const shown = filterDismissed(airfieldDismissedRef.current, found, now)
      shown.sort((a, b) => a.distNm - b.distNm)
      const sig = shown.map(a => `${a.key}:${a.distNm}`).join('|')
      if (sig !== airfieldSigRef.current) {
        airfieldSigRef.current = sig
        setAirfieldAlerts(shown)
      }
    } else if (airfieldSigRef.current !== '') {
      airfieldSigRef.current = ''
      setAirfieldAlerts([])
    }
  }, [position, airspaceFeatures, obstacleFeatures, aerodromeFeatures, routeWaypoints, lookaheadMin, verticalFt, suppressOnCourse, airspaceLevels, mefGrids])

  const dismissAirspace = useCallback((key: string) => {
    dismissAirspaceAlert(airspaceDismissedRef.current, key, airspaceShownRef.current.some(a => a.key === key && a.inside), Date.now())
    setAirspaceAlerts(prev => prev.filter(a => a.key !== key))
  }, [])
  const dismissObstruction = useCallback((key: string) => {
    const { groups, altFt } = obstructionShownRef.current
    const group = groups.find(g => g.key === key)
    if (group) dismissObstructionGroup(obstructionDismissedRef.current, group, altFt, Date.now())
    setObstructionAlerts(prev => prev.filter(a => a.key !== key))
  }, [])
  const dismissAirfield = useCallback((key: string) => {
    airfieldDismissedRef.current.set(key, Date.now())
    setAirfieldAlerts(prev => prev.filter(a => a.key !== key))
  }, [])
  const clearAllNotifications = useCallback(() => setAirspaceNotifications([]), [])

  return {
    airspaceAlerts, obstructionAlerts, airfieldAlerts, airspaceNotifications,
    dismissAirspace, dismissObstruction, dismissAirfield, clearAllNotifications,
    airspaceMissing, obstaclesMissing,
  }
}

/**
 * Keys of the airspaces the planned route flies through at its planned levels
 * (@open-vfr/shared/voiceAlerts airspaceKeysOnRoute), for keeping voice alerts
 * quiet about airspace the pilot planned. Same airspace data and keys as the
 * alerts above. Only computed while `enabled` (voice alerts on in flight),
 * and only once the route has been still for ROUTE_SETTLE_MS: in flight the
 * route still changes (Direct To, an unlocked leg dragged), and a drag must
 * not recompute on every step.
 */
export function useRouteAirspaceKeys(
  waypoints: RouteWaypoint[],
  legAltFt: readonly number[],
  enabled: boolean,
): ReadonlySet<string> {
  const features = useTileDerived(loadAirspace, enabled)?.features
  const altSig = legAltFt.join(',')
  const route = useMemo(() => ({ waypoints, legAltFt }), [waypoints, altSig]) // eslint-disable-line react-hooks/exhaustive-deps
  const settled = useSettled(route, ROUTE_SETTLE_MS, !enabled)
  return useMemo(
    () => (enabled && features ? airspaceKeysOnRoute(features, settled.waypoints, settled.legAltFt) : NO_ROUTE_KEYS),
    [enabled, features, settled],
  )
}
const NO_ROUTE_KEYS: ReadonlySet<string> = new Set()
