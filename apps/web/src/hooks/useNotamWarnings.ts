/**
 * useNotamWarnings — proactive penetration alerts for regional NOTAM circles.
 *
 * Mirrors useAirspaceWarnings.ts's design exactly, but for the ad-hoc
 * circles built from each FIR-wide NOTAM's own coordinates+radius (see
 * useRegionalNotams.ts) instead of se-airspace.geojson polygons:
 *   1. Checks if the aircraft is currently INSIDE any NOTAM circle
 *      (distance from centre <= radius).
 *   2. Projects the aircraft forward by lookaheadMin minutes and samples
 *      points along that path, same rationale as useAirspaceWarnings
 *      (catches narrow/small circles the endpoint alone would miss).
 *
 * Simplification vs. useAirspaceWarnings: no vertical-closure logic. NMS-API
 * NOTAM records do carry minimumFl/maximumFl, but apps/api/src/notam.ts does
 * not currently capture them on NotamItem (only lat/lon/radiusNm) -- treat
 * every NOTAM circle as relevant at any altitude for now (reasonable default
 * for restricted/danger areas, which are usually SFC-unlimited anyway; a
 * genuinely altitude-limited NOTAM would currently over-warn rather than
 * silently under-warn, the safer direction to be wrong in). Revisit if
 * minimumFl/maximumFl get captured server-side later.
 *
 * Takes the already-fetched regional NOTAMs as input (from
 * useRegionalNotams()) rather than fetching independently -- that hook
 * already polls the live, session-gated /api/notam/regional endpoint;
 * duplicating the fetch here would just double the request rate for no
 * benefit, unlike useAirspaceWarnings's static-file fetch (cheap, cached).
 */

import { useState, useEffect, useRef, useCallback } from 'react'
import type { GpsPosition } from '../utils/gpsTypes'
import type { NotamItem } from '@open-vfr/shared/fetchNotam'
import { notamTitle } from '@open-vfr/shared/notamQCode'
import { lookaheadPath } from '@open-vfr/shared/lookahead'
import { notamsInWindow } from '@open-vfr/shared/notamMapLayers'
import { pointInNotamArea, hasNotamArea } from '@open-vfr/shared/notamTextGeometry'

const LOOKAHEAD_MIN_SPEED = 60
const DISMISS_REARM_MS    = 5 * 60_000
export const DEFAULT_NOTAM_LOOKAHEAD_MIN = 5

export type NotamAlert = {
  /** Stable identifier: NOTAM's nmsId, NOT its display id (used as React
   *  key + dismiss token) -- different issuing authorities reuse the same
   *  published NOTAM number, confirmed live (a German and an unrelated
   *  Italian NOTAM both published as "M3011/26"), so the display id alone
   *  isn't unique enough for dismiss-state tracking. */
  key:      string
  notamId:  string
  text:     string
  /** Circle radius; null for a polygon area. */
  radiusNm: number | null
  /** True = aircraft is currently inside; false = lookahead penetration. */
  inside:   boolean
}

export function useNotamWarnings(
  position: GpsPosition | null,
  regionalNotams: NotamItem[],
  lookaheadMin: number = DEFAULT_NOTAM_LOOKAHEAD_MIN,
): {
  alerts:  NotamAlert[]
  dismiss: (key: string) => void
} {
  const [alerts, setAlerts] = useState<NotamAlert[]>([])
  const dismissedRef = useRef<Map<string, number>>(new Map())

  useEffect(() => {
    if (!position || regionalNotams.length === 0) {
      setAlerts([])
      return
    }

    const { lat, lng, speedKts, trackDeg } = position
    const now = Date.now()

    const speedForLook = Math.max(speedKts, LOOKAHEAD_MIN_SPEED)
    const lookDistNm   = (lookaheadMin / 60) * speedForLook
    const aheadSamples = lookaheadPath(lat, lng, trackDeg, lookDistNm)

    const found: NotamAlert[] = []

    // In force now or by the time the aircraft gets there: the list also holds NOTAMs that start later.
    for (const n of notamsInWindow(regionalNotams, now, now + lookaheadMin * 60_000)) {
      // Polygon (from the NOTAM text) when there is one, else the circle.
      if (!hasNotamArea(n)) continue

      const key = n.nmsId
      const dismissedAt = dismissedRef.current.get(key)
      if (dismissedAt !== undefined && now - dismissedAt < DISMISS_REARM_MS) continue

      const insideCurrent = pointInNotamArea(lat, lng, n)
      const insideAhead   = !insideCurrent &&
        aheadSamples.some(p => pointInNotamArea(p.lat, p.lng, n))

      if (insideCurrent || insideAhead) {
        found.push({
          key,
          notamId:  notamTitle(n),
          text:     n.text,
          radiusNm: n.polygon ? null : n.radiusNm,
          inside:   insideCurrent,
        })
      }
    }

    // Inside-now first, matching useAirspaceWarnings's sort priority.
    found.sort((a, b) => (a.inside === b.inside ? 0 : a.inside ? -1 : 1))
    setAlerts(found)
  }, [position, regionalNotams, lookaheadMin])

  const dismiss = useCallback((key: string) => {
    dismissedRef.current.set(key, Date.now())
    setAlerts(prev => prev.filter(a => a.key !== key))
  }, [])

  return { alerts, dismiss }
}
