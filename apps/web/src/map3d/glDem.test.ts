import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PmtilesDem, decodeTerrariumTile } from '@open-vfr/shared/terrainDem'
import { demOwnerAt, encodeTerrariumPng, tileShares } from './demBorders'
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
/** A tile at one height, and the height of a tile at a point. */
const bytes = (m: number) => encodeTerrariumPng(new Float32Array(65536).fill(m))
const heightAt = async (z: number, [lng, lat]: [number, number]) => {
  const n = 2 ** z, r = (lat * Math.PI) / 180, fx = ((lng + 180) / 360) * n, fy = ((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * n
  const m = decodeTerrariumTile(new Uint8Array((await loader()({ url: `dem://${z}/${Math.floor(fx)}/${Math.floor(fy)}` }, new AbortController())).data))!
  return m[Math.floor((fy % 1) * 256) * 256 + Math.floor((fx % 1) * 256)]
}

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

  it('takes a height from the country the point lies in; without one, the nearest neighbour\'s that is drawn there', async () => {
    heights((cc) => (cc === 'at' ? 580 : 1580))
    const h = await createSceneDem('dem', () => REFS, source).groundElevationsM([...IBK, ...ROS, ...BOZ])
    expect([...h]).toEqual([580, 1580, 580])
  })
  it('an unreadable archive of a far country is no reason to try again; other gaps are still filled', async () => {
    heights((cc) => (cc === 'se' ? new Error('header') : cc === 'at' ? NaN : 1580))
    const onError = vi.fn(), refs = [{ cc: 'se', url: 'https://t/se-terrain.pmtiles' }, ...REFS]
    expect([...await createSceneDem('dem', () => refs, source).groundElevationsM([...IBK, ...BOZ], undefined, onError)]).toEqual([1580, 1580])
    expect(onError).not.toHaveBeenCalled()
  })
  it('an unreadable archive leaves its country unknown, not at the neighbour\'s made-up height', async () => {
    heights((cc) => (cc === 'at' ? new Error('network') : 1580))
    const onError = vi.fn()
    expect([...await createSceneDem('dem', () => REFS, source).groundElevationsM([...IBK, ...ROS], undefined, onError)]).toEqual([NaN, 1580])
    expect(onError).toHaveBeenCalledOnce()
  })
  // The airport lies 1 km inside Austria, Freilassing just across the river in Germany.
  const LOWS: [number, number] = [13.004, 47.794], FREILASSING: [number, number] = [12.96, 47.843]
  it('draws every pixel at a border from the country it lies in, at every zoom', async () => {
    tiles((cc) => bytes(cc === 'at' ? 430 : 700))
    for (const z of [8, 9, 10]) expect([z, await heightAt(z, LOWS), await heightAt(z, FREILASSING)]).toEqual([z, 430, 700])
  })
  it('passes a tile inside one country on as it is, and asks nobody else', async () => {
    const mine = bytes(1)
    tiles((cc) => (cc === 'de' ? mine : bytes(2)))
    expect((await loader()(tileOf([11.4, 48.9]), new AbortController())).data).toBe(mine)
    expect(reads).toEqual(['de'])
  })
  it('without a tile of its own a country is drawn from an archive that has one, never flat', async () => {
    tiles((cc) => (cc === 'at' ? null : bytes(2)))
    expect(await heightAt(9, IBK)).toBe(2)
    expect(await heightAt(10, [14.5, 47.5])).toBe(2) // no border in this tile
  })
  it('sea level where no archive has anything', async () => {
    tiles(() => null)
    expect(await heightAt(9, IBK)).toBe(0)
  })
  it('in a country without an archive the neighbours fade into each other', () => {
    // Lake Constance / Switzerland, south-west of both borders
    const { shares } = tileShares(['de', 'at'], 7, 68, 44)
    const de = shares.get('de')!, at = shares.get('at')!
    let step = 0
    for (let i = 0; i < 65536; i++) {
      expect(de[i]! + at[i]!).toBeCloseTo(1, 4)
      const mixed = (q: number) => q > 0 && q < 1
      if (i % 256 && mixed(de[i]!) && mixed(de[i - 1]!)) step = Math.max(step, Math.abs(de[i]! - de[i - 1]!))
    }
    expect(step).toBeLessThan(0.35)
    expect([demOwnerAt(['de', 'at'], ...LOWS), demOwnerAt(['de', 'at'], ...FREILASSING), demOwnerAt(['de', 'at'], ...BOZ)]).toEqual(['at', 'de', 'at'])
  })
  it('one archive that rejects leaves points without terrain unknown and the others answered', async () => {
    // both archives answer for their own country; Bolzano has none, and asking Germany's for it fails
    vi.spyOn(PmtilesDem.prototype, 'elevationsM').mockImplementation(async function (this: PmtilesDem, pts) {
      if (this.country === 'de' && pts[1]! < 47) throw new Error('header')
      return Float32Array.from({ length: pts.length / 2 }, (_, i) => (pts[2 * i + 1]! < 47 ? NaN : 580))
    })
    const onError = vi.fn()
    expect([...await createSceneDem('dem', () => REFS, source).groundElevationsM([...IBK, ...BOZ], undefined, onError)]).toEqual([580, NaN])
    expect(onError).toHaveBeenCalledOnce()
  })
  it('in a country without an archive, one neighbour that cannot be read does not blank the tile', async () => {
    // Zurich: neither Germany nor Austria has a pixel of it, both go on into it
    const zrh: [number, number] = [9.0, 47.2], { shares, owners } = tileShares(['de', 'at'], 9, Math.floor(((zrh[0] + 180) / 360) * 512), 179)
    expect([[...shares.keys()].sort(), owners.size]).toEqual([['at', 'de'], 0])
    tiles((cc) => (cc === 'at' ? new Error('network') : bytes(500)))
    expect(await heightAt(9, zrh)).toBe(500)
    tiles(() => new Error('network'))
    await expect(loader()(tileOf(zrh), new AbortController())).rejects.toThrow('network')
  })
  it('a tile that could not be read is an error, never sea level or a neighbour\'s', async () => {
    tiles((cc) => (cc === 'at' ? new Error('network') : bytes(2)))
    await expect(loader()(tileOf(IBK), new AbortController())).rejects.toThrow('network')
  })
})
