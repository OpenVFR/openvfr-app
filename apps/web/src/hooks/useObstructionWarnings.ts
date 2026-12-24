/**
 * useObstructionWarnings — proximity alerts for fixed obstacles.
 *
 * Loads the obstacles and landmarks files of the safety set (unknown heights use
 * the per-kind estimate, see @open-vfr/shared/obstructionPoints). On each position update,
 * checks which obstacles lie in the forward corridor of the current track
 * (obstructionThreatDistNm: none while nearly stationary) and whether the
 * aircraft altitude is within a vertical clearance margin.
 *
 * An alert fires when:
 *   - The obstacle is in the forward corridor or very close, AND
 *   - Aircraft altitude (projected to the obstacle when descending) ≤ obstacle tip elevation + 500 ft
 *
 * Returns up to MAX_ALERTS sorted by distance (closest first).
 * Dismiss mutes what the card showed (@open-vfr/shared/obstructionPoints filterDismissedObstructions).
 */

import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import type { GpsPosition } from '../utils/gpsTypes'
import { useSafetyCountryData } from './useSafetyCountryData'
import { buildObstructionPoints, obstructionTipFt, groupObstructionAlerts, dismissObstructionGroup, filterDismissedObstructions, obstructionAlertsSig, obstructionReachNm, obstructionThreatDistNm, obstructionRiskAltFt, OBSTRUCTION_VERTICAL_BUFFER_FT, type ObstructionMember, type ObstructionMute, type ObstructionPoint } from '@open-vfr/shared/obstructionPoints'
import { updateClimbRate, type ClimbState } from '@open-vfr/shared/climbRate'
import { useMefGrids } from './useMefGrids'

// ── Config ───────────────────────────────────────────────────────────────────
const MAX_ALERTS          = 5
const NM_PER_DEG_LAT      = 60.0

// ── Types ────────────────────────────────────────────────────────────────────
export type ObstructionAlert = {
  key:         string   // stable id (name or index)
  kind:        string   // obstacle kind
  name:        string
  elevationFt: number  // ground AMSL ft
  tipFt:       number  // tip altitude AMSL ft
  /** Tip height is the per-kind estimate, not a recorded value. */
  estimated:   boolean
  distNm:      number
  /** Obstacles of this kind in range (alerts are grouped per kind). */
  count:       number
  members:     ObstructionMember[]
}

type ObstaclePoint = ObstructionPoint

// ── Hook ──────────────────────────────────────────────────────────────────────
export function useObstructionWarnings(position: (GpsPosition & { terrainFt?: number | null }) | null): {
  alerts:  ObstructionAlert[]
  dismiss: (key: string) => void
  /** A country's obstacles are not loaded: the alerts are incomplete. */
  dataMissing: boolean
} {
  // The safety set (route + position + home): the warnings concern the flight, not the countries in view.
  const { fc: obstacleFc, missing: dataMissing } = useSafetyCountryData('obstacles')
  const { fc: landmarkFc } = useSafetyCountryData('landmarks')
  const mefGrids = useMefGrids()
  const obstacles = useMemo<ObstaclePoint[]>(() => buildObstructionPoints(obstacleFc, landmarkFc, mefGrids), [obstacleFc, landmarkFc, mefGrids])
  const [alerts,    setAlerts]    = useState<ObstructionAlert[]>([])
  const dismissedRef = useRef<Map<string, ObstructionMute>>(new Map())
  const shownRef = useRef<{ groups: ObstructionAlert[]; altFt: number | null }>({ groups: [], altFt: null })
  // Last-committed result signature -- skip setAlerts() when the computed
  // set is unchanged. See useAirfieldProximity.ts's identical fix for the
  // full rationale (2026-09-13, "Maximum update depth exceeded" mitigation).
  const lastSigRef = useRef<string>('')
  const climbRef = useRef<ClimbState | null>(null)

  // ── Evaluate on every position update ───────────────────────────────────────
  useEffect(() => {
    if (!position || obstacles.length === 0) {
      if (lastSigRef.current !== '') {
        lastSigRef.current = ''
        setAlerts([])
      }
      return
    }

    const { lat, lng, altFt, speedKts, trackDeg, accuracy } = position
    const now = Date.now()
    const found: ObstructionAlert[] = []
    // Only obstacles in the forward corridor (none while nearly stationary).
    const reachNm = obstructionReachNm(speedKts)
    // A fix without altitude carries altFt 0: restart the rate instead of reading a dive to sea level and back.
    climbRef.current = position.noAlt === true ? null : updateClimbRate(climbRef.current, altFt, now)
    const climbRateFpm = climbRef.current?.rateFpm ?? 0
    const own = { lat, lng, trackDeg, speedKts, accuracyM: accuracy }

    for (const obs of obstacles) {
      // Fast bounding-box pre-filter (1 NM ≈ 1/60 degrees lat)
      if (Math.abs(obs.lat - lat) > reachNm / NM_PER_DEG_LAT * 1.2) continue

      const distNm = obstructionThreatDistNm(own, obs)
      if (distNm == null) continue

      // Vertical filter: only warn if aircraft is at risk altitude
      const tipFt = obstructionTipFt(obs, position.terrainFt)
      if (position.noAlt !== true && obstructionRiskAltFt(altFt, climbRateFpm, distNm, speedKts) > tipFt + OBSTRUCTION_VERTICAL_BUFFER_FT) continue

      found.push({
        key:         obs.key,
        kind:        obs.kind,
        name:        obs.name || obs.kind.replace('_', ' '),
        elevationFt: obs.groundKnown ? obs.elevFt : Math.round(position.terrainFt ?? 0),
        tipFt,
        estimated:   obs.estimated,
        distNm,
        count:       1,
        members:     [],
      })

    }

    // One alert per kind; closing it covers the obstacles it showed, not every later one of the kind.
    const alertAltFt = position.noAlt === true ? null : altFt
    const grouped = filterDismissedObstructions(dismissedRef.current, groupObstructionAlerts(found), alertAltFt, now)
      .slice(0, MAX_ALERTS)
    shownRef.current = { groups: grouped, altFt: alertAltFt }
    const sig = obstructionAlertsSig(grouped)
    if (sig !== lastSigRef.current) {
      lastSigRef.current = sig
      setAlerts(grouped)
    }
  }, [position, obstacles])

  const dismiss = useCallback((key: string) => {
    const { groups, altFt } = shownRef.current
    const group = groups.find(g => g.key === key)
    if (group) dismissObstructionGroup(dismissedRef.current, group, altFt, Date.now())
    setAlerts(prev => prev.filter(a => a.key !== key))
  }, [])

  return { alerts, dismiss, dataMissing }
}
