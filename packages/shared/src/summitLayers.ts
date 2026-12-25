/**
 * Summits and mountain passes with their height on the 2D map, web and native: the layers over one country's
 * `<cc>-summits.pmtiles` (source layer `summits`). The archive decides what shows from which zoom (a summit only while no
 * higher one is close by) and holds the finished texts; "≈" marks a height read from the elevation model, which reads sharp
 * summits low.
 */
import { SUMMIT_COLORS } from './featureColors'
import type { Units } from './units'

export const SUMMITS_SOURCE_LAYER = 'summits'
/** Base ids; a country's layers are `<id>@<cc>`. */
export const SUMMIT_LAYER_IDS = ['summits-dot', 'passes-mark', 'summits-label'] as const

export interface MapLayer { id: string; type: string; minzoom: number; filter?: unknown[]; layout: Record<string, unknown>; paint: Record<string, unknown> }

/** Name and height; below zoom 10 the height alone. Metres with the metric units, as for obstacles. */
export function summitText(units: Pick<Units, 'distance'>): unknown[] {
  const [height, full] = units.distance === 'km' ? ['m', 'tm'] : ['ft', 'tf']
  return ['step', ['zoom'], ['get', height], 10, ['get', full]]
}

export function summitLayers(units: Pick<Units, 'distance'>, visible: boolean): MapLayer[] {
  const visibility = visible ? 'visible' : 'none'
  const font = ['Noto Sans Regular']
  return [
    {
      id: SUMMIT_LAYER_IDS[0], type: 'circle', minzoom: 8, filter: ['==', ['get', 'kind'], 'peak'],
      layout: { visibility },
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 1.8, 12, 3],
        'circle-color': SUMMIT_COLORS.mark, 'circle-stroke-color': SUMMIT_COLORS.halo, 'circle-stroke-width': 1,
      },
    },
    {
      // the chart sign of a pass
      id: SUMMIT_LAYER_IDS[1], type: 'symbol', minzoom: 9, filter: ['==', ['get', 'kind'], 'pass'],
      layout: { visibility, 'text-field': ')(', 'text-font': font, 'text-size': 13, 'text-allow-overlap': true, 'text-ignore-placement': true },
      paint: { 'text-color': SUMMIT_COLORS.mark, 'text-halo-color': SUMMIT_COLORS.halo, 'text-halo-width': 1.4 },
    },
    {
      id: SUMMIT_LAYER_IDS[2], type: 'symbol', minzoom: 8,
      layout: {
        visibility, 'text-field': summitText(units), 'text-font': font, 'text-size': ['interpolate', ['linear'], ['zoom'], 8, 9.5, 12, 11.5],
        'text-variable-anchor': ['bottom', 'top', 'left', 'right'], 'text-radial-offset': 0.6, 'text-justify': 'auto', 'text-max-width': 9,
        'symbol-sort-key': ['get', 'sort'],
      },
      paint: { 'text-color': SUMMIT_COLORS.text, 'text-halo-color': SUMMIT_COLORS.halo, 'text-halo-width': 1.4 },
    },
  ]
}
