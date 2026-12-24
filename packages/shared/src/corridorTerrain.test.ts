import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { corridorTiles, StoredTilesDem, tileKey } from './corridorTerrain'
import { CompositeDem, decodeTerrariumTile, latLngToTilePixel } from './terrainDem'

const LOWI = { lat: 47.26, lng: 11.34 }, EDMA = { lat: 48.43, lng: 10.93 }

describe('corridorTiles', () => {
  it('covers every point within 10 NM of the route, by country', () => {
    const t = corridorTiles([LOWI, EDMA], 11)
    expect([...t.keys()].sort()).toEqual(['at', 'de'])
    const all = new Set([...t.values()].flat().map(tileKey))
    for (let f = 0; f <= 1; f += 0.02) for (let a = 0; a < 360; a += 30) {
      const lat = LOWI.lat + (EDMA.lat - LOWI.lat) * f + (10 / 60) * Math.cos((a * Math.PI) / 180)
      const lng = LOWI.lng + (EDMA.lng - LOWI.lng) * f + (10 / 60 / Math.cos((lat * Math.PI) / 180)) * Math.sin((a * Math.PI) / 180)
      expect(all.has(tileKey(latLngToTilePixel(lat, lng, 11)))).toBe(true)
    }
    expect(all.size).toBeLessThan(80)
  })
  it('a point is no route', () => { expect(corridorTiles([LOWI], 11).size).toBe(0) })
})

const WORLD = { minLon: -180, minLat: -85, maxLon: 180, maxLat: 85 }

describe('StoredTilesDem', () => {
  const bytes = new Uint8Array(readFileSync(path.join(__dirname, '__fixtures__/terrain-tile.webp')))
  const t = latLngToTilePixel(LOWI.lat, LOWI.lng, 11)
  it('reads the stored tile once, and has no answer where there is none', async () => {
    let reads = 0
    const dem = new StoredTilesDem({ country: 'at', realAbroad: true, zoom: 11, bounds: WORLD, has: (q) => q.x === t.x && q.y === t.y, read: async () => { reads++; return bytes } })
    const want = Math.round(decodeTerrariumTile(bytes)![t.py * 256 + t.px]! * 3.28084)
    const all = new CompositeDem([dem])
    expect(await Promise.all([all.elevationFt(LOWI.lat, LOWI.lng), all.elevationFt(LOWI.lat, LOWI.lng)])).toEqual([want, want])
    expect(reads).toBe(1)
    expect(await all.elevationFt(EDMA.lat, EDMA.lng)).toBeNull()
  })
  it('has no answer past the archive\'s bounds, where an edge tile only repeats the last height', async () => {
    const dem = new StoredTilesDem({ country: 'at', realAbroad: true, zoom: 11, bounds: { ...WORLD, minLat: LOWI.lat + 0.001 }, has: () => true, read: async () => bytes })
    expect(await dem.covers(LOWI.lat, LOWI.lng)).toBe(false)
    expect(await dem.elevationFt(LOWI.lat, LOWI.lng)).toBeNull()
    expect(await dem.elevationFt(LOWI.lat + 0.002, LOWI.lng)).not.toBeNull()
  })
  it('a failed read is asked again', async () => {
    let n = 0
    const dem = new StoredTilesDem({ country: 'at', realAbroad: true, zoom: 11, bounds: WORLD, has: () => true, read: async () => { if (n++ === 0) throw new Error('busy'); return bytes } })
    await expect(dem.elevationFt(LOWI.lat, LOWI.lng)).rejects.toThrow('busy')
    expect(await dem.elevationFt(LOWI.lat, LOWI.lng)).not.toBeNull()
  })
})
