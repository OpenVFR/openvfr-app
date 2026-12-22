/**
 * Replays a flight with known true motion through the attitude filter (tests only, not used by the apps).
 *
 * The motion comes from a simulator recording (apps/native/scripts/xplane-record.mjs) or a computed flight. It is
 * turned into what a phone in a cradle would measure (gyroscope and accelerometer with bias, noise and engine
 * vibration, 50 Hz; GPS once a second, a second late), run through the same functions the instrument uses, and
 * compared with the true attitude per phase of flight. What matters most for safety is counted apart: seconds with a
 * badly wrong bank and no warning on the instrument.
 */

import {
  agedAid, aidFromFix, attitudeHealth, attitudeStep, coordinatedBankDeg, fixSequence, mountFromGravity,
  newAttitudeState, newMiscompare, pitchOf, rollOf, updateMiscompare,
  ALIGN_SECONDS, G0, KT_TO_MPS, MAX_PLAUSIBLE_RATE, SNAPSHOT_MS,
  type AidFix, type AttitudeAid, type AttitudeMount,
} from './attitude'

const RAD = Math.PI / 180

/** One sample of the true motion. Angles deg (nose up, right wing down positive), rates deg/s about the body axes
 *  (roll right, pitch up, yaw right positive), specific force m/s^2 along nose / right wing / down. */
export type TruthSample = {
  t: number
  pitch: number; roll: number; hdg: number
  p: number; q: number; r: number
  fx: number; fy: number; fz: number
  gsMps: number; trkDeg: number; vyMps: number; aglM: number
}

/** A north-east-down vector in body axes. */
export function nedToBody(n: number, e: number, d: number, pitchDeg: number, rollDeg: number, hdgDeg: number): [number, number, number] {
  const ct = Math.cos(pitchDeg * RAD), st = Math.sin(pitchDeg * RAD)
  const cp = Math.cos(rollDeg * RAD), sp = Math.sin(rollDeg * RAD)
  const ch = Math.cos(hdgDeg * RAD), sh = Math.sin(hdgDeg * RAD)
  return [
    ct * ch * n + ct * sh * e - st * d,
    (sp * st * ch - cp * sh) * n + (sp * st * sh + cp * ch) * e + sp * ct * d,
    (cp * st * ch + sp * sh) * n + (cp * st * sh - sp * ch) * e + cp * ct * d,
  ]
}

/** X-Plane's recording. Its local axes are x east, y up, z south; the accelerometer feels acceleration minus gravity. */
export function parseRecording(csv: string): { samples: TruthSample[]; gNormal: number[] } {
  const [head, ...lines] = csv.trim().split(/\r?\n/)
  const names = head.split(',')
  const samples: TruthSample[] = []
  const gNormal: number[] = []
  for (const line of lines) {
    const v = line.split(',').map(Number)
    if (v.length !== names.length || !v.every(Number.isFinite)) continue
    const c = Object.fromEntries(names.map((n, i) => [n, v[i]])) as Record<string, number>
    const prev = samples[samples.length - 1]
    if (prev && c.t <= prev.t) continue
    const [fx, fy, fz] = nedToBody(-c.az, c.ax, -c.ay - G0, c.pitch, c.roll, c.hdg)
    samples.push({
      t: c.t, pitch: c.pitch, roll: c.roll, hdg: c.hdg, p: c.p, q: c.q, r: c.r, fx, fy, fz,
      gsMps: c.gs, trkDeg: c.trk, vyMps: c.vy, aglM: c.agl,
    })
    gNormal.push(c.gnrml)
  }
  return { samples, gNormal }
}

const wrap180 = (d: number) => ((d % 360) + 540) % 360 - 180

/**
 * Do the recorded rates and forces belong to the recorded attitude? RMS difference between the recorded body rates
 * and those the attitude changes imply (deg/s), so a wrong sign or unit is found before the filter is blamed for it.
 */
export function rateMismatch(s: readonly TruthSample[]): { p: number; q: number; r: number } {
  const sum = { p: 0, q: 0, r: 0 }
  let n = 0
  for (let i = 1; i + 1 < s.length; i++) {
    const a = s[i - 1], b = s[i + 1], m = s[i], dt = b.t - a.t
    if (!(dt > 0) || dt > 0.2 || Math.abs(m.pitch) > 60) continue
    const dRoll = wrap180(b.roll - a.roll) / dt, dPitch = (b.pitch - a.pitch) / dt, dHdg = wrap180(b.hdg - a.hdg) / dt
    const cr = Math.cos(m.roll * RAD), sr = Math.sin(m.roll * RAD), ct = Math.cos(m.pitch * RAD), st = Math.sin(m.pitch * RAD)
    sum.p += (m.p - (dRoll - dHdg * st)) ** 2
    sum.q += (m.q - (dPitch * cr + dHdg * sr * ct)) ** 2
    sum.r += (m.r - (-dPitch * sr + dHdg * cr * ct)) ** 2
    n++
  }
  const rms = (x: number) => Math.sqrt(x / Math.max(1, n))
  return { p: rms(sum.p), q: rms(sum.q), r: rms(sum.r) }
}

