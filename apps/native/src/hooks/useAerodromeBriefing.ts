/**
 * useAerodromeBriefing — fetches METAR/TAF (with nearest-station fallback)
 * and active NOTAMs for a single aerodrome.
 *
 * Extracted from AerodromePopup.tsx so the same wx+NOTAM fetch (and its
 * loading/error/source-station bookkeeping) can be reused by any other
 * surface that needs "this aerodrome's weather + NOTAMs" without an
 * aerodrome tap — e.g. VicinityBriefSheet.tsx's picker-driven Wx/NOTAM tabs.
 * Logic is unchanged from the original effect, just lifted out of the
 * component and parameterised.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  fetchWxResolved, type WxResolved, type WxStationCandidate,
} from '@open-vfr/shared/fetchWx'
import { fetchAmbientWx, type AmbientWx } from '@open-vfr/shared/fetchWind'
import { NotamNoIcaoError, type NotamItem } from '@open-vfr/shared/fetchNotam'
import { fetchCardNotams, nowNotamsNote } from '@open-vfr/shared/notamView'
import type { PlannedPeriod } from '@open-vfr/shared/notamPeriod'
import { useNotamView } from './useNotamView'
import { distanceNm } from '@open-vfr/shared/routeCalc'
import { loadStations, type StationRecord } from '@open-vfr/shared/wxStations'
import { API_BASE } from '../config'
import { tileDataSourceReady } from '../utils/geoJsonCache'
import { authHeaders } from '../utils/authClient'

// Fallback search radius -- same as AerodromePopup's, wide enough to reach a
// towered/AWOS-equipped aerodrome from a small grass strip.
const WX_FALLBACK_MAX_NM = 100

export interface AerodromeBriefing {
  /** METAR/TAF, own icao auto-falling back to the nearest reporting
   *  station -- null while loading. */
  wx:           WxResolved | null
  wxLoading:    boolean
  /** Human name of the fallback station (wx.sourceIcao), when different
   *  from the requested icao. */
  wxSourceName: string | null
  /** Open-Meteo ambient reading (wind/temp/cloud/pressure/precip) at this
   *  aerodrome's own coordinates -- always fetched regardless of METAR
   *  availability, so the Weather station tab is ready the instant it's
   *  selected. Null while loading, no coordinates, or on fetch failure. */
  ambientWx:    AmbientWx | null
  /** Its own NOTAMs in force now or starting within NOTAM_AHEAD_H hours: for what a card says about now (closure, ATC hints). */
  nowNotams:    NotamItem[]
  /** The list for now failed while the one shown is fine: what to say beside the closure line. */
  nowNote:      string | null
  /** The planned period `notams` is for; null = now. */
  notamPeriod:  PlannedPeriod | null
  /** The list to show: now, or the planned flight's. Fresh list, or after a failed request the last good list for this aerodrome (see notamFetchedAt). */
  notams:       NotamItem[]
  notamLoading: boolean
  /** The weather / NOTAM request itself failed (no connection, server down) -- distinct from "nothing to report". */
  wxFetchFailed:    boolean
  notamFetchFailed: boolean
  /** When the NOTAM list shown was fetched (ms epoch); null when none has arrived. */
  notamFetchedAt:   number | null
  /** Asks for the NOTAMs again ("try again"); the list on screen stays meanwhile. */
  retryNotams:      () => void
  /** The aerodrome has no ICAO code: the NOTAM lookup does not apply (not an outage). */
  notamNoIcao:      boolean
}

