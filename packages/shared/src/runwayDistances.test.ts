import { describe, it, expect } from 'vitest'
import {
  parseDeclaredDistances, displacedM, fmtDeclaredDistances, hasPerEndDistances,
  runwayDeclaredLines, runwayInfoFromProps, runwayAvailable, runwayDistanceKnown, runwayUsableM,
} from './runwayDistances'

const perEnd = {
  designator: '09/27', length_m: 700, surface: 'GRASS',
  declared_distances: { tora: 600, toda: 600, asda: 600, lda: 600 },
  thresholds: [
    { designator: '09', lat: 59.1, lon: 18.1, true_brg: 92, mag_brg: 88, declared_distances: { tora: 600, lda: 625 }, displaced_m: 75 },
    { designator: '27', declared_distances: { tora: 700, toda: 760, asda: 700, lda: 600 } },
  ],
}

describe('parseDeclaredDistances', () => {
  it('keeps positive finite numbers only', () => {
    expect(parseDeclaredDistances({ tora: 600, toda: 0, asda: -1, lda: 'x' })).toEqual({ tora: 600 })
    expect(parseDeclaredDistances({ toda: NaN })).toBeNull()
    expect(parseDeclaredDistances(null)).toBeNull()
    expect(parseDeclaredDistances('600')).toBeNull()
  })
})

describe('displacedM', () => {
  it('reads a displaced threshold, 0 when absent', () => {
    expect(displacedM({ displaced_m: 75 })).toBe(75)
    expect(displacedM({ displaced_m: 0 })).toBe(0)
    expect(displacedM({})).toBe(0)
    expect(displacedM(null)).toBe(0)
  })
})

describe('formatting', () => {
  it('formats the strip-level line', () => {
    expect(fmtDeclaredDistances({ tora: 600, toda: 650, asda: 600, lda: 625 })).toBe('TORA 600 · TODA 650 · ASDA 600 · LDA 625')
    expect(fmtDeclaredDistances(null)).toBe('')
  })
  it('shows one line per end when any end carries its own values', () => {
    expect(hasPerEndDistances(perEnd)).toBe(true)
    expect(runwayDeclaredLines(perEnd).map(l => l.text)).toEqual([
      '09: TORA 600 · LDA 625 m · THR displaced 75 m',
      '27: TORA 700 · TODA 760 · ASDA 700 · LDA 600 m',
    ])
  })
  it('a displaced threshold alone is per-end data; an end without values says so', () => {
    const r = { declared_distances: { tora: 500 }, thresholds: [{ designator: '03', displaced_m: 120 }, { designator: '21' }] }
    expect(runwayDeclaredLines(r).map(l => l.text)).toEqual(['03: THR displaced 120 m', '21: no declared distances published'])
  })
  it('says when an LDA was calculated, not published', () => {
    const t = { designator: '09', declared_distances: { tora: 600, lda: 525 }, displaced_m: 75 }
    const text = (x: object) => runwayDeclaredLines({ thresholds: [{ ...t, ...x }] })[0].text
    expect(text({ lda_derived: true })).toBe('09: TORA 600 · LDA 525 m (LDA calculated) · THR displaced 75 m')
    expect(text({})).toBe('09: TORA 600 · LDA 525 m · THR displaced 75 m')
    expect(text({ lda_derived: true, declared_distances: { tora: 600 } })).toBe('09: TORA 600 m · THR displaced 75 m')
  })
  it('falls back to the strip-level line, else nothing', () => {
    const r = { declared_distances: { tora: 600, lda: 550 }, thresholds: [{ designator: '09' }, { designator: '27' }] }
    expect(hasPerEndDistances(r)).toBe(false)
    expect(runwayDeclaredLines(r)).toEqual([{ designator: null, text: 'TORA 600 · LDA 550 m' }])
    expect(runwayDeclaredLines({ thresholds: [] })).toEqual([])
    expect(runwayDeclaredLines({})).toEqual([])
  })
})

