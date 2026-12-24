/**
 * Attitude (pitch and bank) for the native attitude indicator: a GPS-aided
 * complementary filter over the device's gyroscope and accelerometer, the
 * mount calibration ("set level"), the parser for a simulator's attitude
 * packet, and the integrity monitor that decides when the instrument must
 * show a failure flag instead of a picture.
 *
 * ── Why the phone's own orientation is not used ──────────────────────────
 * The OS orientation outputs (rotation vector, gravity, "game" rotation)
 * level themselves on the accelerometer. In a coordinated turn the
 * accelerometer feels the sum of gravity and the centripetal acceleration,
 * which points straight down through the cabin floor -- exactly like in
 * level flight. An instrument built on them slowly rights itself during a
 * sustained turn and reads wings level in a 30 degree bank: the same illusion
 * that makes a pilot's inner ear useless without outside references, so it
 * fails precisely when the instrument would matter. This filter integrates
 * the raw gyroscope and corrects it with the accelerometer only after the
 * kinematic acceleration the GPS explains has been removed:
 *   - centripetal: (bias-corrected body rate) x (ground speed along the nose)
 *   - longitudinal: d(ground speed)/dt along the nose
 * and it trusts the accelerometer less the further the remaining specific
 * force is from 1 g (turbulence, uncoordinated flight).
 * Ground speed stands in for true airspeed in the centripetal term; with a
 * 20 kt wind at 100 kt that is a ~20 % error of a correction that is itself
 * applied slowly (time constant ~10 s), well inside what the miscompare
 * monitor (below) catches.
 *
 * ── Frames ───────────────────────────────────────────────────────────────
 * Device frame: the platform's sensor axes (x right, y up the screen, z out
 * of the screen toward the viewer, portrait-natural; they do not rotate with
 * the UI). Accelerometer input is SPECIFIC FORCE: a device lying still,
 * screen up, reads (0, 0, +1 g). Gyroscope input is rad/s, right-handed
 * about the same axes.
 * Body frame (aircraft): x forward (nose), y right wing, z down.
 * The mount is found from one still gravity sample ("set level"): that gives
 * the aircraft's up axis in device coordinates. Its forward axis is assumed
 * to be out of the BACK of the device (the screen faces the pilot), made
 * orthogonal to up -- so portrait, landscape and any screen tilt work, but
 * a device mounted turned sideways (screen facing a side window) does not,
 * and one lying near flat cannot be leveled at all (forward would be
 * undefined). Both are told to the pilot at "set level".
 *
 * ── Worklets ─────────────────────────────────────────────────────────────
 * The step functions run on the native UI thread (react-native-reanimated
 * worklets) so 50 samples a second never touch the JS thread. They are
 * plain functions over plain objects and numbers, each marked 'worklet';
 * the directive is an inert string everywhere else (web, tests).
 */

/** Standard gravity, m/s^2. */
export const G0 = 9.80665
/** Knots to metres per second. */
export const KT_TO_MPS = 0.514444
const RAD = Math.PI / 180
/**
 * Redraw limit of the instruments, ms (~15 Hz): each change of the attitude card repaints the whole window. Also the
 * rate a simulator's attitude is passed on at (useSimInput): faster packets would only be dropped at the drawing.
 */
export const ATTITUDE_DRAW_MIN_MS = 66

/** Device-to-body basis: the body axes expressed in device coordinates (unit vectors). */
export type AttitudeMount = {
  /** Aircraft nose direction in device coordinates. */
  fx: number; fy: number; fz: number
  /** Aircraft right wing direction in device coordinates. */
  rx: number; ry: number; rz: number
  /** Aircraft up (opposite of body z) in device coordinates. */
  ux: number; uy: number; uz: number
  /** Accelerometer reading of 1 g in the sensor's own units (m/s^2 on Android, g on iOS): measured, not assumed. */
  gUnits: number
}

/** What is stored in settings: the leveled gravity sample, the pitch trim and when it was taken. */
export type StoredAttitudeMount = {
  /** Still accelerometer sample (device frame, sensor units) taken at "set level". */
  gx: number; gy: number; gz: number
  /** Miniature-aircraft adjustment, degrees (positive raises the drawn horizon reference: shows more nose-down). */
  pitchTrimDeg: number
  /** Mount yaw, degrees: the aircraft's nose measured from the back of the device, positive to the right (a device
   *  on a side panel). Measured on the takeoff run (mountYawFromRun) and applied only when the pilot accepts it;
   *  0 / absent = the device faces straight back. A new level resets it (the device may have moved). */
  yawDeg?: number
  /** Epoch ms of the level capture. */
  at: number
}

export type MountResult =
  | { ok: true; mount: AttitudeMount }
  | { ok: false; reason: 'no-gravity' | 'flat' }

/**
 * How far the screen may lean back (or forward) from vertical and still be leveled. The maths would work much
 * flatter, but a screen less than 40 degrees above horizontal is almost always on a knee, a lap or a seat: not
 * fixed to the aircraft. There every leg movement shows as bank or pitch, and a leg rolled 8 degrees and held
 * there reads as a steady 8 degree bank that nothing can tell from a real one (the GPS cross-check only sees
 * disagreements above 20 degrees). Such devices get the GPS turn indicator instead (turnIndicatorAngleDeg).
 */
export const MAX_MOUNT_TILT_DEG = 50

/**
 * Body axes from a still gravity (specific-force) sample in device coordinates.
 * Fails when the sample is not near 1 g in any plausible unit, or when the
 * device lies too flat to tell which way the nose points.
 */
export function mountFromGravity(gx: number, gy: number, gz: number, yawDeg = 0): MountResult {
  const n = Math.hypot(gx, gy, gz)
  // m/s^2 (~9.8, what the app feeds on both platforms) or g (~1.0). Anything else is not a still device.
  const plausible = (n > 0.85 && n < 1.15) || (n > 0.85 * G0 && n < 1.15 * G0)
  if (!Number.isFinite(n) || !plausible) return { ok: false, reason: 'no-gravity' }
  const ux = gx / n, uy = gy / n, uz = gz / n
  // Nose = out of the back of the device (-z), with the up component removed.
  const d = -uz  // (0,0,-1) . u
  let fx = 0 - d * ux, fy = 0 - d * uy, fz = -1 - d * uz
  const fn = Math.hypot(fx, fy, fz)
  // |(0,0,-1).u| = cos(angle between the screen normal and up) = sin(tilt of the screen from vertical).
  if (Math.abs(d) > Math.sin(MAX_MOUNT_TILT_DEG * RAD) || fn < 1e-6) return { ok: false, reason: 'flat' }
  fx /= fn; fy /= fn; fz /= fn
  // Right = nose x up (x forward, z up, y left => x cross z = -y = right).
  let rx = fy * uz - fz * uy
  let ry = fz * ux - fx * uz
  let rz = fx * uy - fy * ux
  if (yawDeg) {
    // Turn nose and right wing about up: the nose moves yawDeg toward the right wing.
    const c = Math.cos(yawDeg * RAD), sn = Math.sin(yawDeg * RAD)
    const nfx = c * fx + sn * rx, nfy = c * fy + sn * ry, nfz = c * fz + sn * rz
    const nrx = c * rx - sn * fx, nry = c * ry - sn * fy, nrz = c * rz - sn * fz
    fx = nfx; fy = nfy; fz = nfz; rx = nrx; ry = nry; rz = nrz
  }
  return { ok: true, mount: { fx, fy, fz, rx, ry, rz, ux, uy, uz, gUnits: n } }
}

