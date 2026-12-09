/**
 * Aerodrome chart symbol: a circle with the main runway drawn through it,
 * turned to the runway's true bearing. Shared by the web and native map
 * layers so both pick the same image for the same aerodrome.
 *
 * Uses flat properties of each aerodrome feature in the aerodromes dataset
 * (style expressions cannot search the nested runway list):
 *   rwy_brg    0..179, true bearing of the main runway (absent: no runway data)
 *   rwy_paved  main runway has a hard surface
 *   ad_use     civil | military | joint | private | ultralight | glider | closed
 * plus `type` (HP = heliport) and `towered`.
 *
 * Images (public/poi_icons/<id>.svg, native assets/poi_icons/<id>.png):
 *   ad-<kind>-<bar>  kind: civ (controlled), civ-open (uncontrolled), mil,
 *                    joint, minor (private / ultralight / glider)
 *                    bar:  hard (paved), soft (unpaved), none (no runway data)
 *   ad-closed, ad-heliport, ad-heliport-mil
 *   ad-osm           unverified strip from OpenStreetMap only (`source: "osm"`):
 *                    the small-field circle, dashed (isOsmStrip)
 *   ad-airport       the older plain symbol, for data without these properties
 */

export const AERODROME_SYMBOL_KINDS = ['civ', 'civ-open', 'mil', 'joint', 'minor'] as const
export const AERODROME_SYMBOL_BARS = ['hard', 'soft', 'none'] as const

/** Every runway-symbol image id (generated SVGs/PNGs). */
export const AERODROME_SYMBOL_IDS: string[] = [
  ...AERODROME_SYMBOL_KINDS.flatMap((k) => AERODROME_SYMBOL_BARS.map((b) => `ad-${k}-${b}`)),
  'ad-closed',
]

/** Symbol colours: the single source for the generated images
 *  (apps/web/scripts/gen-aerodrome-icons.mjs, apps/native/scripts/gen-poi-icons.mjs)
 *  and the tint of the heliport images. */
export const AERODROME_SYMBOL_COLORS = {
  civil: '#1a56db',
  military: '#b91c1c',
  heliport: '#9333ea',
  /** private / ultralight / glider / closed */
  minor: '#64748b',
}

/** Image of an unverified OpenStreetMap-only strip (public/poi_icons/ad-osm.svg, hand-drawn). */
export const OSM_STRIP_IMAGE = 'ad-osm'

/**
 * An aerodrome that only OpenStreetMap knows (the pipeline adds named OSM strips no aviation source has, `source: "osm"`):
 * not verified -- it may be private, need permission, be closed or gone. The cards say so and the pre-flight check asks
 * before a route uses one.
 */
export function isOsmStrip(p: { source?: unknown } | null | undefined): boolean {
  return p?.source === 'osm'
}

/** The card note of an OSM-only strip (web and native). */
export const OSM_STRIP_NOTE =
  'Unverified: only in OpenStreetMap, not in the AIP or other aviation data. It may be private, need permission (PPR), ' +
  'be closed or no longer exist. Check with the owner before you plan to land.'

/**
 * Style expression: the image id for an aerodrome feature.
 *
 * Every `case` condition here is a plain comparison or `has`, never `!`,
 * `all` or `any`: MapLibre iOS converts layer expressions through
 * NSExpression, and in a `case` with more than one condition it drops any
 * compound condition (the layer then throws "Invalid property value" and the
 * app aborts when the map style loads). See ./iosSafeExpression.ts.
 */
export const aerodromeIconImage: unknown[] = [
  'case',
  ['==', ['get', 'type'], 'HP'],
  ['case', ['==', ['get', 'ad_use'], 'military'], 'ad-heliport-mil', 'ad-heliport'],
  ['==', ['get', 'ad_use'], 'closed'], 'ad-closed',
  ['==', ['get', 'source'], 'osm'], OSM_STRIP_IMAGE,
  ['has', 'ad_use'],
  [
    'concat', 'ad-',
    [
      'match', ['get', 'ad_use'],
      'military', 'mil',
      'joint', 'joint',
      ['private', 'ultralight', 'glider'], 'minor',
      ['case', ['==', ['get', 'towered'], true], 'civ', 'civ-open'],
    ],
    '-',
    ['case', ['has', 'rwy_brg'], ['case', ['==', ['get', 'rwy_paved'], true], 'hard', 'soft'], 'none'],
  ],
  // Data built before the symbol properties existed: keep the plain symbol.
  'ad-airport',
]

/** Style expression: icon rotation (clockwise degrees), with
 *  `icon-rotation-alignment: 'map'` so it keeps the true runway direction
 *  when the map is turned (track up). */
export const aerodromeIconRotate: unknown[] = ['coalesce', ['get', 'rwy_brg'], 0]

/** Windsock glyph (public/poi_icons/ad-windsock.svg; native PNG by scripts/gen-poi-icons.mjs). */
export const WINDSOCK_IMAGE = 'ad-windsock'

/**
 * The windsock layer of the OSM aeroways source (kind `windsock`, points), web and native alike: from z13, under the
 * "Runways & taxiways" switch. The glyph's pole foot stands on the mapped position (anchor bottom of a 28-unit glyph,
 * foot at x 6 / y 25.5 -> shifted 8 right, 2.5 down). Never hides a label or another symbol, and nothing hides it.
 */
export const WINDSOCK_LAYER = {
  id: 'windsock',
  type: 'symbol',
  minzoom: 13,
  filter: ['==', ['get', 'kind'], 'windsock'],
  layout: {
    'icon-image': WINDSOCK_IMAGE,
    'icon-size': ['interpolate', ['linear'], ['zoom'], 13, 0.65, 16, 1],
    'icon-anchor': 'bottom',
    'icon-offset': [8, 2.5],
    'icon-allow-overlap': true,
    'icon-ignore-placement': true,
  },
} as const

/** Helipad glyph (public/poi_icons/osm-helipad.svg; native PNG by scripts/gen-poi-icons.mjs). */
export const OSM_HELIPAD_IMAGE = 'osm-helipad'

/**
 * OSM helipads of the aeroways source (kind `helipad`, points; none within 300 m of an official heliport, which has its
 * own symbol): a small outlined H from z12, under the "Aerodromes" switch, named from z14 (hospital pads are mostly
 * named). Low-key: never hides other symbols or labels, but its name gives way to them.
 */
export const OSM_HELIPAD_LAYER = {
  id: 'helipad-osm',
  type: 'symbol',
  minzoom: 12,
  filter: ['==', ['get', 'kind'], 'helipad'],
  layout: {
    'icon-image': OSM_HELIPAD_IMAGE,
    'icon-size': ['interpolate', ['linear'], ['zoom'], 12, 0.75, 16, 1.1],
    'icon-allow-overlap': true,
    'icon-ignore-placement': true,
    'text-field': ['step', ['zoom'], '', 14, ['get', 'name']],
    'text-font': ['Noto Sans Regular'],
    'text-size': 10,
    'text-anchor': 'top',
    'text-offset': [0, 0.8],
    'text-optional': true,
  },
  paint: { 'text-color': '#7e22ce', 'text-halo-color': '#ffffff', 'text-halo-width': 1.2 },
} as const
