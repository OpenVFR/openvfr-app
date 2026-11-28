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
})
