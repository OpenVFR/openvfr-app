/**
 * Basemap layers for several countries at once (shared by web map-style.ts and
 * native config.ts).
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
 *  - power lines (source-layer `power`) as one thin dark-grey line (thicker >= 220 kV) with upright pylon
 *    glyphs from z11.5, villages/hamlets as small circles with the label beside them;
 *  - aerial cableways and lifts (source-layer `aerialway`: cable cars, gondolas, chair lifts, goods ropeways, zip
 *    lines; drag lifts from z13) as a near-black line with round dots (the chart cableway sign), named from z13 -- a
 *    wire hazard across valleys, kept apart from the grey power lines;
 *  - motor race circuits (source-layer `raceway`, only circuits of 1 km and more) as a brown double line from z11, no
 *    name: below the aviation layers, so where a circuit shares its straight with an airfield (Anderstorp, ESMP) the
 *    runway and the aerodrome symbol stay on top;
 *  - quarries / open-pit mines (landuse kind quarry) as a light beige-grey patch from z9, dashed edge from z11;
 *  - golf courses (landuse kind golf_course) in their own light green with a darker edge from z11, named (pois) from
 *    the theme's min_zoom, at the earliest z11 -- a landmark from the air;
 *  - labels in the LOCAL name (`name`), + a Latin second line for non-Latin
 *    scripts; country and sea names in English.
 */
import { layers, LIGHT } from '@protomaps/basemaps'

// Loose layer type: shared has no maplibre-gl / maplibre-react-native types (web and native cast to theirs).
type ExpressionSpecification = unknown[]
export type AnyLayer = { id: string; type: string; source?: string; 'source-layer'?: string; minzoom?: number; maxzoom?: number; layout?: Record<string, unknown>; paint?: Record<string, unknown>; filter?: unknown; [k: string]: unknown }

export const FARMLAND_CREAM = 'rgba(242,237,200,1)'
export const TOWN_YELLOW = '#f7d64a'
export const TOWN_EDGE = '#d99a1e'
// Dark neutral grey, as on topographic maps and VFR charts: ground infrastructure, not aeronautical information
// (purple/magenta is the airspace colour -- a purple power line could be taken for a CTR boundary).
export const POWER_COLOR = '#4d4d4d'
export const PYLON_IMAGE = 'ovfr-pylon'
// Near-black, darker than the power lines: a cable across a valley is the bigger hazard (no pylons every 300 m to see).
export const AERIALWAY_COLOR = '#1f1f1f'
export const GOLF_GREEN = '#c6e6a3'
export const GOLF_EDGE = '#5f9e46'
export const QUARRY_FILL = '#ddd5c7'
export const QUARRY_EDGE = '#9c8f7a'
/** Cables high above the ground (vs drag lifts, a few metres up): drawn stronger. */
const HIGH_AERIALWAY: ExpressionSpecification = ['in', ['get', 'kind'], ['literal', ['cable_car', 'gondola', 'mixed_lift', 'goods', 'zip_line']]]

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
export interface StackOptions {
  /** Include our landuse-fill@cc (source osm-landuse@cc). Native mounts landuse itself (lazily) and passes false. */
  landuse?: boolean
  /** Include the pylon marks (needs the PYLON_IMAGE image registered). */
  pylons?: boolean
}

