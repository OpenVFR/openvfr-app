/**
 * AttitudeIndicator -- a classic round attitude indicator (artificial
 * horizon) over the map in flying mode: blue sky over brown ground, pitch
 * ladder every 5 degrees, a fixed bank scale (10, 20, 30, 45, 60) read by the
 * sky pointer on the card, a slip/skid bar under the pointer and a fixed
 * miniature aircraft.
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
  attitudeHealth, attitudeStep, coordinatedBankDeg, mountYawFromRun, YAW_REPORT_DEG, healthDrawsAttitude, healthExplanation, healthLabel,
  levelErrorDeg, mountFromGravity, newAttitudeState, newMiscompare, pitchOf, rollOf, trackRateDegS, updateMiscompare,
  AIRBORNE_SPEED_KTS, ALIGN_SECONDS, MAX_PLAUSIBLE_RATE, SNAPSHOT_MS, MOUNT_MOVED_PITCH_DEG, MOUNT_MOVED_ROLL_DEG,
  MOUNT_TURNED_PITCH_DEG, MOUNT_TURNED_ROLL_DEG,
  type AidFix, type AttitudeAid, type AttitudeHealth, type AttitudeMount, type MiscompareState, type StoredAttitudeMount,
} from '@open-vfr/shared/attitude'
import type { GpsPosition } from '../utils/gpsTypes'
import type { ValueStore } from '../utils/valueStore'
import { useAppActive } from '../hooks/useAppActive'
import type { SimAttitudeSample } from '../hooks/useSimInput'
import { NativeSheet } from './NativeSheet'
import { theme, useThemedStyles } from '../styles/theme'


// Instrument colours: fixed, not themed -- an attitude indicator reads the same in every theme.
const SKY = 'rgb(38, 120, 196)'
const GROUND = 'rgb(122, 78, 38)'
const MARK = 'rgb(255, 255, 255)'
const SYMBOL = 'rgb(255, 196, 0)'
const BEZEL = 'rgb(20, 22, 26)'
const DEAD = 'rgb(48, 52, 58)'
const RED = 'rgb(230, 40, 40)'
const AMBER = 'rgb(255, 176, 0)'

const SENSOR_INTERVAL_MS = 20
/** Smallest attitude change that is drawn, degrees (about one dp of horizon movement at the largest size). */
const DRAW_STEP_DEG = 0.2
/**
 * At most one redraw per this many ms (~15 Hz). Every change of the card redraws the whole window, map included:
 * measured on a low-end tablet (release build), a 20 Hz simulator attitude cost ~14 % of a core on the render
 * thread and ~4 % on the UI thread. 15 Hz still reads as smooth motion for an instrument glanced at.
 */
const DRAW_MIN_MS = 66
/** Same stillness threshold as the filter: 3 deg/s. */
const STILL_RATE = (3 * Math.PI) / 180
const BANK_TICKS = [10, 20, 30, 45, 60]
/** Snapshot of the filter for the JS side, sent from the UI thread every SNAPSHOT_MS. `atMs` is when the JS side
 *  received it (set in onSnapshot): staleness is judged on the thread that judges it. */
type EngineSnapshot = {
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
  onHide: () => void
  /** Switch the slot to the GPS turn indicator (device on a knee or lap). */
  onUseTurn: () => void
}

