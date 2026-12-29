import { describe, expect, it } from 'vitest'
import { badgeLayers, GROUP_BADGE_FILTER, GROUP_COUNT_TEXT, GROUP_SYMBOL_FILTER, groupCount, groupRows, groupSplitZoom, groupTop, hazardFilter, hazardIconImage, hazardLevel, type HazardLevel, LANDMARK_SYMBOL_FILTER, OBSTACLE_LABEL_SORT_KEY, OBSTACLE_SYMBOL_FILTER, obstacleMapLabel, opacityWithoutKinds } from './pointSymbolStyle'
import { OBSTACLE_COLORS } from './featureColors'
import { HAZARD_IMAGES, hazardIconSvg } from './hazardIcon'
import { iosUnsafeCaseConditions, iosUnsafeFilterConditions } from './iosSafeExpression'

/** Evaluates the few operators used here. */
function run(e: unknown, p: Record<string, unknown>, zoom: number): any {
  if (!Array.isArray(e)) return e
  const [op, ...a] = e
  const v = (x: unknown) => run(x, p, zoom)
  switch (op) {
    case 'zoom': return zoom
    case 'literal': return a[0]
    case 'get': return p[a[0] as string] ?? null
    case 'has': return p[a[0] as string] !== undefined
    case 'to-number': return Number(v(a[0]) ?? a[1])
    case 'to-string': return String(v(a[0]))
    case '!': return !v(a[0])
    case '>': return v(a[0]) > v(a[1])
    case '>=': return v(a[0]) >= v(a[1])
    case '<': return v(a[0]) < v(a[1])
    case '<=': return v(a[0]) <= v(a[1])
    case '==': return v(a[0]) === v(a[1])
    case '!=': return v(a[0]) !== v(a[1])
    case '+': return v(a[0]) + v(a[1])
    case '*': return a.reduce((x: number, y) => x * v(y), 1)
    case '/': return v(a[0]) / v(a[1])
    case 'ceil': return Math.ceil(v(a[0]))
    case 'round': return Math.round(v(a[0]))
    case 'concat': return a.map(v).join('')
    case 'match': { const k = v(a[0]); for (let i = 1; i < a.length - 1; i += 2) if (a[i] === k) return v(a[i + 1]); return v(a[a.length - 1]) }
    case 'case': { for (let i = 0; i < a.length - 1; i += 2) if (v(a[i])) return v(a[i + 1]); return v(a[a.length - 1]) }
    case 'all': return a.every(v)
    case 'any': return a.some(v)
    case 'step': { let out = a[1]; for (let i = 2; i < a.length; i += 2) if (v(a[0]) >= (a[i] as number)) out = a[i + 1]; return v(out) }
  }
  throw new Error(`operator ${String(op)}`)
}
const drawn = (p: Record<string, unknown>, z: number) => run(GROUP_SYMBOL_FILTER, p, z)
const badge = (p: Record<string, unknown>, z: number) => run(GROUP_BADGE_FILTER, p, z)

describe('grouped symbols', () => {
  const tallest = { n8: 40, n9: 22, n10: 9, n11: 1, n12: 1, n13: 1, n14: 1, n15: 1 }
  const member = { n11: 2, n12: 1, n13: 1, n14: 1, n15: 0 }

  it('the one that stands for a crowd is drawn with its number', () => {
    expect([8, 9.9, 10, 10.9].map((z) => [drawn(tallest, z), badge(tallest, z), run(GROUP_COUNT_TEXT, tallest, z)])).toEqual(
      [[true, true, '40'], [true, true, '22'], [true, true, '9'], [true, true, '9']])
    expect([drawn(tallest, 11), badge(tallest, 11)]).toEqual([true, false])
  })
  it('a member appears when it has room, and every one is drawn from zoom 16', () => {
    expect([8, 10.9, 11, 14, 15, 15.9, 16, 18].map((z) => drawn(member, z))).toEqual([false, false, true, true, false, false, true, true])
    expect(badge(member, 16)).toBe(false)
  })
  it('a file without counts draws every symbol, without badges', () => {
    for (const z of [7, 8, 12, 15.5, 17]) expect([drawn({ kind: 'mast' }, z), badge({ kind: 'mast' }, z)]).toEqual([true, false])
  })
  it('groupCount agrees with the layers', () => {
    for (const z of [8, 9.4, 10, 11, 15, 16]) expect(groupCount(tallest, z) > 1).toBe(badge(tallest, z))
    expect(groupCount({ kind: 'mast' }, 10)).toBe(1)
  })
  it('the card of a group says it is one of many', () => {
    expect(groupRows(1, 'obstacle')).toEqual([])
    expect(groupRows(7, 'obstacle')[0]!.value).toContain('tallest of 7')
    expect(groupRows(3, 'landmark')[0]!.value).not.toContain('tallest')
  })
  it('a tap goes to where the group has split', () => {
    expect(groupSplitZoom(tallest, 8.3)).toBe(10)
    expect(groupSplitZoom(tallest, 10)).toBe(11)
    expect(groupSplitZoom({ n14: 3, n15: 3 }, 14)).toBe(16)
  })
  it('expressions survive the iOS conversion', () => {
    expect(iosUnsafeCaseConditions([GROUP_COUNT_TEXT, badgeLayers(8), obstacleMapLabel(), obstacleMapLabel('m')])).toEqual([])
  })
})

