import { describe, it, expect } from 'vitest'
import { effectiveMagBrg, computeRunwayWind, buildRunwayWindHighlight } from './runwayWind'
import type { ParsedWind } from './fetchWx'

function wind(dirDeg: number, speedKt: number, gustKt: number | null = null): ParsedWind {
  return { dirDeg, speedKt, gustKt, variable: false, calm: false }
}

describe('effectiveMagBrg', () => {
  it('returns a real (nonzero) mag_brg unchanged', () => {
    expect(effectiveMagBrg(169, 173)).toBe(169)
  })

  it('falls back to true_brg when mag_brg is the 0 placeholder', () => {
    // Real-world case: ESMI runway 12, mag_brg=0 (not yet computed),
    // true_brg=129 — must NOT render/compute as if heading were 0/north.
    expect(effectiveMagBrg(0, 129)).toBe(129)
  })

  it('returns null when neither value is available', () => {
    expect(effectiveMagBrg(0, null)).toBeNull()
    expect(effectiveMagBrg(null, null)).toBeNull()
    expect(effectiveMagBrg(null, undefined)).toBeNull()
  })

  it('does not treat a missing mag_brg (null) differently from a placeholder (0) — both fall back', () => {
    expect(effectiveMagBrg(null, 309)).toBe(309)
  })
})

describe('computeRunwayWind', () => {
  const rwy12_30 = [
    { designator: '12', mag_brg: 0, true_brg: 129 },   // placeholder mag_brg, like ESMI
    { designator: '30', mag_brg: 0, true_brg: 309 },
  ]

  it('returns null components for every end when wind is calm', () => {
    const ends = computeRunwayWind(rwy12_30, { dirDeg: null, speedKt: 0, gustKt: null, variable: false, calm: true })
    expect(ends).toHaveLength(2)
    for (const e of ends) {
      expect(e.headwindKt).toBeNull()
      expect(e.crosswindKt).toBeNull()
      expect(e.favored).toBe(false)
    }
  })

  it('returns null components when wind is null', () => {
    const ends = computeRunwayWind(rwy12_30, null)
    expect(ends.every((e) => e.headwindKt === null)).toBe(true)
  })

  it('resolves bearing via true_brg fallback and computes correct headwind/crosswind', () => {
    // Wind straight down runway 12's approach direction (129°) at 10 kt —
    // pure headwind on 12, pure tailwind on 30, zero crosswind on both.
    const ends = computeRunwayWind(rwy12_30, wind(129, 10))
    const e12 = ends.find((e) => e.designator === '12')!
    const e30 = ends.find((e) => e.designator === '30')!
    expect(e12.magBrgDeg).toBe(129) // fell back to true_brg, not the 0 placeholder
    expect(e12.headwindKt).toBe(10)
    expect(e12.crosswindKt).toBe(0)
    expect(e30.headwindKt).toBe(-10)
    expect(e30.crosswindKt).toBe(0)
  })

  it('marks the end with the higher headwind component as favored', () => {
    const ends = computeRunwayWind(rwy12_30, wind(129, 10))
    const e12 = ends.find((e) => e.designator === '12')!
    const e30 = ends.find((e) => e.designator === '30')!
    expect(e12.favored).toBe(true)
    expect(e30.favored).toBe(false)
  })

  it('computes a 90°-crosswind case with ~zero headwind', () => {
    // Wind at 219° (90° off runway 12/30's 129° heading) — pure crosswind.
    const ends = computeRunwayWind(rwy12_30, wind(219, 15))
    const e12 = ends.find((e) => e.designator === '12')!
    expect(e12.headwindKt).toBeCloseTo(0, 0)
    expect(e12.crosswindKt).toBeCloseTo(15, 0)
  })

  it('leaves an end null when it has no resolvable bearing at all', () => {
    const ends = computeRunwayWind(
      [{ designator: '09', mag_brg: null, true_brg: null }, { designator: '27', mag_brg: 0, true_brg: 270 }],
      wind(270, 10),
    )
    const e09 = ends.find((e) => e.designator === '09')!
    const e27 = ends.find((e) => e.designator === '27')!
    expect(e09.headwindKt).toBeNull()
    expect(e27.headwindKt).toBe(10)
  })
})

