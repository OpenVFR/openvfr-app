/**
 * Web side of the shared basemap stack (@open-vfr/shared/basemapStack): the
 * pylon image (canvas) and adding a country to a running maplibre-gl map.
 */
import {
  basemapSourceId, countrySourceIds, POWER_PURPLE, styleCountries, type AnyLayer,
} from '@open-vfr/shared/basemapStack'

export * from '@open-vfr/shared/basemapStack'

/** The pylon mark used by `power-pylons@cc`: a small chevron drawn on a canvas (registered on styleimagemissing). */
export function pylonImage(): { width: number; height: number; data: Uint8ClampedArray } | null {
  if (typeof document === 'undefined') return null
  const c = document.createElement('canvas')
  c.width = c.height = 24
  const g = c.getContext('2d')
  if (!g) return null
  g.strokeStyle = POWER_PURPLE
  g.lineWidth = 2.5
  g.beginPath()
  g.moveTo(6, 4)
  g.lineTo(18, 12)
  g.lineTo(6, 20)
  g.stroke()
  const img = g.getImageData(0, 0, 24, 24)
  return { width: 24, height: 24, data: img.data }
}

/**
 * Add a served country to a running map without a style reload: its sources
 * (from `sourceFor`) and every per-country layer, each placed directly after
 * the same layer of a country already in the style -- the interleaved order
 * (basemapStack.ts) stays, also relative to layers in between (runway lines,
 * airspace). Visibility is copied from that layer, so toggles and satellite
 * mode stay as they are. No-op if the country is already there or no
 * reference country exists.
 */
export function addCountryToMap(
  map: {
    getStyle: () => { layers?: AnyLayer[]; sources?: Record<string, unknown> } | undefined
    getSource: (id: string) => unknown
    addSource: (id: string, src: never) => void
    addLayer: (layer: never, beforeId?: string) => void
    getLayoutProperty: (id: string, prop: string) => unknown
  },
  cc: string,
  sourceFor: (sourceId: string) => unknown,
): boolean {
  const style = map.getStyle()
  if (!style || map.getSource(basemapSourceId(cc))) return false
  const ref = styleCountries(style.sources ?? {})[0]
  if (!ref) return false
  for (const id of countrySourceIds(cc)) if (!map.getSource(id)) map.addSource(id, sourceFor(id) as never)
  const refSfx = `@${ref}`
  const sfx = `@${cc}`
  // every layer of the reference country, in style order
  const refLayers = (style.layers ?? []).filter((l) => l.id.endsWith(refSfx))
  for (const refLayer of refLayers) {
    const id = refLayer.id.slice(0, -refSfx.length) + sfx
    const layers = map.getStyle()?.layers ?? []
    const at = layers.findIndex((l) => l.id === refLayer.id)
    const beforeId = layers[at + 1]?.id
    const src = (refLayer.source ?? '').replace(refSfx, sfx)
    const vis = map.getLayoutProperty(refLayer.id, 'visibility')
    const layer = { ...refLayer, id, ...(refLayer.source ? { source: src } : {}), layout: { ...(refLayer.layout ?? {}), ...(vis ? { visibility: vis } : {}) } }
    map.addLayer(layer as never, beforeId)
  }
  return true
}