export function basemapStack(cc: string, opts: StackOptions = {}): AnyLayer[] {
  const { landuse = true, pylons = true } = opts
  const src = basemapSourceId(cc)
  const sfx = `@${cc}`
  const themeAll = layers(src, LIGHT, { lang: 'en' }) as unknown as AnyLayer[]
  // the theme's own label font, for the cableway names
  const fonts = themeAll.map((l) => l.layout?.['text-font'] as string[] | undefined).filter((f): f is string[] => Array.isArray(f))
  const labelFont = fonts.find((f) => f.some((x) => /Regular/.test(x))) ?? fonts[0]
  const theme = themeAll
    // one background for all countries (the overview's, drawn under everything)
    .filter((l) => l.id !== 'background')
    .map((l): AnyLayer => {
      let layer: AnyLayer = { ...l, id: `${l.id}${sfx}` }
      if (l.id === 'landuse_park') {
        // golf courses in their own lighter, yellower green (the theme paints them like parks and forest): a distinct
        // pattern from the air, outlined and named by the golf-* layers below
        const paint = l.paint ?? {}
        layer = { ...layer, paint: { ...paint, 'fill-color': ['case', ['==', ['get', 'kind'], 'golf_course'], GOLF_GREEN, paint['fill-color']] } } as AnyLayer
      }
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
    if (base === 'buildings' && landuse) {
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
        // Chart convention: one thin line (thicker for >= 220 kV) with small upright pylon glyphs along it -- reads as
        // a power line at a glance, unlike the earlier purple double line, which looked like a road. Dark grey (POWER_COLOR), below
        // every label, so it stays out of the way of roads, rail and the aviation layers.
        { id: `power-line${sfx}`, type: 'line', source: src, 'source-layer': 'power', filter: ['==', ['get', 'kind'], 'line'],
          // from z10, one zoom after the railways (z8 casing); the Low offline level (z<=10) still shows them
          minzoom: 10,
          paint: {
            'line-color': POWER_COLOR, 'line-opacity': 0.75,
            'line-width': ['interpolate', ['linear'], ['zoom'],
              10, ['case', ['>=', ['coalesce', ['get', 'voltage_kv'], 0], 220], 0.9, 0.6],
              12, ['case', ['>=', ['coalesce', ['get', 'voltage_kv'], 0], 220], 1.5, 1.0],
              14, ['case', ['>=', ['coalesce', ['get', 'voltage_kv'], 0], 220], 2.1, 1.4]],
          } } as AnyLayer,
        { id: `power-minor${sfx}`, type: 'line', source: src, 'source-layer': 'power', filter: ['==', ['get', 'kind'], 'minor_line'], minzoom: 12,
          paint: { 'line-color': POWER_COLOR, 'line-opacity': 0.5, 'line-width': 0.8 } } as AnyLayer,
        // Pylons stand upright whatever the line's direction (viewport-aligned), the line through their cross-arm, every ~110-130 px, from z11.5.
        ...(pylons ? [{ id: `power-pylons${sfx}`, type: 'symbol', source: src, 'source-layer': 'power', filter: ['==', ['get', 'kind'], 'line'], minzoom: 11.5,
          layout: {
            'symbol-placement': 'line', 'symbol-spacing': ['interpolate', ['linear'], ['zoom'], 11.5, 110, 14, 130],
            'icon-image': PYLON_IMAGE, 'icon-size': ['interpolate', ['linear'], ['zoom'], 11.5, 0.75, 12, 0.85, 14, 1.15],
            // Always drawn, never blocking labels. Only from z11.5: below that, parallel lines and crossings turned into
            // clusters of pylons; the line alone (thicker >= 220 kV) is enough there.
            'icon-allow-overlap': true, 'icon-ignore-placement': true,
            'icon-rotation-alignment': 'viewport', 'icon-pitch-alignment': 'viewport',
            // centred on the line, shifted down so the line runs through the cross-arm (where the wires hang), not
            // through the legs: the glyph is 32x32 at pixelRatio 2, its arm at y=10 vs the centre 16 -> 6 px / 2 = 3
            'icon-anchor': 'center', 'icon-offset': [0, 3],
          } } as AnyLayer] : []),
        // Race circuits: a brown casing with a light centre (a track, not a road)
        { id: `raceway-casing${sfx}`, type: 'line', source: src, 'source-layer': 'raceway', minzoom: 11,
          paint: { 'line-color': '#8d6e63', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 2, 14, 5] } } as AnyLayer,
        { id: `raceway-centre${sfx}`, type: 'line', source: src, 'source-layer': 'raceway', minzoom: 11,
          paint: { 'line-color': '#efe6dc', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.7, 14, 2.2] } } as AnyLayer,
        // Aerial cableways and lifts: a line with round dots on it (line-dasharray of zero-length dashes + round caps).
        { id: `aerialway-line${sfx}`, type: 'line', source: src, 'source-layer': 'aerialway', minzoom: 10,
          paint: {
            'line-color': AERIALWAY_COLOR,
            'line-width': ['interpolate', ['linear'], ['zoom'], 10, ['case', HIGH_AERIALWAY, 1.0, 0.7], 14, ['case', HIGH_AERIALWAY, 1.8, 1.1]],
          } } as AnyLayer,
        { id: `aerialway-dots${sfx}`, type: 'line', source: src, 'source-layer': 'aerialway', minzoom: 11,
          layout: { 'line-cap': 'round' },
          paint: {
            'line-color': AERIALWAY_COLOR,
            'line-width': ['interpolate', ['linear'], ['zoom'], 11, ['case', HIGH_AERIALWAY, 4, 3], 14, ['case', HIGH_AERIALWAY, 6, 4.5]],
            'line-dasharray': [0, 4],
          } } as AnyLayer,
        ...(labelFont ? [{ id: `aerialway-label${sfx}`, type: 'symbol', source: src, 'source-layer': 'aerialway', minzoom: 13,
          filter: ['has', 'name'],
          layout: {
            'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-font': labelFont,
            'text-size': 11, 'text-offset': [0, 0.9], 'text-max-angle': 30,
          },
          paint: { 'text-color': AERIALWAY_COLOR, 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 } } as AnyLayer] : []),
        // Golf course names (pois kind golf_course: the named polygon's point, min_zoom by its size), dark green
        ...(labelFont ? [{ id: `golf-label${sfx}`, type: 'symbol', source: src, 'source-layer': 'pois', minzoom: 11,
          filter: ['all', ['==', ['get', 'kind'], 'golf_course'], ['has', 'name'], ['>=', ['zoom'], ['coalesce', ['get', 'min_zoom'], 0]]],
          layout: { 'text-field': ['get', 'name'], 'text-font': labelFont, 'text-size': 11, 'text-max-width': 8 },
          paint: { 'text-color': '#3d6b2c', 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 } } as AnyLayer] : []),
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
    if (base === 'landuse_park') {
      out.push({ id: `golf-outline${sfx}`, type: 'line', source: src, 'source-layer': 'landuse', minzoom: 11,
        filter: ['==', ['get', 'kind'], 'golf_course'],
        paint: { 'line-color': GOLF_EDGE, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.6, 14, 1.2], 'line-opacity': 0.8 } } as AnyLayer)
      // Quarries / open-pit mines (landuse kind quarry, from our profile): light grey-beige with a darker edge, from z9
      out.push(
        { id: `quarry-fill${sfx}`, type: 'fill', source: src, 'source-layer': 'landuse', minzoom: 9,
          filter: ['==', ['get', 'kind'], 'quarry'], paint: { 'fill-color': QUARRY_FILL, 'fill-opacity': 0.9 } } as AnyLayer,
        { id: `quarry-outline${sfx}`, type: 'line', source: src, 'source-layer': 'landuse', minzoom: 11,
          filter: ['==', ['get', 'kind'], 'quarry'],
          paint: { 'line-color': QUARRY_EDGE, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.6, 14, 1.2], 'line-dasharray': [3, 1.5] } } as AnyLayer,
      )
    }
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

