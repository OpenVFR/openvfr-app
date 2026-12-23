import { describe, it, expect } from 'vitest'
import {
  MAX_PLAUSIBLE_RATE, checkLevel, newSlipBall, slipBallStep, turnBarFraction, mountYawFromRun, YAW_RUN_SECONDS, fixSequence, agedAid, AID_STALE_MS, levelCaptureStep, gravityAngleDeg, MOUNT_TURNED_DEG, turnIndicatorAngleDeg, turnHealth, TURN_MARK_DEG, TURN_MAX_DEG,
  ALIGN_SECONDS, G0, attitudeHealth, attitudeStep, coordinatedBankDeg, healthDrawsAttitude, levelErrorDeg,
  mountFromGravity, newAttitudeState, newMiscompare, parseXatt, pitchOf, rollOf, trackRateDegS, updateMiscompare,
  type AttitudeMount, type AttitudeState, type HealthInputs,
} from './attitude'

const RAD = Math.PI / 180
type V3 = [number, number, number]

/** A phone in portrait facing the pilot, screen leaning back `tiltDeg` (its top away from the pilot). */
function deviceUpAxis(tiltDeg: number): V3 {
  // Upright: up = +y. Leaning back rotates up toward the screen normal (+z).
  return [0, Math.cos(tiltDeg * RAD), Math.sin(tiltDeg * RAD)]
}

function mountFor(tiltDeg: number, gUnits = G0): AttitudeMount {
  const u = deviceUpAxis(tiltDeg)
  const r = mountFromGravity(u[0] * gUnits, u[1] * gUnits, u[2] * gUnits)
  if (!r.ok) throw new Error(r.reason)
  return r.mount
}

/** Body vector (x fwd, y right, z down) -> device coordinates through the mount. */
function toDevice(m: AttitudeMount, b: V3): V3 {
  const [x, y, z] = b
  return [
    m.fx * x + m.rx * y - m.ux * z,
    m.fy * x + m.ry * y - m.uy * z,
    m.fz * x + m.rz * y - m.uz * z,
  ]
}

/** Body rates and specific force of a steady coordinated level turn at `bankDeg`, `speedMps`. */
function coordinatedTurn(bankDeg: number, speedMps: number) {
  const phi = bankDeg * RAD
  const omega = (G0 * Math.tan(phi)) / speedMps  // world yaw rate about down
  const rates: V3 = [0, omega * Math.sin(phi), omega * Math.cos(phi)]
  const force: V3 = [0, 0, -G0 / Math.cos(phi)]  // straight "down into the seat": up through the floor
  return { rates, force }
}

function run(s: AttitudeState, m: AttitudeMount, seconds: number, ratesB: V3, forceB: V3, aid: { speedMps: number; accelMps2: number; turnRateRadS: number } = { speedMps: 0, accelMps2: 0, turnRateRadS: NaN }, biasDev: V3 = [0, 0, 0]) {
  const dt = 0.02
  const g = toDevice(m, ratesB)
  const a = toDevice(m, forceB).map((v) => (v * m.gUnits) / G0) as V3
  for (let t = 0; t < seconds; t += dt) {
    attitudeStep(s, m, g[0] + biasDev[0], g[1] + biasDev[1], g[2] + biasDev[2], a[0], a[1], a[2], dt, aid)
  }
}

function bankedState(bankDeg: number): AttitudeState {
  const s = newAttitudeState()
  const phi = bankDeg * RAD
  s.ux = 0; s.uy = -Math.sin(phi); s.uz = -Math.cos(phi)
  s.aligned = ALIGN_SECONDS
  return s
}

describe('mountFromGravity', () => {
  it('builds an orthonormal frame with the nose out of the back of the device', () => {
    const m = mountFor(25)
    const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    const f: V3 = [m.fx, m.fy, m.fz], r: V3 = [m.rx, m.ry, m.rz], u: V3 = [m.ux, m.uy, m.uz]
    expect(dot(f, u)).toBeCloseTo(0, 9)
    expect(dot(f, r)).toBeCloseTo(0, 9)
    expect(dot(r, u)).toBeCloseTo(0, 9)
    expect(f[2]).toBeLessThan(0)        // nose away from the screen
    expect(r[0]).toBeCloseTo(1, 9)      // portrait: the device's x axis is the right wing
  })
  it('works in landscape too (up along the device x axis)', () => {
    const r = mountFromGravity(-G0, 0, 0)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.mount.fz).toBeCloseTo(-1, 9)
  })
  it('accepts sensor units of g (iOS) as well as m/s^2 (Android)', () => {
    expect(mountFromGravity(0, 1, 0).ok).toBe(true)
    expect(mountFromGravity(0, G0, 0).ok).toBe(true)
    expect(mountFromGravity(0, 4, 0)).toEqual({ ok: false, reason: 'no-gravity' })
  })
  it('refuses a device lying near flat (the nose direction is undefined)', () => {
    expect(mountFromGravity(0, 0.2 * G0, 0.98 * G0)).toEqual({ ok: false, reason: 'flat' })
  })
})

