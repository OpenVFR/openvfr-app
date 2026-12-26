import { describe, it, expect } from 'vitest'
import { LAYER_GROUPS, getMapStyle } from './map-style'
import { obstacleLabelExpression } from '@open-vfr/shared/obstacleHeights'

describe('obstacle label', () => {
  it('label is a case expression: tip altitude with the height AGL, or the height alone without ground elevation', () => {
    const e = obstacleLabelExpression()
    expect(e[0]).toBe('case')
    const json = JSON.stringify(e)
    expect(json).toContain("' AGL)")
    expect(json).toContain('["+",["to-number",["get","elevation_ft"],0]')
  })
})

describe('symbols and badges', () => {
  const style = getMapStyle()
  const at = (id: string) => style.layers.findIndex((l) => l.id === id)

  it.each(['obstacles-circle', 'landmarks-icon'])('%s: one symbol layer with its badges on top', (id) => {
    const kind = id.split('-')[0]
    expect(style.layers[at(id)]!.type).toBe('symbol')
    expect(at(`${kind}-label`)).toBeLessThan(at(id))
    expect(at(id)).toBeLessThan(at(`${kind}-badge`))
    expect(at(`${kind}-badge`)).toBeLessThan(at(`${kind}-badge-count`))
  })

  it('the shade of the obstacles not drawn lies under everything of the obstacles, and is switched with them', () => {
    expect(at('obstacles-area')).toBeGreaterThan(-1)
    expect(at('obstacles-area')).toBeLessThan(at('obstacles-label'))
    const ids = LAYER_GROUPS.find((g) => g.id === 'obstacles')!.layerIds
    for (const l of style.layers.filter((l) => l.id.startsWith('obstacles-'))) expect(ids).toContain(l.id)
  })
})
