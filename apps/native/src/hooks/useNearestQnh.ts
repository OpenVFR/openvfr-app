/**
 * useNearestQnh — auto-derives current QNH via inverse-distance-weighted
 * interpolation across nearby aerodromes' METARs, rather than trusting a
 * single nearest station's reading (see @open-vfr/shared/qnhInterpolation
 * for why: closer stations count more, but every station in range still
 * contributes, smoothing out one station's local pressure noise). This goes
 * one step further than a simple nearest-station lookup.
 *
 * Reuses the existing aerodrome proximity + METAR fetch machinery
 * (utils/tileDerived's per-URL cache, fetchWx/decodeMetar
 * from @open-vfr/shared) rather than duplicating either.
 *
 * Throttled the same way useTerrainElevation is — no need to re-fetch on
 * every 1 Hz GPS tick, only when the aircraft has moved meaningfully or
 * enough time has passed for METARs to plausibly have updated.
 */

import { METAR_WIND_MAX_AGE_MS } from '@open-vfr/shared/wxFormat'
import { useEffect, useRef, useState } from 'react'
import { fetchWx, decodeMetar } from '@open-vfr/shared/fetchWx'
import { interpolateQnh, type QnhReading } from '@open-vfr/shared/qnhInterpolation'
import { qnhTokenToHpa, isQnhResultStale } from '@open-vfr/shared/qnhResolve'
import { distanceNm } from '../utils/routeCalc'
import { API_BASE } from '../config'
import { createSafetyTileDerived, useTileDerived } from '../utils/tileDerived'
import { authHeaders } from '../utils/authClient'
import type { GpsPosition } from '../utils/gpsTypes'

const MIN_MOVE_NM     = 5      // re-evaluate nearby aerodromes after this much movement
const MIN_INTERVAL_MS = 10 * 60_000  // …or after 10 minutes, whichever first (METARs update ~hourly)
const CANDIDATE_COUNT = 6      // fetch METARs for up to N nearest aerodromes concurrently
const MAX_RADIUS_NM   = 150    // stations farther than this contribute negligibly anyway (1/d weighting) — skip the fetch entirely

export type NearestQnhResult = {
  qnhHpa: number | null
  /** Nearest contributing station, for the primary UI label. */
  stationIcao: string | null
  /** All stations that contributed to the interpolated value, nearest-first. */
  stations: string[]
}

interface CachedAerodrome {
  icao: string
  lat:  number
  lng:  number
}

// Derived per versioned URL (utils/tileDerived): a new file version or another country loads again.
const loadAerodromes = createSafetyTileDerived('aerodromes', (fc): CachedAerodrome[] => {
  const arr: CachedAerodrome[] = []
  for (const f of fc.features) {
    if (f.geometry.type !== 'Point') continue
    const p    = f.properties as Record<string, unknown>
    const icao = String(p.icao ?? '')
    if (!icao) continue
    const [lng, lat] = (f.geometry as GeoJSON.Point).coordinates
    arr.push({ icao, lat, lng })
  }
  return arr
})
/** After a refresh that produced no reading: try again after this long, not after the full interval. */
const RETRY_AFTER_FAILURE_MS = 120_000

const NO_AERODROMES: CachedAerodrome[] = []

const EMPTY_RESULT: NearestQnhResult = { qnhHpa: null, stationIcao: null, stations: [] }