/** Filter state, mutated in place by attitudeStep (one object per instrument). */
export type AttitudeState = {
  /** World up expressed in the body frame (unit vector). Level: (0, 0, -1). */
  ux: number; uy: number; uz: number
  /** Estimated gyro bias, body frame, rad/s. */
  bx: number; by: number; bz: number
  /** Seconds of accelerometer correction applied with full trust since (re)start: alignment progress. */
  aligned: number
  /** Low-passed slip/skid ball offset: lateral specific force over vertical (tan of the ball angle); + = ball right. */
  ball: number
  /** Accelerometer trust of the last step, 0..1. */
  trust: number
  /** Low-passed accelerometer (device frame, sensor units, ~1 s): the level sample for "set level". */
  lpx: number; lpy: number; lpz: number
  /** Seconds the device has been still (small rate, steady accelerometer). */
  still: number
  /** Largest absolute body rate seen recently (rad/s, decays), for gyro-saturation and stillness checks. */
  peakRate: number
  /** Low-passed GPS track rate minus gyro vertical rate (rad/s): the turn-rate correction for the centripetal term. */
  dTurn: number
  /** Mount-yaw measurement (see mountYawFromRun): the specific force at rest (body frame, m/s^2, 0 = none yet);
   *  the current continuous segment of straight ground acceleration (cur*: sums of the body acceleration along the
   *  GPS speed change); and the last finished segment of at least YAW_RUN_SECONDS (run*), the one that is judged.
   *  Each segment is judged on its own, so GPS speed noise after the takeoff roll cannot dilute the roll. */
  restX: number; restY: number; restZ: number; restOk: number
  curX: number; curY: number; curDv: number; curT: number
  runX: number; runY: number; runDv: number; runT: number
  /** Seconds flown straight (STRAIGHT_*), and seconds the measured vertical has opposed the estimate (OPPOSED_S). */
  straight: number; opposed: number
  /** Samples processed (0 = never run). */
  n: number
}

export function newAttitudeState(): AttitudeState {
  'worklet'
  return {
    ux: 0, uy: 0, uz: -1, bx: 0, by: 0, bz: 0, aligned: 0, ball: 0, trust: 0,
    lpx: 0, lpy: 0, lpz: 0, still: 0, peakRate: 0, dTurn: 0,
    restX: 0, restY: 0, restZ: 0, restOk: 0, curX: 0, curY: 0, curDv: 0, curT: 0,
    runX: 0, runY: 0, runDv: 0, runT: 0, straight: 0, opposed: 0, n: 0,
  }
}

/**
 * GPS aiding: ground speed, its rate of change and the track rate. Zero speed and acceleration and NaN turn rate
 * when there is no real GPS (simulators, lost fix).
 */
export type AttitudeAid = {
  speedMps: number
  accelMps2: number
  /** GPS track rate, rad/s, right positive; NaN = unknown. Lets the filter learn the gyro bias about the vertical,
   *  which gravity cannot show but which, times the speed, fakes a sideways acceleration (a bank error). */
  turnRateRadS: number
  /** When the aid was computed (epoch ms, the clock of `agedAid`'s caller); absent = never ages. */
  atMs?: number
}

/**
 * Aiding older than this is not applied any more: a frozen acceleration or turn rate would be subtracted from every
 * sample for as long as no new fix arrives (a dropout; or parked, where the receiver's repeated fix is not
 * re-published and the last braking deceleration would hold the horizon at a steady pitch error).
 */
export const AID_STALE_MS = 2_500

/** The aid to apply now: past AID_STALE_MS without its acceleration and turn rate (the speed is kept). */
export function agedAid(a: AttitudeAid, nowMs: number): AttitudeAid {
  'worklet'
  if (a.atMs === undefined || nowMs - a.atMs <= AID_STALE_MS) return a
  return { speedMps: a.speedMps, accelMps2: 0, turnRateRadS: NaN, atMs: a.atMs }
}

/** Proportional gain while aligning (fast: converge in a few seconds) and afterwards (slow: ~10 s time constant). */
export const KP_ALIGN = 2.0
export const KP_RUN = 0.1
/** Integral gain for the gyro bias. */
export const KI = 0.004
/** Gain of the vertical-axis bias against the GPS track rate (slow: GPS track lags and wind bends it). */
const K_YAW = 0.02
/** Above this ground speed (m/s, ~30 kt) the GPS track rate is a usable reference. */
const YAW_AID_MIN_MPS = 15
/** Bias is never estimated beyond this (rad/s, 2 deg/s): a bigger "bias" is a real rotation the accelerometer disagrees with. */
export const MAX_BIAS = 2 * RAD
/** The gyro bias is learned in flight only after flying straight this long (s): turning slower than this by the GPS track
 *  and (looser: it still contains the bias) by the gyro, rad/s. In a turn, above all one that starts or reverses, the
 *  GPS is a second behind and the leftover error would be learned as a bias that bends the horizon for minutes after. */
const STRAIGHT_S = 3
const STRAIGHT_GPS_RATE = 3 * RAD
const STRAIGHT_GYRO_RATE = 4.5 * RAD
/** The measured vertical must oppose the estimate this long (s) before the filter starts again from it. A push-over
 *  near weightlessness leaves almost no gravity to measure, and one such sample turned the picture upside down. */
const OPPOSED_S = 1
/** Seconds of full-trust correction before the attitude counts as aligned. */
export const ALIGN_SECONDS = 4
/** Ground run used for the mount-yaw measurement: below ~68 kt (before rotation), GPS speed changing by more than
 *  this (m/s^2), straight (track rate under 2 deg/s, body rate under 10 deg/s: no taxi turn). */
const RUN_MAX_MPS = 35
const RUN_MIN_ACCEL = 0.8
const RUN_MAX_TURN = 2 * RAD
const RUN_MAX_RATE = 10 * RAD
/** Device still and the estimate further than this from the measured vertical (cos of 30 degrees): re-align fast. A
 *  turn slow enough to count as still (under 3 deg/s) banks well under 30 degrees, so unaided turns cannot trip it. */