export type PhoneModel = {
  /** Screen leaning back from vertical, degrees. */
  tiltDeg: number
  /** The phone turned in its mount after or without the level knowing: nose this far right of the phone's back. */
  yawDeg: number
  gyroBiasDegS: [number, number, number]
  /** Standard deviations per sample. */
  gyroNoiseDegS: number
  accelNoise: number
  /** Engine and airframe vibration on the accelerometer while the aircraft moves, m/s^2 (standard deviation). */
  vibration: number
  gpsLagS: number
  gpsSpeedNoiseKt: number
  gpsTrackNoiseDeg: number
  /** No GPS fixes from / to, seconds into the flight. */
  gpsGap?: [number, number]
  seed: number
}

/** A mid-range phone in a cradle in a light aircraft. */
export const TYPICAL_PHONE: PhoneModel = {
  tiltDeg: 20, yawDeg: 0, gyroBiasDegS: [0.4, -0.3, 0.3], gyroNoiseDegS: 0.15, accelNoise: 0.05, vibration: 0.8,
  gpsLagS: 1, gpsSpeedNoiseKt: 0.3, gpsTrackNoiseDeg: 0.5, seed: 1,
}

type Mat = [number, number, number, number, number, number, number, number, number]
/** North-east-down to body, row by row. */
function bodyMatrix(s: TruthSample): Mat {
  const n = nedToBody(1, 0, 0, s.pitch, s.roll, s.hdg), e = nedToBody(0, 1, 0, s.pitch, s.roll, s.hdg), d = nedToBody(0, 0, 1, s.pitch, s.roll, s.hdg)
  return [n[0], e[0], d[0], n[1], e[1], d[1], n[2], e[2], d[2]]
}

/**
 * The samples with body rates taken from the attitude changes instead of the recorded ones. A recording holds some 20
 * momentary rates a second; added up they miss the recorded attitude by tens of degrees after minutes, an error no
 * real gyroscope (which measures all of the motion) has and which would be blamed on the filter.
 */
export function withRatesFromAttitude(s: readonly TruthSample[]): TruthSample[] {
  const mid = (a: TruthSample, b: TruthSample): [number, number, number] => {
    // Body-frame rotation from a to b: R = B(b) B(a)^T; its rotation vector over the time between them.
    const A = bodyMatrix(a), B = bodyMatrix(b), dt = b.t - a.t
    const R = (i: number, j: number) => B[3 * i] * A[3 * j] + B[3 * i + 1] * A[3 * j + 1] + B[3 * i + 2] * A[3 * j + 2]
    const vx = (R(1, 2) - R(2, 1)) / 2, vy = (R(2, 0) - R(0, 2)) / 2, vz = (R(0, 1) - R(1, 0)) / 2
    const sin = Math.hypot(vx, vy, vz), k = sin > 1e-9 ? Math.asin(Math.min(1, sin)) / sin : 1
    return [(vx * k) / dt / RAD, (vy * k) / dt / RAD, (vz * k) / dt / RAD]
  }
  return s.map((x, i) => {
    const before = i > 0 ? mid(s[i - 1], x) : null, after = i + 1 < s.length ? mid(x, s[i + 1]) : null
    const a = before ?? after ?? [x.p, x.q, x.r], b = after ?? a
    return { ...x, p: (a[0] + b[0]) / 2, q: (a[1] + b[1]) / 2, r: (a[2] + b[2]) / 2 }
  })
}

/** Repeatable normally distributed numbers. */
function noise(seed: number): () => number {
  let a = seed >>> 0
  const uniform = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let x = Math.imul(a ^ (a >>> 15), 1 | a)
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
  return () => Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform())
}

export type Phase = 'ground' | 'takeoff' | 'level' | 'climb' | 'descent' | 'turn' | 'steep turn'

