import { describe, it, expect } from 'vitest'
import { getFullRing } from './airspaceGeometryCache'

const ring = [[13, 55], [14, 55], [14, 56], [13, 56], [13, 55]]
const area = {
  type: 'FeatureCollection' as const,
  features: [{
    type: 'Feature' as const,
    properties: { name: 'MALMÖ A', lower_ft: 1500, upper_ft: 6500 },
    geometry: { type: 'Polygon' as const, coordinates: [ring] },
  }],
}
const props = { name: 'MALMÖ A', lower_ft: 1500, upper_ft: 6500 }
const clipped = [[13.5, 55.5]]

describe('getFullRing', () => {
  it('loads again after a failed load instead of keeping nothing for the session', async () => {
    let calls = 0
    const src = { key: 'ring-retry', load: async () => { calls++; if (calls === 1) throw new Error('offline'); return area } }
    expect(await getFullRing(props, src, clipped)).toBe(clipped)
    expect(await getFullRing(props, src, clipped)).toEqual(ring)
    expect(calls).toBe(2)
  })

  it('a load without some country is not kept under the same key', async () => {
    let calls = 0
    const src = { key: 'partial-test', load: async () => (++calls === 1 ? { type: 'FeatureCollection' as const, features: [], missingCountries: ['se'] } : area) }
    const found = async () => (await getFullRing(props, src, clipped)) === clipped ? 0 : 1
    expect([await found(), await found(), await found()]).toEqual([0, 1, 1])
    expect(calls).toBe(2)
  })

  it('a slow load of an earlier country set never answers for the current one', async () => {
    let releaseOld!: (fc: typeof area) => void
    const oldSrc = { key: 'ring-old', load: () => new Promise<typeof area>((r) => { releaseOld = r }) }
    const newSrc = { key: 'ring-new', load: async () => area }
    const oldCall = getFullRing(props, oldSrc, clipped)
    expect(await getFullRing(props, newSrc, clipped)).toEqual(ring)
    releaseOld({ type: 'FeatureCollection', features: [] } as unknown as typeof area)
    expect(await oldCall).toBe(clipped)
    expect(await getFullRing(props, newSrc, clipped)).toEqual(ring)
  })
})
