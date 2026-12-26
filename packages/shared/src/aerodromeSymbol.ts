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
 *                    joint, minor (private), glider, ulm (ultralight / microlight); the G / M letter over them is the separate, upright layer AERODROME_LETTER_LAYER
 *                    bar:  hard (paved), soft (unpaved), none (no runway data)
 *   ad-closed, ad-heliport, ad-heliport-mil
 *   ad-osm           unverified strip from OpenStreetMap only (`source: "osm"`):
 *                    the small-field circle, dashed (isOsmStrip)
 *   ad-airport       the older plain symbol, for data without these properties
 */

export const AERODROME_SYMBOL_KINDS = ['civ', 'civ-open', 'mil', 'joint', 'minor', 'glider', 'ulm'] as const
export const AERODROME_SYMBOL_BARS = ['hard', 'soft', 'none'] as const

/** Every runway-symbol image id (generated SVGs/PNGs). */
export const AERODROME_SYMBOL_IDS: string[] = [
  ...AERODROME_SYMBOL_KINDS.flatMap((k) => AERODROME_SYMBOL_BARS.map((b) => `ad-${k}-${b}`)),
  'ad-closed',
  'ad-letter-g', 'ad-letter-m',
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
      'glider', 'glider',
      'ultralight', 'ulm',
      'private', 'minor',
      ['case', ['==', ['get', 'towered'], true], 'civ', 'civ-open'],
    ],
    '-',
    ['case', ['has', 'rwy_brg'], ['case', ['==', ['get', 'rwy_paved'], true], 'hard', 'soft'], 'none'],
  ],
  // Data built before the symbol properties existed: keep the plain symbol.
  'ad-airport',
]

/**
 * Icon-size expression where heliports are thinned out at low zoom (dense areas drown the airfields in H symbols):
 * a heliport with an ICAO code shows from z8 at 60 %, any other one (hospital / private pads) only from z10.5; both
 * reach full size at z12. `stops` are the [zoom, size] pairs of airfields (zoom ascending, covering 6..13).
 */
export function aerodromeIconSize(stops: [number, number][]): unknown[] {
  const hp = ['==', ['get', 'type'], 'HP']
  const base = (z: number): number => {
    let prev = stops[0]
    for (const cur of stops) {
      if (cur[0] > z) {
        if (!prev || prev[0] === cur[0]) return cur[1]
        return prev[1] + ((cur[1] - prev[1]) * (z - prev[0])) / (cur[0] - prev[0])
      }
      prev = cur
    }
    return prev ? prev[1] : 1
  }
  // a stop just before each threshold: without it the size would grow from 0 over the whole stretch before
  const zooms = [...new Set([...stops.map((s) => s[0]), 7.99, 8, 10.49, 10.5, 12])].sort((a, b) => a - b)
  const out: unknown[] = ['interpolate', ['linear'], ['zoom']]
  for (const z of zooms) {
    const full = base(z)
    const icao = z < 8 ? 0 : z < 12 ? full * 0.6 : full
    const other = z < 10.5 ? 0 : z < 12 ? full * 0.6 : full
    out.push(z, ['case', hp, ['case', ['has', 'icao'], icao, other], full])
  }
  return out
}

/** Style expression: icon rotation (clockwise degrees), with
 *  `icon-rotation-alignment: 'map'` so it keeps the true runway direction
 *  when the map is turned (track up). */
export const aerodromeIconRotate: unknown[] = ['coalesce', ['get', 'rwy_brg'], 0]

/** Upright letters over the glider (G) and ultralight (M) aerodrome symbols: the symbol turns with its runway, the letter must not. */
export const AERODROME_LETTER_IMAGES = ['ad-letter-g', 'ad-letter-m'] as const
export const AERODROME_LETTER_LAYER = {
  id: 'aerodromes-letter',
  type: 'symbol',
  minzoom: 9,
  filter: ['in', ['get', 'ad_use'], ['literal', ['glider', 'ultralight']]],
  layout: {
    'icon-image': ['case', ['==', ['get', 'ad_use'], 'glider'], 'ad-letter-g', 'ad-letter-m'],
    // the size of the symbol under it (web values; native scales them down like its symbol layer)
    'icon-size': ['interpolate', ['linear'], ['zoom'], 9, 0.7, 10, 0.8, 13, 1],
    'icon-allow-overlap': true, 'icon-ignore-placement': true,
  },
} as const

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

/** Model flying field glyph (public/poi_icons/osm-model-field.svg; native PNG by scripts/gen-poi-icons.mjs). */
export const OSM_MODEL_FIELD_IMAGE = 'osm-model-field'