const STILL_REALIGN_COS = Math.cos(30 * RAD)
/** Accelerometer trust falls linearly to zero this far (fraction of g) from 1 g. */
const TRUST_BAND = 0.15
/**
 * Body rate (rad/s) beyond what an aircraft does short of aerobatics: the device was knocked or is being handled. The
 * gyroscope still measures it, but uneven sample timing can leave an error of many degrees, so the filter re-aligns:
 * the picture stays, marked ALIGNING. (Removing it here put a red cross over a good picture after a knock.)
 */
const REALIGN_RATE = 200 * RAD
/** Body rate (rad/s) that a gyroscope may no longer measure (some saturate at 500 deg/s): no picture. */
export const MAX_PLAUSIBLE_RATE = 450 * RAD

/** Level capture: the accelerometer low-pass time constant, seconds. */
export const LEVEL_LP_S = 1.0
/** Stillness: body rate under this (rad/s, 3 deg/s) ... */
export const STILL_RATE = 3 * RAD
/** ... and the accelerometer within this (fraction of 1 g) of its low-pass. */
export const STILL_DEV = 0.03

/** Low-passed accelerometer and stillness timer: what "set level" takes and what the filter's still-checks read. */
export type LevelCapture = { lpx: number; lpy: number; lpz: number; still: number; n: number }

/**
 * One level-capture step (device frame, sensor units): ~LEVEL_LP_S low-pass of the accelerometer and the seconds it
 * has been still. Shared by the filter and the sampler that runs before the first level, so both judge stillness
 * the same way. Does not count `n` (the caller does).
 */
export function levelCaptureStep(c: LevelCapture, ax: number, ay: number, az: number, rate: number, dt: number, gUnits: number): void {
  'worklet'
  const k = c.n === 0 ? 1 : Math.min(1, dt / LEVEL_LP_S)
  c.lpx += (ax - c.lpx) * k; c.lpy += (ay - c.lpy) * k; c.lpz += (az - c.lpz) * k
  const dev = gUnits > 0 ? Math.hypot(ax - c.lpx, ay - c.lpy, az - c.lpz) / gUnits : 1
  c.still = rate < STILL_RATE && dev < STILL_DEV ? c.still + dt : 0
}

/** Bias components kept within +-MAX_BIAS. */
function clampBias(s: AttitudeState): void {
  'worklet'
  if (s.bx > MAX_BIAS) s.bx = MAX_BIAS; if (s.bx < -MAX_BIAS) s.bx = -MAX_BIAS
  if (s.by > MAX_BIAS) s.by = MAX_BIAS; if (s.by < -MAX_BIAS) s.by = -MAX_BIAS
  if (s.bz > MAX_BIAS) s.bz = MAX_BIAS; if (s.bz < -MAX_BIAS) s.bz = -MAX_BIAS
}

/** At least this much straight ground run (seconds of accelerating or braking) before the mount yaw is judged. */
export const YAW_RUN_SECONDS = 3

/** A ground-run segment is judged only when long enough and its measured acceleration matches the GPS in size. */
export function yawRunValid(x: number, y: number, dv: number, t: number): boolean {
  'worklet'
  if (!(t >= YAW_RUN_SECONDS) || !(dv > 0)) return false
  const ratio = Math.hypot(x, y) / dv
  return ratio >= 0.6 && ratio <= 1.6
}

/**
 * Mount yaw: the resting specific force (aircraft standing, device still), then the aircraft's own acceleration over
 * it during a straight ground run (takeoff, landing roll), per continuous segment. Measured against the rest sample,
 * not the filter estimate, so the filter's slow correction during the run cannot bias it.
 */
function updateYawRun(
  s: AttitudeState, standing: boolean, fxb: number, fyb: number, fzb: number,
  v: number, rate: number, aid: AttitudeAid, dt: number,
): void {
  'worklet'
  if (standing) {
    const kr = Math.min(1, dt / 1.0)
    if (s.restOk === 0) { s.restX = fxb; s.restY = fyb; s.restZ = fzb } else {
      s.restX += (fxb - s.restX) * kr; s.restY += (fyb - s.restY) * kr; s.restZ += (fzb - s.restZ) * kr
    }
    s.restOk = 1
    s.curX = 0; s.curY = 0; s.curDv = 0; s.curT = 0
    return
  }
  const dva = aid.accelMps2
  const accelerating = s.restOk === 1 && v > 2 && v < RUN_MAX_MPS && rate < RUN_MAX_RATE
    && (dva > RUN_MIN_ACCEL || dva < -RUN_MIN_ACCEL) && !(Math.abs(aid.turnRateRadS) > RUN_MAX_TURN)
  if (accelerating) {
    const sg = dva > 0 ? 1 : -1
    s.curX += sg * (fxb - s.restX) * dt
    s.curY += sg * (fyb - s.restY) * dt
    s.curDv += sg * dva * dt
    s.curT += dt
  } else if (s.curT > 0) {
    // The segment ended. Only one that passes the checks itself (long enough, measured acceleration the size of
    // the GPS speed change) becomes the run that is judged: GPS speed noise later (climb, gusts) forms segments
    // the device did not feel, and they must not replace a good takeoff roll. The newest good one wins.
    if (yawRunValid(s.curX, s.curY, s.curDv, s.curT)) { s.runX = s.curX; s.runY = s.curY; s.runDv = s.curDv; s.runT = s.curT }
    s.curX = 0; s.curY = 0; s.curDv = 0; s.curT = 0
  }
}

/**
 * Gyro bias learning outside the accelerometer correction: standing still the true rate is zero, so the gyro output
 * is all bias; flying, the gyro's rate about the world vertical must match the GPS track rate on average.
 */
function updateBias(s: AttitudeState, standing: boolean, wx: number, wy: number, wz: number, v: number, tr: number, dt: number): void {
  'worklet'
  if (standing) {
    // w = raw - bias, so moving the bias toward the raw rate is bias += w * k.
    const kb = Math.min(1, dt / 10)
    s.bx += wx * kb; s.by += wy * kb; s.bz += wz * kb
  }
  // World down in body = -u. Rate about it (right turn positive).
  const yawRate = -(wx * s.ux + wy * s.uy + wz * s.uz)
  // (An unknown track rate is NaN: compares false, the gyro decides alone.)
  const turning = Math.abs(yawRate) > STRAIGHT_GYRO_RATE || Math.abs(tr) > STRAIGHT_GPS_RATE
  s.straight = turning ? 0 : s.straight + dt
  if (v > YAW_AID_MIN_MPS && tr - tr === 0 && s.straight > STRAIGHT_S) {
    const e = (yawRate - tr) * K_YAW * dt
    s.bx -= e * s.ux; s.by -= e * s.uy; s.bz -= e * s.uz
  }
  clampBias(s)
}