describe('buildRunwayWindHighlight', () => {
  // Every match label (array at index 2) must be unique, or MapLibre rejects the whole expression.
  const labels = (e: unknown): string[][] => {
    const out: string[][] = []
    const walk = (x: unknown) => {
      if (!Array.isArray(x)) return
      if (x[0] === 'match' && Array.isArray(x[2])) out.push(x[2] as string[])
      x.forEach(walk)
    }
    walk(e)
    return out
  }

  it('keeps match labels unique when two runways share a designator', () => {
    // An asphalt and a grass 12/30: both ends listed twice, 12 favoured on one of them.
    const ends = [
      { designator: '12', favored: true }, { designator: '30', favored: false },
      { designator: '12', favored: false }, { designator: '30', favored: false },
      { designator: '06', favored: false }, { designator: '24', favored: false },
    ]
    const e = buildRunwayWindHighlight('ESME', ends)
    for (const expr of [e.color, e.haloColor, e.size, e.opacity]) {
      for (const l of labels(expr)) expect(new Set(l).size).toBe(l.length)
    }
    expect(labels(e.color)[0]).toEqual(['ESME/12'])
    expect(labels(e.opacity).flat()).not.toContain('ESME/12')            // favoured is not also dimmed
    expect(new Set(labels(e.opacity).flat())).toEqual(new Set(['ESME/30', 'ESME/06', 'ESME/24']))
  })
})

describe('buildRunwayWindHighlight chosen end', () => {
  it('draws the chosen end blue, never the favoured green, with and without a wind highlight', () => {
    const plain = buildRunwayWindHighlight('ESTT', [], { aerodrome: 'ESTT', runway: '03' })
    expect(JSON.stringify(plain)).toContain('#38bdf8')
    const wind = buildRunwayWindHighlight('ESTT', [{ designator: '21', favored: true }, { designator: '03', favored: false }], { aerodrome: 'ESTT', runway: '03' })
    const s = JSON.stringify(wind.color)
    expect(s).toContain('#38bdf8')
    expect(s).toContain('#22c55e')
    expect(buildRunwayWindHighlight('ESTT', [], null).color).toBe('#ffffff')
  })
})

import { crosswindLimitStatus, runwayEndsFavoredFirst, windBearing } from './runwayWind'

describe('runway wind: true bearing, gusts, side, aircraft limit', () => {
  // ESMS 17/35: magnetic 169/349, true 173/353 (variation ~4 deg E).
  const rwy17_35 = [
    { designator: '17', mag_brg: 169, true_brg: 173 },
    { designator: '35', mag_brg: 349, true_brg: 353 },
  ]

  it('compares the (true) wind with the true runway bearing', () => {
    expect(windBearing(rwy17_35[0])).toBe(173)
    // Wind straight down the true runway: no crosswind (the magnetic bearing would give ~1 kt).
    const [e17] = computeRunwayWind(rwy17_35, wind(173, 20))
    expect(e17.crosswindKt).toBe(0)
    expect(e17.headwindKt).toBe(20)
  })

  it('falls back to a real magnetic bearing without a true one', () => {
    expect(windBearing({ designator: '09', mag_brg: 90, true_brg: null })).toBe(90)
    expect(windBearing({ designator: '09', mag_brg: 0, true_brg: null })).toBeNull()
  })

  it('says which side the crosswind comes from', () => {
    const [e17, e35] = computeRunwayWind(rwy17_35, wind(263, 10))  // 90 deg right of 173
    expect(e17.crossFrom).toBe('right')
    expect(e35.crossFrom).toBe('left')
    expect(e17.crosswindKt).toBe(10)
  })

  it('adds the gust components and rates severity by the gust crosswind', () => {
    const [e17] = computeRunwayWind(rwy17_35, wind(233, 10, 20))  // 60 deg off
    expect(e17.crosswindKt).toBe(9)
    expect(e17.gustCrosswindKt).toBe(17)
    expect(e17.gustHeadwindKt).toBe(10)
    expect(e17.crosswindSeverity).toBe('strong')   // 17 kt gust crosswind, 9 kt steady alone would be 'moderate'
  })

  it('no gust components without a gust', () => {
    const [e17] = computeRunwayWind(rwy17_35, wind(233, 10))
    expect(e17.gustCrosswindKt).toBeNull()
    expect(e17.gustHeadwindKt).toBeNull()
  })

  it('rates the crosswind against the aircraft limit (gust counts)', () => {
    const [e17] = computeRunwayWind(rwy17_35, wind(233, 10, 20))
    expect(crosswindLimitStatus(e17, 15)).toBe('over')
    expect(crosswindLimitStatus(e17, 20)).toBe('near')
    expect(crosswindLimitStatus(e17, 30)).toBe('ok')
    expect(crosswindLimitStatus(e17, 0)).toBeNull()
    expect(crosswindLimitStatus(e17, undefined)).toBeNull()
  })

  it('lists the favoured end first', () => {
    const ends = computeRunwayWind(rwy17_35, wind(353, 10))
    expect(runwayEndsFavoredFirst(ends).map((e) => e.designator)).toEqual(['35', '17'])
  })
})