/**
 * OSM model flying fields of the aeroways source (kind `model_field`, points), published only for countries whose aviation
 * data has no model flying areas (Denmark, Germany): a model-aeroplane symbol from z11 under the "Model flying areas"
 * switch, named from z13. Model aircraft fly up to about 400 ft above such a field.
 */
export const OSM_MODEL_FIELD_LAYER = {
  id: 'model-field-osm',
  type: 'symbol',
  minzoom: 11,
  filter: ['==', ['get', 'kind'], 'model_field'],
  layout: {
    'icon-image': OSM_MODEL_FIELD_IMAGE,
    'icon-size': ['interpolate', ['linear'], ['zoom'], 11, 0.6, 16, 1],
    'icon-allow-overlap': true,
    'icon-ignore-placement': true,
    'text-field': ['step', ['zoom'], '', 13, ['get', 'name']],
    'text-font': ['Noto Sans Regular'],
    'text-size': 10,
    'text-anchor': 'top',
    'text-offset': [0, 0.9],
    'text-optional': true,
  },
  paint: { 'text-color': '#8a6200', 'text-halo-color': '#ffffff', 'text-halo-width': 1.2 },
} as const

/** Activity symbols beside an aerodrome (public/poi_icons/ad-act-*.svg; native PNGs by scripts/gen-poi-icons.mjs). */
export const PARACHUTING_IMAGE = 'ad-act-para'
export const MODEL_FLYING_IMAGE = 'ad-act-model'

/**
 * The parachute symbol at the middle of a parachute drop zone (airspace class PARA, a polygon: a symbol layer puts its icon
 * at the polygon's label point): the zone is a hazard, so it is marked, not only outlined. From z7 (a zone is some km wide),
 * under the "Parachute drop zones" switch. Never hides a label or another symbol, and nothing hides it.
 */
export const PARA_ZONE_SYMBOL_LAYER = {
  id: 'airspace-symbol-para',
  type: 'symbol',
  minzoom: 7,
  filter: ['==', ['get', 'class'], 'PARA'],
  layout: {
    'icon-image': PARACHUTING_IMAGE,
    'icon-size': ['interpolate', ['linear'], ['zoom'], 7, 0.55, 12, 0.9, 15, 1.1],
    // always drawn: with collision on, other symbols hid it (checked at 1:264k over Denmark). A zone cut at a tile edge may
    // show one symbol per piece.
    'icon-allow-overlap': true, 'icon-ignore-placement': true,
  },
} as const

/**
 * Activity symbols near an aerodrome, as VFR charts draw them: a parachute canopy where the data says parachute jumping
 * takes place (`parachuting`), a model-aeroplane ring where model aircraft fly at or next to the field (`model_flying`;
 * a model flying area within 1.5 km counts). The flags come from the data pipeline (aerodrome remarks, OpenAIP, model
 * areas, reviewed local rules), and so do the positions: the drop zone / model field itself when its coordinates are
 * known (`parachuting_at`, `model_flying_at`), else a free spot of the aerodrome clear of the runways (`activity_at`),
 * else the aerodrome point. Drawn from the points of aerodromeActivityPoints (source AERODROME_ACTIVITY_SOURCE), from z13,
 * two symbols at one spot side by side. Under the "Aerodromes" switch, independent of the "Model flying areas" layer.
 * iOS: one-condition `case` only (./iosSafeExpression.ts).
 */
export const AERODROME_ACTIVITY_SOURCE = 'aerodrome-activities'
const ACTIVITY_SIZE: unknown[] = ['interpolate', ['linear'], ['zoom'], 13, 0.7, 16, 1.1]
export const AERODROME_ACTIVITY_LAYERS = [
  {
    id: 'aerodromes-parachuting',
    type: 'symbol',
    minzoom: 13,
    filter: ['==', ['get', 'kind'], 'parachuting'],
    layout: {
      'icon-image': PARACHUTING_IMAGE, 'icon-size': ACTIVITY_SIZE,
      // left of the shared spot when the model ring stands there too
      'icon-offset': ['case', ['==', ['get', 'beside'], true], ['literal', [-16, 0]], ['literal', [0, 0]]],
      'icon-allow-overlap': true, 'icon-ignore-placement': true,
    },
  },
  {
    id: 'aerodromes-model-flying',
    type: 'symbol',
    minzoom: 13,
    filter: ['==', ['get', 'kind'], 'model_flying'],
    layout: {
      'icon-image': MODEL_FLYING_IMAGE, 'icon-size': ACTIVITY_SIZE,
      'icon-offset': ['case', ['==', ['get', 'beside'], true], ['literal', [16, 0]], ['literal', [0, 0]]],
      'icon-allow-overlap': true, 'icon-ignore-placement': true,
    },
  },
] as const

