import { describe, expect, it } from 'vitest'
import { carryLegOverrides, legOverridesWithout } from './legOverrides'

const p = (lat: number) => ({ lat, lng: 15 })
const [A, B, C, D] = [p(1), p(2), p(3), p(4)]
const lv = (altFt: number) => ({ altFt })
const route = [A!, B!, C!, D!], ovr = [lv(2500), lv(4500), lv(6500)]

describe('leg settings follow the legs', () => {
  it('reversed', () => expect(carryLegOverrides(route, ovr, [...route].reverse())).toEqual([lv(6500), lv(4500), lv(2500)]))
  it('another route starts without', () => expect(carryLegOverrides(route, ovr, [p(9), p(8), p(7)])).toEqual([{}, {}]))
  it('reordered: only a leg that still exists keeps its own', () => expect(carryLegOverrides(route, ovr, [A!, C!, B!, D!])).toEqual([{}, lv(4500), {}]))
  it('out and back over the same leg', () => expect(carryLegOverrides([A!, B!, A!], [lv(1000), lv(2000)], [A!, B!, A!])).toEqual([lv(1000), lv(2000)]))
  it('a point removed in the middle, at the start, at the end', () => {
    expect(legOverridesWithout(ovr, 1, 4)).toEqual([lv(2500), lv(6500)])
    expect(legOverridesWithout(ovr, 0, 4)).toEqual([lv(4500), lv(6500)])
    expect(legOverridesWithout(ovr, 3, 4)).toEqual([lv(2500), lv(4500)])
  })
})