/** Hillshade and its water cover are drawn up to this zoom. The heights are ~100 m apart (z10): magnified more than eight times
 *  they are only a blur. Web fades the shading on the way there. */
export const HILLSHADE_MAXZOOM = 13

/** The hillshade water cover for one country (see map-style.ts 'hillshade-water-cover'). */
export function hillshadeWaterCover(cc: string): AnyLayer {
  return {
    id: `hillshade-water-cover@${cc}`, type: 'fill', source: basemapSourceId(cc), 'source-layer': 'water',
    filter: ['==', '$type', 'Polygon'], maxzoom: HILLSHADE_MAXZOOM, layout: { visibility: 'none' }, paint: { 'fill-color': LIGHT.water },
  } as AnyLayer
}

/** Interleave per-country stacks layer by layer: theme order is kept and every country's layer k is drawn before layer k+1 of any. */
export function interleaveStacks(stacks: readonly (readonly (AnyLayer | null | undefined)[])[]): AnyLayer[] {
  const n = Math.max(0, ...stacks.map((s) => s.length))
  const out: AnyLayer[] = []
  for (let k = 0; k < n; k++) for (const s of stacks) { const l = s[k]; if (l) out.push(l) }
  return out
}


/** Source id of a country's REMOTE basemap used above the level of its downloaded copy (see aboveLevelStack). */
export const basemapAboveSourceId = (cc: string) => `protomaps-hi@${cc}`

