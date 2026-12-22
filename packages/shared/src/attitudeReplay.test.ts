import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { G0 } from './attitude'
import {
  formatReport, nedToBody, parseRecording, rateMismatch, replay, withRatesFromAttitude, TYPICAL_PHONE, type TruthSample,
} from './attitudeReplay'

const RAD = Math.PI / 180

/** A computed flight: coordinated, with wind, from standing to landing pattern-like manoeuvres. Bank, climb angle and
 *  airspeed are given over time; rates and forces are differentiated from the motion itself. */
type Leg = { s: number; bank: number; climb: number; v: number; ground?: boolean }
const NORMAL: Leg[] = [
    { s: 20, bank: 0, climb: 0, v: 0, ground: true }, { s: 20, bank: 0, climb: 0, v: 32, ground: true },
    { s: 60, bank: 0, climb: 5, v: 38 }, { s: 40, bank: 20, climb: 5, v: 38 }, { s: 60, bank: 0, climb: 0, v: 52 },
    { s: 120, bank: 30, climb: 0, v: 52 }, { s: 60, bank: 0, climb: 0, v: 52 }, { s: 60, bank: -45, climb: 0, v: 50 },
    { s: 60, bank: 0, climb: 0, v: 52 }, { s: 240, bank: -15, climb: 0, v: 45 }, { s: 60, bank: 0, climb: -4, v: 40 },
]
/** Turn reversals, pull-ups and push-overs, then straight and level: what is wrong at the end was learned wrong. */
const HARD: Leg[] = [
  ...NORMAL.slice(0, 3),
  ...Array.from({ length: 6 }, (): Leg[] => [
    { s: 12, bank: 50, climb: 12, v: 45 }, { s: 12, bank: -50, climb: -8, v: 55 }, { s: 6, bank: 0, climb: 20, v: 50 }, { s: 5, bank: 0, climb: -15, v: 50 },
  ]).flat(),
  { s: 60, bank: 0, climb: 0, v: 52 },
]
function computedFlight(plan: Leg[] = NORMAL, agility = 1, wind = { n: -8, e: 5 }): TruthSample[] {
  const dt = 0.02
  const st: { t: number; pitch: number; roll: number; hdg: number; vn: number; ve: number; vu: number; agl: number }[] = []
  let t = 0, bank = 0, climb = 0, v = 0, hdg = 40, agl = 0
  for (const leg of plan) {
    for (let k = 0; k < leg.s / dt; k++, t += dt) {
      const lim = (d: number, m: number) => Math.max(-m, Math.min(m, d))
      bank += lim((leg.bank - bank) * 0.8, 12 * agility ** 2) * dt
      climb += lim((leg.climb - climb) * 0.5 * agility, 3 * agility ** 2) * dt
      v += lim((leg.v - v) * 0.3, 2) * dt
      if (v > 5 && !leg.ground) hdg += ((G0 * Math.tan(bank * RAD)) / v / RAD) * dt
      const vh = v * Math.cos(climb * RAD), w = leg.ground ? Math.min(1, v / 32) : 1
      const vu = v * Math.sin(climb * RAD)
      agl += vu * dt
      st.push({ t, pitch: climb, roll: bank, hdg, vn: vh * Math.cos(hdg * RAD) + wind.n * w, ve: vh * Math.sin(hdg * RAD) + wind.e * w, vu, agl })
    }
  }
  if (st.length === 0) return []
  // Standing still at the start: no wind on the wheels.
  const out: TruthSample[] = []
  for (let i = 1; i + 1 < st.length; i++) {
    const a = st[i - 1], b = st[i], c = st[i + 1], d = c.t - a.t
    const dR = (c.roll - a.roll) / d, dP = (c.pitch - a.pitch) / d, dH = (c.hdg - a.hdg) / d
    const cr = Math.cos(b.roll * RAD), sr = Math.sin(b.roll * RAD), ct = Math.cos(b.pitch * RAD), sp = Math.sin(b.pitch * RAD)
    const [fx, fy, fz] = nedToBody((c.vn - a.vn) / d, (c.ve - a.ve) / d, -(c.vu - a.vu) / d - G0, b.pitch, b.roll, b.hdg)
    out.push({
      t: b.t, pitch: b.pitch, roll: b.roll, hdg: ((b.hdg % 360) + 360) % 360,
      p: dR - dH * sp, q: dP * cr + dH * sr * ct, r: -dP * sr + dH * cr * ct, fx, fy, fz,
      gsMps: Math.hypot(b.vn, b.ve), trkDeg: (Math.atan2(b.ve, b.vn) / RAD + 360) % 360, vyMps: b.vu, aglM: b.agl,
    })
  }
  return out
}

