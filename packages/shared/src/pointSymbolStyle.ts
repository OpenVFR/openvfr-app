/**
 * Obstacles and landmarks on the 2D map: one real symbol per crowd, with a count badge, as aeronautical charts do (in
 * dense areas only the highest obstacle is drawn, with a group symbol). A lone church or mast is always its own symbol.
 * Obstacles are represented by the tallest one, with the highest top of the group as its label and a shade where the others
 * stand (never farther than 2 NM); landmarks by the one a pilot recognises best (symbol_groups.py).
 *
 * Who stands for a crowd comes with the data (openvfr-infra scripts/symbol_groups.py): `n<z>` on a feature means it is
 * drawn at zoom z and stands for that many; without it another one nearby does. So nothing is grouped on the device, a
 * group stays put while the map moves, and it works offline. `n15` is on every feature of a grouped file; a file without
 * it (not refreshed yet) draws every symbol. Zoomed in all are drawn: the data has n = 1 for every obstacle from zoom 12 and
 * every landmark from 14, and from zoom 16 no count is asked for.
 *
 * The features themselves are all still there: alerts, the profile and the MSA never look at these counts, and what needs
 * every feature in view (the 3D view) must read the source, not the rendered layer.
 */
import { OBSTACLE_COLORS } from './featureColors'
import { FT_PER_M, obstacleHeightExpression, obstacleLabelExpression } from './obstacleHeights'
import { OBSTRUCTION_VERTICAL_BUFFER_FT } from './obstructionPoints'

const FIRST_ZOOM = 8
const LAST_ZOOM = 15
const ZOOMS = Array.from({ length: LAST_ZOOM - FIRST_ZOOM + 1 }, (_, i) => FIRST_ZOOM + i)

const countAt = (z: number): unknown[] => ['to-number', ['get', `n${z}`], 0]
/** Per whole zoom level one plain condition: no `step` with conditions in it, which iOS has to convert. */
const perZoom = (cond: (z: number) => unknown[]): unknown[][] =>
  ZOOMS.map((z) => ['all', ...(z > FIRST_ZOOM ? [['>=', ['zoom'], z]] : []), ['<', ['zoom'], z + 1], cond(z)])

/**
 * Obstacles KNOWN to be lower than this (m) are not on the map yet below the given zoom: about 300 ft at zoom 8, 200 ft at 9
 * and 10. An unknown height always shows: "not on the map" must not be read as "low". Same figures as
 * OBSTACLE_MIN_HEIGHT_M in symbol_groups.py, which leaves the hidden ones out of the groups.
 */
export const OBSTACLE_MIN_HEIGHT_M: readonly { belowZoom: number; heightM: number }[] = [{ belowZoom: 9, heightM: 90 }, { belowZoom: 11, heightM: 60 }]
const HEIGHT = ['to-number', ['get', 'height_m'], 0]
const OBSTACLE_SHOWN: unknown[] = ['all', ...OBSTACLE_MIN_HEIGHT_M.map(({ belowZoom, heightM }) =>
  ['any', ['>=', ['zoom'], belowZoom], ['<=', HEIGHT, 0], ['>=', HEIGHT, heightM]])]

/** The symbols to draw at the current zoom. */
export const GROUP_SYMBOL_FILTER: unknown[] = [
  'any', ['!', ['has', `n${LAST_ZOOM}`]], ['>=', ['zoom'], LAST_ZOOM + 1], ...perZoom((z) => ['>', countAt(z), 0]),
]
/** Obstacle symbols: by group, and in a file without groups by height. */
export const OBSTACLE_SYMBOL_FILTER: unknown[] = ['all', OBSTACLE_SHOWN, GROUP_SYMBOL_FILTER]
/** Landmark symbols. Below zoom 10 only the distinctive ones, which the groups say: a file without groups has none there. */
export const LANDMARK_SYMBOL_FILTER: unknown[] = ['all', ['any', ['>=', ['zoom'], 10], ['has', `n${LAST_ZOOM}`]], GROUP_SYMBOL_FILTER]

/**
 * Soft shading under the obstacles that are NOT drawn themselves, at their true places: a symbol stands on the highest one,
 * and the ground where the others are must not look clear. Overlapping, they become the outline of the wind farm.
 */
export const OBSTACLE_AREA_FILTER: unknown[] = ['all', OBSTACLE_SHOWN, ['has', `n${LAST_ZOOM}`], ['any', ...perZoom((z) => ['==', countAt(z), 0])]]
export const OBSTACLE_AREA_PAINT: Record<string, unknown> = {
  'circle-color': OBSTACLE_COLORS.windTurbine,
  'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 7, 12, 11, 15, 14],
  'circle-blur': 0.8,
  // many overlap zoomed out: lighter there, so the map under a wind farm stays readable
  'circle-opacity': ['interpolate', ['linear'], ['zoom'], 8, 0.12, 10, 0.2, 12, 0.3],
}

