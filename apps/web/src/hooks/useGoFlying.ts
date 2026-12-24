/**
 * useGoFlying — unified hook for real GPS and keyboard-driven simulation.
 *
 * GPS mode:   wraps navigator.geolocation.watchPosition; requests Wake Lock.
 * Sim mode:   runs a 200 ms setInterval tick loop; keyboard arrow keys steer;
 *             Q key advances 1 NM; drag-to-reposition is handled in MapView
 *             via the exported `teleport()` callback.
 *
 * Both modes return the same GpsPosition shape so consumers are agnostic.
 */

import { useState, useEffect, useRef, useCallback } from 'react'
import type { GpsPosition, FlyingMode } from '../utils/gpsTypes'
import { gpsAltitudeToMslM } from '@open-vfr/shared/gpsAltitude'
import { GPS_LOST_AFTER_MS } from '@open-vfr/shared/gpsPolicy'
import { gpsAltitudeReference } from '@open-vfr/shared/gpsAltitudeReference'

// The Geolocation API reports altitude above the WGS-84 ellipsoid; on Android
// browsers that is Android's own value, 60-125 ft above sea level over the
// Nordics. iOS Safari reports altitude above mean sea level. The platform
// default is set at startup (main.tsx) and verified on the ground
// (@open-vfr/shared/gpsAltitudeReference); read per fix.
import { bearingDeg, distanceNm, advancePosition } from '../utils/routeCalc'
import type { RouteWaypoint } from '../utils/routeCalc'

// ── Simulation helpers ──────────────────────────────────────────────────────

// ── Sim state (all mutable, lives in a ref) ─────────────────────────────────

type SimState = {
  lat:       number
  lng:       number
  altFt:     number
  speedKts:  number
  trackDeg:  number
  /** Click-to-navigate target; cleared when aircraft arrives within 0.1 NM. */
  targetLat: number | null
  targetLng: number | null
}

// ── Hook ────────────────────────────────────────────────────────────────────

// ── Geolocation fix → GpsPosition ──

type FixCoords = Pick<GeolocationCoordinates, 'latitude' | 'longitude' | 'altitude' | 'altitudeAccuracy' | 'speed' | 'heading' | 'accuracy'>

const finite = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v)

/**
 * One Geolocation fix as a GpsPosition. A value the browser does not know is
 * null by the spec, but engines also report NaN (heading while stationary,
 * speed on some): a non-finite value counts as missing, so it is flagged
 * (noSpeed / noAlt) instead of reaching the flight log, the alerts and the
 * profile as NaN, which compares false with every threshold.
 */
export function gpsFixToPosition(c: FixCoords, reference: Parameters<typeof gpsAltitudeToMslM>[3]): GpsPosition {
  // null = no altitude (none reported, or ellipsoidal where the geoid is unknown): never an uncorrected value.
  const mslM = finite(c.altitude) ? gpsAltitudeToMslM(c.altitude, c.latitude, c.longitude, reference) : null
  return {
    lat:      c.latitude,
    lng:      c.longitude,
    altFt:    mslM == null ? 0 : mslM * 3.28084,
    ...(mslM == null ? { noAlt: true as const } : {}),
    ...(finite(c.altitude) ? { rawAltM: c.altitude } : {}),
    ...(finite(c.altitudeAccuracy) ? { altAccuracyM: c.altitudeAccuracy } : {}),
    speedKts: finite(c.speed) ? c.speed * 1.94384 : 0,
    ...(!finite(c.speed) ? { noSpeed: true as const } : {}),
    trackDeg: finite(c.heading) ? c.heading : 0,
    accuracy: c.accuracy,
  }
}

export type UseGoFlyingReturn = {
  mode:     FlyingMode
  position: GpsPosition | null
  /** Real GPS only: no fix for a while (signal lost, or a transient error). `position` is then the last known fix, not live. */
  gpsLost:  boolean
  /** Start real GPS (falls back to sim offer on error via onGpsError callback). */
  startGps: (onError?: () => void) => void
  /** Start keyboard simulation. `initialPos` defaults to first route waypoint or Stockholm.
   *  `initialSpeedKts` defaults to 90 if not provided (e.g. no aircraft profile selected). */
  startSim: (initialPos?: { lat: number; lng: number }, initialSpeedKts?: number) => void
  stop:     () => void
  /** Sim-only: teleport aircraft to a new position (used for drag-to-reposition). */
  teleport: (lat: number, lng: number) => void
  /** Sim-only: set a click-to-navigate target; aircraft will steer and fly towards it. */
  setSimTarget: (lat: number, lng: number) => void
}