/** Slip/skid ball: lateral specific force against the vertical one. The ball rolls opposite the lateral force. */
function updateBall(s: { ball: number }, fyb: number, fzb: number, dt: number): void {
  'worklet'
  const vert = -fzb
  const ballNow = vert > 0.3 * G0 ? -fyb / vert : 0
  s.ball += (ballNow - s.ball) * Math.min(1, dt / 0.8)
}

/** The device sits this far (deg) from where it was leveled, for this long (s): it left its mount, and the ball would
 *  show how it is held. Far beyond any slip or braking. */
const BALL_MOVED_COS = Math.cos(25 * RAD)
const BALL_MOVED_S = 2

/** Slip/skid ball without the attitude filter (turn indicator): needs only the accelerometer and the level. */
export type SlipBall = LevelCapture & { ball: number; movedS: number; moved: boolean }
export function newSlipBall(): SlipBall {
  return { lpx: 0, lpy: 0, lpz: 0, still: 0, n: 0, ball: 0, movedS: 0, moved: false }
}

/** One accelerometer sample (specific force, device frame, sensor units). Without a mount only the level sample is
 *  taken. `moved` latches: only a new level (a new state) clears it. */
export function slipBallStep(s: SlipBall, m: AttitudeMount | null, ax: number, ay: number, az: number, dt: number): void {
  'worklet'
  const g = Math.hypot(ax, ay, az)
  if (!(g > 0) || g - g !== 0) return
  levelCaptureStep(s, ax, ay, az, 0, dt, m ? m.gUnits : g)
  s.n += 1
  if (!m) return
  const k = G0 / m.gUnits
  updateBall(s, (m.rx * ax + m.ry * ay + m.rz * az) * k, -(m.ux * ax + m.uy * ay + m.uz * az) * k, dt)
  const c = (m.ux * s.lpx + m.uy * s.lpy + m.uz * s.lpz) / (Math.hypot(s.lpx, s.lpy, s.lpz) || 1)
  s.movedS = c < BALL_MOVED_COS ? s.movedS + dt : 0
  if (s.movedS > BALL_MOVED_S) s.moved = true
}

/**
 * One filter step. `gx..gz` gyro (rad/s), `ax..az` accelerometer (specific
 * force, sensor units), both device frame; `dt` seconds since the previous
 * sample (clamped here). Mutates `s`.
 */
export function attitudeStep(
  s: AttitudeState, m: AttitudeMount,
  gx: number, gy: number, gz: number,
  ax: number, ay: number, az: number,
  dt: number, aid: AttitudeAid,
): void {
  'worklet'
  if (!(dt > 0)) return
  if (dt > 0.25) dt = 0.25  // a long gap (UI thread stalled): integrate no more than this at once
  // x - x is NaN for NaN and +-Infinity: one check per sample without building an array (runs ~50 times a second).
  if ((gx - gx + gy - gy + gz - gz + ax - ax + ay - ay + az - az) !== 0) return
  // Device -> body. Body z is down = -up.
  const wx = m.fx * gx + m.fy * gy + m.fz * gz - s.bx
  const wy = m.rx * gx + m.ry * gy + m.rz * gz - s.by
  const wz = -(m.ux * gx + m.uy * gy + m.uz * gz) - s.bz
  const k = G0 / m.gUnits  // sensor units -> m/s^2
  const fxb = (m.fx * ax + m.fy * ay + m.fz * az) * k
  const fyb = (m.rx * ax + m.ry * ay + m.rz * az) * k
  const fzb = -(m.ux * ax + m.uy * ay + m.uz * az) * k

  const rate = Math.hypot(gx, gy, gz)
  s.peakRate = Math.max(rate, s.peakRate * Math.exp(-dt / 2))
  levelCaptureStep(s, ax, ay, az, rate, dt, m.gUnits)

  const v = aid.speedMps > 0 && Number.isFinite(aid.speedMps) ? aid.speedMps : 0
  // Standing: device quiet and GPS not moving.
  const standing = s.still > 1 && v < 0.5
  updateYawRun(s, standing, fxb, fyb, fzb, v, rate, aid, dt)
  const tr = aid.turnRateRadS
  updateBias(s, standing, wx, wy, wz, v, tr, dt)

  // Remove what GPS explains (the aircraft's own acceleration over the ground):
  //  - along the nose: d(ground speed)/dt
  //  - turning: ground speed x turn rate, horizontal, toward the inside of the turn. The turn rate is the gyro's
  //    rate about the vertical (immediate) pulled toward the GPS track rate over a few seconds: ground speed times
  //    TRACK rate is the exact horizontal acceleration in any steady wind, which ground speed times the HEADING
  //    rate is not (it would need the unknown airspeed).
  //  - pulling up / pushing over: ground speed x flight-path rate, along world up.
  const dv = Number.isFinite(aid.accelMps2) ? aid.accelMps2 : 0
  const yawGyro = -(wx * s.ux + wy * s.uy + wz * s.uz)
  const kTurn = Math.min(1, dt / 3)
  if (v > YAW_AID_MIN_MPS && tr - tr === 0) s.dTurn += (tr - yawGyro - s.dTurn) * kTurn
  else s.dTurn -= s.dTurn * kTurn
  const turn = yawGyro + s.dTurn
  // Bank from the current estimate (world up in body is (sin t, -sin p cos t, -cos p cos t)).
  const hyz = Math.hypot(s.uy, s.uz)
  const sinP = hyz > 1e-6 ? -s.uy / hyz : 0
  const cosP = hyz > 1e-6 ? -s.uz / hyz : 1
  // Horizontal right in body: body y with its up component removed.
  let hx = -s.uy * s.ux, hy = 1 - s.uy * s.uy, hz = -s.uy * s.uz
  const hn = Math.hypot(hx, hy, hz)
  if (hn > 1e-6) { hx /= hn; hy /= hn; hz /= hn } else { hx = 0; hy = 1; hz = 0 }
  const aTurn = v * turn
  const aUp = v * (wy * cosP - wz * sinP)  // flight-path rate x speed
  const cx = fxb - dv - aTurn * hx - aUp * s.ux
  const cy = fyb - aTurn * hy - aUp * s.uy
  const cz = fzb - aTurn * hz - aUp * s.uz
  const cn = Math.hypot(cx, cy, cz)
  let trust = 0
  if (cn > 0) {
    trust = 1 - Math.abs(cn / G0 - 1) / TRUST_BAND
    if (trust < 0) trust = 0
    if (trust > 1) trust = 1
    if (rate > REALIGN_RATE) trust = 0
  }
  // Faster than an aircraft turns: the device is being handled (or the sensor saturated). Whatever the gyro
  // integrated now is not the aircraft; re-align fast from the accelerometer once it settles.
  if (rate > REALIGN_RATE) s.aligned = 0
  s.trust = trust

  // Mahony on one reference vector: error = measured-up x estimated-up.
  let ex = 0, ey = 0, ez = 0
  if (trust > 0) {
    const mx = cx / cn, my = cy / cn, mz = cz / cn
    const agree = mx * s.ux + my * s.uy + mz * s.uz
    s.opposed = trust > 0.5 && agree < 0 ? s.opposed + dt : 0
    if (s.opposed > OPPOSED_S) {
      // More than 90 degrees off a trusted 1 g reading, and staying there: the estimate is wrong, not the aircraft (no flight holds
      // the apparent vertical that far from the true one). The cross product vanishes near 180 degrees, so the
      // correction alone would sit there: start again from the measurement.
      s.ux = mx; s.uy = my; s.uz = mz
      s.aligned = 0
      s.opposed = 0
    } else if (trust > 0.5 && s.still > 2 && agree < STILL_REALIGN_COS) {
      // Still (not turning) and far off: the estimate drifted or the device was moved without the gyro seeing it.
      // Re-align fast (and say so) instead of creeping back over a minute with a confident wrong picture.
      s.aligned = 0
    }
    ex = my * s.uz - mz * s.uy
    ey = mz * s.ux - mx * s.uz
    ez = mx * s.uy - my * s.ux
  }
  const aligning = s.aligned < ALIGN_SECONDS
  const kp = (aligning ? KP_ALIGN : KP_RUN) * trust
  if (!aligning && trust > 0 && s.straight > STRAIGHT_S) {
    s.bx -= KI * trust * ex * dt
    s.by -= KI * trust * ey * dt
    s.bz -= KI * trust * ez * dt
    clampBias(s)
  }
  const ox = wx + kp * ex, oy = wy + kp * ey, oz = wz + kp * ez
  // A world-fixed vector seen from the rotating body: du/dt = u x omega.
  let nx = s.ux + (s.uy * oz - s.uz * oy) * dt
  let ny = s.uy + (s.uz * ox - s.ux * oz) * dt
  let nz = s.uz + (s.ux * oy - s.uy * ox) * dt
  const nn = Math.hypot(nx, ny, nz)
  if (nn > 0) { nx /= nn; ny /= nn; nz /= nn; s.ux = nx; s.uy = ny; s.uz = nz }
  s.aligned += trust * dt

  updateBall(s, fyb, fzb, dt)
  s.n += 1
}

