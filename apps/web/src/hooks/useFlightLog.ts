/**
 * useFlightLog — auto-starts a GPS track log on takeoff, auto-stops on landing.
 *
 * Takeoff detection:  speedKts >= TAKEOFF_SPD_KTS  for TAKEOFF_CONFIRM_TICKS consecutive ticks
 * Landing detection:  speedKts <  LANDING_SPD_KTS  for LANDING_CONFIRM_TICKS consecutive ticks
 *                     AND at least MIN_FLIGHT_DURATION_MS has elapsed since takeoff
 *
 * Session behaviour (parkTimeoutMs > 0, default PARK_TIMEOUT_MS):
 *   After landing the log stays open ("taxiing" phase). If a new takeoff is detected
 *   before parkTimeoutMs elapses the same log continues — touch-and-go circuits are
 *   recorded as one session. When the aircraft remains parked until the timeout the
 *   log is closed automatically.
 *   Pass parkTimeoutMs = 0 to revert to per-leg splitting (a new log per T&G).
 *
 * Track points are accumulated in memory and flushed to RxDB every 10-60 s
 * (flushIntervalMs: longer as the track grows) and when the page is hidden.
 * A new document is created on the first takeoff of a session; the same document is
 * updated until the session closes.
 *
 * Returns `activeLogId` (string | null) so other components can know a log is recording.
 */

import { logRouteJson, type FlightLogRoute } from '@open-vfr/shared/flightLogRoute'
import { useState, useEffect, useRef, useCallback } from 'react'
import { getDb, type TrackPoint, type FlightLogDocType } from '../db'
import { trimParkedTail, simulatedFixAction } from '@open-vfr/shared/flightLogStats'
import { takeoffRun, fillLogHole } from '@open-vfr/shared/flightLogPreroll'
import type { GpsPosition } from '../utils/gpsTypes'
import type { FlyingMode } from '../utils/gpsTypes'
import { quickDistNm } from '@open-vfr/shared/quickDist'
import { flushIntervalMs } from '../utils/flightLogFlush'
import { holdFlightLogLock, liveFlightLogIds, orphanedLogAction, whenFlightLogReleased, NEW_LOG_GRACE_MS } from '../utils/flightLogLock'

// ── Config ──────────────────────────────────────────────────────────────────
const TAKEOFF_SPD_KTS        = 30      // GS threshold for takeoff detection
const LANDING_SPD_KTS        = 20      // GS threshold for landing detection
const TAKEOFF_CONFIRM_TICKS  = 3       // consecutive ticks above takeoff threshold
const LANDING_CONFIRM_TICKS  = 8       // consecutive ticks below landing threshold
const MIN_FLIGHT_DURATION_MS = 30_000  // 30 s minimum flight to record
const TRACK_INTERVAL_MS      = 1_000   // record a track point at most every 1 s
const PARK_TIMEOUT_MS        = 5 * 60 * 1000  // 5 min parked → close log; 0 = split per leg

// ── Great-circle distance (fast approximation, adequate for incremental sum) ──