function phaseOf(s: TruthSample): Phase {
  const kts = s.gsMps / KT_TO_MPS
  if (s.aglM < 3 && Math.abs(s.vyMps) < 0.5) return kts > 15 ? 'takeoff' : 'ground'
  const bank = Math.abs(s.roll)
  if (bank > 35) return 'steep turn'
  if (bank > 8) return 'turn'
  if (s.vyMps > 1.5) return 'climb'
  if (s.vyMps < -1.5) return 'descent'
  return 'level'
}

export type PhaseReport = {
  seconds: number
  rollMean: number; rollP95: number; rollMax: number
  pitchMean: number; pitchP95: number; pitchMax: number
}
export type ReplayReport = {
  phases: Partial<Record<Phase, PhaseReport>>
  /** Seconds with the drawn bank more than MISLEADING_DEG wrong while the instrument shows no warning. */
  misleadingS: number
  /** Seconds with an amber or red state after the first alignment. */
  flaggedS: number
  /** The GPS turn indicator's bank against the true bank, degrees, while airborne. */
  turnIndicatorP95: number
}
/** A bank error this large, unannounced, could lead a pilot astray. */
export const MISLEADING_DEG = 10

function lerp(a: TruthSample, b: TruthSample, t: number): TruthSample {
  const k = Math.max(0, Math.min(1, (t - a.t) / (b.t - a.t)))
  const m = (x: number, y: number) => x + (y - x) * k
  const ang = (x: number, y: number) => x + wrap180(y - x) * k
  return {
    t, pitch: m(a.pitch, b.pitch), roll: ang(a.roll, b.roll), hdg: ang(a.hdg, b.hdg),
    p: m(a.p, b.p), q: m(a.q, b.q), r: m(a.r, b.r), fx: m(a.fx, b.fx), fy: m(a.fy, b.fy), fz: m(a.fz, b.fz),
    gsMps: m(a.gsMps, b.gsMps), trkDeg: ang(a.trkDeg, b.trkDeg), vyMps: m(a.vyMps, b.vyMps), aglM: m(a.aglM, b.aglM),
  }
}

/** Body vector in device axes through a mount. */
function toDevice(m: AttitudeMount, x: number, y: number, z: number): [number, number, number] {
  return [m.fx * x + m.rx * y - m.ux * z, m.fy * x + m.ry * y - m.uy * z, m.fz * x + m.rz * y - m.uz * z]
}

const SAMPLE_S = 0.02