/** Those that stand for more than themselves. */
export const GROUP_BADGE_FILTER: unknown[] = ['any', ...perZoom((z) => ['>', countAt(z), 1])]
/** The number on the badge. */
export const GROUP_COUNT_TEXT: unknown[] = [
  'step', ['zoom'], ['to-string', countAt(FIRST_ZOOM)], ...ZOOMS.slice(1).flatMap((z) => [z, ['to-string', countAt(z)]]),
]

/** The names of landmarks: only of the drawn ones. */
export const LANDMARK_NAME_FILTER: unknown[] = ['all', ['!=', ['get', 'name'], ''], GROUP_SYMBOL_FILTER]

const TALL_LABEL_M = 150
const LABEL_ZOOM = 10, DETAIL_ZOOM = 13
/** From this zoom obstacles have altitude labels. */
export const OBSTACLE_LABEL_MINZOOM = LABEL_ZOOM

/** The top altitude to compare the altimeter with, rounded UP (100 ft / 50 m): of the whole group. Without a known ground elevation the height, marked AGL. */
function roundedTop(z: number, unit: 'ft' | 'm'): unknown[] {
  const step = unit === 'm' ? 50 : 100, perFt = unit === 'm' ? 1 / FT_PER_M : 1, suffix = unit === 'm' ? ' m' : "'"
  const up = (ft: unknown) => ['to-string', ['*', step, ['ceil', ['/', ['*', ft, perFt], step]]]]
  const groupTop = ['to-number', ['get', `t${z}`], 0], elev = ['to-number', ['get', 'elevation_ft'], 0]
  const height = ['*', obstacleHeightExpression(), FT_PER_M]
  const mark = ['case', ['>', HEIGHT, 0], '', '~']
  return ['case',
    ['>', groupTop, 0], ['concat', ['case', ['==', ['get', `e${z}`], 1], '~', ''], up(groupTop), suffix],
    ['>', elev, 0], ['concat', mark, up(['+', elev, height]), suffix],
    ['concat', mark, up(height), `${suffix} AGL`]]
}

/** `symbol-sort-key` of the labels (lowest gets its room first): the highest top, so that where not all fit the highest is the one labelled. */
export const OBSTACLE_LABEL_SORT_KEY: unknown[] = ['*', -1, ['+', ['to-number', ['get', 'elevation_ft'], 0], ['*', obstacleHeightExpression(), FT_PER_M]]]

/** Map label of an obstacle: a group's highest top (rounded up); a single one the same while zoomed out (below zoom 12 only from 150 m), then its exact figures. */
export function obstacleMapLabel(unit: 'ft' | 'm' = 'ft'): unknown[] {
  const at = (z: number) => ['case', ['>', countAt(z), 1], roundedTop(z, unit),
    z >= DETAIL_ZOOM ? obstacleLabelExpression(unit) : z >= 12 ? roundedTop(z, unit) : ['case', ['>=', HEIGHT, TALL_LABEL_M], roundedTop(z, unit), '']]
  const zooms = ZOOMS.filter((z) => z >= LABEL_ZOOM)
  return ['step', ['zoom'], at(LABEL_ZOOM), ...zooms.slice(1).flatMap((z) => [z, at(z)]), LAST_ZOOM + 1, obstacleLabelExpression(unit)]
}

/** How many the drawn feature stands for at this zoom (1 = itself). */
export function groupCount(props: Record<string, unknown> | null | undefined, zoom: number): number {
  const z = Math.max(FIRST_ZOOM, Math.floor(zoom))
  return z > LAST_ZOOM ? 1 : Math.max(1, Number(props?.[`n${z}`]) || 1)
}

// ── In flight: which obstacles matter at the own altitude ──
/** Red: the top is above the aircraft or less than this below it (the obstacle alert's own margin). */
export const HAZARD_RED_FT = OBSTRUCTION_VERTICAL_BUFFER_FT
/** Amber: less than this below the aircraft. */
export const HAZARD_AMBER_FT = 1000
const HAZARD_MIN_KTS = 30
export const HAZARD_RED = '#dc2626', HAZARD_AMBER = '#f59e0b'

const ownTop = ['+', ['to-number', ['get', 'elevation_ft'], 0], ['*', obstacleHeightExpression(), FT_PER_M]]
const topAt = (z: number): unknown[] => ['case', ['>', ['to-number', ['get', `t${z}`], 0], 0], ['to-number', ['get', `t${z}`], 0], ownTop]