// ── UUID helper ──────────────────────────────────────────────────────────────
function newId(): string {
  return crypto.randomUUID ? crypto.randomUUID() : `log-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

// ── Hook ─────────────────────────────────────────────────────────────────────
export function useFlightLog(
  position:       GpsPosition | null,
  flyingMode:     FlyingMode,
  aircraftId:     string,
  registration:   string,
  nearestIcao:    string | null,  // nearest aerodrome ICAO from useNearestFeature
  parkTimeoutMs:  number = PARK_TIMEOUT_MS,
  /** Takeoff / landed ground speeds (kt); from the aircraft profile via autoFlyThresholds(). */
  thr:            { takeoffKts: number; landedKts: number } = { takeoffKts: TAKEOFF_SPD_KTS, landedKts: LANDING_SPD_KTS },
  /** Set to true right before an AUTO stop of flying mode: a log parked between circuits is then left to the park timer. A manual stop (ref false) closes it at once. Reset by the hook. */
  deferCloseRef?: { current: boolean },
  /** `simulated`: `position` comes from the keyboard simulator, not the
   *  device GPS. `record`: the "Log simulated flights" setting.
   *  Simulated positions are ignored unless `record` is on; a log that
   *  receives any simulated position is marked `simulated` (kept in this
   *  browser, never synced, left out of totals). */
  simulation:     { simulated: boolean; record: boolean } = { simulated: false, record: false },
  /** The route planned at the moment (read when a log starts): stored with the log so its
   *  profile can show the planned level. A ref, so a route edit does not re-run the hook. */
  plannedRouteRef?: { current: FlightLogRoute | null },
  /** The last few minutes of real fixes, also from before flying mode started
   *  (MapView fills it). A new log starts at the takeoff roll found there:
   *  takeoff is only detected well above the terrain. */
  prerollRef?: { current: TrackPoint[] },
): {
  activeLogId: string | null
  /** The track to draw behind the aircraft: the open log's, else the last
   *  log closed while flying mode stayed on (after landing). null after
   *  flying mode stops. The live array: read it, never change it. */
  liveTrack: () => TrackPoint[] | null
} {
  const [activeLogId, setActiveLogId] = useState<string | null>(null)
  // Close out logs left in progress by a previous session (tab/app closed
  // mid-flight, so finishLog never ran). Runs once, before recording can start.
  useEffect(() => {
    void recoverOrphanedLogs()
    // Without Web Locks a log kept as "maybe live" is looked at again whenever this tab comes back to the front.
    const again = () => { if (document.visibilityState === 'visible') void recoverOrphanedLogs() }
    document.addEventListener('visibilitychange', again)
    return () => document.removeEventListener('visibilitychange', again)
  }, [])
  // Mark the log this tab records as live, so another tab's startup recovery leaves it alone.
  useEffect(() => {
    if (!activeLogId) return undefined
    ownLogs.add(activeLogId)
    const release = holdFlightLogLock(activeLogId)
    return () => { ownLogs.delete(activeLogId); release() }
  }, [activeLogId])

  // Mutable refs — avoid re-creating the interval/effect on every position tick.
  const stateRef = useRef<{
    phase:         'idle' | 'flying' | 'taxiing'
    logId:         string | null
    takeoffTicks:  number
    landingTicks:  number
    flightStartMs: number
    track:         TrackPoint[]
    lastTrackMs:   number
    distanceNm:    number
    maxAltFt:      number
    prevLat:       number
    prevLng:       number
    departureIcao: string
    flushTimer:    ReturnType<typeof setTimeout> | null
    parkTimer:     ReturnType<typeof setTimeout> | null
    dirty:         boolean
    simulated:     boolean
  }>({
    phase:         'idle',
    logId:         null,
    takeoffTicks:  0,
    landingTicks:  0,
    flightStartMs: 0,
    track:         [],
    lastTrackMs:   0,
    distanceNm:    0,
    maxAltFt:      0,
    prevLat:       0,
    prevLng:       0,
    departureIcao: '',
    flushTimer:    null,
    parkTimer:     null,
    dirty:         false,
    simulated:     false,
  })

  // Track of the last log closed while flying mode stayed on: still drawn
  // as the trail after landing, until flying mode stops or a new log opens.
  const lastTrailRef = useRef<TrackPoint[] | null>(null)

  // Reset everything when flying mode goes off.
  useEffect(() => {
    if (flyingMode === 'off') {
      lastTrailRef.current = null
      const s = stateRef.current
      // Auto-stopped on landing while parked between circuits: leave the log open
      // and let the park timer close it, so a restart within the timeout continues
      // the same log instead of splitting it. A manual stop closes the log now.
      const defer = deferCloseRef?.current === true
      if (deferCloseRef) deferCloseRef.current = false
      if (defer && s.phase === 'taxiing' && s.logId && s.parkTimer && parkTimeoutMs > 0) return
      // If we were mid-flight (or parked with no park timer), close the log immediately.
      if ((s.phase === 'flying' || s.phase === 'taxiing') && s.logId) {
        finishLog(s.logId, s.track, s.distanceNm, s.maxAltFt, nearestIcao ?? '', thr.landedKts, s.simulated)
      }
      if (s.flushTimer) clearTimeout(s.flushTimer)
      if (s.parkTimer)  clearTimeout(s.parkTimer)
      stateRef.current = {
        phase:         'idle',
        logId:         null,
        takeoffTicks:  0,
        landingTicks:  0,
        flightStartMs: 0,
        track:         [],
        lastTrackMs:   0,
        distanceNm:    0,
        maxAltFt:      0,
        prevLat:       0,
        prevLng:       0,
        departureIcao: '',
        flushTimer:    null,
        parkTimer:     null,
        dirty:         false,
        simulated:     false,
      }
      setActiveLogId(null)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flyingMode])

  // Save the open track when the page is hidden (tab closed or switched, phone
  // locked): the next timed flush may be up to a minute away and may never come.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== 'hidden') return
      const s = stateRef.current
      if (!s.logId || !s.dirty) return
      if (s.flushTimer) { clearTimeout(s.flushTimer); s.flushTimer = null }
      void flushLog(s.logId, s.track, s.distanceNm, s.maxAltFt, s.simulated)
      s.dirty = false
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])

  // Process each position update.
  const simulationRef = useRef(simulation)
  simulationRef.current = simulation

  useEffect(() => {
    if (!position || flyingMode === 'off') return
    const sim = simulationRef.current
    const simAction = simulatedFixAction(sim, stateRef.current.logId ? stateRef.current.simulated : null)
    if (simAction === 'ignore') return
    // A fix without a speed or an altitude says nothing about either: 0 kt would read as landed, 0 ft as a height.
    if (position.noSpeed || position.noAlt) return

    const s   = stateRef.current
    const now = Date.now()
    // A simulated position joining a log recorded so far from GPS taints it:
    // the logbook must never hold a real-looking flight with simulated track.
    if (simAction === 'mark' && s.logId) {
      s.simulated = true
      void markSimulated(s.logId)
    }

    // ── Idle: new-session takeoff detection ──────────────────────────────
    if (s.phase === 'idle') {
      if (position.speedKts >= thr.takeoffKts) {
        s.takeoffTicks++
        if (s.takeoffTicks >= TAKEOFF_CONFIRM_TICKS) {
          const id = newId()
          // Start at the takeoff roll, not at detection (not for simulators).
          const roll = sim.simulated ? [] : takeoffRun(prerollRef?.current ?? [], thr.landedKts)
          let dist = 0
          for (let i = 1; i < roll.length; i++) dist += quickDistNm(roll[i - 1]!.lat, roll[i - 1]!.lng, roll[i]!.lat, roll[i]!.lng)
          const last = roll[roll.length - 1]
          s.phase         = 'flying'
          s.logId         = id
          s.flightStartMs = now
          s.track         = [...roll]
          s.lastTrackMs   = last?.ts ?? 0
          s.distanceNm    = dist
          s.maxAltFt      = Math.max(position.altFt, ...roll.map(p => p.altFt))
          s.prevLat       = last?.lat ?? position.lat
          s.prevLng       = last?.lng ?? position.lng
          s.departureIcao = nearestIcao ?? ''
          s.dirty         = true
          s.simulated     = sim.simulated
          setActiveLogId(id)
          createLog(id, roll[0]?.ts ?? now, aircraftId, registration, s.departureIcao, sim.simulated, logRouteJson(plannedRouteRef?.current))
        }
      } else {
        s.takeoffTicks = 0
      }
      return
    }

    // ── Taxiing: track on ground + T&G resumption ─────────────────────────
    // We keep recording track points during taxi so the ground roll is captured
    // in the same log. If speed climbs back above the takeoff threshold the park
    // timer is cancelled and the existing log continues seamlessly.
    if (s.phase === 'taxiing') {
      if (!sim.simulated && !s.simulated) fillLogHole(s, prerollRef?.current ?? [], now)
      // Ground track recording
      if (s.prevLat !== 0 || s.prevLng !== 0) {
        s.distanceNm += quickDistNm(s.prevLat, s.prevLng, position.lat, position.lng)
      }
      s.prevLat  = position.lat
      s.prevLng  = position.lng
      s.maxAltFt = Math.max(s.maxAltFt, position.altFt)
      if (now - s.lastTrackMs >= TRACK_INTERVAL_MS) {
        s.track.push({
          lat:    position.lat,
          lng:    position.lng,
          altFt:  position.altFt,
          spdKts: position.speedKts,
          trkDeg: position.trackDeg,
          ts:     now,
        })
        s.lastTrackMs = now
        s.dirty       = true
      }
      if (s.dirty && !s.flushTimer) {
        s.flushTimer = setTimeout(() => {
          // Always released: left set when nothing needed saving, it blocked every later flush.
          s.flushTimer = null
          if (s.logId && s.dirty) {
            void flushLog(s.logId, s.track, s.distanceNm, s.maxAltFt, s.simulated)
            s.dirty = false
          }
        }, flushIntervalMs(s.track.length))
      }
      // T&G resumption
      if (position.speedKts >= thr.takeoffKts) {
        s.takeoffTicks++
        if (s.takeoffTicks >= TAKEOFF_CONFIRM_TICKS) {
          if (s.parkTimer) { clearTimeout(s.parkTimer); s.parkTimer = null }
          s.phase         = 'flying'
          s.flightStartMs = now
          s.landingTicks  = 0
          s.prevLat       = position.lat
          s.prevLng       = position.lng
        }
      } else {
        s.takeoffTicks = 0
      }
      return
    }

    // ── Flying: track recording + landing detection ───────────────────────
    if (s.phase === 'flying') {
      if (!sim.simulated && !s.simulated) fillLogHole(s, prerollRef?.current ?? [], now)
      if (s.prevLat !== 0 || s.prevLng !== 0) {
        s.distanceNm += quickDistNm(s.prevLat, s.prevLng, position.lat, position.lng)
      }
      s.prevLat  = position.lat
      s.prevLng  = position.lng
      s.maxAltFt = Math.max(s.maxAltFt, position.altFt)

      if (now - s.lastTrackMs >= TRACK_INTERVAL_MS) {
        s.track.push({
          lat:    position.lat,
          lng:    position.lng,
          altFt:  position.altFt,
          spdKts: position.speedKts,
          trkDeg: position.trackDeg,
          ts:     now,
        })
        s.lastTrackMs = now
        s.dirty       = true
      }

      if (s.dirty && !s.flushTimer) {
        s.flushTimer = setTimeout(() => {
          // Always released: left set when nothing needed saving, it blocked every later flush.
          s.flushTimer = null
          if (s.logId && s.dirty) {
            void flushLog(s.logId, s.track, s.distanceNm, s.maxAltFt, s.simulated)
            s.dirty = false
          }
        }, flushIntervalMs(s.track.length))
      }

      // ── Landing detection ─────────────────────────────────────────────
      const flightDuration = now - s.flightStartMs
      if (
        position.speedKts < thr.landedKts &&
        flightDuration >= MIN_FLIGHT_DURATION_MS
      ) {
        s.landingTicks++
        if (s.landingTicks >= LANDING_CONFIRM_TICKS) {
          if (s.flushTimer) { clearTimeout(s.flushTimer); s.flushTimer = null }

          if (parkTimeoutMs === 0) {
            // Option A — close immediately, split per leg.
            if (s.logId) {
              lastTrailRef.current = s.track
              finishLog(s.logId, s.track, s.distanceNm, s.maxAltFt, nearestIcao ?? '', thr.landedKts, s.simulated)
              setActiveLogId(null)
            }
            s.logId        = null
            s.phase        = 'idle'
            s.takeoffTicks = 0
            s.landingTicks = 0
          } else {
            // Option B — stay open, start park timer.
            s.phase        = 'taxiing'
            s.takeoffTicks = 0
            s.landingTicks = 0
            const arrivalIcao    = nearestIcao ?? ''
            s.parkTimer = setTimeout(() => {
              const cs = stateRef.current
              if (cs.phase !== 'taxiing' || !cs.logId) return
              if (cs.flushTimer) { clearTimeout(cs.flushTimer) }
              lastTrailRef.current = cs.track
              finishLog(cs.logId, cs.track, cs.distanceNm, cs.maxAltFt, arrivalIcao, thr.landedKts, cs.simulated)
              stateRef.current = {
                phase:         'idle',
                logId:         null,
                takeoffTicks:  0,
                landingTicks:  0,
                flightStartMs: 0,
                track:         [],
                lastTrackMs:   0,
                distanceNm:    0,
                maxAltFt:      0,
                prevLat:       0,
                prevLng:       0,
                departureIcao: '',
                flushTimer:    null,
                parkTimer:     null,
                dirty:         false,
                simulated:     false,
              }
              setActiveLogId(null)
            }, parkTimeoutMs)
          }
        }
      } else {
        s.landingTicks = 0
      }
    }
  // Intentionally only re-run on position changes; other values are stable refs.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [position, flyingMode])

  const liveTrack = useCallback((): TrackPoint[] | null => {
    const s = stateRef.current
    return s.logId ? s.track : lastTrailRef.current
  }, [])
  return { activeLogId, liveTrack }
}

// ── RxDB helpers (fire-and-forget) ───────────────────────────────────────────

async function createLog(
  id:           string,
  startedAt:    number,
  aircraftId:   string,
  registration: string,
  departureIcao: string,
  simulated:    boolean,
  routeJson?:   string,
): Promise<void> {
  try {
    const db = await getDb()
    await db.flight_logs.insert({
      ...simFlag(simulated),
      ...(routeJson ? { routeJson } : {}),
      id,
      startedAt,
      endedAt:       0,
      aircraftId,
      registration,
      trackJson:     '[]',
      departureIcao,
      arrivalIcao:   '',
      distanceNm:    0,
      maxAltFt:      0,
      updatedAt:     startedAt,
    })
  } catch { /* silently swallow — log is nice-to-have, not critical */ }
}

// `simulated` is written with every flush/finish, not only once, so a lost
// or conflicting single write can never leave a simulated log looking real.
const simFlag = (simulated: boolean): Partial<FlightLogDocType> => (simulated ? { simulated: true } : {})

async function markSimulated(id: string): Promise<void> {
  try {
    const doc = await (await getDb()).flight_logs.findOne(id).exec()
    await doc?.incrementalPatch({ simulated: true })
  } catch { /* the next flush writes it too */ }
}

async function flushLog(
  id:         string,
  track:      TrackPoint[],
  distanceNm: number,
  maxAltFt:   number,
  simulated = false,
): Promise<void> {
  try {
    const db  = await getDb()
    const doc = await db.flight_logs.findOne(id).exec()
    if (!doc) return
    // incrementalPatch: applied on the newest revision. A plain patch on a copy read before a concurrent write
    // (sync restamp, markSimulated) fails with a revision conflict and the flush was lost without a trace.
    await doc.incrementalPatch({
      trackJson:  JSON.stringify(track),
      distanceNm,
      maxAltFt,
      updatedAt:  Date.now(),
      ...simFlag(simulated),
    })
  } catch (err) { console.warn('[flightLog] saving the track failed:', err) }
}

async function finishLog(
  id:          string,
  track:       TrackPoint[],
  distanceNm:  number,
  maxAltFt:    number,
  arrivalIcao: string,
  landedKts:   number = LANDING_SPD_KTS,
  simulated = false,
): Promise<void> {
  try {
    const db  = await getDb()
    const doc = await db.flight_logs.findOne(id).exec()
    if (!doc) return
    // Drop the points recorded while parked waiting for the park timer, and
    // end the log at the last real movement instead of when the timer fired.
    const trimmed = trimParkedTail(track, landedKts)
    const endedAt = trimmed !== track && trimmed.length > 0
      ? Math.max(trimmed[trimmed.length - 1].ts, doc.startedAt + 1)
      : Date.now()
    await doc.incrementalPatch({
      endedAt,
      trackJson:   JSON.stringify(trimmed),
      distanceNm,
      maxAltFt,
      arrivalIcao,
      updatedAt:   Date.now(),
      ...simFlag(simulated),
    })
  } catch (err) { console.warn('[flightLog] finishing the log failed:', err) }
}

// Logs this tab already waits for (a queued lock request or a re-check timer): queued once only.
const waitingFor = new Set<string>()
// Logs this tab records: never recovered by itself (a re-run on visibilitychange happens mid-flight).
const ownLogs = new Set<string>()

/**
 * Finalize logs with endedAt === 0 from a previous session: end each at its
 * last track point; remove ones with no track. Sync then uploads them like any
 * completed log. Logs another open tab is still recording are left alone
 * (utils/flightLogLock), and closed once that tab lets go of them (closeWhenReleased).
 */
async function recoverOrphanedLogs(): Promise<void> {
  try {
    const db   = await getDb()
    const docs = await db.flight_logs.find({ selector: { endedAt: 0 } }).exec()
    if (docs.length === 0) return
    const live = await liveFlightLogIds()
    const now  = Date.now()
    for (const doc of docs) {
      if (ownLogs.has(doc.id) || waitingFor.has(doc.id)) continue
      if (await recoverOne(doc, live, now) !== 'keep') continue
      // Kept as live: close it once its recording tab lets go of it (closed or crashed while this tab stays
      // open), not only at the next page load -- an unclosed log is hidden and never synced. Without Web Locks
      // nothing is queued: the re-run on visibilitychange covers it.
      if (live) closeWhenReleased(doc.id)
    }
  } catch { /* best-effort */ }
}

/**
 * Close log `logId` once no tab holds its recording lock (granted at once when none does). Runs holding the lock, so
 * no tab records the log meanwhile. A log closed normally by its own tab is left as it is; one still too new to judge
 * (its tab inserts the row before it takes the lock) is looked at again NEW_LOG_GRACE_MS later.
 */
function closeWhenReleased(logId: string): void {
  waitingFor.add(logId)
  const queued = whenFlightLogReleased(logId, async () => {
    waitingFor.delete(logId)
    const db = await getDb()
    const d = await db.flight_logs.findOne(logId).exec()
    if (!d || d.endedAt !== 0 || ownLogs.has(logId)) return
    if (await recoverOne(d, new Set(), Date.now()) === 'keep') {
      waitingFor.add(logId)
      setTimeout(() => { waitingFor.delete(logId); closeWhenReleased(logId) }, NEW_LOG_GRACE_MS)
    }
  })
  if (!queued) waitingFor.delete(logId)
}

type FlightLogDocLike = {
  id: string; updatedAt?: number; startedAt: number; trackJson?: string
  remove: () => Promise<unknown>; incrementalPatch: (p: { endedAt: number; updatedAt: number }) => Promise<unknown>
}

async function recoverOne(doc: FlightLogDocLike, live: Set<string> | null, now: number): Promise<'keep' | 'remove' | 'close'> {
  let track: TrackPoint[] = []
  try { track = JSON.parse(doc.trackJson || '[]') } catch { /* corrupt → empty */ }
  const action = orphanedLogAction({ id: doc.id, updatedAt: doc.updatedAt, trackLength: track.length }, live, now)
  if (action === 'remove') await doc.remove()
  else if (action === 'close') {
    await doc.incrementalPatch({
      endedAt:   Math.max(track[track.length - 1]!.ts || 0, doc.startedAt + 1),
      updatedAt: Date.now(),
    })
  }
  return action
}