export const AttitudeIndicator = memo(function AttitudeIndicator(p: Props) {
  const appActive = useAppActive()
  // While an external simulator drives the position, the picture is the simulator's or none: this device sits on
  // a desk and its attitude says nothing about the simulated aircraft. A simulator that sends no attitude (some
  // bridges send only the position) or stops sending it fails as "no sim data".
  // The packets themselves never re-render this component: they go straight into the shared values (below), and
  // the health check reads the store once a second.
  const source: 'device' | 'sim' = p.simAttitude != null ? 'sim' : 'device'
  // The aircraft-symbol trim corrects this device's mount; a simulator's attitude is exact and gets none.
  const trimDeg = source === 'device' ? (p.mount?.pitchTrimDeg ?? 0) : 0
  const trim = useSharedValue(trimDeg)
  useEffect(() => { trim.value = trimDeg }, [trimDeg, trim])

  const roll = useSharedValue(0)
  const pitch = useSharedValue(0)
  const ball = useSharedValue(0)

  // Simulator picture: written straight into the shared values, no React render per packet.
  useEffect(() => {
    if (!p.simAttitude) return
    // Same drawing limits as the device source (DRAW_MIN_MS is also the store's rate limit in useSimInput).
    const push = () => {
      const s = p.simAttitude!.get()
      if (!s) return
      if (Math.abs(s.rollDeg - roll.value) >= DRAW_STEP_DEG) roll.value = s.rollDeg
      if (Math.abs(s.pitchDeg - pitch.value) >= DRAW_STEP_DEG) pitch.value = s.pitchDeg
      if (ball.value !== 0) ball.value = 0
    }
    push()
    return p.simAttitude.subscribe(push)
  }, [p.simAttitude, roll, pitch, ball])

  // ── GPS aiding (once per real fix) ─────────────────────────────────────
  const aid = useSharedValue<AttitudeAid>({ speedMps: 0, accelMps2: 0, turnRateRadS: NaN })
  const fixesRef = useRef<AidFix[]>([])
  const lastFixRef = useRef<{ tMs: number; speedKts: number }>({ tMs: 0, speedKts: 0 })
  const miscompareRef = useRef<MiscompareState>(newMiscompare())
  const snapRef = useRef<EngineSnapshot | null>(null)
  /** When the device sensors were last (re)started, for the start grace. */
  const startedRef = useRef(Date.now())
  useEffect(() => {
    const pos = p.aidPosition
    if (!pos) {
      fixesRef.current = []
      aid.value = { speedMps: 0, accelMps2: 0, turnRateRadS: NaN }
      return
    }
    // Rates from the receiver's own fix times (arrival times bunch up when the JS thread is busy); freshness from
    // the arrival time, on the same clock as the health check.
    const now = pos.fixTimeMs ?? Date.now()
    const prev = fixesRef.current[fixesRef.current.length - 1]
    if (prev && now <= prev.tMs) return  // the same fix again, or an older one
    const fix: AidFix = { tMs: now, speedKts: pos.noSpeed ? 0 : pos.speedKts, trackDeg: pos.trackDeg }
    fixesRef.current = [...fixesRef.current.filter((f) => now - f.tMs <= 4_000), fix]
    lastFixRef.current = { tMs: Date.now(), speedKts: fix.speedKts }
    const dtS = prev ? (now - prev.tMs) / 1000 : 0
    // Up to 6 s between fixes (a busy JS thread, a missed fix): still the mean acceleration over that span.
    const accel = prev && dtS > 0.5 && dtS <= 6 ? ((fix.speedKts - prev.speedKts) * 0.514444) / dtS : 0
    const rate = fix.speedKts >= AIRBORNE_SPEED_KTS / 2 ? trackRateDegS(fixesRef.current) : null
    aid.value = {
      speedMps: fix.speedKts * 0.514444,
      accelMps2: Math.max(-5, Math.min(5, accel)),
      turnRateRadS: rate == null ? NaN : (rate * Math.PI) / 180,
    }
    // Independent cross-check: the bank the GPS turn implies against the bank drawn.
    const snap = snapRef.current
    if (snap && source === 'device') {
      const gpsBank = rate == null ? null : coordinatedBankDeg(fix.speedKts, rate)
      miscompareRef.current = updateMiscompare(miscompareRef.current, snap.roll, gpsBank, fix.speedKts, Math.min(3, dtS || 1))
    }
  }, [p.aidPosition, aid, source])

  // ── Health (once a second while shown) ─────────────────────────────────
  const leveled = useMemo(() => {
    if (!p.mount) return null
    const r = mountFromGravity(p.mount.gx, p.mount.gy, p.mount.gz, p.mount.yawDeg ?? 0)
    return r.ok ? r.mount : null
  }, [p.mount])
  const [sensorsAvailable, setSensorsAvailable] = useState(true)
  const [health, setHealth] = useState<AttitudeHealth>({ state: 'starting' })
  const [mountMoved, setMountMoved] = useState(false)
  /** Mount yaw measured on the last ground run with the current mount, degrees (null = no verdict yet). */
  const [runYaw, setRunYaw] = useState<number | null>(null)
  const lastEvalRef = useRef(0)
  const evaluate = useCallback(() => {
    const now = Date.now()
    // This timer itself ran late: the JS thread was blocked, and snapshots queued behind it have not been delivered
    // yet. Judge on the next tick instead of flashing a sensor failure that was only a busy JS thread.
    const stalled = lastEvalRef.current > 0 && now - lastEvalRef.current > 2_500
    lastEvalRef.current = now
    if (stalled) return
    const snap = snapRef.current
    const simNow = p.simAttitude?.get() ?? null
    // Parked (a real GPS flight, a fresh fix says stationary) and the device still: is it where it was leveled?
    // Not in the simulators: there the device is not in an aircraft at all.
    let moved = p.gpsFlight ? mountMoved : false
    if (!p.gpsFlight && mountMoved) setMountMoved(false)
    // (A parked receiver repeats the same fix, which useGps does not re-publish: no freshness test here.)
    const parked = p.gpsFlight && p.aidPosition != null && !p.aidPosition.noSpeed && p.aidPosition.speedKts < 2
    if (leveled && snap && snap.still > 5 && parked) {
      const e = levelErrorDeg(leveled, snap.lpx, snap.lpy, snap.lpz)
      moved = e != null && (Math.abs(e.roll) > MOUNT_MOVED_ROLL_DEG || Math.abs(e.pitch) > MOUNT_MOVED_PITCH_DEG)
      if (moved !== mountMoved) setMountMoved(moved)
    }
    // Held still far from its level at any time: turned in the mount (portrait <-> landscape, flipped, re-seated).
    let turned = false
    if (leveled && snap && snap.still > 2) {
      const e = levelErrorDeg(leveled, snap.lpx, snap.lpy, snap.lpz)
      turned = e != null && (Math.abs(e.roll) > MOUNT_TURNED_ROLL_DEG || Math.abs(e.pitch) > MOUNT_TURNED_PITCH_DEG)
    }
    if (source === 'device' && snap) {
      const y = mountYawFromRun(snap)
      if (y != null) {
        const r = Math.round(y)
        setRunYaw((prev) => (prev === r ? prev : r))
      }
    }
    const angled = source === 'device' && runYaw != null && Math.abs(runYaw) >= YAW_REPORT_DEG
    const h = attitudeHealth({
      nowMs: now,
      source,
      sensorsAvailable,
      leveled: leveled != null,
      lastSampleMs: source === 'sim' ? (simNow?.atMs ?? 0) : (snap?.atMs ?? 0),
      startedMs: startedRef.current,
      aligning: snap?.aligning ?? true,
      implausible: snap?.implausible ?? false,
      gpsFlight: p.gpsFlight,
      lastFixMs: lastFixRef.current.tMs,
      lastFixSpeedKts: lastFixRef.current.speedKts,
      miscompare: miscompareRef.current.active,
      mountMoved: moved,
      mountTurned: turned,
      mountAngled: angled,
    })
    setHealth((prev) => (sameHealth(prev, h) ? prev : h))
  }, [p.simAttitude, p.gpsFlight, p.aidPosition, leveled, sensorsAvailable, source, mountMoved, runYaw])
  useEffect(() => {
    evaluate()
    const t = setInterval(evaluate, 1000)
    return () => clearInterval(t)
  }, [evaluate])

  // A new level, a new source or a return from the background starts a fresh alignment.
  const engineKey = `${p.mount?.at ?? 0}:${p.mount?.yawDeg ?? 0}`
  useEffect(() => {
    snapRef.current = null
    miscompareRef.current = newMiscompare()
    startedRef.current = Date.now()
    setRunYaw(null)
  }, [engineKey, appActive, source])

  const onSnapshot = useCallback((s: EngineSnapshot) => { snapRef.current = { ...s, atMs: Date.now() } }, [])

  const [sheetOpen, setSheetOpen] = useState(false)
  const [levelMsg, setLevelMsg] = useState<string | null>(null)
  const setLevel = useCallback(() => {
    const snap = snapRef.current
    if (!snap || Date.now() - snap.atMs > 2_000) { setLevelMsg('No motion sensor data yet.'); return }
    if (snap.still < 2) { setLevelMsg('Hold still: the device (and aircraft) must be steady for two seconds.'); return }
    const fixes = fixesRef.current
    const last = fixes[fixes.length - 1]
    if (p.gpsFlight && last && last.speedKts >= AIRBORNE_SPEED_KTS) {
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
    p.onMountChange({ gx: snap.lpx, gy: snap.lpy, gz: snap.lpz, pitchTrimDeg: p.mount?.pitchTrimDeg ?? 0, at: Date.now() })
    setMountMoved(false)
    setLevelMsg('Level set. The horizon aligns in a few seconds.')
  }, [p])

  const adjustTrim = useCallback((d: number) => {
    if (!p.mount) return
    const v = Math.max(-TRIM_LIMIT, Math.min(TRIM_LIMIT, (p.mount.pitchTrimDeg ?? 0) + d))
    p.onMountChange({ ...p.mount, pitchTrimDeg: v })
  }, [p])

  const applyYaw = useCallback(() => {
    if (!p.mount || runYaw == null) return
    const yaw = ((((p.mount.yawDeg ?? 0) + runYaw) % 360) + 540) % 360 - 180
    p.onMountChange({ ...p.mount, yawDeg: yaw })
  }, [p, runYaw])

  const draws = healthDrawsAttitude(health)
  const label = healthLabel(health)
  const tone: 'none' | 'amber' | 'red' | 'grey' = health.state === 'ok' ? 'none'
    : health.state === 'fail' ? 'red'
    : health.state === 'not-leveled' || health.state === 'starting' ? 'grey'
    : 'amber'

  return (
    <>
      {source === 'device' && appActive && leveled && (
        <DeviceAttitudeEngine key={engineKey} mount={leveled} aid={aid} roll={roll} pitch={pitch} ball={ball} onSnapshot={onSnapshot} onAvailable={setSensorsAvailable} />
      )}
      {/* Not leveled: the engine still runs (without a mount) so "set level" has a sample to take. */}
      {source === 'device' && appActive && !leveled && (
        <LevelSampler onSnapshot={onSnapshot} onAvailable={setSensorsAvailable} />
      )}
      <TouchableOpacity
        activeOpacity={0.85}
        onPress={() => { setLevelMsg(null); setSheetOpen(true) }}
        accessibilityRole="button"
        accessibilityLabel={`Attitude indicator${label ? `, ${label}` : ''}. Tap for level and options.`}
        testID="attitude-indicator"
      >
        <AttitudeFace
          size={p.size} roll={roll} pitch={pitch} ball={ball} trim={trim}
          draws={draws} tone={tone} label={label} sourceLabel={source === 'sim' ? 'SIM' : 'DEVICE'}
        />
      </TouchableOpacity>
      <AttitudeSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        health={health}
        source={source}
        mount={p.mount}
        levelMsg={levelMsg}
        onSetLevel={setLevel}
        onTrim={adjustTrim}
        runYaw={runYaw}
        onApplyYaw={applyYaw}
        onUseTurn={() => { setSheetOpen(false); p.onUseTurn() }}
        onHide={() => { setSheetOpen(false); p.onHide() }}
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

const DeviceAttitudeEngine = memo(function DeviceAttitudeEngine({ mount, aid, roll, pitch, ball, onSnapshot, onAvailable }: {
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
      const a = aid.value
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
      if (now - lastDraw.value >= DRAW_MIN_MS) {
        let drew = false
        if (Math.abs(r - roll.value) >= DRAW_STEP_DEG) { roll.value = r; drew = true }
        if (Math.abs(pt - pitch.value) >= DRAW_STEP_DEG) { pitch.value = pt; drew = true }
        if (Math.abs(s.ball - ball.value) >= BALL_FULL / 50) { ball.value = s.ball; drew = true }
        if (drew) lastDraw.value = now
      }
      if (now - lastPush.value >= SNAPSHOT_MS) {
        lastPush.value = now
        scheduleOnRN(onSnapshot, {
          atMs: now, roll: r, pitch: pt, aligning: s.aligned < ALIGN_SECONDS,
          implausible: s.peakRate > MAX_PLAUSIBLE_RATE, still: s.still, lpx: s.lpx, lpy: s.lpy, lpz: s.lpz,
          runX: s.runX, runY: s.runY, runDv: s.runDv, runT: s.runT,
        })
      }
    },
  )
  return null
})

/** Before the first level: only the low-pass and stillness the level capture needs (no attitude). */
const LevelSampler = memo(function LevelSampler({ onSnapshot, onAvailable }: { onSnapshot: (s: EngineSnapshot) => void; onAvailable: (a: boolean) => void }) {
  const { gyro, acc: accel, grav, available } = useSpecificForceSensors()
  useReportAvailable(available, onAvailable)
  const acc = useSharedValue({ lpx: 0, lpy: 0, lpz: 0, still: 0, n: 0, t: 0, push: 0 })
  useAnimatedReaction(
    () => gyro.sensor.value,
    (g) => {
      const now = Date.now()
      const l = accel.value as SpecificForce, gr = grav.value as SpecificForce
      if (!l || !gr || !g) return
      const ax = -(l.x + gr.x), ay = -(l.y + gr.y), az = -(l.z + gr.z)
      const rate = Math.hypot(g.x, g.y, g.z)
      acc.modify((a) => {
        'worklet'
        const dt = a.t === 0 ? 0 : Math.min(0.25, (now - a.t) / 1000)
        a.t = now
        const k = a.n === 0 ? 1 : Math.min(1, dt / 1.0)
        a.lpx += (ax - a.lpx) * k; a.lpy += (ay - a.lpy) * k; a.lpz += (az - a.lpz) * k
        const gNorm = Math.hypot(a.lpx, a.lpy, a.lpz) || 1
        const dev = Math.hypot(ax - a.lpx, ay - a.lpy, az - a.lpz) / gNorm
        a.still = rate < STILL_RATE && dev < 0.03 ? a.still + dt : 0
        a.n += 1
        return a
      }, false)
      const a = acc.value
      if (now - a.push >= SNAPSHOT_MS) {
        acc.modify((v) => { 'worklet'; v.push = now; return v }, false)
        scheduleOnRN(onSnapshot, {
          atMs: now, roll: 0, pitch: 0, aligning: true, implausible: false,
          still: a.still, lpx: a.lpx, lpy: a.lpy, lpz: a.lpz, runX: 0, runY: 0, runDv: 0, runT: 0,
        })
      }
    },
  )
  return null
})

// ── The face ──────────────────────────────────────────────────────────────

const AttitudeFace = memo(function AttitudeFace({ size, roll, pitch, ball, trim, draws, tone, label, sourceLabel }: {
  size: number
  roll: SharedValue<number>; pitch: SharedValue<number>; ball: SharedValue<number>; trim: SharedValue<number>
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
  const pointerStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${-roll.value}deg` }] }))
  const ballStyle = useAnimatedStyle(() => {
    const b = Math.max(-1, Math.min(1, ball.value / BALL_FULL))
    return { transform: [{ translateX: b * r * 0.14 }] }
  })
  const ladder = useMemo(() => <PitchLadder card={card} ppd={ppd} size={size} />, [card, ppd, size])
  const scale = useMemo(() => <BankScale size={size} />, [size])
  const pointer = useMemo(() => <SkyPointer size={size} />, [size])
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
          <Animated.View style={[{ position: 'absolute', width: size, height: size, left: -2, top: -2 }, pointerStyle]} pointerEvents="none">
            {pointer}
            <Animated.View style={[{ position: 'absolute', left: r - r * 0.09, top: r * 0.33, width: r * 0.18, height: Math.max(3, r * 0.05), backgroundColor: MARK, borderRadius: 1 }, ballStyle]} />
          </Animated.View>
        </>
      )}
      <View style={{ position: 'absolute', left: -2, top: -2 }} pointerEvents="none">{scale}</View>
      {draws && <View style={{ position: 'absolute', left: -2, top: -2 }} pointerEvents="none">{symbol}</View>}
      {tone === 'red' && <FailCross size={size} />}
      {label !== '' && (
        <View style={{ position: 'absolute', left: 0, right: 0, top: tone === 'red' || tone === 'grey' ? r - labelSize : r * 1.32, alignItems: 'center' }} pointerEvents="none">
          <Text
            style={{
              color: tone === 'red' ? RED : tone === 'amber' ? AMBER : MARK, fontSize: labelSize, fontWeight: '800',
              backgroundColor: 'rgba(0,0,0,0.72)', paddingHorizontal: 5, paddingVertical: 1, borderRadius: 3, overflow: 'hidden',
            }}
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

/** Fixed bank scale on the case: ticks at 10, 20, 30, 45, 60 each side, a triangle at zero. */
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

/** Sky pointer: on the card, points up into the sky, read against the fixed bank scale. */
function SkyPointer({ size }: { size: number }) {
  const r = size / 2
  const tip = r * 0.18, base = r * 0.3, w = r * 0.08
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

function FailCross({ size }: { size: number }) {
  const m = size * 0.2
  return (
    <Svg width={size} height={size} style={{ position: 'absolute', left: -2, top: -2 }} pointerEvents="none">
      <Line x1={m} y1={m} x2={size - m} y2={size - m} stroke={RED} strokeWidth={4} />
      <Line x1={size - m} y1={m} x2={m} y2={size - m} stroke={RED} strokeWidth={4} />
    </Svg>
  )
}

// ── Sheet: level, trim, hide, and what the instrument is (and is not) ────

function AttitudeSheet({ open, onClose, health, source, mount, levelMsg, onSetLevel, onTrim, runYaw, onApplyYaw, onUseTurn, onHide }: {
  open: boolean; onClose: () => void
  health: AttitudeHealth; source: 'device' | 'sim'
  mount: StoredAttitudeMount | null
  levelMsg: string | null
  onSetLevel: () => void; onTrim: (d: number) => void
  runYaw: number | null; onApplyYaw: () => void
  onUseTurn: () => void
  onHide: () => void
}) {
  const styles = useThemedStyles(makeStyles)
  const trimDeg = mount?.pitchTrimDeg ?? 0
  return (
    <NativeSheet isPresented={open} onDismiss={onClose} title="Attitude indicator" testID="attitude-sheet">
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
          <Text style={styles.warnTitle}>Supplementary only</Text>
          <Text style={styles.warnText}>
            Not a certified instrument and not for flight in cloud. A phone in a cradle is not an aircraft gyro: it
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
  yawBox: { gap: t.space2 },
  body: { padding: t.space4, gap: t.space3 },
  status: { color: t.textPrimary, fontSize: t.textLg, fontWeight: '800' as const },
  statusAmber: { color: t.accentYellow },
  statusRed: { color: t.statusDanger },
  text: { color: t.textSecondary, fontSize: t.textMd },
  hint: { color: t.textMuted, fontSize: t.textSm },
  note: { color: t.textPrimary, fontSize: t.textSm, fontWeight: '600' as const },
  primaryBtn: { backgroundColor: t.accentBlue, borderRadius: t.radiusMd, paddingVertical: t.space3, alignItems: 'center' as const },
  primaryBtnTxt: { color: '#fff', fontSize: t.textMd, fontWeight: '700' as const },
  secondaryBtn: { borderWidth: 1, borderColor: t.borderStrong, borderRadius: t.radiusMd, paddingVertical: t.space3, paddingHorizontal: t.space3, alignItems: 'center' as const },
  secondaryBtnTxt: { color: t.textPrimary, fontSize: t.textMd, fontWeight: '600' as const, textAlign: 'center' as const },
  trimRow: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: t.space3 },
  trimLabel: { color: t.textSecondary, fontSize: t.textMd, flex: 1 },
  trimBtn: { width: 40, height: 36, borderRadius: t.radiusMd, borderWidth: 1, borderColor: t.borderStrong, alignItems: 'center' as const, justifyContent: 'center' as const },
  trimBtnTxt: { color: t.textPrimary, fontSize: t.textLg, fontWeight: '700' as const },
  trimValue: { color: t.textPrimary, fontSize: t.textMd, fontWeight: '700' as const, minWidth: 36, textAlign: 'center' as const },
  warnBox: { borderWidth: 1, borderColor: t.accentYellow, borderRadius: t.radiusMd, padding: t.space3, gap: t.space1 },
  warnTitle: { color: t.accentYellow, fontSize: t.textMd, fontWeight: '700' as const },
  warnText: { color: t.textSecondary, fontSize: t.textSm },
})

/** Shown once, before the attitude indicator is first turned on. */
export function AttitudeIntroSheet({ open, onCancel, onAccept }: { open: boolean; onCancel: () => void; onAccept: () => void }) {
  const styles = useThemedStyles(makeStyles)
  return (
    <NativeSheet isPresented={open} onDismiss={onCancel} title="Attitude indicator" testID="attitude-intro">
      <View style={styles.body}>
        <View style={styles.warnBox}>
          <Text style={styles.warnTitle}>Supplementary only, not for flight in cloud</Text>
          <Text style={styles.warnText}>
            This is not a certified instrument. It shows pitch and bank from this device's gyroscope and
            accelerometer, corrected with GPS, or the attitude a connected flight simulator sends. A phone or tablet
            is not an aircraft gyro: if it is knocked, moved in its mount, gets hot or loses GPS, it is wrong.
          </Text>
        </View>
        <Text style={styles.text}>For a usable picture:</Text>
        <Text style={styles.hint}>
          {'\u2022'} Fix the device to the aircraft (a cradle or panel mount), screen facing you and roughly upright,
          facing straight back from the nose. On a knee or lap it moves with your leg: choose the GPS turn indicator
          there (tap the instrument), which no movement of the device can affect.{'\n'}
          {'\u2022'} Tap the instrument and Set level with the aircraft level: parked on level ground, or in steady
          straight-and-level cruise for a tailwheel aircraft.{'\n'}
          {'\u2022'} A red cross or SET LEVEL means no attitude is shown; an amber note means check it against the
          outside view and your instruments.
        </Text>
        <TouchableOpacity style={styles.primaryBtn} onPress={onAccept} accessibilityRole="button" testID="attitude-intro-accept">
          <Text style={styles.primaryBtnTxt}>I understand, show it</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.secondaryBtn} onPress={onCancel} accessibilityRole="button">
          <Text style={styles.secondaryBtnTxt}>Cancel</Text>
        </TouchableOpacity>
      </View>
    </NativeSheet>
  )
}