describe('attitudeStep', () => {
  it('aligns to level within a few seconds from a wrong start', () => {
    const m = mountFor(20)
    const s = bankedState(40)
    s.aligned = 0
    run(s, m, 6, [0, 0, 0], [0, 0, -G0])
    expect(Math.abs(rollOf(s))).toBeLessThan(1)
    expect(Math.abs(pitchOf(s))).toBeLessThan(1)
  })

  it('reads a static nose-up and a static bank of the airframe', () => {
    const m = mountFor(15)
    const s = newAttitudeState()
    // Airframe pitched 8 deg up and banked 5 deg right, still: gravity (up) in body coordinates.
    const th = 8 * RAD, ph = 5 * RAD
    const upB: V3 = [Math.sin(th), -Math.sin(ph) * Math.cos(th), -Math.cos(ph) * Math.cos(th)]
    run(s, m, 8, [0, 0, 0], upB.map((v) => v * G0) as V3)
    expect(pitchOf(s)).toBeCloseTo(8, 0)
    expect(rollOf(s)).toBeCloseTo(5, 0)
  })

  it('holds a sustained 30 degree coordinated turn with GPS aiding', () => {
    const m = mountFor(20)
    const s = bankedState(30)
    const v = 50  // m/s, ~97 kt
    const { rates, force } = coordinatedTurn(30, v)
    run(s, m, 180, rates, force, { speedMps: v, accelMps2: 0, turnRateRadS: (G0 * Math.tan(30 * RAD)) / v })
    expect(rollOf(s)).toBeGreaterThan(28)
    expect(rollOf(s)).toBeLessThan(32)
    expect(Math.abs(pitchOf(s))).toBeLessThan(2)
  })

  it('without aiding a shallow turn creeps toward wings level (why the GPS correction exists)', () => {
    const m = mountFor(20)
    const s = bankedState(15)
    const { rates, force } = coordinatedTurn(15, 50)
    run(s, m, 180, rates, force, { speedMps: 0, accelMps2: 0, turnRateRadS: NaN })
    expect(rollOf(s)).toBeLessThan(6)
    // A steep turn pulls well over 1 g: the accelerometer is not trusted at all and the gyro carries it.
    const s2 = bankedState(30)
    const t30 = coordinatedTurn(30, 50)
    run(s2, m, 60, t30.rates, t30.force, { speedMps: 0, accelMps2: 0, turnRateRadS: NaN })
    expect(rollOf(s2)).toBeGreaterThan(29)
  })

  it('holds a long turn in wind with gyro bias, from 1 Hz GPS that lags a second', () => {
    const m = mountFor(20)
    const s = bankedState(0)
    const bias: V3 = [0.5 * RAD, -0.5 * RAD, 0.5 * RAD]
    const tas = 50, wind = 12, bank = 25
    // Two minutes straight and level into the wind first (bias learning).
    run(s, m, 120, [0, 0, 0], [0, 0, -G0], { speedMps: tas - wind, accelMps2: 0, turnRateRadS: 0 }, bias)
    Object.assign(s, { ux: 0, uy: -Math.sin(bank * RAD), uz: -Math.cos(bank * RAD) })
    // Then circle for four minutes: constant airspeed and bank, the wind bends the ground track.
    const { rates, force } = coordinatedTurn(bank, tas)
    const omega = (G0 * Math.tan(bank * RAD)) / tas
    const ground = (t: number) => {
      const h = omega * t  // heading from north, wind from the north (blowing south)
      const vn = tas * Math.cos(h) - wind, ve = tas * Math.sin(h)
      return { gs: Math.hypot(vn, ve), trk: Math.atan2(ve, vn) }
    }
    const g = toDevice(m, rates).map((v, i) => v + bias[i])
    const a = toDevice(m, force)
    let aid = { speedMps: tas - wind, accelMps2: 0, turnRateRadS: 0 }
    let worst = 0
    const dt = 0.02
    for (let t = 0; t < 240; t += dt) {
      // A fix every second describing the second before it.
      if (Math.abs(t - Math.round(t)) < dt / 2 && t >= 2) {
        const p0 = ground(t - 2), p1 = ground(t - 1)
        const dTrk = ((p1.trk - p0.trk + 3 * Math.PI) % (2 * Math.PI)) - Math.PI
        aid = { speedMps: p1.gs, accelMps2: p1.gs - p0.gs, turnRateRadS: dTrk }
      }
      attitudeStep(s, m, g[0], g[1], g[2], a[0], a[1], a[2], dt, aid)
      if (t > 30) worst = Math.max(worst, Math.abs(rollOf(s) - bank))
    }
    expect(worst).toBeLessThan(3)
    expect(Math.abs(pitchOf(s))).toBeLessThan(3)
  })

  it('recovers fast from an estimate upside down or far off, instead of sitting there looking confident', () => {
    const m = mountFor(20)
    // Upside down relative to gravity (the cross-product correction vanishes at 180 degrees).
    const s = newAttitudeState()
    s.ux = 0; s.uy = 0; s.uz = 1; s.aligned = ALIGN_SECONDS
    // Not on one sample (near weightlessness that turned a good picture over), but within about a second.
    run(s, m, 0.5, [0, 0, 0], [0, 0, -G0])
    expect(Math.abs(rollOf(s))).toBeGreaterThan(170)
    run(s, m, 0.6, [0, 0, 0], [0, 0, -G0])
    expect(s.aligned).toBeLessThan(ALIGN_SECONDS)  // shows ALIGNING
    run(s, m, 4, [0, 0, 0], [0, 0, -G0])
    expect(Math.abs(rollOf(s))).toBeLessThan(1)
    // Still and 50 degrees off: re-aligns within seconds, not a minute.
    const s2 = bankedState(50)
    run(s2, m, 6, [0, 0, 0], [0, 0, -G0])
    expect(Math.abs(rollOf(s2))).toBeLessThan(2)
  })

  it('a knock (300 deg/s) keeps a right picture and re-aligns; only a rate beyond the gyroscope is implausible', () => {
    const m = mountFor(20)
    const s = bankedState(0)
    run(s, m, 0.1, [300 * RAD, 0, 0], [0, 0, -G0])
    expect(Math.abs(rollOf(s) - 30)).toBeLessThan(4)
    expect(s.aligned).toBeLessThan(ALIGN_SECONDS)
    expect(s.peakRate).toBeLessThan(MAX_PLAUSIBLE_RATE)
    run(s, m, 0.1, [-300 * RAD, 0, 0], [0, 0, -G0])
    run(s, m, 5, [0, 0, 0], [0, 0, -G0])
    expect(Math.abs(rollOf(s))).toBeLessThan(1)
    run(s, m, 0.02, [600 * RAD, 0, 0], [0, 0, -G0])
    expect(s.peakRate).toBeGreaterThan(MAX_PLAUSIBLE_RATE)
  })

  it('learns the whole gyro bias while standing still on the ground', () => {
    const m = mountFor(20)
    const s = bankedState(0)
    run(s, m, 60, [0, 0, 0], [0, 0, -G0], { speedMps: 0, accelMps2: 0, turnRateRadS: NaN }, [0.8 * RAD, -0.5 * RAD, 0.3 * RAD])
    expect(Math.hypot(s.bx, s.by, s.bz) / RAD).toBeCloseTo(Math.hypot(0.8, 0.5, 0.3), 1)
  })

  it('learns a gyro bias instead of drifting in straight and level flight', () => {
    const m = mountFor(20)
    const s = bankedState(0)
    run(s, m, 600, [0, 0, 0], [0, 0, -G0], { speedMps: 50, accelMps2: 0, turnRateRadS: 0 }, [0.8 * RAD, -0.5 * RAD, 0.3 * RAD])
    expect(Math.abs(rollOf(s))).toBeLessThan(1.5)
    expect(Math.abs(pitchOf(s))).toBeLessThan(1.5)
  })

  it('does not pitch up during a takeoff roll when the acceleration is known', () => {
    const m = mountFor(20)
    const s = bankedState(0)
    const accel = 2.5  // m/s^2 along the nose
    run(s, m, 15, [0, 0, 0], [accel, 0, -G0], { speedMps: 20, accelMps2: accel, turnRateRadS: 0 })
    expect(Math.abs(pitchOf(s))).toBeLessThan(1)
  })

  it('centres the ball in a coordinated turn and moves it in a skid', () => {
    const m = mountFor(10)
    const s = bankedState(30)
    const { rates, force } = coordinatedTurn(30, 50)
    run(s, m, 5, rates, force, { speedMps: 50, accelMps2: 0, turnRateRadS: NaN })
    expect(Math.abs(s.ball)).toBeLessThan(0.01)
    // Skidding right turn: lateral specific force toward the left wing pushes the ball right (outside the turn).
    run(s, m, 5, rates, [0, -0.15 * G0, -G0], { speedMps: 50, accelMps2: 0, turnRateRadS: NaN })
    expect(s.ball).toBeGreaterThan(0.1)
  })

  it('ignores non-finite samples and tracks stillness for "set level"', () => {
    const m = mountFor(0)
    const s = newAttitudeState()
    attitudeStep(s, m, NaN, 0, 0, 0, G0, 0, 0.02, { speedMps: 0, accelMps2: 0, turnRateRadS: NaN })
    expect(s.n).toBe(0)
    run(s, m, 3, [0, 0, 0], [0, 0, -G0])
    expect(s.still).toBeGreaterThan(2.5)
    run(s, m, 0.1, [0, 0, 0.5], [0, 0, -G0])
    expect(s.still).toBe(0)
  })
})

