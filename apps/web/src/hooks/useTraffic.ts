/**
 * src/hooks/useTraffic.ts
 *
 * SSE client that connects to GET /api/traffic/stream and returns a
 * live array of TrafficTarget features suitable for a MapLibre GeoJSON source.
 *
 * Architecture (Option A — shared server-side poll):
 *  - One SSE connection per browser tab
 *  - Server polls OpenSky once per ~65 s for the whole region, broadcasts to all clients
 *  - Client dead-reckons each target's position at 1 s intervals between batches:
 *      Δt = now − time the position was measured (state posTime, mapped to
 *           this device's clock via the batch's polledAt so clock skew
 *           between server and device does not matter)
 *      d  = velocity_ms × Δt (metres)  →  converted to degrees lat/lon
 *      alt = GNSS (else pressure) altitude + vertRate_ms × Δt
 *  - Targets last seen, or last positioned, > STALE_S seconds ago are removed
 *  - No-op when traffic is not available on the server (graceful silence)
 */

import { useEffect, useRef, useState } from 'react'
import { API_BASE_URL } from '../utils/env'
import { trafficQueryString } from '@open-vfr/shared/trafficCells'
import { trafficOnGround, trafficAltitudeM } from '@open-vfr/shared/trafficState'

// ── Types exported to consumers ───────────────────────────────────────────────

export interface TrafficTarget {
  /** ICAO 24-bit transponder address (lowercase hex). */
  icao24:    string
  callsign:  string | null
  lat:       number
  lon:       number
  /** Altitude in feet: GNSS when the feed has it, else pressure altitude. */
  altFt:     number
  /** Ground speed in knots. */
  speedKts:  number
  /** True track degrees clockwise from north. */
  trackDeg:  number
  /** Vertical rate in feet per minute (+climb, −descend). */
  vertFpm:   number
  onGround:  boolean
  /** Altitude difference from ownship (feet). Positive = above. Null when no GPS fix. */
  relAltFt:  number | null
  /** ICAO ADS-B emitter category (0–19). Null if not reported. */
  category:  number | null
  /** Which upstream feed this target came from — 'opensky' (ADS-B) or 'ogn' (FLARM/glider network). */
  source:    'opensky' | 'ogn'
  /** Looked up by the server; null when unknown. */
  registration: string | null
  typeCode:  string | null
  model:     string | null
}

// ── Constants ─────────────────────────────────────────────────────────────────

/** Remove targets not seen in this many seconds. */
const STALE_S = 180

/** Wait this long after a region-set change before swapping the stream (a route edit changes it several times). */
const REGION_SETTLE_MS = 1_500

/** Retry delay after the server refused the stream (doubles up to the max). */
const STREAM_RETRY_MS = 5_000
const STREAM_RETRY_MAX_MS = 60_000

/** If no SSE message arrives within this many seconds, clear all targets (server offline). */
const WATCHDOG_S = 130

/** Longest time a target's vertical rate is extrapolated (seconds). */
const VERT_DR_MAX_S = 30

/** Earth radius in metres. */
const EARTH_R_M = 6_371_008.8

// ── Internal state vector (raw from server) ────────────────────────────────

interface RawState {
  icao24:      string
  callsign:    string | null
  lat:         number
  lon:         number
  altM:        number | null
  /** GNSS altitude metres; absent from older servers. */
  geoAltM?:    number | null
  velocityMs:  number | null
  trackDeg:    number | null
  vertRateMs:  number | null
  onGround:    boolean
  lastContact: number | null
  /** Unix seconds (server clock) the position was measured; absent from older servers. */
  posTime?:    number | null
  category:    number | null
  source:      'opensky' | 'ogn'
  /** Absent when unknown (and from older servers). */
  registration?: string
  typeCode?:   string
  model?:      string
}

interface StoredTarget {
  raw:       RawState
  /** Device-clock unix seconds when this target was last in a batch. */
  seenAt:    number
  /** Device-clock unix seconds when its position was measured. */
  posAt:     number
}

/** Gone from the feed, or its last position is too old to extrapolate. */
function isStale(stored: StoredTarget, nowS: number): boolean {
  return nowS - stored.seenAt > STALE_S || nowS - stored.posAt > STALE_S
}

// ── Dead-reckoning helper ─────────────────────────────────────────────────────