/** Pitch, degrees, nose up positive. */
export function pitchOf(s: { ux: number }): number {
  'worklet'
  const x = s.ux > 1 ? 1 : s.ux < -1 ? -1 : s.ux
  return Math.asin(x) / RAD
}

/** Bank, degrees, right wing down positive (-180..180). */
export function rollOf(s: { uy: number; uz: number }): number {
  'worklet'
  return Math.atan2(-s.uy, -s.uz) / RAD
}

/** Pitch and roll of a still device-frame gravity sample in a mount's body frame (for the "mount moved" check). */
export function levelErrorDeg(m: AttitudeMount, gx: number, gy: number, gz: number): { pitch: number; roll: number } | null {
  const n = Math.hypot(gx, gy, gz)
  if (!(n > 0)) return null
  const ux = (m.fx * gx + m.fy * gy + m.fz * gz) / n
  const uy = (m.rx * gx + m.ry * gy + m.rz * gz) / n
  const uz = -(m.ux * gx + m.uy * gy + m.uz * gz) / n
  return { pitch: pitchOf({ ux }), roll: rollOf({ uy, uz }) }
}

// ── Mount yaw ─────────────────────────────────────────────────────────────

/** A measured mount yaw at or beyond this is reported (pitch and bank start to mix noticeably). */
export const YAW_REPORT_DEG = 15

/**
 * Mount yaw from a ground run: the aircraft accelerates along its nose, so the direction of the measured
 * acceleration in the assumed body frame is where the nose really is. Degrees, positive = the nose is to the right
 * of the back of the device. Null until the run is long enough, or when the measured acceleration does not match
 * the GPS speed change in size (bumps, a crosswind weathervane, the device moving): no verdict rather than a wrong one.
 */
export function mountYawFromRun(r: { runX: number; runY: number; runDv: number; runT: number }): number | null {
  if (!yawRunValid(r.runX, r.runY, r.runDv, r.runT)) return null
  return Math.atan2(r.runY, r.runX) / RAD
}

// ── GPS turn indicator ────────────────────────────────────────────────────
// For a device that is not fixed to the aircraft (knee, lap) or has no gyroscope: how fast the track turns,
// from the position fixes alone. It lags the aircraft by a second or two and shows no pitch, but no movement of
// the device can affect it.

/** Standard-rate turn (a full circle in two minutes), deg/s. */
export const STANDARD_RATE_DEG_S = 3
/** The symbol's tilt at standard rate, degrees: where the "2 MIN" marks are drawn. */
export const TURN_MARK_DEG = 20
/** The symbol never tilts further than this (beyond about twice standard rate). */
export const TURN_MAX_DEG = 45
/** Below this ground speed the GPS track is too noisy to show a turn. */
export const TURN_MIN_SPEED_KTS = 30

/** Symbol tilt for a track rate (deg/s, right positive): proportional, standard rate at TURN_MARK_DEG. */
export function turnIndicatorAngleDeg(rateDegS: number): number {
  const a = (rateDegS / STANDARD_RATE_DEG_S) * TURN_MARK_DEG
  return Math.max(-TURN_MAX_DEG, Math.min(TURN_MAX_DEG, a))
}

/** The turn rate bar is full at this rate (twice standard); its marks stand at standard rate, halfway out. */
const TURN_BAR_FULL_DEG_S = 2 * STANDARD_RATE_DEG_S

/** Length of the turn rate bar from the centre, -1 (full left) to 1 (full right). */
export function turnBarFraction(rateDegS: number): number {
  return Math.max(-1, Math.min(1, rateDegS / TURN_BAR_FULL_DEG_S))
}

/** The ball is hidden with the device turned this far or more in its mount: at 20 degrees the error is already larger
 *  than the slip of a normal flight (speed changes leak into it). Stricter than YAW_REPORT_DEG, which is about bank. */
export const BALL_MAX_YAW_DEG = 10

/**
 * What the turn indicator may show: `ok`; `waiting` (moving fast enough, but not yet the 2 s of fixes a rate
 * needs); `slow` (taxiing, parked: no turn shown); `no-data` (no position for GPS_AID_STALE_MS: red cross).
 */
export type TurnHealth = 'ok' | 'waiting' | 'slow' | 'no-data'