describe('levelErrorDeg', () => {
  it('is zero where the mount was leveled and shows a re-seated device', () => {
    const m = mountFor(20)
    const same = deviceUpAxis(20)
    expect(levelErrorDeg(m, same[0], same[1], same[2])!.roll).toBeCloseTo(0, 6)
    // Device turned 10 degrees about its screen normal in the cradle.
    const c = Math.cos(10 * RAD), sn = Math.sin(10 * RAD)
    const turned: V3 = [same[0] * c - same[1] * sn, same[0] * sn + same[1] * c, same[2]]
    expect(Math.abs(levelErrorDeg(m, turned[0], turned[1], turned[2])!.roll)).toBeGreaterThan(8)
  })
})

describe('checkLevel', () => {
  const s = { atMs: 1_000, still: 3, lpx: 0, lpy: 9.7, lpz: 1.4 }
  it('takes a fresh, still, upright sample, parked or in straight flight', () => {
    expect(checkLevel(s, 1_500, null)).toEqual({ ok: true, level: { gx: 0, gy: 9.7, gz: 1.4 } })
    expect(checkLevel(s, 1_500, { speedKts: 0, rateDegS: null }).ok).toBe(true)
    expect(checkLevel(s, 1_500, { speedKts: 90, rateDegS: 0.3 }).ok).toBe(true)
  })
  it('says why not', () => {
    const why = (...a: Parameters<typeof checkLevel>) => { const r = checkLevel(...a); return r.ok ? null : r.reason }
    expect(why(null, 0, null)).toBe('no-sample')
    expect(why(s, 4_000, null)).toBe('no-sample')
    expect(why({ ...s, still: 1 }, 1_500, null)).toBe('moving')
    expect(why(s, 1_500, { speedKts: 25, rateDegS: 3 })).toBe('turning')
    expect(why(s, 1_500, { speedKts: 90, rateDegS: null })).toBe('turning')
    expect(why({ ...s, lpy: 1, lpz: 9.7 }, 1_500, null)).toBe('flat')
    expect(why({ ...s, lpy: 4, lpz: 0 }, 1_500, null)).toBe('no-gravity')
  })
})