/**
 * The same stack read from the country's remote archive, for the zooms above the level its downloaded copy was cut to
 * (native offline Low/Medium): every layer from `fromZoom` on, source basemapAboveSourceId, ids `<id>+hi` (so
 * `layersWithBaseId` still finds them by `<base>@`). The downloaded copy's layers stay as they are and keep overzooming
 * underneath: online the remote tiles draw the full detail over them, offline (remote tiles fail) the stored copy is still
 * there. Interleaved after the stored stack (interleaveStacks), each layer is drawn twice in a row above the level, which
 * leaves opaque layers unchanged and makes translucent fills (landcover, towns) slightly stronger there.
 * Same length as `stack` (a layer not needed above the level -- another source, or ending below `fromZoom` -- is null),
 * so interleaveStacks keeps layer k of every stack together.
 */
export function aboveLevelStack(stack: readonly AnyLayer[], cc: string, fromZoom: number): (AnyLayer | null)[] {
  const src = basemapSourceId(cc)
  return stack.map((l) => (l.source === src && (l.maxzoom == null || l.maxzoom > fromZoom) ? {
    ...l,
    id: `${l.id}+hi`,
    source: basemapAboveSourceId(cc),
    minzoom: Math.max(l.minzoom ?? 0, fromZoom),
  } : null))
}

// ── Slots: per-country stacks added and removed at runtime (native, basemap by view) ──
// The style holds one empty, hidden placeholder layer per stack position (`slot:<base id>`), in stack order. A country's
// layer `<base>@cc` is inserted just below its slot (beforeId), so every mounted country's layer k lands between slot k-1
// and slot k: the same interleaved order as interleaveStacks, for any set of countries mounted in any order, without
// rebuilding the style. The template has the landuse fill, so the separately mounted landuse layers have a slot too.

/** Base id of a per-country layer id: `water@dk` / `water@dk+hi` -> `water`. */
export function stackBaseId(layerId: string): string {
  return layerId.replace(/\+hi$/, '').replace(/@[a-z]{2}$/, '')
}

/** Base ids of the chart layers each basemap switch (web Layers panel, native Map display sheet) shows or hides. */
export const BASEMAP_TOGGLE_LAYERS = {
  power: ['power-line', 'power-minor', 'power-pylons'],
  aerialways: ['aerialway-line', 'aerialway-dots', 'aerialway-label'],
} as const satisfies Record<string, readonly string[]>

/** The slot a per-country layer is inserted below. */
export function stackSlotId(layerId: string): string {
  return `slot:${stackBaseId(layerId)}`
}

/** Relief is drawn just below this layer of the stack: above every fill, below buildings, roads, bridges and names. */
export const RELIEF_BELOW = 'buildings'
/** The relief layers mounted at runtime, bottom to top. */
export const RELIEF_LAYERS = ['hillshade', 'terrain-color', 'hillshade-water-cover'] as const

const slot = (layerId: string): AnyLayer => ({ id: stackSlotId(layerId), type: 'background', layout: { visibility: 'none' } })

/** The placeholder layers, one per stack position (hidden backgrounds: they draw nothing), with those of the relief among them. */
export function basemapSlotLayers(): AnyLayer[] {
  return basemapStack('xx', { landuse: true, pylons: true }).flatMap((l) =>
    (stackBaseId(l.id) === RELIEF_BELOW ? [...RELIEF_LAYERS.map(slot), slot(l.id)] : [slot(l.id)]))
}

/** The placeholders above the whole basemap and below everything else: contour lines, and the relief where the style has no
 *  basemapSlotLayers (`relief`). The last layers of the style: a layer mounted later without a place lands on top of the
 *  map, and would then fade the airspace, the route and the aircraft. */
export function terrainSlotLayers({ relief }: { relief: boolean }): AnyLayer[] {
  return [...(relief ? RELIEF_LAYERS : []), 'contour'].map(slot)
}

/** Per-country source ids of one country, in the style (basemap, landuse, relief, contours). */
export function countrySourceIds(cc: string): string[] {
  return [basemapSourceId(cc), landuseSourceId(cc), `osm-hillshade@${cc}`, `osm-contours@${cc}`]
}

/** Countries that already have their basemap source in a style. */
export function styleCountries(sources: Record<string, unknown>): string[] {
  return Object.keys(sources).filter((k) => k.startsWith('protomaps@')).map((k) => k.slice('protomaps@'.length))
}