/**
 * `speedKts` is the last fix's. Slow is judged before staleness: a parked receiver's repeated fix is not
 * re-published (useGps), so a standing aircraft gets no new fixes, and that is "slow", not a GPS failure.
 */
export function turnHealth(i: { nowMs: number; lastFixMs: number; speedKts: number; rateKnown: boolean }): TurnHealth {
  if (i.lastFixMs === 0) return 'no-data'
  if (i.speedKts < TURN_MIN_SPEED_KTS) return 'slow'
  if (i.nowMs - i.lastFixMs > GPS_AID_STALE_MS) return 'no-data'
  if (!i.rateKnown) return 'waiting'
  return 'ok'
}

// ── Simulator attitude ────────────────────────────────────────────────────

export type SimAttitude = { pitchDeg: number; rollDeg: number; headingDeg: number }

/** Fields of the short and the full XATT line, the name included. */
const XATT_SHORT_FIELDS = 4
const XATT_FULL_FIELDS = 13

/**
 * The attitude line of the simulator UDP broadcast that also carries the XGPS
 * position: `XATT<name>,<true heading>,<pitch>,<roll>[,...]`, degrees, pitch
 * nose up and roll right wing down positive. Further fields (rates, loads)
 * vary between senders and are ignored. Null for anything else, any
 * out-of-range number, or a line that may have decimal commas.
 *
 * That last check matters: an FS2FF build on a computer with a decimal comma
 * sends `XATTMSFS,353,06,-2,16,-0,21,...` for heading 353.06, pitch -2.16, bank
 * -0.21, which would read as pitch 6, bank -2: a believable, wrong picture.
 * Such a line has no decimal point anywhere. Without one, only the two known
 * lengths are read (whole numbers have no comma to go wrong): every decimal
 * comma would have made them longer.
 */
export function parseXatt(line: string): SimAttitude | null {
  if (!line.startsWith('XATT')) return null
  const f = line.replace(/\0+$/, '').split(',')
  if (f.length < XATT_SHORT_FIELDS || f.length > XATT_FULL_FIELDS) return null
  const knownLength = f.length === XATT_SHORT_FIELDS || f.length === XATT_FULL_FIELDS
  if (!knownLength && !f.slice(1).some((x) => x.includes('.'))) return null
  const headingDeg = parseFloat(f[1])
  const pitchDeg = parseFloat(f[2])
  const rollDeg = parseFloat(f[3])
  if (![headingDeg, pitchDeg, rollDeg].every(Number.isFinite)) return null
  if (Math.abs(pitchDeg) > 90 || Math.abs(rollDeg) > 180) return null
  return { pitchDeg, rollDeg, headingDeg: ((headingDeg % 360) + 360) % 360 }
}

// ── Integrity ─────────────────────────────────────────────────────────────

/**
 * What the instrument may show.
 *  - ok:          attitude drawn normally
 *  - aligning:    drawn, with an amber ALIGN note (first seconds, after a gap)
 *  - no-gps:      drawn, amber: flying without fresh GPS aiding (turns will slowly read too level)
 *  - miscompare:  drawn, amber: bank disagrees with the bank the GPS turn rate implies
 *  - mount-moved: drawn, amber: on the ground the device no longer sits where it was leveled
 *  - mount-angled: drawn, amber: the takeoff run shows the device not facing straight back (YAW_REPORT_DEG)
 *  - not-leveled: no picture: the mount has never been leveled
 *  - starting:    no picture (grey): sensors just started, no sample yet (START_GRACE_MS; a red cross there
 *                 would be a false alarm, and a level horizon would be a picture without data)
 *  - fail:        no picture (red cross): sensors silent, implausible, the device turned in its mount (portrait to
 *                 landscape, flipped), or GPS aiding gone too long
 */
export type AttitudeHealth =
  | { state: 'ok' | 'aligning' | 'no-gps' | 'miscompare' | 'mount-moved' | 'mount-angled' }
  | { state: 'not-leveled' | 'starting' }
  | { state: 'fail'; reason: 'no-sensor' | 'sensor-stale' | 'gps-lost' | 'feed-stale' | 'implausible' | 'mount-turned' }

export const healthDrawsAttitude = (h: AttitudeHealth): boolean => h.state !== 'not-leveled' && h.state !== 'starting' && h.state !== 'fail'

/**
 * No sensor data for this long: the picture is removed. Measured where the health is judged (the JS thread, which
 * receives the filter's snapshots every SNAPSHOT_MS): a JS thread busy for a few seconds (flight start builds the
 * profile) must not read as a sensor failure, and a snapshot can be up to one period old when it is looked at.
 */
export const SENSOR_STALE_MS = 2_000
/** The filter reports to the JS side this often. */
export const SNAPSHOT_MS = 500
/** After the sensors start, this long without data is "starting" (no picture, no red cross): a flight start keeps
 *  a slow device's JS thread busy for several seconds. */
export const START_GRACE_MS = 8_000
/** A simulator attitude older than this is not shown. */
export const SIM_ATTITUDE_STALE_MS = 2_000
/** In flight, no GPS fix for this long: amber "no GPS aiding". */
export const GPS_AID_STALE_MS = 5_000
/** ... and for this long: the picture is removed (an unaided phone gyro in a turn cannot be trusted for minutes). */
export const GPS_AID_LOST_MS = 60_000
/**
 * From this ground speed the GPS track is good enough for a turn rate, and the drawn bank is compared with the bank it
 * implies. Ground speed, not airspeed: a slow aircraft flying into a strong wind stays well under its takeoff speed.
 */
export const TRACK_RATE_MIN_KTS = 20
/**
 * Moving at the last fix, so further fixes must come: from this ground speed their absence is a lost GPS, not a parked
 * receiver. Low on purpose (slow flight into the wind); a taxiing aircraft then gets the warning too, which is right.
 */
export const GPS_MOVING_KTS = 10

/** One GPS fix as the integrity monitor needs it. */
export type AidFix = { tMs: number; speedKts: number; trackDeg: number }

/** A fix time this far before the previous one is a clock step (receiver time corrected, a fallback clock that ran
 *  ahead), not a stale fix: the history starts again instead of dropping every fix until the clock catches up. */
export const FIX_CLOCK_STEP_MS = 3_000

/**
 * The fix history a fix with time `tMs` is appended to: null = drop it (the same fix again, or slightly older);
 * an empty history after a backward clock step of more than FIX_CLOCK_STEP_MS.
 */
export function fixSequence<T extends { tMs: number }>(fixes: readonly T[], tMs: number): readonly T[] | null {
  const prev = fixes[fixes.length - 1]
  if (!prev || tMs > prev.tMs) return fixes
  return prev.tMs - tMs > FIX_CLOCK_STEP_MS ? [] : null
}