function deadReckon(stored: StoredTarget, nowS: number, ownAltFt: number | null): TrafficTarget {
  const { raw, posAt } = stored
  const dt = Math.min(STALE_S, Math.max(0, nowS - posAt))  // seconds since the position was measured

  // On ground only by the reported flag, and only while slow (see
  // trafficOnGround). This used to also count any altitude <= 0 as landed,
  // which hid low airborne traffic: pressure altitude is below 0 near the
  // coast on a high-pressure day, and a missing altitude read as 0.
  const speedKtsRaw = raw.velocityMs != null ? raw.velocityMs / 0.5144 : null
  const effectivelyOnGround = trafficOnGround(raw.onGround, speedKtsRaw)

  // GNSS altitude when known (comparable with own GPS altitude). The
  // vertical rate is extrapolated for VERT_DR_MAX_S at most: a long gap
  // with a descent rate would otherwise put the target far below where it
  // levelled off.
  const baseAltM = trafficAltitudeM(raw.altM, raw.geoAltM) ?? 0
  const altM = effectivelyOnGround
    ? baseAltM
    : baseAltM + (raw.vertRateMs ?? 0) * Math.min(dt, VERT_DR_MAX_S)
  const altFt = altM / 0.3048

  // ── Position extrapolation (airborne only) ────────────────────────────────
  let lat = raw.lat
  let lon = raw.lon
  const vel = raw.velocityMs ?? 0
  const trk = raw.trackDeg  ?? 0
  // No track (some OGN targets): leave it where it was heard instead of
  // moving it due north.
  if (vel > 0.5 && raw.trackDeg != null && !effectivelyOnGround) {
    const d = (vel * dt) / EARTH_R_M  // angular distance radians
    const trkRad = trk * Math.PI / 180
    const lat1   = lat  * Math.PI / 180
    const lon1   = lon  * Math.PI / 180
    const lat2   = Math.asin(
      Math.sin(lat1) * Math.cos(d) +
      Math.cos(lat1) * Math.sin(d) * Math.cos(trkRad),
    )
    const lon2   = lon1 + Math.atan2(
      Math.sin(trkRad) * Math.sin(d) * Math.cos(lat1),
      Math.cos(d) - Math.sin(lat1) * Math.sin(lat2),
    )
    lat = lat2 * 180 / Math.PI
    lon = lon2 * 180 / Math.PI
  }

  const speedKts = vel / 0.5144
  const vertFpm  = effectivelyOnGround ? 0 : (raw.vertRateMs ?? 0) / 0.3048 * 60
  const relAltFt = ownAltFt !== null ? Math.round(altFt - ownAltFt) : null

  return {
    icao24:   raw.icao24,
    callsign: raw.callsign,
    lat,
    lon,
    altFt:    Math.round(altFt),
    speedKts: Math.round(speedKts),
    trackDeg: Math.round(trk),
    vertFpm:  Math.round(vertFpm),
    onGround: effectivelyOnGround,
    relAltFt,
    category: raw.category,
    source:   raw.source,
    registration: raw.registration ?? null,
    typeCode: raw.typeCode ?? null,
    model:    raw.model ?? null,
  }
}

// ── Hook ──────────────────────────────────────────────────────────────────────

interface UseTrafficOptions {
  /** Current ownship GPS altitude in feet. Used to compute relative altitude labels. */
  ownAltFt?: number | null
  /** Whether traffic should be active (e.g. layer toggle). Disconnects SSE when false. */
  enabled?: boolean
  /** Region codes to stream traffic for (released-app style); ignored when `cells` is given. */
  regions?: string[]
  /**
   * 1-degree cells to stream traffic for (own position, route, view: @open-vfr/shared/trafficCells). The stream is
   * swapped only when the set changes; an empty list streams nothing.
   */
  cells?: string[]
  /** Close the stream while the tab has been hidden for HIDDEN_PAUSE_MS, reopen when it is shown again (not in flight). */
  pauseWhenHidden?: boolean
}

/** Hidden this long (tab in the background) before the stream is closed, see pauseWhenHidden. */
const HIDDEN_PAUSE_MS = 60_000

