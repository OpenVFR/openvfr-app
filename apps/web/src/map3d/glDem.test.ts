import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PmtilesDem } from '@open-vfr/shared/terrainDem'
import { createSceneDem } from './glDem'

// Innsbruck in Austria, Rosenheim in Germany, Bolzano in Italy (no archive).
const IBK: [number, number] = [11.3439, 47.2602], ROS: [number, number] = [12.128, 47.856], BOZ: [number, number] = [11.3548, 46.4983]
const REFS = [{ cc: 'de', url: 'https://t/de-hillshade.pmtiles' }, { cc: 'at', url: 'https://t/at-terrain.pmtiles' }]
const source = () => ({ getKey: () => 'x', getBytes: async () => { throw new Error('unused') } })

type Load = (p: { url: string }, abort: AbortController) => Promise<{ data: ArrayBuffer }>
function loader(): Load {
  let load: Load | null = null
  createSceneDem('dem', () => REFS, source).register((_n, l) => { load = l })
  return (p, a) => load!(p, a)
}
const tileOf = ([lng, lat]: [number, number], z = 9) => {
  const n = 2 ** z, r = (lat * Math.PI) / 180
  return { url: `dem://${z}/${Math.floor(((lng + 180) / 360) * n)}/${Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * n)}` }
}
const bytes = (n: number) => new Uint8Array([n]).buffer

describe('scene DEM', () => {
  let reads: string[] = []
  beforeEach(() => { reads = []; vi.spyOn(PmtilesDem.prototype, 'bounds').mockResolvedValue({ minLon: 5, minLat: 45, maxLon: 18, maxLat: 56 }); vi.spyOn(console, 'warn').mockImplementation(() => {}) })
  afterEach(() => { vi.restoreAllMocks() })
  const heights = (of: (cc: string) => number | Error) => vi.spyOn(PmtilesDem.prototype, 'elevationsM').mockImplementation(async function (this: PmtilesDem, pts) {
    reads.push(this.country!)
    const v = of(this.country!)
    if (v instanceof Error) throw v
    return new Float32Array(pts.length / 2).fill(v)
  })
  const tiles = (of: (cc: string) => ArrayBuffer | null | Error) => vi.spyOn(PmtilesDem.prototype, 'rawTile').mockImplementation(async function (this: PmtilesDem) {
    reads.push(this.country!)
    const v = of(this.country!)
    if (v instanceof Error) throw v
    return v
  })

  it('takes a height from the country the point lies in; without one, the neighbour\'s that is drawn there', async () => {
    heights((cc) => (cc === 'at' ? 580 : 1580))
    const h = await createSceneDem('dem', () => REFS, source).groundElevationsM([...IBK, ...ROS, ...BOZ])
    expect([...h]).toEqual([580, 1580, 1580])
  })
  it('an unreadable archive leaves its country unknown, not at the neighbour\'s made-up height', async () => {
    heights((cc) => (cc === 'at' ? new Error('network') : 1580))
    const onError = vi.fn()
    expect([...await createSceneDem('dem', () => REFS, source).groundElevationsM([...IBK, ...ROS], undefined, onError)]).toEqual([NaN, 1580])
    expect(onError).toHaveBeenCalledOnce()
  })
  it('draws a tile from the country under its centre, else from any archive that has it', async () => {
    tiles((cc) => (cc === 'at' ? bytes(1) : bytes(2)))
    expect((await loader()(tileOf(IBK), new AbortController())).data).toEqual(bytes(1))
    tiles((cc) => (cc === 'at' ? null : bytes(2)))
    expect((await loader()(tileOf(IBK), new AbortController())).data).toEqual(bytes(2))
  })
  it('a tile whose centre no archive holds comes from one that reaches into it, never flat', async () => {
    vi.spyOn(PmtilesDem.prototype, 'bounds').mockImplementation(async function (this: PmtilesDem) {
      return this.country === 'at' ? { minLon: 9.5, minLat: 46.3, maxLon: 17.2, maxLat: 49.1 } : { minLon: 5.8, minLat: 47.2, maxLon: 15.1, maxLat: 55.1 }
    })
    tiles((cc) => (cc === 'at' ? bytes(1) : bytes(2)))
    // z5 tile 11.25-22.5 E, 40.98-48.92 N: its centre lies south of Austria, whose archive reaches into it
    expect((await loader()({ url: 'dem://5/17/11' }, new AbortController())).data).toBeDefined()
    expect(reads).toEqual(['de'])
    reads = []
    tiles((cc) => (cc === 'at' ? bytes(1) : null))
    expect((await loader()({ url: 'dem://5/17/11' }, new AbortController())).data).toEqual(bytes(1))
  })
  it('one archive that rejects leaves points without terrain unknown and the others answered', async () => {
    // both archives answer for their own country; Bolzano has none, and asking Germany's for it fails
    vi.spyOn(PmtilesDem.prototype, 'elevationsM').mockImplementation(async function (this: PmtilesDem, pts) {
      if (this.country === 'de' && pts[1]! < 47) throw new Error('header')
      return new Float32Array(pts.length / 2).fill(pts[1]! < 47 ? NaN : 580)
    })
    const onError = vi.fn()
    expect([...await createSceneDem('dem', () => REFS, source).groundElevationsM([...IBK, ...BOZ], undefined, onError)]).toEqual([580, NaN])
    expect(onError).toHaveBeenCalledOnce()
  })
  it('a tile that could not be read is an error, never sea level or a neighbour\'s', async () => {
    tiles((cc) => (cc === 'at' ? new Error('network') : bytes(2)))
    await expect(loader()(tileOf(IBK), new AbortController())).rejects.toThrow('network')
    expect(reads).toEqual(['at'])
  })
})