describe('attitude replay of a computed flight', () => {
  const flight = computedFlight()

  it('the motion is consistent with itself, and a wrong sign is noticed', () => {
    const ok = rateMismatch(flight)
    expect(Math.max(ok.p, ok.q, ok.r)).toBeLessThan(0.1)
    expect(rateMismatch(flight.map((s) => ({ ...s, r: -s.r }))).r).toBeGreaterThan(5)
  })

  it('a typical phone stays close to the truth in every phase, without a misleading moment', () => {
    const r = replay(flight)
    console.log(`computed flight, typical phone\n${formatReport(r)}`)
    expect(r.misleadingS).toBe(0)
    for (const [phase, p] of Object.entries(r.phases)) {
      // Regression limits just above what the filter does today (level, after long turns: 5.8), not a claim of accuracy.
      expect(p.rollP95, `${phase} bank`).toBeLessThan(phase === 'level' || phase === 'steep turn' ? 7 : 5)
      expect(p.pitchP95, `${phase} pitch`).toBeLessThan(5)
    }
  })

  // Reversals between 50 degree banks still give bank errors up to about 19 degrees, mostly unannounced.
  it('hard manoeuvring: never upside down, and little of it left once straight and level', () => {
    const hard = computedFlight(HARD, 2)
    const r = replay(hard)
    console.log(`computed flight, hard manoeuvring\n${formatReport(r)}`)
    for (const [phase, p] of Object.entries(r.phases)) expect(p.rollMax, `${phase} bank`).toBeLessThan(25)
    const end = hard[hard.length - 1].t
    const after = replay(hard, TYPICAL_PHONE, end - 40)
    expect(after.phases.level!.rollP95).toBeLessThan(6)
  })

  it('rates taken from the attitude match the computed ones', () => {
    const own = withRatesFromAttitude(flight)
    const worst = Math.max(...own.slice(1, -1).map((s, i) => Math.hypot(s.p - flight[i + 1].p, s.q - flight[i + 1].q, s.r - flight[i + 1].r)))
    expect(worst).toBeLessThan(0.3)
  })

  it('the harness can fail: rates of the wrong sign are not hidden', () => {
    const r = replay(flight.map((s) => ({ ...s, p: -s.p })))
    expect(r.phases['turn']!.rollP95).toBeGreaterThan(10)
  })
})

describe('parseRecording', () => {
  it('standing level is 1 g up through the floor; an acceleration north is felt along a north-pointing nose', () => {
    const head = 't,pitch,roll,hdg,p,q,r,ax,ay,az,gnrml,gaxil,gside,gs,trk,vy,agl'
    const { samples } = parseRecording(`${head}\n1,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0\n2,0,0,0,0,0,0,0,0,-2,1,0,0,0,0,0,0\n2,0,0,0,0,0,0,0,0,-2,1,0,0,0,0,0,0\nbroken`)
    expect(samples).toHaveLength(2)
    expect(samples[0].fz).toBeCloseTo(-G0, 6)
    expect(samples[1].fx).toBeCloseTo(2, 6)
  })
})

// A real recording: ATTITUDE_RECORDING=/path/flight.csv npx vitest run attitudeReplay --silent=false
const file = process.env.ATTITUDE_RECORDING
describe.runIf(file)('attitude replay of a recording', () => {
  it('reports the error per phase', () => {
    const { samples: recorded, gNormal } = parseRecording(readFileSync(file!, 'utf8'))
    const samples = withRatesFromAttitude(recorded)
    const m = rateMismatch(recorded)
    const gErr = samples.map((s, i) => Math.abs(-s.fz / G0 - gNormal[i])).sort((a, b) => a - b)
    console.log([
      `${samples.length} samples, ${(samples[samples.length - 1].t - samples[0].t).toFixed(0)} s`,
      `rates against attitude (rms deg/s): roll ${m.p.toFixed(2)} pitch ${m.q.toFixed(2)} yaw ${m.r.toFixed(2)}`,
      `normal load against the simulator's (95%): ${gErr[Math.floor(gErr.length * 0.95)].toFixed(3)} g`,
      `\ntypical phone\n${formatReport(replay(samples))}`,
      `\nphone turned 20 degrees in its mount\n${formatReport(replay(samples, { ...TYPICAL_PHONE, yawDeg: 20 }))}`,
      `\nrough: twice the bias and vibration\n${formatReport(replay(samples, { ...TYPICAL_PHONE, gyroBiasDegS: [0.8, -0.7, 0.7], vibration: 1.6 }))}`,
    ].join('\n'))
    expect(Math.max(m.p, m.q, m.r), 'recorded rates do not match the recorded attitude').toBeLessThan(2)
  })
})