export function useTraffic(opts: UseTrafficOptions = {}): TrafficTarget[] {
  const { ownAltFt = null, enabled: enabledOpt = true, regions, cells, pauseWhenHidden = false } = opts
  // Both: a current API uses the cells, an older one the regions (trafficQueryString).
  const regionsQuery = trafficQueryString(cells, regions)
  const enabled = enabledOpt && (cells === undefined || cells.length > 0)
  const pauseWhenHiddenRef = useRef(pauseWhenHidden)
  pauseWhenHiddenRef.current = pauseWhenHidden
  // The stream URL query is read at (re)connect time; the effect below must not restart on a region change
  // (that cleared all targets and blinked the layer), see swapStreamRef.
  const regionsQueryRef = useRef(regionsQuery)
  regionsQueryRef.current = regionsQuery
  const swapStreamRef = useRef<((query: string) => void) | null>(null)

  // Ref so dead-reckoning loop always sees latest ownAlt without re-running effect
  const ownAltRef = useRef(ownAltFt)
  useEffect(() => { ownAltRef.current = ownAltFt }, [ownAltFt])

  // Map from icao24 → stored target (raw state + when seen / positioned)
  const storeRef = useRef(new Map<string, StoredTarget>())

  const [targets, setTargets] = useState<TrafficTarget[]>([])

  // Whether the server has traffic configured at all
  const availableRef = useRef<boolean | null>(null)

  useEffect(() => {
    if (!enabled) { setTargets([]); return }

    let evtSource: EventSource | null = null
    let reckTimer: ReturnType<typeof setInterval> | null = null
    let watchdogTimer: ReturnType<typeof setTimeout> | null = null
    let destroyed = false
    let openQuery: string | null = null
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    let retryMs = STREAM_RETRY_MS

    function resetWatchdog() {
      if (watchdogTimer) clearTimeout(watchdogTimer)
      watchdogTimer = setTimeout(() => {
        // No message in WATCHDOG_S seconds — server is offline; clear stale targets
        if (!destroyed) {
          storeRef.current.clear()
          setTargets([])
        }
      }, WATCHDOG_S * 1000)
    }

    // Open (or swap) the SSE stream. withCredentials:true is EventSource's OWN,
    // separate cross-origin credentials flag -- NOT the same mechanism
    // as fetch()'s credentials:'include' below, and easy to miss since
    // it doesn't share the same option name. Same requirement, same
    // reason: /api/traffic/stream is session-gated, and without this
    // the session cookie is never sent cross-origin, so the stream 401s.
    // A swap (region set changed) keeps the targets: the server sends the
    // new set's batch right on connect and the old ones go stale on their own.
    function openStream(query: string) {
      if (destroyed) return
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
      if (evtSource) evtSource.close()
      openQuery = query
      const es = new EventSource(`${API_BASE_URL}/api/traffic/stream${query}`, { withCredentials: true })
      evtSource = es
      resetWatchdog()

      es.onmessage = (ev) => {
        if (destroyed || es !== evtSource) return
        resetWatchdog()  // received a message — server is alive
        retryMs = STREAM_RETRY_MS
        try {
          const batch = JSON.parse(ev.data) as {
            polledAt: number
            states: RawState[]
          }
          const polledAt = batch.polledAt
          const store = storeRef.current
          const nowS = Date.now() / 1000

          for (const s of batch.states) {
            if (s.lat == null || s.lon == null) continue
            // The batch is rebroadcast every few seconds while an OpenSky
            // position only changes once per poll: dead-reckon from when
            // the position was measured, not from when the batch was sent.
            const ageS = Math.max(0, polledAt - (s.posTime ?? polledAt))
            store.set(s.icao24, { raw: s, seenAt: nowS, posAt: nowS - ageS })
          }

          for (const [id, stored] of store) {
            if (isStale(stored, nowS)) store.delete(id)
          }
        } catch { /* ignore malformed events */ }
      }

      es.onerror = () => {
        // readyState CONNECTING: the browser reconnects by itself -- do nothing.
        // CLOSED: the server refused the stream (401, or 429 when too many
        // streams are open) and the browser will not retry: do it ourselves,
        // with backoff. The targets stay and go stale (or the watchdog clears them).
        if (es.readyState !== EventSource.CLOSED || es !== evtSource) return
        evtSource = null
        retryTimer = setTimeout(() => openStream(regionsQueryRef.current), retryMs)
        retryMs = Math.min(retryMs * 2, STREAM_RETRY_MAX_MS)
      }
    }

    // Check availability before opening SSE
    // credentials:'include' required for the split-origin production
    // deployment (web app origin calling a separate API origin) -- this endpoint is
    // session-gated (requireSession() in apps/api/src/index.ts), and a
    // cross-origin fetch() does not send the session cookie by default.
    // Without this, the request 401s and the whole traffic layer silently
    // never appears -- indistinguishable from "server has no OpenSky
    // credentials configured" because of the graceful .catch() below.
    // A failed config request (no connection at start, a 5xx) is tried again with backoff: it used to leave the
    // layer dead until the toggle was flipped or the page reloaded.
    let configRetryMs = 5_000
    let configTimer: ReturnType<typeof setTimeout> | null = null
    let started = false
    let permanentFailure = false
    const loadConfig = () => {
      configTimer = null
      fetch(`${API_BASE_URL}/api/traffic/config`, { credentials: 'include' })
        .then(r => {
          // A 4xx (signed out, refused) will not change by asking again: no retry. Only a network failure or a 5xx is retried.
          if (r.status >= 400 && r.status < 500) { permanentFailure = true; throw new Error(`traffic config HTTP ${r.status}`) }
          if (!r.ok) throw new Error(`traffic config HTTP ${r.status}`)
          return r.json()
        })
        .then((cfg: { available: boolean; ognAvailable?: boolean }) => {
          if (destroyed || started) return
          // Either feed is enough: an OGN-only server (no OpenSky credentials)
          // still streams gliders / FLARM traffic.
          const any = cfg.available || cfg.ognAvailable === true
          availableRef.current = any
          if (!any) return  // graceful silence: no traffic feed configured
          started = true

          openStream(regionsQueryRef.current)
          swapStreamRef.current = (query) => {
            // paused (hidden tab): the current set is opened when the tab is shown again
            if (!paused && query !== openQuery) openStream(query)
          }

          // 1 s dead-reckoning render loop (not while the tab is hidden: nobody sees it, and the next tick
          // after return catches up)
          let lastShown: TrafficTarget[] = []
          reckTimer = setInterval(() => {
            if (destroyed || document.hidden) return
            const nowS  = Date.now() / 1000
            const store = storeRef.current
            const result: TrafficTarget[] = []
            for (const [, stored] of store) {
              if (isStale(stored, nowS)) continue
              result.push(deadReckon(stored, nowS, ownAltRef.current))
            }
            // Nothing before and nothing now: no new array, so no re-render of the whole map every second.
            if (result.length === 0 && lastShown.length === 0) return
            lastShown = result
            setTargets(result)
          }, 1000)
        })
        .catch(() => {
          if (destroyed || permanentFailure) return
          configTimer = setTimeout(loadConfig, configRetryMs)
          configRetryMs = Math.min(configRetryMs * 2, 60_000)
        })
    }
    loadConfig()

    // Tab in the background for a while (and not flying): close the stream -- nobody sees the targets and the server
    // keeps filtering and sending for nothing; reopen with the current set when the tab is shown again.
    let hiddenTimer: ReturnType<typeof setTimeout> | null = null
    let paused = false
    const onVisibility = () => {
      if (document.hidden) {
        if (!pauseWhenHiddenRef.current || hiddenTimer || paused) return
        hiddenTimer = setTimeout(() => {
          hiddenTimer = null
          if (destroyed || !document.hidden || !evtSource) return
          paused = true
          if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
          if (watchdogTimer) { clearTimeout(watchdogTimer); watchdogTimer = null }
          evtSource.close(); evtSource = null; openQuery = null
        }, HIDDEN_PAUSE_MS)
      } else {
        if (hiddenTimer) { clearTimeout(hiddenTimer); hiddenTimer = null }
        if (paused && started) { paused = false; openStream(regionsQueryRef.current) }
      }
    }
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      destroyed = true
      document.removeEventListener('visibilitychange', onVisibility)
      if (hiddenTimer) { clearTimeout(hiddenTimer); hiddenTimer = null }
      swapStreamRef.current = null
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
      if (watchdogTimer) { clearTimeout(watchdogTimer); watchdogTimer = null }
      if (evtSource) { evtSource.close(); evtSource = null }
      if (reckTimer) { clearInterval(reckTimer); reckTimer = null }
      if (configTimer) { clearTimeout(configTimer); configTimer = null }
      storeRef.current.clear()
      setTargets([])
    }
  }, [enabled])

  // Region set changed (route edit, own position into another country): swap the
  // stream once the set has settled, keeping the targets shown.
  useEffect(() => {
    if (!enabled) return
    const t = setTimeout(() => swapStreamRef.current?.(regionsQuery), REGION_SETTLE_MS)
    return () => clearTimeout(t)
  }, [enabled, regionsQuery])

  return targets
}
