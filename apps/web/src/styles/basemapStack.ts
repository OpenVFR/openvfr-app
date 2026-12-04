/**
 * Basemap layers for several countries at once.
 *
 * Each served country has its own basemap archive (<cc>-basemap.pmtiles) and
 * landuse archive (<cc>-landuse.pmtiles), cut by the pipeline along the
 * country's border (+ a strip into neighbours that are not served), so
 * neighbouring archives meet without gap or overlap. The style draws every
 * country's archives at once: a PMTiles source only fetches tiles inside its
 * own bounds, so a country out of view costs one header request.
 *
 * Source and layer ids carry the country as a suffix: source `protomaps@se`,
 * layer `water@se`, `landuse-fill@dk`. Code that toggles a layer by its base
 * id (LAYER_GROUPS, satellite mode) matches `id` and every `id@cc`
 * (layersWithBaseId).
 *
 * Chart styling on top of the Protomaps LIGHT theme:
 *  - towns (built-up areas merged by the pipeline, kind "residential") in
 *    chart yellow with an orange edge, drawn BELOW forest so forest inside or
 *    between estates stays green, and ABOVE the theme's hospital/school/
 *    university fills (those are town too);
 *  - railways grey + white dashes (the theme's dotted rail reads as nothing);
 *  - power lines (source-layer `power`) as two thin purple lines with pylon
 *    marks, villages/hamlets as small circles with the label beside them;
 *  - labels in the LOCAL name (`name`), + a Latin second line for non-Latin
 *    scripts; country and sea names in English.
 */
import type { StyleSpecification, ExpressionSpecification } from 'maplibre-gl'
import { layers, LIGHT } from '@protomaps/basemaps'

type Layer = StyleSpecification['layers'][number]
type AnyLayer = Layer & { source?: string; 'source-layer'?: string; layout?: Record<string, unknown>; paint?: Record<string, unknown>; filter?: unknown }

export const FARMLAND_CREAM = 'rgba(242,237,200,1)'
export const TOWN_YELLOW = '#f7d64a'
export const TOWN_EDGE = '#d99a1e'
export const POWER_PURPLE = '#8e4fc4'
export const PYLON_IMAGE = 'ovfr-pylon'

export const basemapSourceId = (cc: string) => `protomaps@${cc}`
export const landuseSourceId = (cc: string) => `osm-landuse@${cc}`

/** Layer ids for `baseId`: the id itself and every per-country copy `baseId@cc`. */
export function layersWithBaseId(styleLayers: readonly { id: string }[], baseId: string): string[] {
  return styleLayers.filter((l) => l.id === baseId || l.id.startsWith(`${baseId}@`)).map((l) => l.id)
}

/** Local name; for a non-Latin script also name:en on a second line (readable/speakable). */
const LOCAL_NAME: ExpressionSpecification = [
  'case',
  ['all', ['has', 'script'], ['has', 'name:en']],
  ['format', ['get', 'name'], {}, '\n', {}, ['get', 'name:en'], { 'font-scale': 0.85 }],
  ['coalesce', ['get', 'name'], ['get', 'name:en'], ''],
]
const ENGLISH_NAME: ExpressionSpecification = ['coalesce', ['get', 'name:en'], ['get', 'name'], '']
const ENGLISH_NAME_LAYERS = new Set(['places_country', 'places_region', 'water_label_ocean'])
const NO_NAME_LAYERS = new Set(['roads_shields', 'roads_oneway', 'address_label'])

const VILLAGE_KINDS = ['village', 'hamlet']
const MAIN_RAIL: ExpressionSpecification = ['all', ['==', ['get', 'kind'], 'rail'],
  ['!', ['in', ['get', 'kind_detail'], ['literal', ['funicular', 'light_rail', 'monorail', 'narrow_gauge', 'subway', 'tram']]]]]

/**
 * The full basemap layer list for one country (Protomaps theme + our
 * landuse fill + chart layers), ids and sources suffixed `@cc`. Every
 * country's list has the same layers in the same order, so lists can be
 * interleaved (interleaveStacks).
 */