describe('slipBallStep', () => {
  const feel = (m: AttitudeMount, b: V3, seconds: number, s = newSlipBall()) => {
    const a = toDevice(m, b)
    for (let t = 0; t < seconds; t += 0.02) slipBallStep(s, m, a[0], a[1], a[2], 0.02)
    return s
  }
  const m = mountFor(25)
  it('centred in a coordinated turn, on the low side of a held tilt', () => {
    expect(Math.abs(feel(m, coordinatedTurn(30, 50).force, 6).ball)).toBeLessThan(0.001)
    // Left wing 5 degrees low, held: gravity's reaction leans to the right wing, the ball rolls left.
    const t = 5 * RAD
    expect(Math.atan(feel(m, [0, G0 * Math.sin(t), -G0 * Math.cos(t)], 6).ball) / RAD).toBeCloseTo(-5, 1)
  })
  it('agrees with the ball of the attitude filter', () => {
    const f: V3 = [0.5, 1.2, -9.6]
    const s = bankedState(0)
    run(s, m, 3, [0, 0, 0], f)
    expect(feel(m, f, 3).ball).toBeCloseTo(s.ball, 3)
  })
  it('notices the device leaving its mount, not a hard slip or braking, and keeps saying so', () => {
    expect(feel(m, [-3, 2, -9.8], 20).moved).toBe(false)
    const s = feel(m, [0, G0 * Math.sin(0.7), -G0 * Math.cos(0.7)], 6)
    expect(s.moved).toBe(true)
    expect(feel(m, [0, 0, -G0], 10, s).moved).toBe(true)
  })
  it('without a mount only takes the level sample', () => {
    const s = newSlipBall()
    for (let i = 0; i < 200; i++) slipBallStep(s, null, 0, 9.8, 0.8, 0.02)
    expect(s.still).toBeGreaterThan(2)
    expect(s.lpy).toBeCloseTo(9.8, 3)
    expect(s.ball).toBe(0)
  })
})

