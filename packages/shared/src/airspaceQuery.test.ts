import { describe, it, expect } from 'vitest'
import { queryAirspaceAtPoint } from './airspaceQuery'

const area = {
  type: 'FeatureCollection' as const,
  features: [{
    type: 'Feature' as const,
    properties: { name: 'MALMÖ A', class: 'C', type: 'TMA', lower: '1500ft MSL', upper: 'FL065', lower_ft: 1500, upper_ft: 6500 },
    geometry: { type: 'Polygon' as const, coordinates: [[[13, 55], [14, 55], [14, 56], [13, 56], [13, 55]]] },
  }],
}

describe('queryAirspaceAtPoint', () => {
  it('loads again on the next tap after a failed load (offline), instead of keeping nothing', async () => {
    let calls = 0
    const src = { key: 'retry-test', load: async () => { calls++; if (calls === 1) throw new Error('offline'); return area } }
    expect(await queryAirspaceAtPoint(13.5, 55.5, src)).toEqual([])
    expect((await queryAirspaceAtPoint(13.5, 55.5, src)).map(a => a.name)).toEqual(['MALMÖ A'])
    expect((await queryAirspaceAtPoint(13.5, 55.5, src)).map(a => a.name)).toEqual(['MALMÖ A'])
    expect(calls).toBe(2)
  })

  it('a load without some country is not kept under the same key', async () => {
    let calls = 0
    const src = { key: 'partial-test', load: async () => (++calls === 1 ? { type: 'FeatureCollection' as const, features: [], missingCountries: ['se'] } : area) }
    const found = async () => (await queryAirspaceAtPoint(13.5, 55.5, src)).length
    expect([await found(), await found(), await found()]).toEqual([0, 1, 1])
    expect(calls).toBe(2)
  })

  it('a slow load of an earlier country set never answers for the current one', async () => {
    let releaseOld!: (fc: typeof area) => void
    const empty = { type: 'FeatureCollection' as const, features: [] }
    const oldSrc = { key: 'race-old', load: () => new Promise<typeof area>((r) => { releaseOld = r }) }
    const newSrc = { key: 'race-new', load: async () => area }
    const oldTap = queryAirspaceAtPoint(13.5, 55.5, oldSrc)
    expect((await queryAirspaceAtPoint(13.5, 55.5, newSrc)).map(a => a.name)).toEqual(['MALMÖ A'])
    releaseOld(empty as unknown as typeof area)
    expect(await oldTap).toEqual([])
    // The current set's data is still what a tap with it sees.
    expect((await queryAirspaceAtPoint(13.5, 55.5, newSrc)).map(a => a.name)).toEqual(['MALMÖ A'])
  })

  it('a failed load of an earlier set does not blank the current one', async () => {
    let failOld!: (e: Error) => void
    const oldSrc = { key: 'fail-old', load: () => new Promise<typeof area>((_, rej) => { failOld = rej }) }
    let newCalls = 0
    const newSrc = { key: 'fail-new', load: async () => { newCalls++; return area } }
    const oldTap = queryAirspaceAtPoint(13.5, 55.5, oldSrc)
    const newTap = queryAirspaceAtPoint(13.5, 55.5, newSrc)
    failOld(new Error('offline'))
    expect(await oldTap).toEqual([])
    expect((await newTap).map(a => a.name)).toEqual(['MALMÖ A'])
    expect((await queryAirspaceAtPoint(13.5, 55.5, newSrc)).map(a => a.name)).toEqual(['MALMÖ A'])
    expect(newCalls).toBe(1)
  })
})
