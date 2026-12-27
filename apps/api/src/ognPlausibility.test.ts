import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OgnPlausibility } from './ognPlausibility'
import { parseLine } from './ognTraffic'
import type { TrafficState } from './traffic'

const T0 = 1_800_000_000
const at = (lat: number, lon: number, over: Partial<TrafficState> = {}): TrafficState => ({
  icao24: 'ogn-dd1234', callsign: null, lat, lon, altM: 900, geoAltM: 900, velocityMs: 30, trackDeg: 90, vertRateMs: 0,
  onGround: false, lastContact: T0, posTime: T0, category: 8, source: 'ogn', ...over,
})

/** Judges states as measured on arrival, unless they carry another posTime. */
function judge() {
  const p = new OgnPlausibility()
  return { judge: (s: TrafficState, nowS: number) => p.judge(s.posTime === T0 ? { ...s, posTime: nowS } : s, nowS) }
}

test('a device jumping across the Alps is hidden after a few jumps (as received)', () => {
  const p = judge()
  const line = (pos: string, v: string, fpm: string) => parseLine(`FLR1800BC>OGFLR,qAS,HB0FL:/084517h${pos}'${v}/A=000801 !W32! id361800BC ${fpm} +0.1rot 15.5dB`, T0)!
  const spots = [line('4707.13N/01056.45E', '024/465', '+1386fpm'), line('4707.65N/00936.18E', '207/040', '-3721fpm'),
    line('4707.65N/01140.54E', '156/069', '+9999fpm'), line('4707.14N/01252.91E', '071/182', '+3247fpm')]
  const verdicts = Array.from({ length: 40 }, (_, i) => p.judge(spots[Math.floor(i / 4) % 4]!, T0 + i))
  assert.ok(verdicts.slice(16).every(v => v === 'hide'), verdicts.join(' '))
})

test('a normal flight is always shown, also with reports doubled or after a gap', () => {
  const p = judge()
  for (const s of [0, 1, 2, 2, 3, 4, 60, 61, 400, 401]) assert.equal(p.judge(at(56, 13 + s * 0.0005), T0 + s), 'show')
})

test('single GPS glitches only lose that report, never the target', () => {
  const p = judge()
  for (let s = 0; s < 900; s++) {
    const glitch = s % 300 === 150
    assert.equal(p.judge(glitch ? at(57, 13) : at(56, 13 + s * 0.0005), T0 + s), glitch ? 'drop' : 'show')
  }
})

test('a wrong first report: the track moves to where the reports settle', () => {
  const p = judge()
  assert.equal(p.judge(at(40, 5), T0), 'show')
  const verdicts = Array.from({ length: 10 }, (_, i) => p.judge(at(56, 13), T0 + 1 + i))
  assert.deepEqual(verdicts.slice(0, 5), Array(5).fill('drop'))
  assert.ok(verdicts.slice(5).every(v => v === 'show'))
})

test('a tracker with mostly good reports, or a registered one, is never hidden', () => {
  const p = judge()
  for (let s = 0; s < 600; s++) assert.notEqual(p.judge(s % 20 === 0 ? at(56, 14.5) : at(56, 13), T0 + s), 'hide')
  const q = new OgnPlausibility()
  for (let s = 0; s < 60; s++) assert.notEqual(q.judge(at(s % 2 ? 50 : 56, s % 3 ? 13 : 5, { posTime: T0 + s }), T0 + s, true), 'hide')
})

test('a hidden device comes back after behaving', () => {
  const p = judge()
  for (let i = 0; i < 12; i++) p.judge(at(i % 2 ? 50 : 56, i % 3 ? 13 : 5), T0 + i)
  assert.equal(p.judge(at(56, 13), T0 + 20), 'hide')
  let back = 0
  for (let s = 21; s < 700; s++) if (p.judge(at(56, 13), T0 + s) === 'show') { back = s; break }
  assert.ok(back > 250 && back < 400, String(back))
})

test('type limits: a drone at 465 kt is not believed, an airliner by transponder is', () => {
  const p = judge()
  assert.equal(p.judge(at(56, 13, { category: 13, velocityMs: 239 }), T0), 'drop')
  assert.equal(p.judge(at(56, 13, { icao24: '4aca67', category: 5, velocityMs: 270 }), T0), 'show')
  assert.equal(p.judge(at(56, 13, { icao24: 'ogn-1', vertRateMs: -60 }), T0), 'show')   // aerobatic glider
})

test('late reports of a slow receiver are skipped and never held against the aircraft', () => {
  const p = judge()
  for (let s = 0; s < 300; s++) {
    const pos = (t: number) => at(47.3, 10 + t * 0.0033, { icao24: 'ogn-dd9999', category: 0, velocityMs: 250, posTime: T0 + 1000 + t })
    assert.equal(p.judge(pos(s), T0 + 1000 + s), 'show')
    if (s > 40) assert.equal(p.judge(pos(s - 40), T0 + 1000 + s), 'drop')
  }
})

test('a transponder is never hidden, however bad single receivers are', () => {
  const p = judge()
  for (let s = 0; s < 600; s++) {
    assert.equal(p.judge(at(50.1, 19.8, { icao24: '4ac9e7' }), T0 + s), 'show')
    if (s % 20 === 0) assert.equal(p.judge(at(50.1, 20.8, { icao24: '4ac9e7' }), T0 + s), 'drop')
  }
})