export function useGoFlying(routeWaypoints: RouteWaypoint[]): UseGoFlyingReturn {
  const [mode,     setMode]     = useState<FlyingMode>('off')
  const [position, setPosition] = useState<GpsPosition | null>(null)
  const [gpsLost,  setGpsLost]  = useState(false)
  const lastFixAtRef = useRef(0)
  /** Wake lock wanted (GPS flying on): re-acquired when the tab becomes visible again, released at once if it arrives after stop. */
  const wantLockRef = useRef(false)

  // All sim state lives here — no React renders per-tick, only on position change
  const simRef      = useRef<SimState | null>(null)
  const keysDownRef = useRef(new Set<string>())

  // Cleanup handles
  const watchIdRef  = useRef<number | null>(null)
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const wakeLockRef = useRef<WakeLockSentinel | null>(null)
  /** The GPS-lost watchdog: its own timer, apart from the simulator's tick (`intervalRef`). */
  const lostTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // Stable refs to avoid stale closures in callbacks
  const modeRef       = useRef<FlyingMode>('off')
  const routeWpRef    = useRef<RouteWaypoint[]>(routeWaypoints)

  useEffect(() => { modeRef.current    = mode }, [mode])
  useEffect(() => { routeWpRef.current = routeWaypoints }, [routeWaypoints])

  // ── Cleanup helper (pure side effects, no state updates) ─────────────────
  const doCleanup = useCallback(() => {
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current)
      watchIdRef.current = null
    }
    if (intervalRef.current !== null) {
      clearInterval(intervalRef.current)
      intervalRef.current = null
    }
    if (lostTimerRef.current !== null) { clearInterval(lostTimerRef.current); lostTimerRef.current = null }
    wantLockRef.current = false
    wakeLockRef.current?.release().catch(() => {})
    wakeLockRef.current = null
    simRef.current = null
    keysDownRef.current.clear()
  }, [])

  // ── Wake Lock ─────────────────────────────────────────────────────────────
  const acquireWakeLock = useCallback(async () => {
    if (!('wakeLock' in navigator)) return
    wantLockRef.current = true
    try {
      const lock = await (navigator as Navigator & {
        wakeLock: { request: (type: string) => Promise<WakeLockSentinel> }
      }).wakeLock.request('screen')
      // stop() ran while the request was pending: nobody would ever release this one.
      if (!wantLockRef.current) { lock.release().catch(() => {}); return }
      wakeLockRef.current?.release().catch(() => {})
      wakeLockRef.current = lock
    } catch { /* denied or not supported — continue without it */ }
  }, [])

  // The browser drops the lock when the tab is hidden: ask again when it is back while a flight is on.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible' && wantLockRef.current && wakeLockRef.current?.released !== false) void acquireWakeLock()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [acquireWakeLock])

  // ── Stop ──────────────────────────────────────────────────────────────────
  const stop = useCallback(() => {
    doCleanup()
    setMode('off')
    setPosition(null)
    setGpsLost(false)
  }, [doCleanup])

  // ── Real GPS ──────────────────────────────────────────────────────────────
  const startGps = useCallback((onError?: () => void) => {
    doCleanup()
    setMode('gps')
    setGpsLost(false)
    lastFixAtRef.current = Date.now()
    void acquireWakeLock()
    // A receiver that goes quiet sends no error at all: judge by the age of the last fix.
    lostTimerRef.current = setInterval(() => {
      if (Date.now() - lastFixAtRef.current > GPS_LOST_AFTER_MS) setGpsLost(true)
    }, 2000)

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        lastFixAtRef.current = Date.now()
        setGpsLost(false)
        // A fix without a heading keeps the last one: 0 would point the look-ahead alerts north.
        setPosition(prev => {
          const next = gpsFixToPosition(pos.coords, gpsAltitudeReference())
          return !finite(pos.coords.heading) && prev ? { ...next, trackDeg: prev.trackDeg } : next
        })
      },
      (err) => {
        // A timeout or a missing fix is transient (tunnel, hangar, a moment of poor sky): the watch keeps
        // running and delivers again, and ending the mode here would also close the flight log. Only a
        // refused permission is final.
        if (err.code !== 1 /* PERMISSION_DENIED */) { setGpsLost(true); return }
        doCleanup()
        setMode('off')
        setPosition(null)
        setGpsLost(false)
        onError?.()
      },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 },
    )
    watchIdRef.current = watchId
  }, [doCleanup, acquireWakeLock])

  // ── Simulation ────────────────────────────────────────────────────────────
  const startSim = useCallback((initialPos?: { lat: number; lng: number }, initialSpeedKts?: number) => {
    doCleanup()

    const wps        = routeWpRef.current
    const startPos   = initialPos ?? wps[0] ?? { lat: 59.33, lng: 18.07 }
    // Point toward the second waypoint if available, else north
    const startTrack = wps.length >= 2 ? bearingDeg(wps[0], wps[1]) : 0
    const speed      = initialSpeedKts ?? 90

    simRef.current = {
      lat:       startPos.lat,
      lng:       startPos.lng,
      altFt:     1000,
      speedKts:  speed,
      trackDeg:  startTrack,
      targetLat: null,
      targetLng: null,
    }

    setMode('sim')
    void acquireWakeLock()

    // Emit initial position immediately so the aircraft icon appears
    setPosition({
      lat:      startPos.lat,
      lng:      startPos.lng,
      altFt:    1000,
      speedKts: speed,
      trackDeg: startTrack,
      accuracy: 0,
    })

    // 5 Hz tick loop
    const TICK_MS  = 200
    const TICK_S   = TICK_MS / 1000

    const tick = () => {
      const s    = simRef.current
      if (!s) return
      const keys = keysDownRef.current

      const TURN_DEG_S  = 3    // turn rate °/s
      const SPEED_KTS_S = 2    // acceleration kts/s
      const ALT_FT_S    = 200  // climb/descent rate ft/s

      // ── Click-to-navigate: steer toward target (overrides keyboard turn) ─
      if (s.targetLat !== null && s.targetLng !== null) {
        const distToTarget = distanceNm(s, { lat: s.targetLat, lng: s.targetLng })
        if (distToTarget < 0.1) {
          s.targetLat = null
          s.targetLng = null
        } else {
          const targetBrg = bearingDeg(s, { lat: s.targetLat, lng: s.targetLng })
          const diff       = ((targetBrg - s.trackDeg + 540) % 360) - 180  // −180..+180
          const maxTurn    = TURN_DEG_S * TICK_S
          s.trackDeg = (s.trackDeg + Math.max(-maxTurn, Math.min(maxTurn, diff)) + 360) % 360
        }
      }

      // ── Apply held-key effects ──────────────────────────────────────────
      if (keys.has('ArrowLeft'))                s.trackDeg = (s.trackDeg - TURN_DEG_S * TICK_S + 360) % 360
      if (keys.has('ArrowRight'))               s.trackDeg = (s.trackDeg + TURN_DEG_S * TICK_S)       % 360
      if (keys.has('ArrowUp'))                  s.speedKts = Math.min(300, s.speedKts + SPEED_KTS_S * TICK_S)
      if (keys.has('ArrowDown'))                s.speedKts = Math.max(0,   s.speedKts - SPEED_KTS_S * TICK_S)
      if (keys.has('+') || keys.has('='))       s.altFt    = Math.min(50000, s.altFt + ALT_FT_S * TICK_S)
      if (keys.has('-') || keys.has('_'))       s.altFt    = Math.max(0,     s.altFt - ALT_FT_S * TICK_S)

      // ── Advance position ────────────────────────────────────────────────
      const distNm = s.speedKts * TICK_S / 3600
      if (distNm > 0) {
        const { lat, lng } = advancePosition(s.lat, s.lng, s.trackDeg, distNm)
        s.lat = lat
        s.lng = lng
      }

      setPosition({
        lat:      s.lat,
        lng:      s.lng,
        altFt:    s.altFt,
        speedKts: s.speedKts,
        trackDeg: s.trackDeg,
        accuracy: 0,
      })
    }

    intervalRef.current = setInterval(tick, TICK_MS)
  }, [doCleanup, acquireWakeLock])

  // ── Keyboard handlers for sim mode ────────────────────────────────────────
  useEffect(() => {
    if (mode !== 'sim') return

    const PREVENT = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'])

    const onKeyDown = (e: KeyboardEvent) => {
      // Ignore when focus is in a text field
      const tag = (e.target as HTMLElement).tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return

      keysDownRef.current.add(e.key)

      // Q: advance 1 NM immediately along current heading
      if (e.key === 'q' || e.key === 'Q') {
        e.preventDefault()
        const s = simRef.current
        if (!s) return
        const { lat, lng } = advancePosition(s.lat, s.lng, s.trackDeg, 1)
        s.lat = lat
        s.lng = lng
        setPosition({ lat: s.lat, lng: s.lng, altFt: s.altFt, speedKts: s.speedKts, trackDeg: s.trackDeg, accuracy: 0 })
      }

      if (PREVENT.has(e.key)) e.preventDefault()
    }

    const onKeyUp = (e: KeyboardEvent) => {
      keysDownRef.current.delete(e.key)
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup',   onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup',   onKeyUp)
    }
  }, [mode])

  // ── Sim teleport (drag-to-reposition, called from MapView) ───────────────
  const teleport = useCallback((lat: number, lng: number) => {
    if (modeRef.current !== 'sim') return
    const s = simRef.current
    if (!s) return
    s.lat = lat
    s.lng = lng
    setPosition(p => p ? { ...p, lat, lng } : null)
  }, [])

  // ── Sim click-to-navigate (called from MapView on map click in sim mode) ─
  const setSimTarget = useCallback((lat: number, lng: number) => {
    if (modeRef.current !== 'sim') return
    const s = simRef.current
    if (!s) return
    s.targetLat = lat
    s.targetLng = lng
  }, [])

  // ── Cleanup on unmount ────────────────────────────────────────────────────
  useEffect(() => {
    return () => { doCleanup() }
  }, [doCleanup])

  return { mode, position, gpsLost, startGps, startSim, stop, teleport, setSimTarget }
}