describe('distances for decisions', () => {
  it('reduces a runway entry to length, surface and per-end TORA / LDA', () => {
    expect(runwayInfoFromProps(perEnd)).toEqual({
      designator: '09/27', lengthM: 700, surface: 'GRASS', toraM: 600, ldaM: 600,
      ends: [{ designator: '09', toraM: 600, ldaM: 625, displacedM: 75 }, { designator: '27', toraM: 700, ldaM: 600 }],
    })
  })
  it('take-off uses the best end TORA, landing the best end LDA', () => {
    const r = runwayInfoFromProps(perEnd)
    expect(runwayAvailable(r, 'takeoff', 'longest')).toEqual({ distanceM: 700, end: '27', source: 'end', kind: 'TORA' })
    expect(runwayAvailable(r, 'landing', 'longest')).toEqual({ distanceM: 625, end: '09', source: 'end', kind: 'LDA' })
    expect(runwayUsableM(r)).toBe(600)
    // an end without values of its own uses what the other end publishes, in both functions alike
    const oneEnd = { lengthM: 1000, surface: 'ASPH', ends: [{ designator: '09', toraM: 600, ldaM: 600 }, { designator: '27' }] }
    expect(runwayAvailable(oneEnd, 'takeoff', 'longest')).toEqual({ distanceM: 600, end: '09', source: 'end', kind: 'TORA' })
    expect(runwayAvailable({ ...oneEnd, ends: [{ designator: '27' }, { designator: '09', ldaM: 600 }] }, 'takeoff', 'longest').source).toBe('length')
    expect(runwayUsableM(oneEnd)).toBe(600)      // was 1000: end 27 alone fell back to the full length          // both ways in one direction: 09 gives 600 / 625, 27 gives 700 / 600 (never 27's TORA with 09's LDA)
  })
  it('an end without its own value falls back to the strip value, else the shortest another end publishes, never the length', () => {
    const r = runwayInfoFromProps({ length_m: 800, declared_distances: { tora: 620, lda: 600 },
      thresholds: [{ designator: '09', declared_distances: { tora: 640 } }, { designator: '27' }] })
    expect(runwayAvailable(r, 'takeoff', 'longest')).toEqual({ distanceM: 640, end: '09', source: 'end', kind: 'TORA' })
    expect(runwayAvailable(r, 'landing', 'longest')).toEqual({ distanceM: 600, end: null, source: 'strip', kind: 'LDA' })
    const noStrip = runwayInfoFromProps({ length_m: 900, thresholds: [{ designator: '09', declared_distances: { tora: 500 } }, { designator: '27', declared_distances: { lda: 700 } }] })
    expect(runwayAvailable(noStrip, 'takeoff', 'longest').distanceM).toBe(500)              // not the 900 m length for 27
  })
  it('a displaced threshold without an LDA shortens that end for landing', () => {
    const r = runwayInfoFromProps({ length_m: 700, thresholds: [{ designator: '09', displaced_m: 75 }, { designator: '27', displaced_m: 100 }] })
    expect(runwayAvailable(r, 'landing', 'longest')).toEqual({ distanceM: 625, end: '09', source: 'length', kind: null })
    expect(runwayAvailable(r, 'takeoff', 'longest').distanceM).toBe(700)
  })
  it('without declared distances it is the length', () => {
    const r = runwayInfoFromProps({ designator: '12/30', length_m: 900, surface: 'asph', thresholds: [{ designator: '12' }] })
    expect(r.surface).toBe('ASPH')
    expect(runwayAvailable(r, 'landing', 'longest')).toEqual({ distanceM: 900, end: null, source: 'length', kind: null })
    expect(runwayAvailable(runwayInfoFromProps({}), 'takeoff', 'longest').distanceM).toBe(0)
  })
})

describe('runwayAvailable: shortest end and unknown distances', () => {
  it('the shortest end, also a computed 0 m, which is known data, not missing', () => {
    const r = { lengthM: 600, surface: 'ASPH', ends: [{ designator: '09', ldaM: 520 }, { designator: '27', displacedM: 700 }] }
    expect(runwayAvailable(r, 'landing', 'shortest').distanceM).toBe(0)        // 520 fallback - 700 displaced: an inconsistent source
    expect(runwayDistanceKnown(r, 'landing')).toBe(true)
    expect(runwayDistanceKnown(runwayInfoFromProps({}), 'landing')).toBe(false)
  })
})

