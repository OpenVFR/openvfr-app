/**
 * Basemap extras for the 3D view, from the basemap archives already on the
 * map (no new data source): building footprints extruded to their height (the
 * basemap carries buildings from z11, with a `height` where OSM has one) and
 * mountain peaks with their elevation, which in 3D sit on the summit itself.
 *
 * One layer each per country's basemap source (`protomaps@<cc>`); `ensure`
 * adds what is missing (a country entering the view adds a source) and
 * `remove` takes them all away again.
 */
import type { Map as MLMap, LayerSpecification, FilterSpecification } from 'maplibre-gl'
import { SUMMIT_COLORS } from '@open-vfr/shared/featureColors'

const SOURCE_PREFIX = 'protomaps@'
export const BUILDINGS_PREFIX = 'scene3d-buildings@'
export const PEAK_DOT_PREFIX = 'scene3d-peak-dot@'
export const PEAK_LABEL_PREFIX = 'scene3d-peak-label@'
/** Buildings are drawn from this zoom (the basemap has them from z11, overzoomed above z12). */
export const BUILDINGS_MINZOOM = 12
/** Height of a building without one in the data (m): two or three storeys. */
const DEFAULT_BUILDING_M = 8

function basemapSources(map: MLMap): string[] {
  // from the layers: getStyle() would serialise the whole style for this
  const ids = map.getLayersOrder().map((id) => map.getLayer(id)?.source).filter((s): s is string => !!s?.startsWith(SOURCE_PREFIX))
  return [...new Set(ids)]
}

function firstAviationLayer(map: MLMap): string | undefined {
  return map.getLayersOrder().find((id) => id.startsWith('airspace-'))
}

export function ensureBasemap3d(map: MLMap, opts: { buildings: boolean; peaks: boolean; satellite?: boolean }): void {
  const before = firstAviationLayer(map)
  for (const src of basemapSources(map)) {
    const cc = src.slice(SOURCE_PREFIX.length)
    const b = `${BUILDINGS_PREFIX}${cc}`
    if (opts.buildings && !map.getLayer(b)) {
      map.addLayer({
        id: b, type: 'fill-extrusion', source: src, 'source-layer': 'buildings', minzoom: BUILDINGS_MINZOOM,
        paint: {
          'fill-extrusion-color': ['match', ['get', 'kind'], 'building_part', '#cfc6b8', '#d8d0c3'],
          'fill-extrusion-height': ['max', 3, ['coalesce', ['to-number', ['get', 'height']], DEFAULT_BUILDING_M]],
          'fill-extrusion-base': 0,
          'fill-extrusion-opacity': ['interpolate', ['linear'], ['zoom'], BUILDINGS_MINZOOM, 0, BUILDINGS_MINZOOM + 0.6, 0.92],
          'fill-extrusion-vertical-gradient': true,
        },
      } as LayerSpecification, before)
    }
    if (!opts.buildings && map.getLayer(b)) map.removeLayer(b)
    const d = `${PEAK_DOT_PREFIX}${cc}`, l = `${PEAK_LABEL_PREFIX}${cc}`
    if (opts.peaks && !map.getLayer(d)) {
      const filter = ['all', ['==', ['get', 'kind'], 'peak'], ['has', 'elevation']] as unknown as FilterSpecification
      map.addLayer({
        id: d, type: 'circle', source: src, 'source-layer': 'pois', minzoom: 8, filter,
        paint: { 'circle-radius': 3, 'circle-color': SUMMIT_COLORS.mark, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1.2, 'circle-pitch-alignment': 'viewport' },
      } as LayerSpecification)
      map.addLayer({
        id: l, type: 'symbol', source: src, 'source-layer': 'pois', minzoom: 8, filter,
        layout: {
          'text-field': ['format',
            ['coalesce', ['get', 'name'], ''], { 'font-scale': 1 }, '\n', {},
            ['number-format', ['round', ['*', ['to-number', ['get', 'elevation']], 3.28084]], { locale: 'en-US' }], { 'font-scale': 0.85 },
            ' ft', { 'font-scale': 0.85 }],
          'text-font': ['Noto Sans Medium'],
          'text-size': 12,
          'text-anchor': 'bottom',
          'text-offset': [0, -0.4],
          'text-max-width': 10,
          'symbol-sort-key': ['-', 0, ['to-number', ['get', 'elevation']]],
        },
        paint: { 'text-color': SUMMIT_COLORS.text, 'text-halo-color': SUMMIT_COLORS.halo, 'text-halo-width': 1.4 },
      } as unknown as LayerSpecification)
    }
    if (map.getLayer(l)) {
      // dark brown reads on the map, not on forest and rock
      map.setPaintProperty(l, 'text-color', opts.satellite ? '#ffffff' : SUMMIT_COLORS.text)
      map.setPaintProperty(l, 'text-halo-color', opts.satellite ? 'rgba(20,20,20,0.85)' : SUMMIT_COLORS.halo)
    }
    if (!opts.peaks) for (const id of [l, d]) if (map.getLayer(id)) map.removeLayer(id)
  }
}

export function removeBasemap3d(map: MLMap): void {
  for (const id of map.getLayersOrder()) {
    if (id.startsWith(BUILDINGS_PREFIX) || id.startsWith(PEAK_DOT_PREFIX) || id.startsWith(PEAK_LABEL_PREFIX)) map.removeLayer(id)
  }
}