describe('obstacles', () => {
  const shown = (p: Record<string, unknown>, z: number) => run(OBSTACLE_SYMBOL_FILTER, p, z)

  it('in a file without groups: known low ones come with the zoom, an unknown height is always there', () => {
    expect([[80, 8], [80, 9], [50, 9.9], [50, 10], [0, 8], [95, 8]].map(([height_m, z]) => shown({ kind: 'tower', height_m }, z!))).toEqual([false, true, false, true, true, true])
  })
  it('a group is labelled with its highest top, rounded up, not with the drawn one\'s', () => {
    const p = { kind: 'wind_turbine', height_m: 200, elevation_ft: 100, n10: 4, t10: 1801, n12: 2, n13: 1 }
    expect(run(obstacleMapLabel(), p, 10)).toBe("1900'")
    expect(run(obstacleMapLabel('m'), p, 10)).toBe('550 m')
    expect(run(obstacleMapLabel(), { ...p, e10: 1 }, 10)).toBe("~1900'")
    expect(run(obstacleMapLabel(), p, 12)).toBe("800'")              // its own 756 ft is the highest of that group
    expect(run(obstacleMapLabel(), { ...p, height_m: 90, n12: 1 }, 12)).toBe("400'")
    expect(run(obstacleMapLabel(), p, 13)).toBe("756' (656' AGL)")   // alone: exact
  })
  it('where not all labels fit, the highest top goes first', () => {
    const key = (height_m: number, elevation_ft: number) => run(OBSTACLE_LABEL_SORT_KEY, { kind: 'tower', height_m, elevation_ft }, 12)
    expect(key(100, 2000)).toBeLessThan(key(200, 100))
  })
  it('a group is ordered by the top its label shows', () => {
    const low = { kind: 'tower', height_m: 100, elevation_ft: 100 }, single = { kind: 'tower', height_m: 200, elevation_ft: 1000 }
    const key = (p: Record<string, unknown>, z: number) => run(OBSTACLE_LABEL_SORT_KEY, p, z)
    expect(key({ ...low, t10: 2500 }, 10)).toBeLessThan(key(single, 10))
    expect(key({ ...low, t10: 2500 }, 12)).toBeGreaterThan(key(single, 12))
  })
  it('unknown figures are marked, never invented', () => {
    expect(run(obstacleMapLabel(), { kind: 'tower', height_m: 0, elevation_ft: 500, n10: 2 }, 10)).toBe("~800'")
    expect(run(obstacleMapLabel(), { kind: 'tower', height_m: 100, elevation_ft: 0, n10: 2 }, 10)).toBe("400' AGL")
    expect(run(obstacleMapLabel(), { kind: 'tower', height_m: 100, elevation_ft: 500, n10: 1 }, 10)).toBe('')
  })
  it('groupTop: only when another member is higher', () => {
    expect(groupTop({ n10: 4, t10: 1801, e10: 1 }, 10.5)).toEqual({ ft: 1801, estimated: true })
    expect(groupTop({ n10: 4 }, 10.5)).toBeUndefined()
    expect(groupTop({ t15: 1801 }, 16)).toBeUndefined()
  })
})

