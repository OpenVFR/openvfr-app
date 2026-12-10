/**
 * Web side of the shared basemap stack (@open-vfr/shared/basemapStack): the
 * pylon image (canvas) and adding a country to a running maplibre-gl map.
 */
import {
  basemapSourceId, countrySourceIds, POWER_COLOR, styleCountries, type AnyLayer,
} from '@open-vfr/shared/basemapStack'

export * from '@open-vfr/shared/basemapStack'

/** The pylon mark used by `power-pylons@cc`: a small chevron drawn on a canvas (registered on styleimagemissing). */
export function pylonImage(): { width: number; height: number; data: Uint8ClampedArray } | null {
  if (typeof document === 'undefined') return null
  // A lattice pylon seen from the side (legs, waist bar, cross-arm with insulators), drawn at 2x (pixelRatio 2), with a
  // white halo so it reads on forest, fields and towns alike.
  const S = 32
  const c = document.createElement('canvas')
  c.width = c.height = S
  const g = c.getContext('2d')
  if (!g) return null
  g.lineCap = 'round'
  g.lineJoin = 'round'
  const frame = (withArms: boolean) => {
    g.beginPath()
    g.moveTo(10, 29); g.lineTo(14.5, 12); g.lineTo(16, 4); g.lineTo(17.5, 12); g.lineTo(22, 29)
    g.moveTo(6, 10); g.lineTo(26, 10)
    if (withArms) { g.moveTo(12, 21); g.lineTo(20, 21); g.moveTo(6, 10); g.lineTo(6, 13); g.moveTo(26, 10); g.lineTo(26, 13) }
    g.stroke()
  }
  g.strokeStyle = 'rgba(255,255,255,0.85)'
  g.lineWidth = 5
  frame(false)
  g.strokeStyle = POWER_COLOR
  g.lineWidth = 2.4
  frame(true)
  const img = g.getImageData(0, 0, S, S)
  return { width: S, height: S, data: img.data }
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
  // Every layer of the reference country's basemap stack, in style order: only layers on ITS sources (a display-tiles
  // clone such as obstacles-circle@de also ends in @de, but its source has no counterpart for the new country).
  const refSources = new Set(countrySourceIds(ref))
  const order = (style.layers ?? []).map((l) => l.id)   // the order once, kept up to date below (no getStyle per layer)
  const refLayers = (style.layers ?? []).filter((l) => l.id.endsWith(refSfx) && (!l.source || refSources.has(l.source)))
  for (const refLayer of refLayers) {
    const id = refLayer.id.slice(0, -refSfx.length) + sfx
    const at = order.indexOf(refLayer.id)
    const beforeId = order[at + 1]
    const src = (refLayer.source ?? '').replace(refSfx, sfx)
    const vis = map.getLayoutProperty(refLayer.id, 'visibility')
    const layer = { ...refLayer, id, ...(refLayer.source ? { source: src } : {}), layout: { ...(refLayer.layout ?? {}), ...(vis ? { visibility: vis } : {}) } }
    map.addLayer(layer as never, beforeId)
    order.splice(beforeId ? at + 1 : order.length, 0, id)
  }
  return true
}