describe('turnBarFraction', () => {
  it('standard rate is halfway, right positive, full at twice standard rate', () => {
    expect(turnBarFraction(3)).toBe(0.5)
    expect(turnBarFraction(-3)).toBe(-0.5)
    expect(turnBarFraction(-20)).toBe(-1)
  })
})

describe('parseXatt', () => {
  it('reads heading, pitch and roll', () => {
    expect(parseXatt('XATTX-Plane,345.1,-1.1,-12.5,0.1374,0.0954,-0.0444,-17.0,-1.2,-65.0,-0.01,1.63,0.02'))
      .toEqual({ headingDeg: 345.1, pitchDeg: -1.1, rollDeg: -12.5 })
    expect(parseXatt('XATTMSFS,10,2,3\0\0')).toEqual({ headingDeg: 10, pitchDeg: 2, rollDeg: 3 })
  })
  it('rejects other lines and nonsense', () => {
    expect(parseXatt('XGPSX-Plane,1,2,3,4,5')).toBeNull()
    expect(parseXatt('XATT1,10,abc,3')).toBeNull()
    expect(parseXatt('XATT1,10,95,3')).toBeNull()
    expect(parseXatt('XATT1,10')).toBeNull()
  })
  it('refuses a line with decimal commas instead of reading the wrong fields', () => {
    expect(parseXatt('XATTMSFS,353.06,-2.16,-0.21,,,0,,,,0.025,,')).toMatchObject({ pitchDeg: -2.16, rollDeg: -0.21 })
    expect(parseXatt('XATTMSFS,353,06,-2,16,-0,21,,,0,,,,0,025,,')).toBeNull()
    expect(parseXatt('XATTMSFS,353,-2,16,0,,,0,,,,0,,')).toBeNull()
    // The short line, and one of unknown length: seven fields could be either, so without a decimal point neither.
    expect(parseXatt('XATTx,353,06,-2,16,-0,21')).toBeNull()
    expect(parseXatt('XATTx,353.06,-2.16,-0.21')).toMatchObject({ pitchDeg: -2.16, rollDeg: -0.21 })
    expect(parseXatt('XATTx,353.1,-2.2,0,1,2,3')).toMatchObject({ pitchDeg: -2.2, rollDeg: 0 })
    expect(parseXatt('XATT v1.2,353,06,-2,16,-0,21')).toBeNull()
    expect(parseXatt('XATTMSFS,353,-2,0,,,0,,,,0,,')).toEqual({ headingDeg: 353, pitchDeg: -2, rollDeg: 0 })
  })
})

describe('GPS turn reference', () => {
  it('a standard-rate turn at 100 kt needs about 15 degrees of bank', () => {
    expect(coordinatedBankDeg(100, 3)).toBeCloseTo(15.4, 0)
    expect(coordinatedBankDeg(100, -3)).toBeCloseTo(-15.4, 0)
  })
  it('track rate across north, only over a 2-6 s span', () => {
    expect(trackRateDegS([{ tMs: 0, speedKts: 90, trackDeg: 355 }, { tMs: 3000, speedKts: 90, trackDeg: 4 }])).toBeCloseTo(3)
    expect(trackRateDegS([{ tMs: 0, speedKts: 90, trackDeg: 0 }, { tMs: 1000, speedKts: 90, trackDeg: 3 }])).toBeNull()
  })
  it('flags a sustained miscompare and clears it again', () => {
    let st = newMiscompare()
    for (let i = 0; i < 11; i++) st = updateMiscompare(st, 0, 30, 100, 1)
    expect(st.active).toBe(false)
    for (let i = 0; i < 2; i++) st = updateMiscompare(st, 0, 30, 100, 1)
    expect(st.active).toBe(true)
    for (let i = 0; i < 6; i++) st = updateMiscompare(st, 29, 30, 100, 1)
    expect(st.active).toBe(false)
  })
  it('a gap in the comparison neither clears nor raises a miscompare', () => {
    let st = newMiscompare()
    for (let i = 0; i < 13; i++) st = updateMiscompare(st, 0, 30, 100, 1)
    expect(st.active).toBe(true)
    for (let i = 0; i < 10; i++) st = updateMiscompare(st, 0, null, 100, 1)
    expect(st.active).toBe(true)
    for (let i = 0; i < 10; i++) st = updateMiscompare(st, 0, 0, 15, 1)
    expect(st.active).toBe(true)
  })
  it('a short slip does not flag', () => {
    let st = newMiscompare()
    for (let i = 0; i < 8; i++) st = updateMiscompare(st, 25, 0, 70, 1)
    expect(st.active).toBe(false)
  })
})

