/**
 * QNH near a point from the METARs of the nearest aerodromes (inverse-distance
 * weighted, @open-vfr/shared/qnhInterpolation), for placing flight-level
 * airspace limits in the 3D view. Only while `enabled`; asks again after the
 * point has moved REFETCH_NM or after REFETCH_MS. null when nothing usable
 * came back (signed out, offline, no METAR station near): the 3D view then
 * draws flight levels on standard pressure and says so.
 */
import { useEffect, useRef, useState } from 'react'
import { fetchWx, decodeMetar } from '@open-vfr/shared/fetchWx'
import { interpolateQnh, type QnhReading } from '@open-vfr/shared/qnhInterpolation'
import { qnhTokenToHpa } from '@open-vfr/shared/qnhResolve'
import { loadCountryGeojson } from '@open-vfr/shared/countryData'
import { localDistanceM } from '@open-vfr/shared/scene3d/mercator'
import { API_BASE_URL } from '../utils/env'

const REFETCH_NM = 25
const REFETCH_MS = 30 * 60_000
/** A refresh that finds nothing (offline in flight) keeps the last QNH this long: nearer the truth than standard pressure. */
const KEEP_MS = 2 * 60 * 60_000
/** The aerodrome list could not be loaded: again after this. */
const RETRY_MS = 60_000
const CANDIDATES = 4
const MAX_NM = 80
const M_PER_NM = 1852

export interface QnhNear { qnhHpa: number; stations: string[] }

/** A QNH with where and when it was asked for. */
export interface QnhAnswer { qnh: QnhNear; lat: number; lng: number; at: number }

/** What counts after a request: its answer; without one the previous QNH while that is still near and recent; else null. */
export function nextQnh(old: QnhAnswer | null, q: QnhNear | null, lat: number, lng: number, now: number): QnhAnswer | null {
  if (q) return { qnh: q, lat, lng, at: now }
  return old && now - old.at < KEEP_MS && localDistanceM(old.lng, old.lat, lng, lat) < MAX_NM * M_PER_NM ? old : null
}

async function qnhNear(lat: number, lng: number, signal: AbortSignal): Promise<QnhNear | null> {
  const fc = await loadCountryGeojson('aerodromes')
  if (signal.aborted) return null
  const near = fc.features
    .filter((f) => f.geometry?.type === 'Point' && /^[A-Z]{4}$/.test(String(f.properties?.icao ?? '')))
    .map((f) => {
      const [x, y] = (f.geometry as GeoJSON.Point).coordinates as [number, number]
      return { icao: String(f.properties!.icao), distNm: localDistanceM(lng, lat, x, y) / M_PER_NM }
    })
    .filter((a) => a.distNm <= MAX_NM)
    .sort((a, b) => a.distNm - b.distNm)
    .slice(0, CANDIDATES)
  const got = await Promise.allSettled(near.map(async (a): Promise<QnhReading | null> => {
    const wx = await fetchWx(a.icao, API_BASE_URL, signal)
    const tok = wx.metar ? decodeMetar(wx.metar).qnh : null
    const hpa = tok ? qnhTokenToHpa(tok) : null
    return hpa == null ? null : { icao: a.icao, distNm: a.distNm, qnhHpa: hpa }
  }))
  const q = interpolateQnh(got.flatMap((r) => (r.status === 'fulfilled' && r.value ? [r.value] : [])))
  return q ? { qnhHpa: Math.round(q.qnhHpa * 10) / 10, stations: q.stations } : null
}

/** `settled`: the first request has been answered, with or without a QNH. */
export function useQnhNear(point: { lat: number; lng: number } | null, enabled: boolean): { qnh: QnhNear | null; settled: boolean } {
  const [res, setRes] = useState<QnhAnswer | null>(null)
  const [settled, setSettled] = useState(false)
  const [tick, setTick] = useState(0)
  /** The request that still counts: a move within REFETCH_NM or a tick before REFETCH_MS keeps it. */
  const last = useRef<{ lat: number; lng: number; at: number } | null>(null)
  const lat = point ? Math.round(point.lat * 20) / 20 : null
  const lng = point ? Math.round(point.lng * 20) / 20 : null
  useEffect(() => {
    if (!enabled || lat == null || lng == null) return
    let timer = 0
    const again = (ms: number) => { timer = window.setTimeout(() => setTick((t) => t + 1), ms) }
    const l = last.current
    const age = l ? Date.now() - l.at : Infinity
    if (l && age < REFETCH_MS && localDistanceM(l.lng, l.lat, lng, lat) < REFETCH_NM * M_PER_NM) {
      again(REFETCH_MS - age)
      return () => clearTimeout(timer)
    }
    last.current = { lat, lng, at: Date.now() }
    const ac = new AbortController()
    let done = false
    qnhNear(lat, lng, ac.signal).then((q) => {
      if (ac.signal.aborted) return
      done = true
      setRes((old) => nextQnh(old, q, lat, lng, Date.now()))
      setSettled(true)
      // Nothing usable: also asked again on the next move instead of only after the interval.
      if (!q) last.current = null
      again(REFETCH_MS)
    }, (err) => {
      if (ac.signal.aborted) return
      console.warn('[3d] QNH: aerodromes not loaded', err)
      done = true
      last.current = null
      setRes((old) => nextQnh(old, null, lat, lng, Date.now()))
      setSettled(true)
      again(RETRY_MS)
    })
    // Cut short by a move: the next run must fetch, not count this one as done.
    return () => { ac.abort(); clearTimeout(timer); if (!done) last.current = null }
  }, [enabled, lat, lng, tick])
  return { qnh: enabled ? res?.qnh ?? null : null, settled }
}
