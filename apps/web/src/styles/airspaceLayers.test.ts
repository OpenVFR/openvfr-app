import { describe, it, expect } from 'vitest'
import { AIRSPACE_BASE_FILTERS, LAYER_GROUPS, getMapStyle } from './map-style'
import { AIRSPACE_COLORS as AC } from '@open-vfr/shared/airspaceColors'
import { evalMapExpression, filterDraws } from '@open-vfr/shared/testing/evalMapExpression'

const style = getMapStyle('se')
const layer = (id: string) => {
  const l = style.layers.find((x) => x.id === id) as { filter?: unknown; paint?: Record<string, unknown>; layout?: Record<string, unknown> } | undefined
  if (!l) throw new Error(`no layer ${id}`)
  return l
}
const feat = (cls: string, type: string, name = 'X') => ({ class: cls, type, name, lower: 'SFC', upper: '2000', lower_ft: 0, upper_ft: 2000 })
const groupOf = (id: string) => LAYER_GROUPS.find((g) => g.layerIds.includes(id))?.id

describe('controlled airspace of unknown class on the web map', () => {
  it('a classless CTR is drawn by the CTR layers, the base filters and the CTR switch', () => {
    const ctr = feat('CTR', 'CTR')
    for (const kind of ['fill', 'inset', 'border', 'label']) {
      const id = `airspace-${kind}-ctr`
      expect(filterDraws(layer(id).filter, ctr)).toBe(true)
      expect(filterDraws(AIRSPACE_BASE_FILTERS[id], ctr)).toBe(true)
      expect(groupOf(id)).toBe('classCtr')
    }
  })
  it('a classless TMA / CTA is drawn by the TMA/CTA layers', () => {
    for (const t of ['TMA', 'CTA']) {
      expect(filterDraws(AIRSPACE_BASE_FILTERS['airspace-border-tma'], feat(t, t))).toBe(true)
      expect(filterDraws(AIRSPACE_BASE_FILTERS['airspace-border-ctr'], feat(t, t))).toBe(false)
    }
  })
  it('in the neutral controlled colour, with an inset band and an "unknown class" label', () => {
    const ctr = feat('CTR', 'CTR')
    expect(evalMapExpression(layer('airspace-border-ctr').paint!['line-color'], ctr)).toBe(AC.unknownCtlBorder)
    expect(evalMapExpression(layer('airspace-fill-ctr').paint!['fill-color'], ctr)).toBe(AC.unknownCtlFill)
    expect(evalMapExpression(layer('airspace-inset-tma').paint!['line-opacity'], feat('TMA', 'TMA'))).toBeGreaterThan(0)
    expect(evalMapExpression(layer('airspace-label-ctr').layout!['text-field'], ctr)).toBe('CTR unknown class SFC-2000')
  })
})
