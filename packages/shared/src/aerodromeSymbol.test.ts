import { describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { AERODROME_SYMBOL_IDS, OSM_HELIPAD_IMAGE, OSM_HELIPAD_LAYER, OSM_STRIP_IMAGE, WINDSOCK_IMAGE, WINDSOCK_LAYER, aerodromeIconImage, aerodromeIconRotate } from './aerodromeSymbol'
import { iosUnsafeCaseConditions } from './iosSafeExpression'

const ROOT = join(__dirname, '..', '..', '..', 'apps')

describe('aerodrome symbol images', () => {
  it('exist for web (SVG) and native (PNG)', () => {
    for (const id of [...AERODROME_SYMBOL_IDS, 'ad-airport', 'ad-heliport', OSM_STRIP_IMAGE, OSM_HELIPAD_IMAGE, WINDSOCK_IMAGE]) {
      expect(existsSync(join(ROOT, 'web', 'public', 'poi_icons', `${id}.svg`)), id).toBe(true)
      expect(existsSync(join(ROOT, 'native', 'assets', 'poi_icons', `${id}.png`)), id).toBe(true)
    }
    expect(existsSync(join(ROOT, 'native', 'assets', 'poi_icons', 'ad-heliport-mil.png'))).toBe(true)
  })

  // A compound condition in a multi-branch case aborted the iOS app when the
  // map style loaded (see iosSafeExpression.ts).
  it('expressions are safe for MapLibre iOS', () => {
    expect(iosUnsafeCaseConditions(aerodromeIconImage)).toEqual([])
    expect(iosUnsafeCaseConditions(aerodromeIconRotate)).toEqual([])
  })
})

describe('iosUnsafeCaseConditions', () => {
  it('flags compound conditions in a multi-branch case only', () => {
    expect(iosUnsafeCaseConditions(['case', ['!', ['has', 'a']], 'x', 'y'])).toEqual([])
    expect(iosUnsafeCaseConditions(
      ['concat', ['case', ['==', ['get', 't'], 1], 'a', ['!', ['has', 'b']], 'b', 'c']],
    )).toEqual(['$[1][3]'])
    expect(iosUnsafeCaseConditions(['case', ['has', 'a'], 'x', ['==', ['get', 'b'], 2], 'y', 'z'])).toEqual([])
  })
})

describe('WINDSOCK_LAYER', () => {
  it('draws only the windsock points of the aeroways source, from z13, always placed', () => {
    expect(WINDSOCK_LAYER.filter).toEqual(['==', ['get', 'kind'], 'windsock'])
    expect(WINDSOCK_LAYER.minzoom).toBe(13)
    expect(WINDSOCK_LAYER.layout['icon-image']).toBe(WINDSOCK_IMAGE)
    expect(WINDSOCK_LAYER.layout['icon-allow-overlap']).toBe(true)
  })
})

describe('OSM_HELIPAD_LAYER', () => {
  it('only helipad points, from z12, names from z14, iOS-safe', () => {
    expect(OSM_HELIPAD_LAYER.filter).toEqual(['==', ['get', 'kind'], 'helipad'])
    expect(OSM_HELIPAD_LAYER.minzoom).toBe(12)
    expect(OSM_HELIPAD_LAYER.layout['icon-image']).toBe(OSM_HELIPAD_IMAGE)
    expect(OSM_HELIPAD_LAYER.layout['text-field']).toEqual(['step', ['zoom'], '', 14, ['get', 'name']])
    expect(iosUnsafeCaseConditions(OSM_HELIPAD_LAYER.layout)).toEqual([])
  })
})