export function useAerodromeBriefing(icao: string | null, lat?: number, lng?: number): AerodromeBriefing {
  const [wx, setWx] = useState<WxResolved | null>(null)
  const [wxLoading, setWxLoading] = useState(true)
  const [wxSourceName, setWxSourceName] = useState<string | null>(null)
  const [ambientWx, setAmbientWx] = useState<AmbientWx | null>(null)
  const [notams, setNotams] = useState<NotamItem[]>([])
  const [nowNotams, setNowNotams] = useState<NotamItem[]>([])
  const [nowNote, setNowNote] = useState<string | null>(null)
  const { shown: notamPeriod } = useNotamView()
  const [notamLoading, setNotamLoading] = useState(true)
  const [wxFetchFailed, setWxFetchFailed] = useState(false)
  const [notamFetchFailed, setNotamFetchFailed] = useState(false)
  const [notamFetchedAt, setNotamFetchedAt] = useState<number | null>(null)
  const [notamRetry, setNotamRetry] = useState(0)
  const [notamNoIcao, setNotamNoIcao] = useState(false)

  useEffect(() => {
    if (!icao) return
    const ac = new AbortController()
    setWx(null); setWxLoading(true); setWxSourceName(null); setAmbientWx(null)
    setWxFetchFailed(false)

    // Weather station (Open-Meteo) tier -- proxied directly at the nginx
    // level (see AGENTS.md's Server API Security Baseline note), no auth
    // needed, fetched independently of the METAR/NOTAM auth-gated calls
    // below so it's ready the instant it's selected.
    if (lat != null && lng != null) {
      fetchAmbientWx(lat, lng, API_BASE, ac.signal)
        .then((data) => { if (!ac.signal.aborted) setAmbientWx(data) })
        .catch((err) => { if (!ac.signal.aborted && (err as Error).name !== 'AbortError') { setWxFetchFailed(true) /* ambientWx stays null */ } })
    }

    // Every answer is checked against the abort: after an aerodrome change the previous request must neither
    // set its weather nor end the loading state of the new one (wxLoading false while the new answer is still
    // on its way made the cards auto-pick the Weather station tab and never switch back to METAR).
    authHeaders().then((headers) => {
      if (ac.signal.aborted) return
      const wxPromise = lat != null && lng != null
        ? tileDataSourceReady('aerodromes').then(loadStations)
            .catch(() => [] as StationRecord[])
            .then((stations) => {
              const candidates: WxStationCandidate[] = stations
                .filter((s) => s.icao !== icao)
                .map((s) => ({ icao: s.icao, distNm: distanceNm({ lat, lng }, { lat: s.lat, lng: s.lng }) }))
                .filter((c) => c.distNm <= WX_FALLBACK_MAX_NM)
                .sort((a, b) => a.distNm - b.distNm)
              const nameByIcao = new Map(stations.map((s) => [s.icao, s.name]))
              return fetchWxResolved(icao, lat, lng, candidates, API_BASE, ac.signal, headers)
                .then((data) => {
                  if (ac.signal.aborted) return
                  if (data.fetchFailed) setWxFetchFailed(true)
                  setWx(data)
                  setWxSourceName(data.sourceIcao !== icao ? (nameByIcao.get(data.sourceIcao) ?? null) : null)
                })
            })
        // No coordinates -- can't do a nearest-station search, just fetch
        // the aerodrome's own report.
        : fetchWxResolved(icao, 0, 0, [], API_BASE, ac.signal, headers)
            .then((data) => { if (ac.signal.aborted) return; if (data.fetchFailed) setWxFetchFailed(true); setWx(data) })

      wxPromise
        .catch((err) => { if ((err as Error).name !== 'AbortError') { /* leave wx null -- "no data" state */ } })
        .finally(() => { if (!ac.signal.aborted) setWxLoading(false) })
    }).catch(() => { if (!ac.signal.aborted) setWxLoading(false) })

    return () => ac.abort()
  }, [icao, lat, lng])

  // NOTAMs: own effect so "Try again" asks for them alone. A failure is never an empty list: it is marked failed and
  // keeps the last good list for this aerodrome with its time (fetchAerodromeNotamsState).
  const notamIcaoRef = useRef<string | null>(null)
  const notamPeriodRef = useRef(notamPeriod)
  useEffect(() => {
    if (!icao) return
    if (notamIcaoRef.current !== icao) {
      notamIcaoRef.current = icao
      setNotams([]); setNowNotams([]); setNowNote(null); setNotamFetchFailed(false); setNotamFetchedAt(null); setNotamNoIcao(false)
    }
    // A list for another time is not shown under this one while the new one loads.
    if (notamPeriodRef.current !== notamPeriod) { notamPeriodRef.current = notamPeriod; setNotams([]) }
    const ac = new AbortController()
    setNotamLoading(true)
    authHeaders()
      .then((headers) => fetchCardNotams(icao, notamPeriod, API_BASE, ac.signal, headers))
      .then((card) => {
        const { now, shown: st } = card
        if (ac.signal.aborted) return          // an answer for the previous aerodrome must never be listed under this one
        setNowNotams(now.notams); setNowNote(nowNotamsNote(card)); setNotams(st.notams); setNotamFetchFailed(st.unavailable); setNotamFetchedAt(st.fetchedAt)
        setNotamLoading(false)
      })
      .catch((err) => {
        if (ac.signal.aborted || (err as Error).name === 'AbortError') return
        if (err instanceof NotamNoIcaoError) setNotamNoIcao(true)
        else setNotamFetchFailed(true)  // a failure before the request (auth headers): nothing loaded
        setNotamLoading(false)
      })
    return () => ac.abort()
  }, [icao, notamRetry, notamPeriod])
  const retryNotams = useCallback(() => setNotamRetry((n) => n + 1), [])

  return { wx, wxLoading, wxSourceName, ambientWx, notams, nowNotams, nowNote, notamPeriod, notamLoading, wxFetchFailed, notamFetchFailed, notamFetchedAt, retryNotams, notamNoIcao }
}