/** The drawn obstacles whose top (a group's highest) is less than HAZARD_AMBER_FT below `altFt`; none without an altitude. */
export function hazardFilter(altFt: number | null): unknown[] {
  if (altFt == null) return ['==', ['literal', 0], 1]
  const near = altFt - HAZARD_AMBER_FT
  return ['all', OBSTACLE_SYMBOL_FILTER, ['any', ...perZoom((z) => ['>', topAt(z), near]), ['all', ['>=', ['zoom'], LAST_ZOOM + 1], ['>', ownTop, near]]]]
}
/** A disc behind the symbol: red or amber. */
export function hazardPaint(altFt: number | null): Record<string, unknown> {
  const colour = (top: unknown) => ['case', ['>', top, (altFt ?? 0) - HAZARD_RED_FT], HAZARD_RED, HAZARD_AMBER]
  return {
    'circle-color': ['step', ['zoom'], colour(topAt(FIRST_ZOOM)), ...ZOOMS.slice(1).flatMap((z) => [z, colour(topAt(z))]), LAST_ZOOM + 1, colour(ownTop)],
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 10, 13, 13, 15, 16],
    'circle-opacity': 0.75,
    'circle-stroke-color': '#ffffff',
    'circle-stroke-width': 1,
  }
}

/**
 * The altitude the colours are worked out for: in steps of 100 ft (rounded down, so the margin is never overstated), changed
 * only when the aircraft has clearly left the step, so that a level flight on a step's edge does not repaint the map with every
 * fix. Null (no colours) without an altitude and below 30 kt, like the obstacle alert.
 */
export function hazardAltitude(prev: number | null, altFt: number | null | undefined, speedKts: number | null | undefined): number | null {
  if (altFt == null || !Number.isFinite(altFt) || !((speedKts ?? 0) >= HAZARD_MIN_KTS)) return null
  if (prev != null && altFt >= prev - 20 && altFt < prev + 120) return prev
  return Math.floor(altFt / 100) * 100
}

/** Card row of a symbol that stands for more than itself: the card is about one of them, and must say so. */
export function groupRows(count: number | undefined, kind: 'obstacle' | 'landmark'): { label: string; value: string }[] {
  if (!count || count < 2) return []
  return [{ label: 'Group', value: kind === 'obstacle' ? `tallest of ${count} obstacles here` : `${count} landmarks here, zoom in for all` }]
}

/** The highest top (ft AMSL) in the drawn obstacle's group when another member reaches higher than it, else undefined. */
export function groupTop(props: Record<string, unknown> | null | undefined, zoom: number): { ft: number; estimated: boolean } | undefined {
  const z = Math.max(FIRST_ZOOM, Math.floor(zoom)), ft = z > LAST_ZOOM ? 0 : Number(props?.[`t${z}`]) || 0
  return ft > 0 ? { ft, estimated: Number(props?.[`e${z}`]) === 1 } : undefined
}

/** The zoom a tap on a group goes to: the first one at which it stands for clearly fewer (half), so the tap shows something new. */
export function groupSplitZoom(props: Record<string, unknown> | null | undefined, zoom: number): number {
  const now = groupCount(props, zoom)
  for (let z = Math.max(FIRST_ZOOM, Math.floor(zoom)) + 1; z <= LAST_ZOOM; z++) if (groupCount(props, z) <= now / 2) return z
  return LAST_ZOOM + 1
}

export const BADGE_FILL = '#1f2937'
/** The badge sits on the symbol's upper right shoulder. `offsetPx` follows the icon size of the platform. */
export function badgeLayers(offsetPx: number): { circle: Record<string, unknown>; text: { layout: Record<string, unknown>; paint: Record<string, unknown> } } {
  const translate = [offsetPx, -offsetPx]
  return {
    circle: {
      'circle-radius': ['step', ['zoom'], 6.5, 12, 7],
      'circle-color': BADGE_FILL,
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': 1,
      'circle-translate': translate,
    },
    text: {
      layout: {
        'text-field': GROUP_COUNT_TEXT,
        'text-font': ['Noto Sans Medium'],
        'text-size': 9,
        'text-allow-overlap': true,
        'text-ignore-placement': true,
      },
      paint: { 'text-color': '#ffffff', 'text-translate': translate },
    },
  }
}

/**
 * An opacity value with the given kinds hidden and the others left as they were. `original` is a paint value of these
 * layers: unset (= 1), a number, or a zoom interpolation, which must stay outermost (MapLibre allows `zoom` nowhere else),
 * so there the kinds are hidden in each of its outputs.
 */
export function opacityWithoutKinds(original: unknown, kinds: readonly string[]): unknown[] {
  const hide = (v: unknown) => ['case', ['in', ['get', 'kind'], ['literal', [...kinds]]], 0, v]
  if (Array.isArray(original) && original[0] === 'interpolate') return original.map((v, i) => (i >= 4 && i % 2 === 0 ? hide(v) : v))
  return hide(original ?? 1)
}
