import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { decodeWebpLossless } from './webpLossless'
import { decodeTerrariumPng, decodeTerrariumTile } from './terrainDem'

const fixture = (name: string) => new Uint8Array(readFileSync(path.join(__dirname, '__fixtures__', name)))

/** sha256 of the RGB bytes, row by row. */
function rgbHash(argb: Int32Array): string {
  const b = Buffer.alloc(argb.length * 3)
  argb.forEach((p, i) => { b[3 * i] = p >> 16; b[3 * i + 1] = p >> 8; b[3 * i + 2] = p })
  return createHash('sha256').update(b).digest('hex')
}

// Files written by libwebp; the hashes are of the pixels they were made from.
describe('decodeWebpLossless', () => {
  it.each([
    ['palette-65x130.webp', '16a05281b5d369cdc99c57679d8c78d33980899b574e672f01370946fb3da2b6'],
    ['correlated-65x130.webp', '81a2e04cebd3ef274b57025775cfa8dda67650931b142f90fbcb6dceac525313'],
  ])('%s is pixel exact', (name, hash) => {
    const img = decodeWebpLossless(fixture(name))!
    expect([img.width, img.height]).toEqual([65, 130])
    expect(rgbHash(img.argb)).toBe(hash)
  })

  it('is null for other formats and for a size above the limit', () => {
    expect(decodeWebpLossless(fixture('terrain-tile.png'))).toBeNull()
    expect(decodeWebpLossless(fixture('terrain-tile.webp'), 128)).toBeNull()
    expect(decodeWebpLossless(new Uint8Array(0))).toBeNull()
  })

  it('a cut-off file is null at any length, damaged bytes never throw', () => {
    const f = fixture('correlated-65x130.webp')
    for (let n = 0; n < f.length - 8; n += 97) expect(decodeWebpLossless(f.slice(0, n))).toBeNull()
    for (let i = 20; i < f.length; i += 41) {
      const c = f.slice(); c[i] = c[i]! ^ 0x5a
      expect(() => decodeWebpLossless(c)).not.toThrow()
    }
  })
})

describe('decodeTerrariumTile', () => {
  it('reads the same heights from WebP and PNG', () => {
    const webp = decodeTerrariumTile(fixture('terrain-tile.webp'))!
    expect(webp).toEqual(decodeTerrariumPng(fixture('terrain-tile.png')))
    expect(Math.max(...webp) - Math.min(...webp)).toBeGreaterThan(50)
  })
  it('refuses a WebP that is not a 256 px tile', () => {
    expect(decodeTerrariumTile(fixture('palette-65x130.webp'))).toBeNull()
  })
})