describe('attitudeHealth', () => {
  const base: HealthInputs = {
    nowMs: 100_000, source: 'device', sensorsAvailable: true, leveled: true, lastSampleMs: 99_990, startedMs: 50_000,
    aligning: false, implausible: false, gpsFlight: true, lastFixMs: 99_500, lastFixSpeedKts: 100,
    miscompare: false, mountMoved: false, mountTurned: false,
  }
  it('ok when everything is fresh', () => expect(attitudeHealth(base)).toEqual({ state: 'ok' }))
  it('never draws without a level, sensors or fresh samples', () => {
    expect(healthDrawsAttitude(attitudeHealth({ ...base, leveled: false }))).toBe(false)
    expect(healthDrawsAttitude(attitudeHealth({ ...base, sensorsAvailable: false }))).toBe(false)
    expect(attitudeHealth({ ...base, lastSampleMs: 97_000 })).toEqual({ state: 'fail', reason: 'sensor-stale' })
    expect(attitudeHealth({ ...base, lastSampleMs: 98_500 })).toEqual({ state: 'ok' })
    expect(attitudeHealth({ ...base, implausible: true })).toEqual({ state: 'fail', reason: 'implausible' })
    expect(attitudeHealth({ ...base, mountTurned: true })).toEqual({ state: 'fail', reason: 'mount-turned' })
  })
  it('a fresh start without data yet is "starting" (no picture, no red cross) for a few seconds', () => {
    expect(attitudeHealth({ ...base, lastSampleMs: 0, startedMs: 95_000 })).toEqual({ state: 'starting' })
    expect(healthDrawsAttitude({ state: 'starting' })).toBe(false)
    expect(attitudeHealth({ ...base, lastSampleMs: 0, startedMs: 90_000 })).toEqual({ state: 'fail', reason: 'sensor-stale' })
  })
  it('GPS aiding: amber after 5 s, removed after a minute, but not when parked', () => {
    expect(attitudeHealth({ ...base, lastFixMs: 90_000 })).toEqual({ state: 'no-gps' })
    expect(attitudeHealth({ ...base, lastFixMs: 30_000 })).toEqual({ state: 'fail', reason: 'gps-lost' })
    expect(attitudeHealth({ ...base, lastFixMs: 30_000, lastFixSpeedKts: 0 })).toEqual({ state: 'ok' })
    // Slow over the ground is not parked: an ultralight into a strong wind still loses its aiding.
    expect(attitudeHealth({ ...base, lastFixMs: 90_000, lastFixSpeedKts: 25 })).toEqual({ state: 'no-gps' })
    expect(attitudeHealth({ ...base, lastFixMs: 30_000, lastFixSpeedKts: 25 })).toEqual({ state: 'fail', reason: 'gps-lost' })
    expect(attitudeHealth({ ...base, gpsFlight: false, lastFixMs: 0 })).toEqual({ state: 'ok' })
  })
  it('simulator attitude only while packets arrive', () => {
    expect(attitudeHealth({ ...base, source: 'sim', lastSampleMs: 99_000 })).toEqual({ state: 'ok' })
    expect(attitudeHealth({ ...base, source: 'sim', lastSampleMs: 90_000 })).toEqual({ state: 'fail', reason: 'feed-stale' })
  })
})

