import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PmtilesDem } from '../terrainDem'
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
  beforeEach(() => { reads = []; vi.spyOn(PmtilesDem.prototype, 'covers').mockResolvedValue(true); vi.spyOn(console, 'warn').mockImplementation(() => {}) })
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
  it('a tile that could not be read is an error, never sea level or a neighbour\'s', async () => {
    tiles((cc) => (cc === 'at' ? new Error('network') : bytes(2)))
    await expect(loader()(tileOf(IBK), new AbortController())).rejects.toThrow('network')
    expect(reads).toEqual(['at'])
  })
})