export function basemapStack(cc: string): AnyLayer[] {
  const src = basemapSourceId(cc)
  const sfx = `@${cc}`
  const theme = (layers(src, LIGHT, { lang: 'en' }) as AnyLayer[])
    // one background for all countries (the overview's, drawn under everything)
    .filter((l) => l.id !== 'background')
    .map((l): AnyLayer => {
      let layer: AnyLayer = { ...l, id: `${l.id}${sfx}` }
      if (l.id === 'landcover') {
        const paint = l.paint ?? {}
        const color = paint['fill-color'] as unknown[]
        layer = {
          ...layer,
          paint: {
            ...paint,
            'fill-color': Array.isArray(color)
              ? color.map((v, i) => (color[i - 1] === 'farmland' ? FARMLAND_CREAM : v))
              : color,
            'fill-opacity': ['interpolate', ['linear'], ['zoom'], 5, 0, 7, 0.85],
          },
        } as AnyLayer
      }
      if (l.type === 'symbol' && l.layout?.['text-field'] !== undefined && !NO_NAME_LAYERS.has(l.id)) {
        layer = { ...layer, layout: { ...layer.layout, 'text-field': ENGLISH_NAME_LAYERS.has(l.id) ? ENGLISH_NAME : LOCAL_NAME } } as AnyLayer
      }
      if (l.id === 'places_locality') {
        // villages/hamlets get their own layer below (circle + label beside it)
        layer = { ...layer, filter: ['all', ['==', ['get', 'kind'], 'locality'], ['!', ['in', ['get', 'kind_detail'], ['literal', VILLAGE_KINDS]]]] } as AnyLayer
      }
      return layer
    })

  // Institutional fills (hospital, school/university/college) come AFTER landuse_park in the
  // theme and would paint grey over the town yellow (seen: the hospital + university block in
  // central Lund). For VFR they are part of the built-up area: drawn before the town fill instead.
  const UNDER_TOWN = new Set(['landuse_hospital', 'landuse_school'])
  const underTown = theme.filter((l) => UNDER_TOWN.has(l.id.slice(0, -sfx.length)))
  const out: AnyLayer[] = []
  for (const l of theme) {
    const base = l.id.slice(0, -sfx.length)
    if (UNDER_TOWN.has(base)) continue  // emitted before the town fill below
    if (base === 'landuse_park') {
      out.push(...underTown)
      // towns BELOW forest/park: forest between estates stays green
      out.push(
        { id: `builtup-fill${sfx}`, type: 'fill', source: src, 'source-layer': 'landuse',
          filter: ['==', ['get', 'kind'], 'residential'],
          paint: { 'fill-color': TOWN_YELLOW, 'fill-opacity': 0.9 } } as AnyLayer,
        { id: `builtup-edge${sfx}`, type: 'line', source: src, 'source-layer': 'landuse', minzoom: 9,
          filter: ['==', ['get', 'kind'], 'residential'],
          paint: { 'line-color': TOWN_EDGE, 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.6, 13, 1.2] } } as AnyLayer,
      )
    }
    if (base === 'buildings') {
      // our landuse archive (fields, meadows, wetland; older archives also
      // residential/commercial/industrial) above the theme fills, below buildings
      out.push({
        id: `landuse-fill${sfx}`, type: 'fill', source: landuseSourceId(cc), 'source-layer': 'landuse',
        paint: {
          'fill-color': ['match', ['get', 'kind'],
            'farmland', FARMLAND_CREAM,
            'residential', 'rgba(221,214,204,1)',
            'commercial', 'rgba(205,197,222,1)',
            'industrial', 'rgba(184,206,213,1)',
            'wetland', 'rgba(188,220,235,1)',
            'rgba(220,220,220,0)'],
          'fill-opacity': 0.85,
        },
      } as AnyLayer)
    }
    if (base === 'roads_rail') {
      out.push(
        { id: `rail-casing${sfx}`, type: 'line', source: src, 'source-layer': 'roads', filter: MAIN_RAIL, minzoom: 8,
          paint: { 'line-color': '#77797c', 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 1.6, 11, 3.2, 14, 5] } } as AnyLayer,
        { id: `rail-dash${sfx}`, type: 'line', source: src, 'source-layer': 'roads', filter: MAIN_RAIL, minzoom: 9.5,
          paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 9.5, 0.8, 11, 1.6, 14, 2.6], 'line-dasharray': [3, 3] } } as AnyLayer,
      )
      continue  // replaces the theme's dotted rail
    }
    if (l.type === 'symbol' && !out.some((x) => x.id === `power-line${sfx}`)) {
      // first symbol layer: lines and point symbols go just below all labels
      out.push(
        { id: `power-line${sfx}`, type: 'line', source: src, 'source-layer': 'power', filter: ['==', ['get', 'kind'], 'line'],
          paint: {
            'line-color': POWER_PURPLE, 'line-opacity': 0.9,
            'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.6, 12, 1.0, 14, 1.3],
            'line-gap-width': ['interpolate', ['linear'], ['zoom'],
              9, ['case', ['>=', ['coalesce', ['get', 'voltage_kv'], 0], 220], 1.6, 0.9],
              12, ['case', ['>=', ['coalesce', ['get', 'voltage_kv'], 0], 220], 3.0, 2.2],
              14, 3.5],
          } } as AnyLayer,
        { id: `power-minor${sfx}`, type: 'line', source: src, 'source-layer': 'power', filter: ['==', ['get', 'kind'], 'minor_line'], minzoom: 12,
          paint: { 'line-color': POWER_PURPLE, 'line-opacity': 0.55, 'line-width': 0.8 } } as AnyLayer,
        { id: `power-pylons${sfx}`, type: 'symbol', source: src, 'source-layer': 'power', filter: ['==', ['get', 'kind'], 'line'], minzoom: 10.5,
          layout: {
            'symbol-placement': 'line', 'symbol-spacing': ['interpolate', ['linear'], ['zoom'], 10.5, 70, 14, 110],
            'icon-image': PYLON_IMAGE, 'icon-size': ['interpolate', ['linear'], ['zoom'], 10.5, 0.55, 14, 0.9],
            'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-rotation-alignment': 'map', 'icon-rotate': 90,
          } } as AnyLayer,
        ...VILLAGE_KINDS.map((kd, i) => ({
          id: `village-circle-${kd}${sfx}`, type: 'circle', source: src, 'source-layer': 'places', minzoom: i === 0 ? 9 : 11,
          filter: ['all', ['==', ['get', 'kind'], 'locality'], ['==', ['get', 'kind_detail'], kd]],
          paint: {
            'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, i === 0 ? 2.5 : 1.6, 13, i === 0 ? 4.5 : 3],
            'circle-color': TOWN_YELLOW, 'circle-stroke-color': '#9a6a10', 'circle-stroke-width': 1,
          } } as AnyLayer)),
      )
    }
    out.push(l)
    if (base === 'places_locality') {
      out.push({
        ...l,
        id: `places_village${sfx}`,
        minzoom: 9,
        filter: ['all', ['==', ['get', 'kind'], 'locality'], ['in', ['get', 'kind_detail'], ['literal', VILLAGE_KINDS]]],
        layout: { ...l.layout, 'text-variable-anchor': ['left', 'right', 'top', 'bottom'], 'text-radial-offset': 0.7, 'text-justify': 'auto' },
      } as AnyLayer)
    }
  }
  return out
}