/** `reportFrom`: errors count only from this time on (the filter still runs from the start). */
export function replay(truth: readonly TruthSample[], phone: PhoneModel = TYPICAL_PHONE, reportFrom = -Infinity): ReplayReport {
  if (truth.length < 2) throw new Error('empty recording')
  const up: [number, number, number] = [0, Math.cos(phone.tiltDeg * RAD) * G0, Math.sin(phone.tiltDeg * RAD) * G0]
  const real = mountFromGravity(...up, phone.yawDeg)
  const leveled = mountFromGravity(...up)
  if (!real.ok || !leveled.ok) throw new Error('mount')
  const gauss = noise(phone.seed)
  const st = newAttitudeState()
  const t0 = truth[0].t, tEnd = truth[truth.length - 1].t
  const errors = new Map<Phase, { roll: number[]; pitch: number[] }>()
  const turnErrors: number[] = []
  let fixes: readonly AidFix[] = []
  let aid: AttitudeAid = { speedMps: 0, accelMps2: 0, turnRateRadS: NaN }
  let miscompare = newMiscompare()
  let i = 0, nextFix = t0 + phone.gpsLagS, lastFixMs = 0, lastFixKts = 0
  let misleadingS = 0, flaggedS = 0, alignedOnce = false
  let snapAt = t0, snapRoll = 0, warned = true
  const at = (t: number) => {
    while (i + 2 < truth.length && truth[i + 1].t < t) i++
    while (i > 0 && truth[i].t > t) i--
    return lerp(truth[i], truth[i + 1], t)
  }
  for (let t = t0 + SAMPLE_S; t <= tEnd; t += SAMPLE_S) {
    const nowMs = t * 1000
    if (t >= nextFix) {
      nextFix += 1
      const gap = phone.gpsGap && t - t0 >= phone.gpsGap[0] && t - t0 < phone.gpsGap[1]
      if (!gap) {
        const s = at(t - phone.gpsLagS)
        const moving = s.gsMps > 1
        const speedKts = moving ? Math.max(0, s.gsMps / KT_TO_MPS + gauss() * phone.gpsSpeedNoiseKt) : 0
        const fix: AidFix = { tMs: s.t * 1000, speedKts, trackDeg: (s.trkDeg + (moving ? gauss() * phone.gpsTrackNoiseDeg : 0) + 360) % 360 }
        const history = fixSequence(fixes, fix.tMs)
        if (history) {
          const next = aidFromFix(history, fix)
          fixes = next.fixes
          aid = { ...next.aid, atMs: nowMs }
          lastFixMs = nowMs; lastFixKts = speedKts
          const gpsBank = next.rateDegS == null ? null : coordinatedBankDeg(speedKts, next.rateDegS)
          miscompare = updateMiscompare(miscompare, snapRoll, gpsBank, speedKts, Math.min(3, next.dtS || 1))
          const now = at(t)
          if (gpsBank != null && now.aglM > 30) turnErrors.push(Math.abs(gpsBank - now.roll))
        }
      }
    }
    const s = at(t)
    const g = toDevice(real.mount, s.p * RAD, s.q * RAD, s.r * RAD)
    const f = toDevice(real.mount, s.fx, s.fy, s.fz)
    const shake = phone.accelNoise + (s.gsMps > 1 ? phone.vibration : 0)
    attitudeStep(
      st, leveled.mount,
      g[0] + (phone.gyroBiasDegS[0] + gauss() * phone.gyroNoiseDegS) * RAD,
      g[1] + (phone.gyroBiasDegS[1] + gauss() * phone.gyroNoiseDegS) * RAD,
      g[2] + (phone.gyroBiasDegS[2] + gauss() * phone.gyroNoiseDegS) * RAD,
      f[0] + gauss() * shake, f[1] + gauss() * shake, f[2] + gauss() * shake,
      SAMPLE_S, agedAid(aid, nowMs),
    )
    const aligning = st.aligned < ALIGN_SECONDS
    if (nowMs - snapAt * 1000 >= SNAPSHOT_MS) {
      snapAt = t
      snapRoll = rollOf(st)
      const h = attitudeHealth({
        nowMs, source: 'device', sensorsAvailable: true, leveled: true, lastSampleMs: nowMs, startedMs: t0 * 1000,
        aligning, implausible: st.peakRate > MAX_PLAUSIBLE_RATE, gpsFlight: true, lastFixMs, lastFixSpeedKts: lastFixKts,
        miscompare: miscompare.active, mountMoved: false, mountTurned: false,
      })
      warned = h.state !== 'ok'
    }
    if (!aligning) alignedOnce = true
    if (!alignedOnce || t < reportFrom) continue
    const eRoll = Math.abs(wrap180(rollOf(st) - s.roll)), ePitch = Math.abs(pitchOf(st) - s.pitch)
    if (warned) flaggedS += SAMPLE_S
    else if (eRoll > MISLEADING_DEG) misleadingS += SAMPLE_S
    const ph = phaseOf(s)
    let e = errors.get(ph)
    if (!e) errors.set(ph, e = { roll: [], pitch: [] })
    e.roll.push(eRoll); e.pitch.push(ePitch)
  }
  const stats = (x: number[]) => {
    const o = [...x].sort((a, b) => a - b)
    return { mean: x.reduce((a, b) => a + b, 0) / x.length, p95: o[Math.floor(o.length * 0.95)] ?? 0, max: o[o.length - 1] ?? 0 }
  }
  const phases: ReplayReport['phases'] = {}
  for (const [ph, e] of errors) {
    const r = stats(e.roll), p = stats(e.pitch)
    phases[ph] = { seconds: e.roll.length * SAMPLE_S, rollMean: r.mean, rollP95: r.p95, rollMax: r.max, pitchMean: p.mean, pitchP95: p.p95, pitchMax: p.max }
  }
  return { phases, misleadingS, flaggedS, turnIndicatorP95: turnErrors.length ? stats(turnErrors).p95 : 0 }
}

export function formatReport(r: ReplayReport): string {
  const f = (n: number) => n.toFixed(1).padStart(6)
  const rows = Object.entries(r.phases).map(([ph, p]) =>
    `${ph.padEnd(11)}${p.seconds.toFixed(0).padStart(5)} s | bank ${f(p.rollMean)}${f(p.rollP95)}${f(p.rollMax)} | pitch ${f(p.pitchMean)}${f(p.pitchP95)}${f(p.pitchMax)}`)
  return [
    'error, degrees          mean   95%   max         mean   95%   max', ...rows,
    `bank over ${MISLEADING_DEG} deg wrong without a warning: ${r.misleadingS.toFixed(1)} s; warned: ${r.flaggedS.toFixed(1)} s; turn indicator bank error (95%): ${r.turnIndicatorP95.toFixed(1)} deg`,
  ].join('\n')
}