export function useNearestQnh(position: GpsPosition | null, enabled: boolean): NearestQnhResult {
  const aerodromes = useTileDerived(loadAerodromes, enabled) ?? NO_AERODROMES
  const [result, setResult] = useState<NearestQnhResult>(EMPTY_RESULT)
  const lastFetchRef = useRef<{ lat: number; lng: number; at: number } | null>(null)
  const inFlightRef  = useRef(false)
  const resultMetaRef = useRef<{ lat: number; lng: number; at: number } | null>(null)


  useEffect(() => {
    if (!enabled || !position || aerodromes.length === 0) return

    const last = lastFetchRef.current
    const now  = Date.now()
    if (last) {
      const movedNm = distanceNm({ lat: last.lat, lng: last.lng }, { lat: position.lat, lng: position.lng })
      if (movedNm < MIN_MOVE_NM && (now - last.at) < MIN_INTERVAL_MS) return
    }
    if (inFlightRef.current) return
    inFlightRef.current = true
    lastFetchRef.current = { lat: position.lat, lng: position.lng, at: now }

    const pos = { lat: position.lat, lng: position.lng }
    const nearest = [...aerodromes]
      .map(a => ({ ...a, distNm: distanceNm(pos, { lat: a.lat, lng: a.lng }) }))
      .filter(a => a.distNm <= MAX_RADIUS_NM)
      .sort((a, b) => a.distNm - b.distNm)
      .slice(0, CANDIDATE_COUNT)

    // Nothing came back: the throttle window was counted as used, which left the altitude on an uncalibrated QNH
    // for the whole window (up to MIN_INTERVAL_MS). Ask again after RETRY_AFTER_FAILURE_MS instead.
    const retrySoon = () => {
      const l = lastFetchRef.current
      // Moves the start of the throttle window back, so that only RETRY_AFTER_FAILURE_MS of it is left.
      if (l) l.at = Math.min(l.at, Date.now() - (MIN_INTERVAL_MS - RETRY_AFTER_FAILURE_MS))
    }
    const dropStale = () => {
      const meta = resultMetaRef.current
      if (meta && isQnhResultStale(Date.now() - meta.at, distanceNm({ lat: meta.lat, lng: meta.lng }, pos))) {
        resultMetaRef.current = null
        setResult(EMPTY_RESULT)
      }
    }

    const refresh = async () => {
      const headers = await authHeaders()
      let oldestObsMs = Date.now()
      const settled = await Promise.allSettled(
        nearest.map(async (candidate): Promise<QnhReading | null> => {
          const wx = await fetchWx(candidate.icao, API_BASE, undefined, headers)
          if (!wx.metar) return null
          const decoded = decodeMetar(wx.metar)
          if (!decoded.qnh) return null
          const hpa = qnhTokenToHpa(decoded.qnh)
          if (hpa == null) return null
          // The report's own time, not when it was fetched: the server hands out reports up to a few hours old.
          if (decoded.obsMs == null || Date.now() - decoded.obsMs > METAR_WIND_MAX_AGE_MS) return null
          oldestObsMs = Math.min(oldestObsMs, decoded.obsMs)
          return { icao: candidate.icao, distNm: candidate.distNm, qnhHpa: hpa }
        }),
      )

      const readings: QnhReading[] = []
      for (const s of settled) {
        if (s.status === 'fulfilled' && s.value) readings.push(s.value)
      }

      const interpolated = interpolateQnh(readings)
      if (!interpolated) {
        // No usable readings: keep a recent, nearby result (stale-but-recent
        // beats flapping to null), but drop one that is old or far away.
        dropStale()
        retrySoon()
        return
      }
      resultMetaRef.current = { lat: pos.lat, lng: pos.lng, at: oldestObsMs }

      setResult({
        // Whole hPa, as an altimeter is set: the distance-weighted value would
        // otherwise creep by fractions of a hPa as the aircraft moves and keep
        // restarting the vertical-speed filters (qnhStepNeedsReset).
        qnhHpa:      Math.round(interpolated.qnhHpa),
        stationIcao: interpolated.stations[0] ?? null,
        stations:    interpolated.stations,
      })
    }
    // authHeaders()/network failure keeps the previous result and retries on
    // the next throttle window; the in-flight flag is always released, or no
    // further QNH refresh would ever run.
    refresh().catch(() => { dropStale(); retrySoon() }).finally(() => { inFlightRef.current = false })
  }, [position, aerodromes, enabled])

  return result
}