describe('obstacles at the own altitude', () => {
  const RED = 'obs-tower-red', AMBER = 'obs-tower-amber'
  const at = (p: Record<string, unknown>, z: number, level: HazardLevel | null) => run(hazardFilter(level), p, z) ? run(hazardIconImage(level), p, z) : null
  const alt = (altFt: number, groundFt: number | null = 300): HazardLevel => ({ altFt, groundFt })
  const mast = { kind: 'tower', height_m: 200, elevation_ft: 344, n8: 1, n10: 1, n15: 1 }   // top 1000 ft

  it('red up to 500 ft above the top (as the alert), amber up to 1000 ft, else none', () => {
    expect([900, 1499, 1501, 1999, 2001].map((a) => at(mast, 10, alt(a)))).toEqual([RED, RED, AMBER, AMBER, null])
    expect(at(mast, 16, alt(1499))).toBe(RED)
  })
  it('a group is judged by its highest top, not by the drawn one', () => {
    expect(at({ ...mast, n10: 5, t10: 1800 }, 10, alt(2100))).toBe(RED)
    expect(at({ ...mast, n10: 5, t10: 1800, n12: 1 }, 12, alt(2100))).toBeNull()
  })
  it('an unknown height counts with its estimate; nothing without a level', () => {
    expect(at({ ...mast, height_m: 0 }, 10, alt(1100))).toBe(RED)
    expect(at(mast, 10, null)).toBeNull()
  })
  it('an unknown ground elevation is the ground under the aircraft, never sea level', () => {
    const hill = { ...mast, elevation_ft: 0 }                       // 656 ft high
    expect([at(hill, 10, alt(3000, 2200)), at(hill, 10, alt(3700, 2200)), at(hill, 10, alt(5000, 2200))]).toEqual([RED, AMBER, null])
    expect(at(hill, 10, alt(5000, 0))).toBeNull()                  // offshore
    expect([at(hill, 10, alt(5000, null)), at(hill, 16, alt(5000, null))]).toEqual([AMBER, AMBER])   // nothing known: marked
    const { elevation_ft: _, ...missing } = mast
    expect(at(missing, 10, alt(5000, null))).toBe(AMBER)
  })
  it('survives the iOS conversion', () => { expect(iosUnsafeCaseConditions([hazardIconImage(alt(1200)), hazardIconImage(alt(1200, null))])).toEqual([]) })
  it('the filters survive the iOS conversion, also when not flying (else every obstacle is in red)', () => {
    expect(iosUnsafeFilterConditions(['any', ['==', ['literal', 0], 1], ['==', ['get', 'kind'], 'x']])).toEqual(['$[1]'])
    for (const f of [hazardFilter(null), hazardFilter(alt(1200)), hazardFilter(alt(1200, null)), OBSTACLE_SYMBOL_FILTER, LANDMARK_SYMBOL_FILTER, GROUP_BADGE_FILTER])
      expect(iosUnsafeFilterConditions(f)).toEqual([])
  })
  it('every kind has its picture in both colours, an unknown kind the general one', () => {
    const ids = HAZARD_IMAGES.map((i) => i.id)
    for (const kind of ['wind_turbine', 'tower', 'chimney', 'building', 'water_tower', 'crane'])
      for (const a of [900, 1600]) expect(ids).toContain(at({ ...mast, kind }, 10, alt(a)))
  })
  it('a mast takes the warning colour itself, the turbine stays white with a coloured edge', () => {
    const mastSvg = hazardIconSvg('<?xml version="1.0"?><svg viewBox="0 0 15 15"><path d="M0 0"/></svg>', 'red', OBSTACLE_COLORS)
    expect(mastSvg).toContain(`fill="${OBSTACLE_COLORS.hazardRed}"`)
    expect(mastSvg).toContain(`flood-color="${OBSTACLE_COLORS.hazardRedEdge}"`)
    expect(mastSvg).not.toContain('<?xml')
    expect(mastSvg.match(/<svg/g)).toHaveLength(1)
    const turbine = hazardIconSvg('<svg><g fill="#0b1522"/><g fill="#fff"/></svg>', 'amber', OBSTACLE_COLORS)
    expect(turbine).toContain('<g fill="#0b1522"/><g fill="#fff"/>')
    expect(turbine).toContain(`flood-color="${OBSTACLE_COLORS.hazardAmber}"`)
  })
})

describe('hazardLevel', () => {
  const fix = (altFt: number, speedKts = 90, extra = {}) => ({ altFt, speedKts, ...extra })
  const prev = { altFt: 1200, groundFt: 400 }
  it('never above the aircraft, ground never below it, steady above the step', () => {
    expect(hazardLevel(null, fix(1290), 250)).toEqual(prev)
    expect(hazardLevel(prev, fix(1310), 399)).toBe(prev)
    expect([1199, 1320].map((a) => hazardLevel(prev, fix(a), 250)!.altFt)).toEqual([1100, 1300])
    expect(hazardLevel(prev, fix(1210), 401)).toEqual({ altFt: 1200, groundFt: 600 })
    expect(hazardLevel(prev, fix(1210), null)).toEqual({ altFt: 1200, groundFt: null })
  })
  it('off when slow, without altitude and without speed', () => {
    expect([fix(1200, 29), fix(0, 90, { noAlt: true }), fix(1200, 90, { noSpeed: true }), null].map((f) => hazardLevel(prev, f, 0))).toEqual([null, null, null, null])
  })
})

describe('landmarks', () => {
  const shown = (p: Record<string, unknown>, z: number) => run(LANDMARK_SYMBOL_FILTER, p, z)
  it('below zoom 10 only the marked ones; a file without groups has none there', () => {
    expect([shown({ kind: 'lighthouse', n8: 1, n15: 1 }, 8), shown({ kind: 'church', n10: 1, n15: 1 }, 9.9), shown({ kind: 'church', n10: 1, n15: 1 }, 10)]).toEqual([true, false, true])
    expect([shown({ kind: 'church' }, 9), shown({ kind: 'church' }, 10)]).toEqual([false, true])
  })
})

describe('opacityWithoutKinds', () => {
  const hidden = (v: number) => ['case', ['in', ['get', 'kind'], ['literal', ['church']]], 0, v]
  it('keeps a zoom ramp outermost and hides the kinds in its outputs', () => {
    expect(opacityWithoutKinds(['interpolate', ['linear'], ['zoom'], 10, 0.7, 13, 1], ['church'])).toEqual(['interpolate', ['linear'], ['zoom'], 10, hidden(0.7), 13, hidden(1)])
  })
  it('an unset opacity is 1', () => { expect(opacityWithoutKinds(undefined, ['church'])).toEqual(hidden(1)) })
})
