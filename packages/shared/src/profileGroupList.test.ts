import { describe, expect, it } from 'vitest'
import { groupGroundSymbols } from './profileChart'
import { buildGroupLists, profileGroupRows, profileGroupTitle, type ProfileGroupMember } from './profileGroupList'
import { sideOfRoute } from './virtualRadarCalc'

const m = (key: string, tipFt: number, more: Partial<ProfileGroupMember> = {}): ProfileGroupMember =>
  ({ key, kind: 'wind_turbine', name: '', landmark: false, tipFt, estimated: false, distNm: 12.34, lateralNm: 0.42, side: 'left', ...more })

describe('the list behind a symbol on the profile', () => {
  it('highest first, estimates marked, where each one is', () => {
    expect(profileGroupRows([m('a', 1900), m('b', 2340, { side: 'right' }), m('c', 1900, { lateralNm: 0.02, name: 'Sender', estimated: true })])).toEqual([
      { key: 'b', title: 'Wind Turbine', top: '2,340 ft', where: '0.4 NM right · at 12.3 NM' },
      { key: 'c', title: 'Sender', top: '~1,900 ft', where: 'on the route · at 12.3 NM' },
      { key: 'a', title: 'Wind Turbine', top: '1,900 ft', where: '0.4 NM left · at 12.3 NM' },
    ])
  })
  it('says what they are', () => {
    expect(profileGroupTitle([m('a', 1)])).toBe('1 obstacle here')
    expect(profileGroupTitle([m('a', 1), m('b', 1)])).toBe('2 obstacles here')
    expect(profileGroupTitle([m('a', 1, { landmark: true, kind: 'church' }), m('b', 1, { landmark: true })])).toBe('2 landmarks here')
    expect(profileGroupTitle([m('a', 1, { landmark: true }), m('b', 1)])).toBe('2 obstacles and landmarks here')
  })
  it('every symbol is in exactly one list, the drawn one first', () => {
    const symbols = Array.from({ length: 60 }, (_, i) => ({ id: String(i), x: (i * 37) % 300, halfW: 7, tipFt: (i * 53) % 900, priority: (i * 53) % 900, yields: i % 5 === 0 }))
    const groups = groupGroundSymbols(symbols, [{ x: 100, halfW: 6 }])
    expect([...groups.values()].flat().sort()).toEqual(symbols.map((s) => s.id).sort())
    for (const [id, members] of groups) expect(members[0]).toBe(id)
  })
  it('a list per drawn symbol, landmarks marked as such', () => {
    const box = { left: 0, right: 10, top: 0, bottom: 10 }
    const { landmark: _a, ...mast } = m('obs-1', 900), { landmark: _b, ...church } = m('lmk-1', 300, { kind: 'church' }), { landmark: _c, ...far } = m('obs-2', 500)
    expect(buildGroupLists([mast, far], [church], new Map([['obs-1', ['obs-1', 'lmk-1']], ['obs-2', ['obs-2']]]), [{ key: 'obs-1', box }, { key: 'obs-2', box }]).map((g) => [g.key, g.members.map((x) => [x.key, x.landmark])]))
      .toEqual([['obs-1', [['obs-1', false], ['lmk-1', true]]], ['obs-2', [['obs-2', false]]]])
  })
  it('a water tower is called one', () => { expect(profileGroupRows([m('a', 1, { kind: 'water_tower' })])[0]!.title).toBe('Water Tower') })
  it('left and right as seen when flying the route', () => {
    const north = [[13, 55], [13, 56], [14, 56]]
    expect([sideOfRoute(north, 0, 12.9, 55.5), sideOfRoute(north, 0, 13.1, 55.5), sideOfRoute(north, 1, 13.5, 56.1), sideOfRoute(north, 1, 13.5, 55.9)]).toEqual(['left', 'right', 'left', 'right'])
    expect(sideOfRoute(north, undefined, 12.9, 55.5)).toBeUndefined()
  })
})
