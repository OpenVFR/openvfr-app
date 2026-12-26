/**
 * src/utils/landmarkIcons.ts
 *
 * OSM landmark icons — sourced from Temaki (CC0) and Maki (CC0) SVGs in
 * public/poi_icons/, recoloured and rasterised via svgIconLoader.
 *
 * Registered image IDs:
 *   lmk-church      Maki place-of-worship.svg   (slate)
 *   lmk-mast        Temaki mast.svg             (orange)
 *   lmk-windmill    Temaki windmill.svg         (brown)
 *   lmk-water-tower Temaki water_tower.svg      (teal)
 *   lmk-chimney     Temaki chimney.svg          (rust — shares source with obs-chimney, different tint)
 *   lmk-lighthouse  hand-drawn lighthouse.svg   (indigo)
 *   lmk-floodlight  hand-drawn                  (grey)
 *
 * Call registerLandmarkImages(map) inside a styledata event handler.
 */

import type * as maplibregl from 'maplibre-gl'
import { LANDMARK_COLORS } from '@open-vfr/shared/featureColors'
import { registerColoredSvgIcon } from './svgIconLoader'

type MapLike = Pick<maplibregl.Map, 'addImage' | 'hasImage' | 'removeImage'>

const SZ2 = 56 // 28 logical px × 2 for HiDPI

const ICONS: [string, string, string][] = [
  ['lmk-church',      '/poi_icons/lmk-church.svg',      LANDMARK_COLORS.church],
  ['lmk-mast',        '/poi_icons/lmk-mast.svg',        LANDMARK_COLORS.mast],
  ['lmk-windmill',    '/poi_icons/lmk-windmill.svg',    LANDMARK_COLORS.windmill],
  ['lmk-water-tower', '/poi_icons/lmk-water-tower.svg', LANDMARK_COLORS.water_tower],
  ['lmk-chimney',     '/poi_icons/lmk-chimney.svg',     LANDMARK_COLORS.chimney],
  ['lmk-lighthouse',  '/poi_icons/lmk-lighthouse.svg',  LANDMARK_COLORS.lighthouse],
  ['lmk-floodlight',  '/poi_icons/lmk-floodlight.svg',  LANDMARK_COLORS.floodlight],
]

/**
 * Fetches, recolours, and registers all landmark icons with the MapLibre map.
 * Safe to call multiple times — skips IDs that are already registered.
 */
export function registerLandmarkImages(map: MapLike): void {
  for (const [id, url, color] of ICONS) {
    registerColoredSvgIcon(map as maplibregl.Map, id, url, color, SZ2).catch(() => { /* non-fatal */ })
  }
}

/**
 * Same {url, color} pairs as ICONS above, keyed by the raw landmark `kind`
 * string (see @open-vfr/shared/virtualRadarCalc's LandmarkMark.kind) instead
 * of the map's registered image id — lets VirtualRadar.tsx render the exact
 * same pictograms in the vertical-profile chart. Single source of truth:
 * VirtualRadar.tsx previously carried its own independent LANDMARK_COLOURS
 * copy of these same five hex values (drift risk if this ICONS array ever
 * changed without someone remembering the second copy existed).
 */
export const LANDMARK_ICON_DEFS: Record<string, { url: string; color: string }> =
  Object.fromEntries(ICONS.map(([id, url, color]) => [id.replace(/^lmk-/, '').replace(/-/g, '_'), { url, color }]))
