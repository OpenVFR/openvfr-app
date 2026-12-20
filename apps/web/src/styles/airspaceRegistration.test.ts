import { describe, it, expect } from 'vitest'
import { getMapStyle, AIRSPACE_BASE_FILTERS, LAYER_GROUPS, AVIATION_LABEL_LAYERS } from './map-style'

// AGENTS.md: every airspace layer (fill, inset band, border, label) must be registered in
// AIRSPACE_BASE_FILTERS (altitude filter rebuild) and in a LAYER_GROUPS entry (visibility toggle),
// and label layers in AVIATION_LABEL_LAYERS (satellite halo). A layer missing from either list
// silently ignores the altitude filter or the layer switch.
describe('airspace layer registration', () => {
  const layers = getMapStyle().layers.filter((l) => /^airspace-(fill|inset|border|label|symbol)-/.test(l.id))
  const grouped = new Set(LAYER_GROUPS.flatMap((g) => g.layerIds))

  it('finds the airspace layers', () => {
    expect(layers.length).toBeGreaterThan(20)
  })
  it('registers every airspace layer with its own filter in AIRSPACE_BASE_FILTERS', () => {
    for (const l of layers) {
      expect(AIRSPACE_BASE_FILTERS[l.id], l.id).toBeDefined()
      expect((l as { filter?: unknown }).filter, l.id).toEqual(AIRSPACE_BASE_FILTERS[l.id])
    }
  })
  it('puts every airspace layer in a layer group', () => {
    for (const l of layers) expect(grouped.has(l.id), l.id).toBe(true)
  })
  it('lists every AIRSPACE_BASE_FILTERS id as a style layer', () => {
    const ids = new Set(layers.map((l) => l.id))
    for (const id of Object.keys(AIRSPACE_BASE_FILTERS)) expect(ids.has(id), id).toBe(true)
  })
  it('gives every airspace label layer the satellite halo', () => {
    const halo = new Set<string>(AVIATION_LABEL_LAYERS)
    for (const l of layers) if (l.id.startsWith('airspace-label-')) expect(halo.has(l.id), l.id).toBe(true)
  })
})
