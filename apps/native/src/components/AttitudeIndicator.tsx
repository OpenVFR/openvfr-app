/**
 * AttitudeIndicator -- a classic round attitude indicator (artificial
 * horizon) over the map in flying mode: blue sky over brown ground, pitch
 * ladder every 5 degrees, a bank scale (10, 20, 30, 45, 60) that turns with the
 * horizon and is read by a pointer fixed at the top, a fixed miniature aircraft,
 * a slip/skid ball and a turn rate bar (from the position fixes) below it. Only the horizon and what belongs to
 * it moves: a pointer moving against a fixed scale was read as the wrong way
 * round in a simulator flight next to an electronic flight display.
 *
 * Opt-in and supplementary: the picture comes either from an external
 * simulator's attitude packets (exact) or from this device's gyroscope and
 * accelerometer, corrected with GPS (@open-vfr/shared/attitude explains why
 * the phone's own orientation output cannot be used in a turn). It never
 * shows a picture it cannot vouch for: no level set, silent sensors or a
 * long GPS gap remove the picture (red cross or "SET LEVEL"); alignment, a
 * short GPS gap, a bank that disagrees with the GPS turn rate and a device
 * that moved in its mount are amber notes over a drawn picture.
 *
 * Performance (AGENTS.md "Performance and Battery"):
 *  - the sensors run only while this is mounted and the app is in the
 *    foreground (the engine child unmounts otherwise, which unregisters them),
 *    at 50 Hz, and the filter runs on the UI thread (worklets): no sample
 *    reaches the JS thread;
 *  - the card is moved with view transforms; the SVG parts never change
 *    after mount, so nothing is re-rasterised per sample;
 *  - the JS side wakes for a filter snapshot every SNAPSHOT_MS (0.5 s), once a second (health) and once per GPS
 *    fix (aiding).
 */

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { View, Text, TouchableOpacity, Platform } from 'react-native'
import Animated, {
  SensorType, useAnimatedReaction, useAnimatedSensor, useAnimatedStyle, useSharedValue, type SharedValue,
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'
import Svg, { Line, Path, Circle, G, Text as SvgText } from 'react-native-svg'
import {
  agedAid, aidFromFix, turnBarFraction, BALL_MAX_YAW_DEG, fixSequence, levelCaptureStep, ATTITUDE_DRAW_MIN_MS,
  attitudeHealth, attitudeStep, coordinatedBankDeg, mountYawFromRun, YAW_REPORT_DEG, healthDrawsAttitude, healthExplanation, healthLabel,
  levelErrorDeg, mountFromGravity, newAttitudeState, newMiscompare, pitchOf, rollOf, trackRateDegS, updateMiscompare,
  AIRBORNE_SPEED_KTS, ALIGN_SECONDS, MAX_PLAUSIBLE_RATE, SNAPSHOT_MS, MOUNT_MOVED_PITCH_DEG, MOUNT_MOVED_ROLL_DEG,
  MOUNT_TURNED_DEG, gravityAngleDeg,
  type AidFix, type AttitudeAid, type AttitudeHealth, type AttitudeMount, type MiscompareState, type StoredAttitudeMount,
} from '@open-vfr/shared/attitude'
import type { GpsPosition } from '../utils/gpsTypes'
import type { ValueStore } from '../utils/valueStore'
import { useAppActive } from '../hooks/useAppActive'
import { useTrackRate } from '../hooks/useTrackRate'
import type { SimAttitudeSample } from '../hooks/useSimInput'
import { NativeSheet } from './NativeSheet'
import { theme, useThemedStyles } from '../styles/theme'
import { INSTRUMENT, INSTRUMENT_HOLD_MS, FailCross, PlaceButtons, annunciationStyle, makeInstrumentSheetStyles } from './instrumentShared'


const { SKY, GROUND, MARK, SYMBOL, BEZEL, DEAD, RED, AMBER, TURN } = INSTRUMENT

const SENSOR_INTERVAL_MS = 20
/** Smallest attitude change that is drawn, degrees (about one dp of horizon movement at the largest size). */
const DRAW_STEP_DEG = 0.2
const BANK_TICKS = [10, 20, 30, 45, 60]
/** Snapshot of the filter for the JS side, sent from the UI thread every SNAPSHOT_MS. `atMs` is when the JS side
 *  received it (set in onSnapshot): staleness is judged on the thread that judges it. */
type EngineSnapshot = {
  /** The engine run that sent it (see runKey). */
  key: string
  atMs: number; roll: number; pitch: number; aligning: boolean; implausible: boolean
  still: number; lpx: number; lpy: number; lpz: number
  /** Ground-run sums for the mount-yaw measurement (see @open-vfr/shared/attitude mountYawFromRun). */
  runX: number; runY: number; runDv: number; runT: number
}

/** Full-scale ball offset (tan of the lateral angle) drawn at the bar's end: ~10 degrees. */
const BALL_FULL = 0.18
/** Pitch trim limit, degrees (the miniature-aircraft adjustment). */
const TRIM_LIMIT = 10

type Props = {
  /** Diameter, dp. */
  size: number
  /** Picture source: the simulator's attitude while an external feed sends it, else this device. */
  simAttitude: ValueStore<SimAttitudeSample | null> | null
  /** Leveled mount (settings), null = never leveled. */
  mount: StoredAttitudeMount | null
  onMountChange: (m: StoredAttitudeMount | null) => void
  /** Real GPS fix while a GPS flight is on (aiding and the turn-rate cross-check); null otherwise. */
  aidPosition: GpsPosition | null
  gpsFlight: boolean
  /** What moves the aircraft on the map (GPS or simulator): the turn rate bar. */
  turnPosition: GpsPosition | null
  onHide: () => void
  /** Unlock the instrument so it can be dragged. */
  onMove: () => void
  /** Back to the default place (absent when it is there). */
  onResetPlace?: () => void
  /** Switch the slot to the GPS turn indicator (device on a knee or lap). */
  onUseTurn: () => void
}

export const AttitudeIndicator = memo(function AttitudeIndicator({
  size, simAttitude, mount, onMountChange, aidPosition, gpsFlight, turnPosition, onHide, onMove, onResetPlace, onUseTurn,
}: Props) {
  const appActive = useAppActive()
  // While an external simulator drives the position, the picture is the simulator's or none: this device sits on
  // a desk and its attitude says nothing about the simulated aircraft. A simulator that sends no attitude (some
  // bridges send only the position) or stops sending it fails as "no sim data".
  // The packets themselves never re-render this component: they go straight into the shared values (below), and
  // the health check reads the store once a second.
  const source: 'device' | 'sim' = simAttitude != null ? 'sim' : 'device'
  // The aircraft-symbol trim corrects this device's mount; a simulator's attitude is exact and gets none.
  const trimDeg = source === 'device' ? (mount?.pitchTrimDeg ?? 0) : 0
  const trim = useSharedValue(trimDeg)
  useEffect(() => { trim.value = trimDeg }, [trimDeg, trim])

  const roll = useSharedValue(0)
  const pitch = useSharedValue(0)
  const ball = useSharedValue(0)

  // Simulator picture: written straight into the shared values, no React render per packet. The last written
  // values are kept here on the JS side: reading a shared value from JS is a blocking hop to the UI thread.
  useEffect(() => {
    if (!simAttitude) return
    let lastRoll = NaN, lastPitch = NaN
    ball.value = 0
    // Same drawing step as the device source (the store itself is rate-limited to ATTITUDE_DRAW_MIN_MS).
    const push = () => {
      const s = simAttitude.get()
      if (!s) return
      if (!(Math.abs(s.rollDeg - lastRoll) < DRAW_STEP_DEG)) { roll.value = s.rollDeg; lastRoll = s.rollDeg }
      if (!(Math.abs(s.pitchDeg - lastPitch) < DRAW_STEP_DEG)) { pitch.value = s.pitchDeg; lastPitch = s.pitchDeg }
    }
    push()
    return simAttitude.subscribe(push)
  }, [simAttitude, roll, pitch, ball])

  // ── Engine runs ────────────────────────────────────────────────────────
  // One run per level (and mount-yaw correction), per source and per return to the foreground. Snapshots carry the
  // run's key: one a stopped run had already queued for the JS thread is dropped instead of restoring old state.
  const leveled = useMemo(() => {
    if (!mount) return null
    const r = mountFromGravity(mount.gx, mount.gy, mount.gz, mount.yawDeg ?? 0)
    return r.ok ? r.mount : null
  }, [mount])
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new timestamp on each return to the foreground
  const resumedAt = useMemo(() => Date.now(), [appActive, source])
  const runKey = `${mount?.at ?? 0}:${mount?.yawDeg ?? 0}@${resumedAt}`
  const runKeyRef = useRef(runKey)
  runKeyRef.current = runKey

  // ── GPS aiding (once per real fix) ─────────────────────────────────────
  const aid = useSharedValue<AttitudeAid>({ speedMps: 0, accelMps2: 0, turnRateRadS: NaN })
  const fixesRef = useRef<readonly AidFix[]>([])
  const lastFixRef = useRef<{ tMs: number; speedKts: number }>({ tMs: 0, speedKts: 0 })
  const miscompareRef = useRef<MiscompareState>(newMiscompare())
  const snapRef = useRef<EngineSnapshot | null>(null)
  /** When the device sensors were last (re)started, for the start grace. */
  const startedRef = useRef(Date.now())
  useEffect(() => {
    const pos = aidPosition
    if (!pos) {
      fixesRef.current = []
      aid.value = { speedMps: 0, accelMps2: 0, turnRateRadS: NaN }
      return
    }
    // Rates from the receiver's own fix times (arrival times bunch up when the JS thread is busy); freshness from
    // the arrival time, on the same clock as the health check and the worklet's aid aging.
    const t = pos.fixTimeMs ?? Date.now()
    const history = fixSequence(fixesRef.current, t)
    if (!history) return  // the same fix again, or slightly older
    const speedKts = pos.noSpeed ? 0 : pos.speedKts
    const next = aidFromFix(history, { tMs: t, speedKts, trackDeg: pos.trackDeg })
    const { rateDegS: rate, dtS } = next
    fixesRef.current = next.fixes
    lastFixRef.current = { tMs: Date.now(), speedKts }
    // Aged in the worklet (agedAid): no new fix for AID_STALE_MS and the acceleration and turn rate stop applying.
    aid.value = { ...next.aid, atMs: Date.now() }
    // Independent cross-check: the bank the GPS turn implies against the bank drawn.
    const snap = snapRef.current
    if (snap && source === 'device') {
      const gpsBank = rate == null ? null : coordinatedBankDeg(speedKts, rate)
      miscompareRef.current = updateMiscompare(miscompareRef.current, snap.roll, gpsBank, speedKts, Math.min(3, dtS || 1))
    }
  }, [aidPosition, aid, source])

  // ── Health (once a second while shown and in front) ────────────────────
  const [sensorsAvailable, setSensorsAvailable] = useState(true)
  const [health, setHealth] = useState<AttitudeHealth>({ state: 'starting' })
  /** Mount yaw measured on the last ground run of this run, degrees (null = no verdict yet). */
  const [runYaw, setRunYaw] = useState<number | null>(null)
  /** Held states: changed only by a still sample (or reset by a new run), never by handling or vibration. */
  const mountMovedRef = useRef(false)
  const mountTurnedRef = useRef(false)
  const runYawRef = useRef<number | null>(null)
  // What evaluate reads, so its timer is created once per run, not on every fix or state change.
  const live = useRef({ simAttitude, gpsFlight, aidPosition, mount, leveled, sensorsAvailable, source })
  live.current = { simAttitude, gpsFlight, aidPosition, mount, leveled, sensorsAvailable, source }
  const lastEvalRef = useRef(0)
  const evaluate = useCallback(() => {
    const L = live.current
    const now = Date.now()
    // This timer itself ran late: the JS thread was blocked, and snapshots queued behind it have not been delivered
    // yet. Judge on the next tick instead of flashing a sensor failure that was only a busy JS thread.
    const stalled = lastEvalRef.current > 0 && now - lastEvalRef.current > 2_500
    lastEvalRef.current = now
    if (stalled) return
    const snap = snapRef.current
    const simNow = L.simAttitude?.get() ?? null
    // Parked (a real GPS flight, a fix says stationary) and the device still: is it where it was leveled?
    // Not in the simulators: there the device is not in an aircraft at all.
    // (A parked receiver repeats the same fix, which useGps does not re-publish: no freshness test here.)
    if (!L.gpsFlight) mountMovedRef.current = false
    const parked = L.gpsFlight && L.aidPosition != null && !L.aidPosition.noSpeed && L.aidPosition.speedKts < 2
    if (L.leveled && snap && snap.still > 5 && parked) {
      const e = levelErrorDeg(L.leveled, snap.lpx, snap.lpy, snap.lpz)
      mountMovedRef.current = e != null && (Math.abs(e.roll) > MOUNT_MOVED_ROLL_DEG || Math.abs(e.pitch) > MOUNT_MOVED_PITCH_DEG)
    }
    // Held still far from its level at any time: turned in the mount (portrait <-> landscape, flipped, re-seated).
    // Latched: vibration or handling (no still sample) keeps the verdict instead of drawing the picture again.
    if (L.leveled && L.mount && snap && snap.still > 2) {
      const a = gravityAngleDeg(snap.lpx, snap.lpy, snap.lpz, L.mount.gx, L.mount.gy, L.mount.gz)
      if (a != null) mountTurnedRef.current = a > MOUNT_TURNED_DEG
    }
    if (L.source === 'device' && snap) {
      const y = mountYawFromRun(snap)
      if (y != null) {
        const r = Math.round(y)
        if (runYawRef.current !== r) { runYawRef.current = r; setRunYaw(r) }
      }
    }
    const angled = L.source === 'device' && runYawRef.current != null && Math.abs(runYawRef.current) >= YAW_REPORT_DEG
    const h = attitudeHealth({
      nowMs: now,
      source: L.source,
      sensorsAvailable: L.sensorsAvailable,
      leveled: L.leveled != null,
      lastSampleMs: L.source === 'sim' ? (simNow?.atMs ?? 0) : (snap?.atMs ?? 0),
      startedMs: startedRef.current,
      aligning: snap?.aligning ?? true,
      implausible: snap?.implausible ?? false,
      gpsFlight: L.gpsFlight,
      lastFixMs: lastFixRef.current.tMs,
      lastFixSpeedKts: lastFixRef.current.speedKts,
      miscompare: miscompareRef.current.active,
      mountMoved: mountMovedRef.current,
      mountTurned: mountTurnedRef.current,
      mountAngled: angled,
    })
    setHealth((prev) => (sameHealth(prev, h) ? prev : h))
  }, [])

  // A new run (level, yaw correction, source, return to the foreground) starts a fresh alignment. Declared before
  // the timer effect so the immediate evaluation below already sees the reset.
  useEffect(() => {
    snapRef.current = null
    miscompareRef.current = newMiscompare()
    startedRef.current = Date.now()
    mountMovedRef.current = false
    mountTurnedRef.current = false
    runYawRef.current = null
    setRunYaw(null)
  }, [runKey])
  // Only in front: in the background nothing is judged, and on return the state is evaluated at once (STARTING),
  // not left at whatever the sensors' pause made of it.
  useEffect(() => {
    if (!appActive) return
    lastEvalRef.current = 0
    evaluate()
    const t = setInterval(evaluate, 1000)
    return () => clearInterval(t)
  }, [appActive, runKey, evaluate])

  const onSnapshot = useCallback((s: EngineSnapshot) => {
    if (s.key !== runKeyRef.current) return  // from a run that has ended
    snapRef.current = { ...s, atMs: Date.now() }
  }, [])

  const [sheetOpen, setSheetOpen] = useState(false)
  const [levelMsg, setLevelMsg] = useState<string | null>(null)
  const setLevel = useCallback(() => {
    const snap = snapRef.current
    if (!snap || Date.now() - snap.atMs > 2_000) { setLevelMsg('Reading the motion sensors: hold still and try again in two seconds.'); return }
    if (snap.still < 2) { setLevelMsg('Hold still: the device (and aircraft) must be steady for two seconds.'); return }
    const fixes = fixesRef.current
    const last = fixes[fixes.length - 1]
    if (gpsFlight && last && last.speedKts >= AIRBORNE_SPEED_KTS) {
      const rate = trackRateDegS(fixes)
      if (rate == null || Math.abs(rate) > 1) { setLevelMsg('Fly straight and level (constant track and altitude), then set level.'); return }
    }
    const r = mountFromGravity(snap.lpx, snap.lpy, snap.lpz)
    if (!r.ok) {
      setLevelMsg(r.reason === 'flat'
        ? 'The device lies too flat for a fixed mount (screen less than 40° above horizontal). On a knee or lap it moves with your leg, and the attitude would follow your leg, not the aircraft: use the GPS turn indicator there. In a cradle, mount it more upright.'
        : 'The motion sensor reading is not steady. Try again.')
      return
    }
    // A new level is a new position: any mount-yaw correction is dropped and measured again on the next takeoff.
    onMountChange({ gx: snap.lpx, gy: snap.lpy, gz: snap.lpz, pitchTrimDeg: mount?.pitchTrimDeg ?? 0, at: Date.now() })
    setLevelMsg('Level set. The horizon aligns in a few seconds.')
  }, [gpsFlight, mount, onMountChange])

  const adjustTrim = useCallback((d: number) => {
    if (!mount) return
    const v = Math.max(-TRIM_LIMIT, Math.min(TRIM_LIMIT, (mount.pitchTrimDeg ?? 0) + d))
    onMountChange({ ...mount, pitchTrimDeg: v })
  }, [mount, onMountChange])

  const applyYaw = useCallback(() => {
    if (!mount || runYaw == null) return
    const yaw = ((((mount.yawDeg ?? 0) + runYaw) % 360) + 540) % 360 - 180
    onMountChange({ ...mount, yawDeg: yaw })
  }, [mount, onMountChange, runYaw])

  const draws = healthDrawsAttitude(health)
  const label = healthLabel(health)
  const tone: 'none' | 'amber' | 'red' | 'grey' = health.state === 'ok' ? 'none'
    : health.state === 'fail' ? 'red'
    : health.state === 'not-leveled' || health.state === 'starting' ? 'grey'
    : 'amber'

  return (
    <>
      {source === 'device' && appActive && leveled && (
        <DeviceAttitudeEngine key={runKey} runKey={runKey} mount={leveled} aid={aid} roll={roll} pitch={pitch} ball={ball} onSnapshot={onSnapshot} onAvailable={setSensorsAvailable} />
      )}
      {/* Not leveled yet: only while the sheet is open does a sampler run, so "Set level now" has a sample to take
          (it needs two still seconds anyway). Never leveled costs no sensor for the rest of the flight. */}
      {source === 'device' && appActive && !leveled && sheetOpen && (
        <LevelSampler runKey={runKey} onSnapshot={onSnapshot} onAvailable={setSensorsAvailable} />
      )}
      <TouchableOpacity
        activeOpacity={0.85}
        onPress={() => { setLevelMsg(null); setSheetOpen(true) }}
        onLongPress={onMove}
        delayLongPress={INSTRUMENT_HOLD_MS}
        accessibilityRole="button"
        accessibilityLabel={`Attitude indicator${label ? `, ${label}` : ''}. Tap for level and options, hold to move.`}
        testID="attitude-indicator"
      >
        <AttitudeFace
          size={size} roll={roll} pitch={pitch} ball={ball} trim={trim}
          slip={source === 'device' && (runYaw == null || Math.abs(runYaw) < BALL_MAX_YAW_DEG)} draws={draws} tone={tone} label={label} sourceLabel={source === 'sim' ? 'SIM' : 'DEVICE · EXP'}
        />
        {draws && <TurnRateBar size={size} position={turnPosition} />}
      </TouchableOpacity>
      <AttitudeSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        health={health}
        source={source}
        mount={mount}
        levelMsg={levelMsg}
        onSetLevel={setLevel}
        onTrim={adjustTrim}
        runYaw={runYaw}
        onApplyYaw={applyYaw}
        onUseTurn={() => { setSheetOpen(false); onUseTurn() }}
        onMove={() => { setSheetOpen(false); onMove() }}
        onResetPlace={onResetPlace ? () => { setSheetOpen(false); onResetPlace() } : undefined}
        onHide={() => { setSheetOpen(false); onHide() }}
      />
    </>
  )
})

function sameHealth(a: AttitudeHealth, b: AttitudeHealth): boolean {
  return a.state === b.state && (a.state !== 'fail' || (b.state === 'fail' && a.reason === b.reason))
}

/**
 * Gyroscope and specific force (the raw accelerometer: gravity included), in Reanimated's sign convention (every
 * axis negated against the platform's), so the specific force is minus what the hook returns.
 *
 * Android: the raw accelerometer through id 6, added by patches/react-native-reanimated@4.8.1.patch. Reanimated's
 * own ACCELEROMETER is the OS linear acceleration and GRAVITY the OS gravity estimate: virtual sensors that, on
 * devices without a sensor hub, keep the AOSP fusion running the gyroscope at 200 Hz for as long as they are
 * registered (seen on the emulator). The raw sensor costs only itself at 50 Hz.
 * iOS: Core Motion has no raw-accelerometer path in Reanimated; linear + gravity (both from the device-motion
 * service, which Core Motion runs anyway) sum back to the specific force.
 */
type SpecificForce = { x: number; y: number; z: number } | undefined
const SENSOR_CFG = { interval: SENSOR_INTERVAL_MS, adjustToInterfaceOrientation: false }
/** Patched id, not in Reanimated's enum. */
const RAW_ACCELEROMETER = 6 as unknown as SensorType.ACCELEROMETER

function useAndroidSensors() {
  const gyro = useAnimatedSensor(SensorType.GYROSCOPE, SENSOR_CFG)
  const acc = useAnimatedSensor(RAW_ACCELEROMETER, SENSOR_CFG)
  const zero = useSharedValue({ x: 0, y: 0, z: 0 })
  return { gyro, acc, grav: zero, available: gyro.isAvailable && acc.isAvailable }
}
function useIosSensors() {
  const gyro = useAnimatedSensor(SensorType.GYROSCOPE, SENSOR_CFG)
  const acc = useAnimatedSensor(SensorType.ACCELEROMETER, SENSOR_CFG)
  const g = useAnimatedSensor(SensorType.GRAVITY, SENSOR_CFG)
  return { gyro, acc, grav: g.sensor, available: gyro.isAvailable && acc.isAvailable && g.isAvailable }
}
/** Chosen once per platform, so the hook order never changes between renders. */
const usePlatformSensors = Platform.OS === 'android' ? useAndroidSensors : useIosSensors

function useSpecificForceSensors() {
  const { gyro, acc, grav, available } = usePlatformSensors()
  return { gyro, acc: acc.sensor, grav, available }
}

/** Reports whether all three sensors registered (a device without a gyroscope cannot show attitude). */
function useReportAvailable(available: boolean, onAvailable: (a: boolean) => void) {
  useEffect(() => { onAvailable(available) }, [available, onAvailable])
}

const DeviceAttitudeEngine = memo(function DeviceAttitudeEngine({ runKey, mount, aid, roll, pitch, ball, onSnapshot, onAvailable }: {
  runKey: string
  mount: AttitudeMount
  aid: SharedValue<AttitudeAid>
  roll: SharedValue<number>; pitch: SharedValue<number>; ball: SharedValue<number>
  onSnapshot: (s: EngineSnapshot) => void
  onAvailable: (a: boolean) => void
}) {
  const { gyro, acc, grav, available } = useSpecificForceSensors()
  useReportAvailable(available, onAvailable)
  const state = useSharedValue(newAttitudeState())
  const lastT = useSharedValue(0)
  const lastPush = useSharedValue(0)
  const lastDraw = useSharedValue(0)
  useAnimatedReaction(
    () => gyro.sensor.value,
    (g) => {
      const now = Date.now()
      const prevT = lastT.value
      lastT.value = now
      if (prevT === 0) return
      const l = acc.value as SpecificForce, gr = grav.value as SpecificForce
      if (!l || !gr || !g) return  // no sample yet (the patched sensor id starts without a value)
      // Without a new fix for AID_STALE_MS the last acceleration and turn rate stop applying (dropout; parked).
      const a = agedAid(aid.value, now)
      const dt = (now - prevT) / 1000
      // In place: the state object lives on the UI thread and is never copied per sample.
      state.modify((st) => {
        'worklet'
        attitudeStep(st, mount, g.x, g.y, g.z, -(l.x + gr.x), -(l.y + gr.y), -(l.z + gr.z), dt, a)
        return st
      }, false)
      const s = state.value
      // Only real changes reach the view: a still device (or steady flight) then draws nothing new per sample.
      const r = rollOf(s), pt = pitchOf(s)
      if (now - lastDraw.value >= ATTITUDE_DRAW_MIN_MS) {
        let drew = false
        if (Math.abs(r - roll.value) >= DRAW_STEP_DEG) { roll.value = r; drew = true }
        if (Math.abs(pt - pitch.value) >= DRAW_STEP_DEG) { pitch.value = pt; drew = true }
        if (Math.abs(s.ball - ball.value) >= BALL_FULL / 50) { ball.value = s.ball; drew = true }
        if (drew) lastDraw.value = now
      }
      if (now - lastPush.value >= SNAPSHOT_MS) {
        lastPush.value = now
        scheduleOnRN(onSnapshot, {
          key: runKey, atMs: now, roll: r, pitch: pt, aligning: s.aligned < ALIGN_SECONDS,
          implausible: s.peakRate > MAX_PLAUSIBLE_RATE, still: s.still, lpx: s.lpx, lpy: s.lpy, lpz: s.lpz,
          runX: s.runX, runY: s.runY, runDv: s.runDv, runT: s.runT,
        })
      }
    },
  )
  return null
})

/** Before the first level (while the sheet is open): only the level capture (no attitude). */
const LevelSampler = memo(function LevelSampler({ runKey, onSnapshot, onAvailable }: {
  runKey: string; onSnapshot: (s: EngineSnapshot) => void; onAvailable: (a: boolean) => void
}) {
  const { gyro, acc: accel, grav, available } = useSpecificForceSensors()
  useReportAvailable(available, onAvailable)
  const cap = useSharedValue({ lpx: 0, lpy: 0, lpz: 0, still: 0, n: 0, t: 0, push: 0 })
  useAnimatedReaction(
    () => gyro.sensor.value,
    (g) => {
      const now = Date.now()
      const l = accel.value as SpecificForce, gr = grav.value as SpecificForce
      if (!l || !gr || !g) return
      const ax = -(l.x + gr.x), ay = -(l.y + gr.y), az = -(l.z + gr.z)
      const rate = Math.hypot(g.x, g.y, g.z)
      cap.modify((c) => {
        'worklet'
        const dt = c.t === 0 ? 0 : Math.min(0.25, (now - c.t) / 1000)
        c.t = now
        // The filter's own level capture, so "set level" and the filter judge stillness the same way.
        levelCaptureStep(c, ax, ay, az, rate, dt, Math.hypot(ax, ay, az) || 1)
        c.n += 1
        return c
      }, false)
      // (Read back after the step: a nested worklet captures variables by value, so it cannot set a flag here.)
      const c = cap.value
      if (now - c.push >= SNAPSHOT_MS) {
        cap.modify((v) => { 'worklet'; v.push = now; return v }, false)
        scheduleOnRN(onSnapshot, {
          key: runKey, atMs: now, roll: 0, pitch: 0, aligning: true, implausible: false,
          still: c.still, lpx: c.lpx, lpy: c.lpy, lpz: c.lpz, runX: 0, runY: 0, runDv: 0, runT: 0,
        })
      }
    },
  )
  return null
})

// ── The face ──────────────────────────────────────────────────────────────

const AttitudeFace = memo(function AttitudeFace({ size, roll, pitch, ball, trim, slip, draws, tone, label, sourceLabel }: {
  size: number
  roll: SharedValue<number>; pitch: SharedValue<number>; ball: SharedValue<number>; trim: SharedValue<number>
  /** Slip is measured (this device's accelerometer). A simulator's is not read: a bar resting in the middle would claim
   *  coordinated flight. */
  slip: boolean
  draws: boolean
  tone: 'none' | 'amber' | 'red' | 'grey'
  label: string
  sourceLabel: string
}) {
  const r = size / 2
  /** Pixels per degree of pitch: +-20 degrees fill the radius. */
  const ppd = r / 20
  const card = size * 3  // large enough to cover the face at any bank and +-40 degrees of pitch
  const cardStyle = useAnimatedStyle(() => {
    const pv = Math.max(-40, Math.min(40, pitch.value - trim.value))
    return { transform: [{ rotate: `${-roll.value}deg` }, { translateY: pv * ppd }] }
  })
  const scaleStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${-roll.value}deg` }] }))
  const ballStyle = useAnimatedStyle(() => {
    const b = Math.max(-1, Math.min(1, ball.value / BALL_FULL))
    return { transform: [{ translateX: b * r * 0.3 }] }
  })
  const ladder = useMemo(() => <PitchLadder card={card} ppd={ppd} size={size} />, [card, ppd, size])
  const scale = useMemo(() => <BankScale size={size} />, [size])
  const pointer = useMemo(() => <BankPointer size={size} />, [size])
  const symbol = useMemo(() => <MiniatureAircraft size={size} />, [size])
  const labelSize = Math.max(9, Math.round(size * 0.075))

  return (
    <View style={{ width: size, height: size, borderRadius: r, overflow: 'hidden', backgroundColor: draws ? SKY : DEAD, borderWidth: 2, borderColor: BEZEL }}>
      {draws && (
        <>
          <Animated.View style={[{ position: 'absolute', width: card, height: card, left: r - card / 2 - 2, top: r - card / 2 - 2 }, cardStyle]}>
            <View style={{ position: 'absolute', left: 0, right: 0, top: 0, height: card / 2, backgroundColor: SKY }} />
            <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: card / 2, backgroundColor: GROUND }} />
            {ladder}
          </Animated.View>
          <Animated.View style={[{ position: 'absolute', width: size, height: size, left: -2, top: -2 }, scaleStyle]} pointerEvents="none">
            {scale}
          </Animated.View>
          <View style={{ position: 'absolute', width: size, height: size, left: -2, top: -2 }} pointerEvents="none">
            {pointer}
          </View>
        </>
      )}
      {!draws && <View style={{ position: 'absolute', left: -2, top: -2 }} pointerEvents="none">{scale}</View>}
      {draws && <View style={{ position: 'absolute', left: -2, top: -2 }} pointerEvents="none">{symbol}</View>}
      {draws && slip && (
        <View style={{ position: 'absolute', left: r * 0.58 - 2, top: r * 1.38 - 2, width: r * 0.84, height: r * 0.18, borderRadius: r * 0.09, backgroundColor: 'rgba(0,0,0,0.55)' }} pointerEvents="none">
          <Animated.View style={[{ position: 'absolute', left: r * 0.345, top: r * 0.015, width: r * 0.15, height: r * 0.15, borderRadius: r * 0.075, backgroundColor: MARK }, ballStyle]} />
          {[-1, 1].map((k) => (
            <View key={k} style={{ position: 'absolute', left: r * (0.42 + k * 0.1) - 1, top: 0, width: 2, height: r * 0.18, backgroundColor: MARK }} />
          ))}
        </View>
      )}
      {tone === 'red' && <FailCross size={size} />}
      {label !== '' && (
        <View style={{ position: 'absolute', left: 0, right: 0, top: tone === 'red' || tone === 'grey' ? r - labelSize : r * 0.42, alignItems: 'center' }} pointerEvents="none">
          <Text
            style={annunciationStyle(tone === 'red' ? RED : tone === 'amber' ? AMBER : MARK, labelSize)}
            allowFontScaling={false} numberOfLines={1}
          >{label}</Text>
        </View>
      )}
      <View style={{ position: 'absolute', left: 0, right: 0, bottom: r * 0.1, alignItems: 'center' }} pointerEvents="none">
        <Text
          style={{
            color: 'rgba(255,255,255,0.85)', fontSize: Math.max(7, Math.round(size * 0.05)), fontWeight: '700', letterSpacing: 0.5,
            backgroundColor: 'rgba(0,0,0,0.55)', paddingHorizontal: 4, borderRadius: 3, overflow: 'hidden',
          }}
          allowFontScaling={false}
        >
          {sourceLabel}
        </Text>
      </View>
    </View>
  )
})

/** Turn rate from the position fixes: a bar growing from the centre toward the turn, with marks at standard rate.
 *  Independent of the motion sensors: a steady bank without it (or the reverse) shows that something is wrong.
 *  Not drawn at all without a usable rate (slow, no fix). */
const TurnRateBar = memo(function TurnRateBar({ size, position }: { size: number; position: GpsPosition | null }) {
  const { rate, health } = useTrackRate(position)
  if (health !== 'ok' || rate == null) return null
  const r = size / 2
  const half = r * 0.52, h = Math.max(4, r * 0.07)
  const f = turnBarFraction(rate)
  return (
    <View style={{ position: 'absolute', left: r - half, top: r * 1.62, width: half * 2, height: h, backgroundColor: 'rgba(0,0,0,0.55)' }} pointerEvents="none">
      <View style={{ position: 'absolute', top: 0, bottom: 0, left: f < 0 ? half * (1 + f) : half, width: Math.abs(f) * half, backgroundColor: TURN }} />
      {[-1, 0, 1].map((k) => (
        <View key={k} style={{ position: 'absolute', left: half * (1 + k / 2) - 1, top: -2, width: 2, height: h + 4, backgroundColor: MARK }} />
      ))}
    </View>
  )
})

/** Pitch ladder, +-30 degrees, drawn once into an SVG only as big as the ladder (not the whole card: the card is
 *  three diameters wide so it covers the face at any bank and pitch, and an SVG that size is a big bitmap). */
function PitchLadder({ card, ppd, size }: { card: number; ppd: number; size: number }) {
  const font = Math.max(8, Math.round(size * 0.06))
  const w = size * 0.9
  const h = 64 * ppd
  const cx = w / 2, cy = h / 2
  const lines: React.ReactNode[] = []
  for (let d = -30; d <= 30; d += 5) {
    if (d === 0) continue
    const y = cy - d * ppd
    const half = (d % 10 === 0 ? 0.2 : 0.1) * size
    lines.push(<Line key={`l${d}`} x1={cx - half} y1={y} x2={cx + half} y2={y} stroke={MARK} strokeWidth={1.5} />)
    if (d % 10 === 0) {
      const t = `${Math.abs(d)}`
      lines.push(<SvgText key={`a${d}`} x={cx - half - 3} y={y + font * 0.35} fill={MARK} fontSize={font} fontWeight="700" textAnchor="end">{t}</SvgText>)
      lines.push(<SvgText key={`b${d}`} x={cx + half + 3} y={y + font * 0.35} fill={MARK} fontSize={font} fontWeight="700" textAnchor="start">{t}</SvgText>)
    }
  }
  return (
    <>
      {/* Horizon line: a plain view across the whole card. */}
      <View style={{ position: 'absolute', left: 0, right: 0, top: card / 2 - 1, height: 2, backgroundColor: MARK }} />
      <Svg width={w} height={h} style={{ position: 'absolute', left: card / 2 - cx, top: card / 2 - cy }}>
        {lines}
      </Svg>
    </>
  )
}

/** Bank scale, turns with the horizon: ticks at 10, 20, 30, 45, 60 each side, a triangle at zero. */
function BankScale({ size }: { size: number }) {
  const r = size / 2
  const ro = r * 0.98
  const ticks: React.ReactNode[] = []
  for (const side of [-1, 1]) {
    for (const a of BANK_TICKS) {
      const len = a === 30 || a === 60 ? r * 0.16 : r * 0.09
      const rad = ((side * a - 90) * Math.PI) / 180
      ticks.push(
        <Line key={`${side}${a}`} x1={r + ro * Math.cos(rad)} y1={r + ro * Math.sin(rad)}
          x2={r + (ro - len) * Math.cos(rad)} y2={r + (ro - len) * Math.sin(rad)}
          stroke={MARK} strokeWidth={a === 30 || a === 60 ? 2.5 : 1.8} />,
      )
    }
  }
  const tw = r * 0.08
  return (
    <Svg width={size} height={size}>
      <Path d={`M ${r} ${r - ro + r * 0.13} L ${r - tw} ${r - ro + 1} L ${r + tw} ${r - ro + 1} Z`} fill={MARK} />
      {ticks}
    </Svg>
  )
}

/** Bank pointer, fixed at the top of the case: the turning scale is read against it. In a left bank the scale turns
 *  right, so the pointer stands on the scale's left half. A little smaller than the scale's zero triangle. */
function BankPointer({ size }: { size: number }) {
  const r = size / 2
  const tip = r * 0.18, base = r * 0.28, w = r * 0.065
  return (
    <Svg width={size} height={size}>
      <Path d={`M ${r} ${tip} L ${r - w} ${base} L ${r + w} ${base} Z`} fill={SYMBOL} />
    </Svg>
  )
}

/** Fixed miniature aircraft: wings, centre dot. */
function MiniatureAircraft({ size }: { size: number }) {
  const r = size / 2
  const w = r * 0.55, gap = r * 0.16, drop = r * 0.1, th = Math.max(3, r * 0.06)
  return (
    <Svg width={size} height={size}>
      <G stroke={BEZEL} strokeWidth={1}>
        <Path d={`M ${r - w} ${r - th / 2} L ${r - gap} ${r - th / 2} L ${r - gap} ${r + drop} L ${r - gap - th} ${r + drop} L ${r - gap - th} ${r + th / 2} L ${r - w} ${r + th / 2} Z`} fill={SYMBOL} />
        <Path d={`M ${r + w} ${r - th / 2} L ${r + gap} ${r - th / 2} L ${r + gap} ${r + drop} L ${r + gap + th} ${r + drop} L ${r + gap + th} ${r + th / 2} L ${r + w} ${r + th / 2} Z`} fill={SYMBOL} />
        <Circle cx={r} cy={r} r={th * 0.7} fill={SYMBOL} />
      </G>
    </Svg>
  )
}

// ── Sheet: level, trim, hide, and what the instrument is (and is not) ────

function AttitudeSheet({ open, onClose, health, source, mount, levelMsg, onSetLevel, onTrim, runYaw, onApplyYaw, onUseTurn, onHide, onMove, onResetPlace }: {
  open: boolean; onClose: () => void
  health: AttitudeHealth; source: 'device' | 'sim'
  mount: StoredAttitudeMount | null
  levelMsg: string | null
  onSetLevel: () => void; onTrim: (d: number) => void
  runYaw: number | null; onApplyYaw: () => void
  onUseTurn: () => void
  onHide: () => void
  onMove: () => void
  onResetPlace?: () => void
}) {
  const styles = useThemedStyles(makeStyles)
  const trimDeg = mount?.pitchTrimDeg ?? 0
  return (
    <NativeSheet isPresented={open} onDismiss={onClose} title={source === 'sim' ? 'Attitude indicator' : 'Attitude indicator (experimental)'} testID="attitude-sheet">
      <View style={styles.body}>
        <Text style={[styles.status, health.state === 'fail' ? styles.statusRed : health.state === 'ok' ? null : styles.statusAmber]}>
          {healthLabel(health) || 'Normal'}
        </Text>
        <Text style={styles.text}>
          {source === 'sim' && health.state === 'ok' ? 'Pitch and bank sent by the connected flight simulator.' : healthExplanation(health)}
        </Text>
        {source === 'device' && mount && (runYaw != null || (mount.yawDeg ?? 0) !== 0) && (
          <View style={styles.yawBox}>
            {(mount.yawDeg ?? 0) !== 0 && (
              <Text style={styles.hint}>Corrected for a device facing {sideText(-(mount.yawDeg ?? 0))} of the nose.</Text>
            )}
            {runYaw != null && (
              <Text style={styles.text} testID="attitude-run-yaw">
                {Math.abs(runYaw) < YAW_REPORT_DEG
                  ? `Takeoff run: the device faces within ${YAW_REPORT_DEG}° of straight back (${Math.abs(runYaw)}°).`
                  : `Takeoff run: the device faces ${sideText(-runYaw)} of the nose.`}
              </Text>
            )}
            {runYaw != null && Math.abs(runYaw) >= YAW_REPORT_DEG && (
              <TouchableOpacity style={styles.secondaryBtn} onPress={onApplyYaw} accessibilityRole="button" testID="attitude-apply-yaw">
                <Text style={styles.secondaryBtnTxt}>Correct for {Math.abs(runYaw)}°</Text>
              </TouchableOpacity>
            )}
            {runYaw != null && Math.abs(runYaw) >= YAW_REPORT_DEG && (
              <Text style={styles.hint}>The attitude re-aligns for a few seconds afterwards: correct on the ground or in straight and level flight.</Text>
            )}
          </View>
        )}
        {source === 'device' && (
          <>
            <TouchableOpacity style={styles.primaryBtn} onPress={onSetLevel} accessibilityRole="button" testID="attitude-set-level">
              <Text style={styles.primaryBtnTxt}>Set level now</Text>
            </TouchableOpacity>
            {levelMsg != null && <Text style={styles.note} testID="attitude-level-msg">{levelMsg}</Text>}
            <Text style={styles.hint}>
              Only for a device fixed to the aircraft (a cradle or panel mount, not a knee or lap), screen facing you,
              with the aircraft level: parked on level ground (nosewheel aircraft) or in steady straight-and-level
              cruise (tailwheel aircraft, which sit nose-high on the ground).
            </Text>
            {mount && (
              <View style={styles.trimRow}>
                <Text style={styles.trimLabel}>Aircraft symbol</Text>
                <TouchableOpacity style={styles.trimBtn} onPress={() => onTrim(-1)} accessibilityLabel="Lower the aircraft symbol one degree" disabled={trimDeg <= -TRIM_LIMIT}>
                  <Text style={styles.trimBtnTxt}>−</Text>
                </TouchableOpacity>
                <Text style={styles.trimValue}>{trimDeg > 0 ? `+${trimDeg}` : trimDeg}°</Text>
                <TouchableOpacity style={styles.trimBtn} onPress={() => onTrim(1)} accessibilityLabel="Raise the aircraft symbol one degree" disabled={trimDeg >= TRIM_LIMIT}>
                  <Text style={styles.trimBtnTxt}>+</Text>
                </TouchableOpacity>
              </View>
            )}
          </>
        )}
        <View style={styles.warnBox}>
          <Text style={styles.warnTitle}>{source === 'sim' ? 'Supplementary only' : 'Experimental, supplementary only'}</Text>
          <Text style={styles.warnText}>
            {source === 'sim' ? '' : 'Not yet validated in real flights. '}Not a certified instrument and not for flight in cloud. A phone in a cradle is not an aircraft gyro: it
            can be knocked, moved, overheat or lose GPS, and then it is wrong. Use it to cross-check, and as a last
            aid to keep the wings level and turn back toward clear weather, never instead of outside references or
            the aircraft's own instruments.
          </Text>
        </View>
        {source === 'device' && (
          <TouchableOpacity style={styles.secondaryBtn} onPress={onUseTurn} accessibilityRole="button" testID="attitude-use-turn">
            <Text style={styles.secondaryBtnTxt}>On a knee or lap? Use the GPS turn indicator</Text>
          </TouchableOpacity>
        )}
        <PlaceButtons onMove={onMove} onResetPlace={onResetPlace} />
        <TouchableOpacity style={styles.secondaryBtn} onPress={onHide} accessibilityRole="button">
          <Text style={styles.secondaryBtnTxt}>Hide the attitude indicator</Text>
        </TouchableOpacity>
      </View>
    </NativeSheet>
  )
}

/** "28° to the left" (negative) / "to the right" (positive). */
function sideText(deg: number): string {
  return `${Math.abs(Math.round(deg))}° to the ${deg < 0 ? 'left' : 'right'}`
}

const makeStyles = (t: typeof theme) => ({
  ...makeInstrumentSheetStyles(t),
  yawBox: { gap: t.space2 },
  trimRow: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: t.space3 },
  trimLabel: { color: t.textSecondary, fontSize: t.textMd, flex: 1 },
  trimBtn: { width: 40, height: 36, borderRadius: t.radiusMd, borderWidth: 1, borderColor: t.borderStrong, alignItems: 'center' as const, justifyContent: 'center' as const },
  trimBtnTxt: { color: t.textPrimary, fontSize: t.textLg, fontWeight: '700' as const },
  trimValue: { color: t.textPrimary, fontSize: t.textMd, fontWeight: '700' as const, minWidth: 36, textAlign: 'center' as const },
})