/**
 * Bank a coordinated turn at this ground speed and track rate needs, degrees
 * (right positive). tan(bank) = V * omega / g.
 */
export function coordinatedBankDeg(speedKts: number, trackRateDegS: number): number {
  const v = speedKts * KT_TO_MPS
  return Math.atan((v * trackRateDegS * RAD) / G0) / RAD
}

/** Track rate (deg/s, right positive) over the fixes, oldest first; null when they do not span 2-6 s. */
export function trackRateDegS(fixes: readonly AidFix[]): number | null {
  if (fixes.length < 2) return null
  const a = fixes[0], b = fixes[fixes.length - 1]
  const dtS = (b.tMs - a.tMs) / 1000
  if (dtS < 2 || dtS > 6) return null
  const d = ((b.trackDeg - a.trackDeg + 540) % 360) - 180
  return d / dtS
}

/** Below this ground speed the aircraft is standing: no acceleration is applied from the last speed change. */
export const STANDING_KTS = 1

/** The fixes kept for the aiding's track rate. */
const AID_HISTORY_MS = 4_000

/**
 * GPS aiding from a new fix, given the history fixSequence() returned for it: the new history, the aid (without its
 * `atMs`, which is the caller's clock) and the track rate (null = unknown). Used by the instrument and by the replay
 * harness, so a recorded flight is judged with exactly what the app does.
 */
export function aidFromFix(history: readonly AidFix[], fix: AidFix): {
  fixes: readonly AidFix[]; aid: AttitudeAid; rateDegS: number | null; dtS: number
} {
  const prev = history[history.length - 1]
  const fixes = [...history.filter((f) => fix.tMs - f.tMs <= AID_HISTORY_MS), fix]
  const dtS = prev ? (fix.tMs - prev.tMs) / 1000 : 0
  // Up to 6 s between fixes (a busy JS thread, a missed fix): still the mean acceleration over that span.
  // Standing (under STANDING_KTS): no acceleration, whatever the last speed change (the braking to a stop).
  const accel = prev && dtS > 0.5 && dtS <= 6 && fix.speedKts >= STANDING_KTS ? ((fix.speedKts - prev.speedKts) * KT_TO_MPS) / dtS : 0
  const rateDegS = fix.speedKts >= TRACK_RATE_MIN_KTS ? trackRateDegS(fixes) : null
  return {
    fixes, rateDegS, dtS,
    aid: {
      speedMps: fix.speedKts * KT_TO_MPS,
      accelMps2: Math.max(-5, Math.min(5, accel)),
      turnRateRadS: rateDegS == null ? NaN : rateDegS * RAD,
    },
  }
}

/** Bank differences larger than this count toward a miscompare... */
export const MISCOMPARE_DEG = 20
/** ...after this long (seconds, sustained). Forward slips (bank without turning) rarely last this long. */
export const MISCOMPARE_SECONDS = 12
/** A miscompare clears once the difference has been below this for CLEAR seconds. */
const MISCOMPARE_CLEAR_DEG = 10
const MISCOMPARE_CLEAR_S = 5

export type MiscompareState = { badS: number; goodS: number; active: boolean }
export const newMiscompare = (): MiscompareState => ({ badS: 0, goodS: 0, active: false })

/**
 * Feed once per GPS fix: drawn bank against the bank the GPS turn rate implies
 * (from TRACK_RATE_MIN_KTS). Returns the updated state; `active` is the amber
 * miscompare annunciation. A wrong-but-confident instrument is the dangerous
 * failure, so this compares with an independent source the whole flight.
 */
export function updateMiscompare(
  st: MiscompareState, drawnRollDeg: number, gpsBankDeg: number | null, speedKts: number, dtS: number,
): MiscompareState {
  // Nothing to compare (a gap in the fixes, slow): no evidence either way, so nothing changes. An active
  // miscompare clears only on agreement actually seen, never on a gap.
  if (gpsBankDeg == null || speedKts < TRACK_RATE_MIN_KTS || !Number.isFinite(drawnRollDeg)) return st
  const diff = Math.abs(drawnRollDeg - gpsBankDeg)
  const badS = diff > MISCOMPARE_DEG ? st.badS + dtS : Math.max(0, st.badS - dtS)
  const goodS = diff < MISCOMPARE_CLEAR_DEG ? st.goodS + dtS : 0
  let active = st.active
  if (!active && badS >= MISCOMPARE_SECONDS) active = true
  if (active && goodS >= MISCOMPARE_CLEAR_S) active = false
  return { badS, goodS, active }
}

/** On the ground and still, the device more than this far (roll / pitch) from its leveled position: "mount moved". */
export const MOUNT_MOVED_ROLL_DEG = 6
/** Pitch is looser: ramps slope, and a tailwheel aircraft leveled in cruise sits ~10 degrees nose up on the ground. */
export const MOUNT_MOVED_PITCH_DEG = 16
/**
 * Held still with its gravity this far from the leveled gravity (any phase of flight), the device has been turned in
 * its mount, not the aircraft banked or pitched. Total angle, not pitch and roll apart: a mount-yaw correction
 * splits one tilt over both axes (a device moved from a cradle to a knee read 42 deg pitch + 35 deg roll, under
 * separate limits of 45 / 60). A steady coordinated turn reads gravity straight down through the floor (0 deg),
 * ground slopes and a tailwheel attitude stay well under it.
 */
export const MOUNT_TURNED_DEG = 35