describe('mount yaw from the takeoff run', () => {
  /** Stand still, then accelerate straight down the runway, with the device yawed trueYawDeg on its mount. */
  function takeoff(trueYawDeg: number, assumedYawDeg = 0, opts: { accel?: number; seconds?: number; taxiTurnRate?: number } = {}) {
    const g = deviceUpAxis(20).map((v) => v * G0) as V3
    const truth = mountFromGravity(g[0], g[1], g[2], trueYawDeg)
    const assumed = mountFromGravity(g[0], g[1], g[2], assumedYawDeg)
    if (!truth.ok || !assumed.ok) throw new Error('mount')
    const s = newAttitudeState()
    s.aligned = ALIGN_SECONDS
    const dt = 0.02
    const step = (rates: V3, force: V3, aid: { speedMps: number; accelMps2: number; turnRateRadS: number }) => {
      const gd = toDevice(truth.mount, rates), ad = toDevice(truth.mount, force)
      attitudeStep(s, assumed.mount, gd[0], gd[1], gd[2], ad[0], ad[1], ad[2], dt, aid)
    }
    for (let t = 0; t < 5; t += dt) step([0, 0, 0], [0, 0, -G0], { speedMps: 0, accelMps2: 0, turnRateRadS: NaN })
    const a = opts.accel ?? 2.5
    let v = 0
    for (let t = 0; t < (opts.seconds ?? 10); t += dt) {
      v += a * dt
      const yaw = opts.taxiTurnRate ?? 0
      // Small bumps on the roll: noise on the vertical force.
      const bump = Math.sin(t * 37) * 0.6
      step([0, 0, yaw], [a, 0, -G0 + bump], { speedMps: v, accelMps2: a, turnRateRadS: yaw })
    }
    // Lift-off: the run ends (no more acceleration), which closes the segment.
    for (let t = 0; t < 2; t += dt) step([0, 0, 0], [0, 0, -G0], { speedMps: v, accelMps2: 0, turnRateRadS: 0 })
    return { s, yaw: mountYawFromRun(s), step, v }
  }

  it('measures a device turned toward the right or left of the nose', () => {
    expect(takeoff(30).yaw!).toBeCloseTo(30, 0)
    expect(takeoff(-50).yaw!).toBeCloseTo(-50, 0)
    expect(takeoff(90).yaw!).toBeCloseTo(90, 0)
  })
  it('reads straight back as near zero, and a corrected mount as near zero', () => {
    expect(Math.abs(takeoff(0).yaw!)).toBeLessThan(1)
    expect(Math.abs(takeoff(30, 30).yaw!)).toBeLessThan(1)
  })
  it('GPS speed noise after the roll (climb, wind) does not spoil the roll\'s verdict', () => {
    const r = takeoff(40)
    // Ten seconds of the GPS speed jumping by +-1.5 m/s^2 while the aircraft does not really accelerate.
    for (let t = 0; t < 10; t += 0.02) {
      const jump = Math.floor(t) % 2 === 0 ? 1.5 : -1.5
      r.step([0, 0, 0], [0, 0, -G0], { speedMps: 30, accelMps2: jump, turnRateRadS: 0 })
    }
    r.step([0, 0, 0], [0, 0, -G0], { speedMps: 30, accelMps2: 0, turnRateRadS: 0 })
    expect(mountYawFromRun(r.s)!).toBeCloseTo(40, 0)
  })
  it('gives no verdict on a short run, a weak acceleration or in a taxi turn', () => {
    expect(takeoff(30, 0, { seconds: YAW_RUN_SECONDS - 1 }).yaw).toBeNull()
    expect(takeoff(30, 0, { accel: 0.5 }).yaw).toBeNull()
    expect(takeoff(30, 0, { taxiTurnRate: 0.3 }).yaw).toBeNull()
  })
  it('a corrected mount shows true pitch and bank: banked 10 degrees right is roll, not pitch', () => {
    const g = deviceUpAxis(20).map((v) => v * G0) as V3
    const truth = mountFromGravity(g[0], g[1], g[2], 90)
    const fixed = mountFromGravity(g[0], g[1], g[2], 90)
    const wrong = mountFromGravity(g[0], g[1], g[2], 0)
    if (!truth.ok || !fixed.ok || !wrong.ok) throw new Error('mount')
    const ph = 10 * RAD
    const upB: V3 = [0, -Math.sin(ph), -Math.cos(ph)]
    const ad = toDevice(truth.mount, upB.map((v) => v * G0) as V3)
    expect(levelErrorDeg(fixed.mount, ad[0], ad[1], ad[2])!.roll).toBeCloseTo(10, 5)
    expect(Math.abs(levelErrorDeg(wrong.mount, ad[0], ad[1], ad[2])!.pitch)).toBeCloseTo(10, 5)
  })
})

describe('kneeboard and lap angles', () => {
  it('refuses a screen less than 40 degrees above horizontal (knee, lap), accepts a reclined cradle', () => {
    const at = (tiltFromVertical: number) => mountFromGravity(0, Math.cos(tiltFromVertical * RAD) * G0, Math.sin(tiltFromVertical * RAD) * G0)
    expect(at(30).ok).toBe(true)
    expect(at(50).ok).toBe(true)
    expect(at(60)).toEqual({ ok: false, reason: 'flat' })  // screen 30 degrees above horizontal: on a knee
    expect(at(75)).toEqual({ ok: false, reason: 'flat' })
  })
})