/**
 * The layer spec for a renderer whose icon images are the 56 px files at pixelRatio 1 (native), while the spec is written for
 * web's 28 logical px (the same files at pixelRatio 2): icon-size halved and icon-offset doubled (offsets scale with the size),
 * so the symbols look and sit the same on both. Without it the native symbols were twice as big and overlapped each other
 * (parachute beside model ring) and the runway (windsock).
 */
export function forFullSizeImages<L extends { layout: Record<string, unknown> }>(layer: L): L {
  const half = (v: unknown): unknown => {
    if (typeof v === 'number') return v / 2
    // ['interpolate', ['linear'], ['zoom'], z0, v0, z1, v1, ...]: the outputs are at the odd positions from index 4
    if (Array.isArray(v) && v[0] === 'interpolate') return v.map((x, i) => (i >= 4 && i % 2 === 0 ? half(x) : x))
    return v
  }
  const double = (v: unknown): unknown => {
    if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number') return [v[0] * 2, v[1] * 2]
    if (Array.isArray(v) && v[0] === 'literal') return ['literal', double(v[1])]
    // ['case', cond, a, fallback]
    if (Array.isArray(v) && v[0] === 'case') return v.map((x, i) => (i >= 2 ? double(x) : x))
    return v
  }
  const layout = { ...layer.layout }
  if ('icon-size' in layout) layout['icon-size'] = half(layout['icon-size'])
  if ('icon-offset' in layout) layout['icon-offset'] = double(layout['icon-offset'])
  return { ...layer, layout }
}

type Pos = [number, number]
const isPos = (v: unknown): v is Pos => Array.isArray(v) && v.length >= 2 && typeof v[0] === 'number' && typeof v[1] === 'number'
const parsePos = (v: unknown): Pos | null => {
  if (typeof v === 'string') { try { v = JSON.parse(v) } catch { return null } }
  return isPos(v) ? [v[0], v[1]] : null
}

/**
 * The activity symbol points of an aerodromes collection: one point per flag, at the activity's own position, else the
 * aerodrome's free spot, else the aerodrome. `beside` marks two symbols that share a spot (drawn side by side).
 */
export function aerodromeActivityPoints(fc: { features: readonly { geometry: unknown; properties: Record<string, unknown> | null }[] } | null | undefined):
  { type: 'FeatureCollection'; features: { type: 'Feature'; geometry: { type: 'Point'; coordinates: Pos }; properties: { kind: string; icao: string; beside: boolean } }[] } {
  const features: { type: 'Feature'; geometry: { type: 'Point'; coordinates: Pos }; properties: { kind: string; icao: string; beside: boolean } }[] = []
  for (const f of fc?.features ?? []) {
    const p = f.properties
    if (!p || (p['parachuting'] !== true && p['model_flying'] !== true)) continue
    const g = f.geometry as { type?: string; coordinates?: unknown } | null
    const ad = g?.type === 'Point' && isPos(g.coordinates) ? [g.coordinates[0], g.coordinates[1]] as Pos : null
    const spot = parsePos(p['activity_at']) ?? ad
    const para = p['parachuting'] === true ? parsePos(p['parachuting_at']) ?? spot : null
    const model = p['model_flying'] === true ? parsePos(p['model_flying_at']) ?? spot : null
    const beside = !!para && !!model && para[0] === model[0] && para[1] === model[1]
    const icao = String(p['icao'] ?? '')
    if (para) features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: para }, properties: { kind: 'parachuting', icao, beside } })
    if (model) features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: model }, properties: { kind: 'model_flying', icao, beside } })
  }
  return { type: 'FeatureCollection', features }
}

/** Card badges for the activity flags (web and native). */
export function aerodromeActivityBadges(p: { parachuting?: unknown; model_flying?: unknown } | null | undefined): { key: string; label: string; title: string }[] {
  const out: { key: string; label: string; title: string }[] = []
  if (p?.parachuting === true) out.push({ key: 'para', label: 'Parachuting', title: 'Parachute jumping at or over this aerodrome: listen out on the frequency and keep clear of the drop zone.' })
  if (p?.model_flying === true) out.push({ key: 'model', label: 'Model flying', title: 'Model aircraft fly at or next to this aerodrome (up to about 400 ft or the published area limit).' })
  return out
}