/** Angle between two gravity (specific-force) vectors, degrees; null when either is zero. */
export function gravityAngleDeg(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number | null {
  const na = Math.hypot(ax, ay, az), nb = Math.hypot(bx, by, bz)
  if (!(na > 0) || !(nb > 0)) return null
  const c = (ax * bx + ay * by + az * bz) / (na * nb)
  return Math.acos(Math.max(-1, Math.min(1, c))) / RAD
}

/** A still sample for "set level" (LevelCapture's low-pass) and when it was received, epoch ms. */
export type LevelSample = { atMs: number; still: number; lpx: number; lpy: number; lpz: number }
export type LevelRefusal = 'no-sample' | 'moving' | 'turning' | 'no-gravity' | 'flat'
/** Sample age, stillness (s) and track rate (deg/s) "set level" accepts. */
const LEVEL_SAMPLE_MS = 2_000
const LEVEL_STILL_S = 2
const LEVEL_MAX_TURN_DEG_S = 1

/**
 * May this sample become the level? One rule for both instruments. `flight` is the real GPS flight's speed and track
 * rate (null: none, e.g. a simulator, where the device sits on a desk): in the air only straight flight will do.
 */
export function checkLevel(
  s: LevelSample | null, nowMs: number, flight: { speedKts: number; rateDegS: number | null } | null,
): { ok: true; level: { gx: number; gy: number; gz: number } } | { ok: false; reason: LevelRefusal } {
  if (!s || nowMs - s.atMs > LEVEL_SAMPLE_MS) return { ok: false, reason: 'no-sample' }
  if (s.still < LEVEL_STILL_S) return { ok: false, reason: 'moving' }
  if (flight && flight.speedKts >= TRACK_RATE_MIN_KTS && (flight.rateDegS == null || Math.abs(flight.rateDegS) > LEVEL_MAX_TURN_DEG_S)) {
    return { ok: false, reason: 'turning' }
  }
  const m = mountFromGravity(s.lpx, s.lpy, s.lpz)
  return m.ok ? { ok: true, level: { gx: s.lpx, gy: s.lpy, gz: s.lpz } } : { ok: false, reason: m.reason }
}

export type HealthInputs = {
  nowMs: number
  /** Source of the picture. */
  source: 'device' | 'sim'
  /** Device: sensors present on this device. */
  sensorsAvailable: boolean
  /** Device: the mount has been leveled. */
  leveled: boolean
  /** When the last sensor snapshot (device) or attitude packet (sim) was received, epoch ms; 0 = none yet. */
  lastSampleMs: number
  /** Device: when the sensors were (re)started, epoch ms (start grace). */
  startedMs: number
  /** Device: still aligning (filter). */
  aligning: boolean
  /** Device: body rate looked implausible (saturated sensor or handled device). */
  implausible: boolean
  /** A real-GPS flight is on (only then does missing aiding matter). */
  gpsFlight: boolean
  /** Last real GPS fix time, epoch ms (0 = none), and its ground speed. */
  lastFixMs: number
  lastFixSpeedKts: number
  miscompare: boolean
  mountMoved: boolean
  /** Device held still far from where it was leveled (MOUNT_TURNED_DEG): the level no longer describes the mount. */
  mountTurned: boolean
  /** The last ground run measured a mount yaw of YAW_REPORT_DEG or more that has not been corrected. */
  mountAngled?: boolean
}

/** The instrument's health from everything above; failures first, then the amber notes by importance. */
export function attitudeHealth(i: HealthInputs): AttitudeHealth {
  if (i.source === 'sim') {
    if (i.lastSampleMs === 0 || i.nowMs - i.lastSampleMs > SIM_ATTITUDE_STALE_MS) return { state: 'fail', reason: 'feed-stale' }
    return { state: 'ok' }
  }
  if (!i.sensorsAvailable) return { state: 'fail', reason: 'no-sensor' }
  if (!i.leveled) return { state: 'not-leveled' }
  if (i.lastSampleMs === 0 && i.nowMs - i.startedMs < START_GRACE_MS) return { state: 'starting' }
  if (i.lastSampleMs === 0 || i.nowMs - i.lastSampleMs > SENSOR_STALE_MS) return { state: 'fail', reason: 'sensor-stale' }
  if (i.implausible) return { state: 'fail', reason: 'implausible' }
  if (i.mountTurned) return { state: 'fail', reason: 'mount-turned' }
  if (i.gpsFlight) {
    const age = i.lastFixMs > 0 ? i.nowMs - i.lastFixMs : Infinity
    // Moving at the last fix (or no fix at all): the aiding is gone while it is needed.
    const wasMoving = i.lastFixMs === 0 || i.lastFixSpeedKts >= GPS_MOVING_KTS
    if (wasMoving && age > GPS_AID_LOST_MS) return { state: 'fail', reason: 'gps-lost' }
    if (wasMoving && age > GPS_AID_STALE_MS) return { state: 'no-gps' }
  }
  if (i.aligning) return { state: 'aligning' }
  if (i.miscompare) return { state: 'miscompare' }
  if (i.mountMoved) return { state: 'mount-moved' }
  if (i.mountAngled) return { state: 'mount-angled' }
  return { state: 'ok' }
}

/** Short annunciation text for the instrument face (empty for ok). */
export function healthLabel(h: AttitudeHealth): string {
  switch (h.state) {
    case 'ok': return ''
    case 'aligning': return 'ALIGNING'
    case 'no-gps': return 'NO GPS AID'
    case 'miscompare': return 'ROLL ≠ GPS TURN'
    case 'mount-moved': return 'MOUNT MOVED'
    case 'mount-angled': return 'MOUNT ANGLED'
    case 'not-leveled': return 'SET LEVEL'
    case 'starting': return 'STARTING'
    case 'fail':
      return h.reason === 'gps-lost' ? 'ATT FAIL · NO GPS'
        : h.reason === 'feed-stale' ? 'ATT FAIL · NO SIM DATA'
        : h.reason === 'no-sensor' ? 'NO GYRO'
        : h.reason === 'mount-turned' ? 'TURNED · SET LEVEL'
        : 'ATT FAIL'
  }
}

/** Longer explanation for the instrument's sheet. */
export function healthExplanation(h: AttitudeHealth): string {
  switch (h.state) {
    case 'ok': return 'Attitude from this device\'s gyroscope and accelerometer, corrected with GPS.'
    case 'aligning': return 'The attitude is settling after a start or a pause. Keep the device where it is.'
    case 'no-gps': return 'No recent GPS fix. Without it the attitude cannot be corrected in turns and slowly reads too level.'
    case 'miscompare': return 'The bank shown does not match the bank your GPS turn rate implies. The device may have moved in its mount, or you are slipping. Do not rely on it until it clears.'
    case 'mount-moved': return 'The device is no longer where it was leveled. Set level again before relying on pitch and bank.'
    case 'mount-angled': return 'The takeoff run shows the device does not face straight back from the nose, so pitch and bank mix. Correct for the measured angle, or turn the device to face straight back and set level again.'
    case 'starting': return 'Waiting for the motion sensors.'
    case 'not-leveled': return 'Fix the device to the aircraft, screen facing you, then set level with the aircraft level. On a knee or lap use the GPS turn indicator instead.'
    case 'fail':
      return h.reason === 'gps-lost' ? 'No GPS for over a minute in flight: the attitude can no longer be corrected and is removed.'
        : h.reason === 'feed-stale' ? 'No attitude from the simulator: it stopped, or it sends only its position (X-Plane sends attitude with "Broadcast to all mapping apps"; some MSFS bridges do not).'
        : h.reason === 'no-sensor' ? 'This device has no gyroscope or accelerometer the app can use.'
        : h.reason === 'implausible' ? 'The device turned faster than an aircraft does: it was moved or the sensor saturated. Wait for it to settle.'
        : h.reason === 'mount-turned' ? 'The device sits far from where it was leveled (turned between portrait and landscape, or re-mounted). Set level again.'
        : 'The motion sensors stopped delivering data.'
  }
}