describe('GPS turn indicator', () => {
  it('standard rate on the marks, proportional, capped', () => {
    expect(turnIndicatorAngleDeg(3)).toBe(TURN_MARK_DEG)
    expect(turnIndicatorAngleDeg(-1.5)).toBe(-TURN_MARK_DEG / 2)
    expect(turnIndicatorAngleDeg(0)).toBe(0)
    expect(turnIndicatorAngleDeg(20)).toBe(TURN_MAX_DEG)
  })
  it('health: no data, slow, waiting, ok', () => {
    const b = { nowMs: 10_000, lastFixMs: 9_500, speedKts: 90, rateKnown: true }
    expect(turnHealth(b)).toBe('ok')
    expect(turnHealth({ ...b, lastFixMs: 0 })).toBe('no-data')
    expect(turnHealth({ ...b, lastFixMs: 3_000 })).toBe('no-data')
    expect(turnHealth({ ...b, speedKts: 12 })).toBe('slow')
    // Parked: the receiver's repeated fix is not re-published, so the last one ages; still "slow", not a failure.
    expect(turnHealth({ ...b, speedKts: 0, lastFixMs: 1_000 })).toBe('slow')
    expect(turnHealth({ ...b, rateKnown: false })).toBe('waiting')
  })
})

describe('mount turned (total angle)', () => {
  it('a device moved from a cradle to a knee is caught whatever the mount yaw', () => {
    const cradle: V3 = [0, Math.cos(5 * RAD) * G0, Math.sin(5 * RAD) * G0]
    const knee: V3 = [0, Math.cos(60 * RAD) * G0, Math.sin(60 * RAD) * G0]
    expect(gravityAngleDeg(...cradle, ...knee)!).toBeCloseTo(55, 5)
    expect(gravityAngleDeg(...cradle, ...knee)!).toBeGreaterThan(MOUNT_TURNED_DEG)
    // A ground slope of 8 degrees is not "turned".
    const slope: V3 = [Math.sin(8 * RAD) * G0, Math.cos(8 * RAD) * Math.cos(5 * RAD) * G0, Math.cos(8 * RAD) * Math.sin(5 * RAD) * G0]
    expect(gravityAngleDeg(...cradle, ...slope)!).toBeLessThan(MOUNT_TURNED_DEG)
  })
})

describe('frozen GPS aid', () => {
  // Braked to a stop: the last fix carried -2.4 m/s^2 and no new fix arrives (a parked receiver's repeated fix is
  // not re-published). Applied for ever it would hold the horizon at atan(2.4 / g) = ~14 degrees of pitch.
  const frozen = { speedMps: 0, accelMps2: -2.4, turnRateRadS: 0.05, atMs: 0 }
  it('ages: acceleration and turn rate dropped past AID_STALE_MS, speed kept', () => {
    expect(agedAid(frozen, AID_STALE_MS)).toBe(frozen)
    const a = agedAid(frozen, AID_STALE_MS + 1)
    expect(a.accelMps2).toBe(0)
    expect(Number.isNaN(a.turnRateRadS)).toBe(true)
    expect(a.speedMps).toBe(0)
  })
  it('parked with the aged aid the horizon stays level; with the frozen one it would not', () => {
    const m = mountFor(20)
    const runParked = (useAged: boolean) => {
      const s = bankedState(0)
      const g = toDevice(m, [0, 0, -G0])
      for (let t = 0; t < 120; t += 0.02) {
        const nowMs = 10_000 + t * 1000
        attitudeStep(s, m, 0, 0, 0, g[0], g[1], g[2], 0.02, useAged ? agedAid(frozen, nowMs) : frozen)
      }
      return pitchOf(s)
    }
    expect(Math.abs(runParked(true))).toBeLessThan(0.5)
    expect(Math.abs(runParked(false))).toBeGreaterThan(5)
  })
})

describe('levelCaptureStep', () => {
  it('low-passes the accelerometer and counts still seconds, reset by motion', () => {
    const c = { lpx: 0, lpy: 0, lpz: 0, still: 0, n: 0 }
    levelCaptureStep(c, 0, G0, 0, 0, 0.02, G0); c.n++
    expect(c.lpy).toBe(G0)
    for (let i = 0; i < 100; i++) { levelCaptureStep(c, 0, G0, 0, 0, 0.02, G0); c.n++ }
    expect(c.still).toBeCloseTo(2.02, 1)
    levelCaptureStep(c, 0, G0, 0, 10 * RAD, 0.02, G0)
    expect(c.still).toBe(0)
  })
})

describe('fixSequence', () => {
  const h = [{ tMs: 1000 }, { tMs: 2000 }]
  it('appends newer fixes, drops repeats and slightly older ones, restarts after a clock step back', () => {
    expect(fixSequence(h, 3000)).toBe(h)
    expect(fixSequence(h, 2000)).toBeNull()
    expect(fixSequence(h, 1500)).toBeNull()
    expect(fixSequence([{ tMs: 100_000 }], 50_000)).toEqual([])
    expect(fixSequence([], 5)).toEqual([])
  })
})