/** The hillshade water cover for one country (see map-style.ts 'hillshade-water-cover'). */
export function hillshadeWaterCover(cc: string): AnyLayer {
  return {
    id: `hillshade-water-cover@${cc}`, type: 'fill', source: basemapSourceId(cc), 'source-layer': 'water',
    filter: ['==', '$type', 'Polygon'], maxzoom: 11, layout: { visibility: 'none' }, paint: { 'fill-color': LIGHT.water },
  } as AnyLayer
}

/** Interleave per-country stacks layer by layer: theme order is kept and every country's layer k is drawn before layer k+1 of any. */
export function interleaveStacks(stacks: AnyLayer[][]): AnyLayer[] {
  const n = Math.max(0, ...stacks.map((s) => s.length))
  const out: AnyLayer[] = []
  for (let k = 0; k < n; k++) for (const s of stacks) if (s[k]) out.push(s[k])
  return out
}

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

/** Per-country source ids of one country, in the style (basemap, landuse, relief, contours). */
export function countrySourceIds(cc: string): string[] {
  return [basemapSourceId(cc), landuseSourceId(cc), `osm-hillshade@${cc}`, `osm-contours@${cc}`]
}

/** Countries that already have their basemap source in a style. */
export function styleCountries(sources: Record<string, unknown>): string[] {
  return Object.keys(sources).filter((k) => k.startsWith('protomaps@')).map((k) => k.slice('protomaps@'.length))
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