import { fmtRunwayWindShort } from './runwayWind'
describe('fmtRunwayWindShort', () => {
  const rwy = [{ designator: '17', mag_brg: 169, true_brg: 173 }, { designator: '35', mag_brg: 349, true_brg: 353 }]
  it('head, cross with side, gusts', () => {
    const [e17, e35] = computeRunwayWind(rwy, wind(233, 10, 20))
    expect(fmtRunwayWindShort(e17)).toBe('5 kt head · 9 kt cross from right · gusts 10 / 17')
    expect(fmtRunwayWindShort(e35)).toBe('5 kt tail · 9 kt cross from left · gusts 10 tail / 17')
  })
  it('no cross / no wind', () => {
    const [e17] = computeRunwayWind(rwy, wind(173, 12))
    expect(fmtRunwayWindShort(e17)).toBe('12 kt head · no cross')
    expect(fmtRunwayWindShort(computeRunwayWind(rwy, null)[0])).toBeNull()
  })
})

describe('ends without a surveyed threshold', () => {
  it('a designator-only end gets no components and is never favoured', () => {
    const ends = computeRunwayWind([{ designator: '09', mag_brg: 88, true_brg: 92 }, { designator: '27' }], wind(270, 15))
    // Tailwind on the only known end: the unknown end is the better one, so nothing is marked favoured.
    expect(ends.map(e => [e.designator, e.headwindKt, e.favored])).toEqual([['09', -15, false], ['27', null, false]])
    const head = computeRunwayWind([{ designator: '09', mag_brg: 88, true_brg: 92 }, { designator: '27' }], wind(90, 15))
    expect(head.map(e => [e.designator, e.favored])).toEqual([['09', true], ['27', false]])
  })
})

describe('a bearing published the wrong way round', () => {
  const wind = { dirDeg: 180, speedKt: 20, gustKt: null, calm: false, variable: false } as never
  const favoured = (ends: Parameters<typeof computeRunwayWind>[0]) => computeRunwayWind(ends, wind).filter((e) => e.favored).map((e) => `${e.designator} ${e.headwindKt}`)
  it('uses the threshold positions (Bad Hersfeld: 18 published as 005, 36 as 185)', () => {
    expect(favoured([{ designator: '18', true_brg: 5, lat: 50.85, lon: 9.7 }, { designator: '36', true_brg: 185, lat: 50.843, lon: 9.7 }])).toEqual(['18 20'])
  })
  it('else the runway number', () => {
    expect(favoured([{ designator: '18', true_brg: 5 }, { designator: '36', true_brg: 185 }])).toEqual(['18 20'])
  })
  it('leaves a designator without a number alone', () => {
    expect(favoured([{ designator: 'N', true_brg: 0 }, { designator: 'S', true_brg: 180 }])).toEqual(['S 20'])
  })
})
