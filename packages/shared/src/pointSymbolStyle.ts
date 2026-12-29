/**
 * Obstacles and landmarks on the 2D map: one real symbol per crowd OF THE SAME KIND, with a count badge, as aeronautical
 * charts do (in dense areas only the highest obstacle is drawn, with a group symbol). A mast never disappears in a wind
 * turbine, a church never in a mast, and a lone one is always its own symbol.
 *
 * Who stands for a crowd comes with the data, so nothing is grouped on the device, a group stays put while the map moves,
 * and it works offline. The properties of a grouped file, per whole zoom level z from 8 to 15 (also in docs/architecture.md):
 *   n<z>  the feature is drawn at zoom z and stands for this many, itself included. Missing: it is not drawn there, another
 *         one stands for it or it does not show at that zoom yet. `n15` is on every feature: a file without it is not grouped,
 *         and every symbol is drawn.
 *   t<z>  obstacles only: the highest top of the group (ft AMSL), when another member reaches higher than the drawn one.
 *   e<z>  1 when that top rests on an estimated height.
 * Obstacles are represented by the tallest one of the kind, never farther than 2 NM from it; ones known to be lower than
 * OBSTACLE_MIN_HEIGHT_M only count in a group at the zooms where they have no symbol of their own. Landmarks are represented by the highest one known to
 * be 60 m or higher, else by a named one. Zoomed in all are drawn (n = 1): obstacles from zoom 12, landmarks from 14.
 *
 * The features themselves are all still there: alerts, the profile and the MSA never look at these counts, and what needs
 * every feature in view (the 3D view) must read the source, not the rendered layer.
 */
import { GROUP_BADGE_COLORS } from './featureColors'
import { FT_PER_M, obstacleHeightExpression, obstacleLabelExpression } from './obstacleHeights'
import { OBSTRUCTION_MIN_SPEED_KTS, OBSTRUCTION_VERTICAL_BUFFER_FT } from './obstructionPoints'

const FIRST_ZOOM = 8
const LAST_ZOOM = 15
/** Obstacles and landmarks are on the map from this zoom ... */
export const POINT_SYMBOL_MINZOOM = FIRST_ZOOM
/** ... landmarks below this one only the distinctive ones, and the display tiles hold only those there. */
export const LANDMARK_FULL_ZOOM = 10
const ZOOMS = Array.from({ length: LAST_ZOOM - FIRST_ZOOM + 1 }, (_, i) => FIRST_ZOOM + i)

const countAt = (z: number): unknown[] => ['to-number', ['get', `n${z}`], 0]
/** Per whole zoom level one plain condition: no `step` with conditions in it, which iOS has to convert. */
const perZoom = (cond: (z: number) => unknown[]): unknown[][] =>
  ZOOMS.map((z) => ['all', ...(z > FIRST_ZOOM ? [['>=', ['zoom'], z]] : []), ['<', ['zoom'], z + 1], cond(z)])

/**
 * Obstacles KNOWN to be lower than this (m) have no symbol of their own below the given zoom: about 300 ft at zoom 8, 200 ft at 9.
 * They still count in a group near them (the data does that, with the same figures). From zoom 10 every obstacle is drawn or
 * counted: hidden there, small turbines vanished and a group's number changed for no reason a pilot could see. An unknown height
 * always shows: "not on the map" must not be read as "low".
 */
export const OBSTACLE_MIN_HEIGHT_M: readonly { belowZoom: number; heightM: number }[] = [{ belowZoom: 9, heightM: 90 }, { belowZoom: 10, heightM: 60 }]
const HEIGHT = ['to-number', ['get', 'height_m'], 0]
const OBSTACLE_SHOWN: unknown[] = ['all', ...OBSTACLE_MIN_HEIGHT_M.map(({ belowZoom, heightM }) =>
  ['any', ['>=', ['zoom'], belowZoom], ['<=', HEIGHT, 0], ['>=', HEIGHT, heightM]])]

/** The symbols to draw at the current zoom. */
export const GROUP_SYMBOL_FILTER: unknown[] = [
  'any', ['!', ['has', `n${LAST_ZOOM}`]], ['>=', ['zoom'], LAST_ZOOM + 1], ...perZoom((z) => ['>', countAt(z), 0]),
]
/** Obstacle symbols: by group, and in a file without groups by height. */
export const OBSTACLE_SYMBOL_FILTER: unknown[] = ['all', OBSTACLE_SHOWN, GROUP_SYMBOL_FILTER]
/** Landmark symbols. Below LANDMARK_FULL_ZOOM only the distinctive ones, which the groups say: a file without groups has none there. */
export const LANDMARK_SYMBOL_FILTER: unknown[] = ['all', ['any', ['>=', ['zoom'], LANDMARK_FULL_ZOOM], ['has', `n${LAST_ZOOM}`]], GROUP_SYMBOL_FILTER]

/** Those that stand for more than themselves. */
export const GROUP_BADGE_FILTER: unknown[] = ['any', ...perZoom((z) => ['>', countAt(z), 1])]
/** The number on the badge. */
export const GROUP_COUNT_TEXT: unknown[] = [
  'step', ['zoom'], ['to-string', countAt(FIRST_ZOOM)], ...ZOOMS.slice(1).flatMap((z) => [z, ['to-string', countAt(z)]]),
]

/** `symbol-sort-key` of the landmark symbols (the highest is drawn on top): where different kinds touch, one known to be 60 m or higher, else the one
 *  easiest to recognise from the air. */
export const LANDMARK_SORT_KEY: unknown[] = ['case', ['>=', HEIGHT, 60], 7,
  ['match', ['get', 'kind'], 'lighthouse', 6, 'water_tower', 5, 'windmill', 4, 'church', 3, 'chimney', 2, 1]]

/** The names of landmarks: only of the drawn ones. */
export const LANDMARK_NAME_FILTER: unknown[] = ['all', ['!=', ['get', 'name'], ''], GROUP_SYMBOL_FILTER]

const GROUND = ['to-number', ['get', 'elevation_ft'], 0]
/** The obstacle's own height above the ground in ft (an unknown one by its estimate). */
const OWN_HEIGHT_FT = ['*', obstacleHeightExpression(), FT_PER_M]
/** Its own top AMSL, for the label, the label order and the hazard colours. The ground elevation is 0 at sea level and also
 *  where it is not known: each use says what it does then. */
const OWN_TOP_FT = ['+', GROUND, OWN_HEIGHT_FT]
/** Highest top of the group at a zoom, 0 when no member is higher than the drawn one. */
const groupTopFt = (z: number): unknown[] => ['to-number', ['get', `t${z}`], 0]

const TALL_LABEL_M = 150
const LABEL_ZOOM = 10, DETAIL_ZOOM = 13
/** From this zoom obstacles have altitude labels. */
export const OBSTACLE_LABEL_MINZOOM = LABEL_ZOOM

/** The top altitude to compare the altimeter with, rounded UP (100 ft / 50 m): of the whole group. Without a known ground elevation the height, marked AGL. */
function roundedTop(z: number, unit: 'ft' | 'm'): unknown[] {
  const step = unit === 'm' ? 50 : 100, perFt = unit === 'm' ? 1 / FT_PER_M : 1, suffix = unit === 'm' ? ' m' : "'"
  const up = (ft: unknown) => ['to-string', ['*', step, ['ceil', ['/', ['*', ft, perFt], step]]]]
  const mark = ['case', ['>', HEIGHT, 0], '', '~']
  return ['case',
    ['>', groupTopFt(z), 0], ['concat', ['case', ['==', ['get', `e${z}`], 1], '~', ''], up(groupTopFt(z)), suffix],
    ['>', GROUND, 0], ['concat', mark, up(OWN_TOP_FT), suffix],
    ['concat', mark, up(OWN_HEIGHT_FT), `${suffix} AGL`]]
}

/** `symbol-sort-key` of the labels (lowest gets its room first): by the top the label shows, so that where not all fit the highest is the one labelled. */
export const OBSTACLE_LABEL_SORT_KEY: unknown[] = (() => {
  const at = (z: number) => ['*', -1, ['case', ['>', groupTopFt(z), 0], groupTopFt(z), OWN_TOP_FT]]
  return ['step', ['zoom'], at(FIRST_ZOOM), ...ZOOMS.slice(1).flatMap((z) => [z, at(z)]), LAST_ZOOM + 1, ['*', -1, OWN_TOP_FT]]
})()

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

/** Always / never true, by a property: iOS turns a comparison of two constants into the old filter syntax and then drops the
 *  whole filter, so that every obstacle was in red (see iosUnsafeFilterConditions). */
const NO_KIND = 'no-such-kind'
const ALWAYS: unknown[] = ['!=', ['get', 'kind'], NO_KIND]
const NEVER: unknown[] = ['==', ['get', 'kind'], NO_KIND]

/** What the colours are worked out for: own altitude and the ground under the aircraft (null = not known), ft AMSL. */
export interface HazardLevel { altFt: number; groundFt: number | null }

/**
 * "The obstacle's top (or its group's highest) is above `limitFt`", at a zoom (null: past the groups). An obstacle without a known
 * ground elevation stands on the ground under the aircraft, like in the obstacle alert (obstructionTipFt); without that either,
 * `unknown` is the answer.
 */
function topAbove(z: number | null, limitFt: number, groundFt: number | null, unknown: boolean): unknown[] {
  const own = ['any',
    ['all', ['>', GROUND, 0], ['>', OWN_TOP_FT, limitFt]],
    ['all', ['<=', GROUND, 0], groundFt == null ? (unknown ? ALWAYS : NEVER) : ['>', ['+', groundFt, OWN_HEIGHT_FT], limitFt]]]
  return z == null ? own : ['any', ['>', groupTopFt(z), limitFt], own]
}

/** The drawn obstacles whose top is less than HAZARD_AMBER_FT below the aircraft or not known at all; none without a level. */
export function hazardFilter(level: HazardLevel | null): unknown[] {
  if (!level) return NEVER
  const near = level.altFt - HAZARD_AMBER_FT
  return ['all', OBSTACLE_SYMBOL_FILTER, ['any',
    ...perZoom((z) => topAbove(z, near, level.groundFt, true)),
    ['all', ['>=', ['zoom'], LAST_ZOOM + 1], topAbove(null, near, level.groundFt, true)]]]
}
/** The warning pictures (HAZARD_IMAGES in hazardIcon.ts): `<this>-red` / `<this>-amber`. */
const HAZARD_KIND_IMAGE: unknown[] = ['match', ['get', 'kind'],
  'wind_turbine', 'obs-wind-turbine', 'tower', 'obs-tower', 'chimney', 'obs-chimney', 'building', 'obs-building', 'water_tower', 'obs-water-tower', 'obs-other']
/** `icon-image` of the warning symbol, which lies over the normal one: the obstacle itself in red or amber. No disc or ring: that reads as a NOTAM. */
export function hazardIconImage(level: HazardLevel | null): unknown[] {
  // one condition per `case`: see iosSafeExpression
  const image = (z: number | null) => ['concat', HAZARD_KIND_IMAGE,
    ['case', topAbove(z, (level?.altFt ?? 0) - HAZARD_RED_FT, level?.groundFt ?? null, false), '-red', '-amber']]
  return ['step', ['zoom'], image(FIRST_ZOOM), ...ZOOMS.slice(1).flatMap((z) => [z, image(z)]), LAST_ZOOM + 1, image(null)]
}

const GROUND_STEP_FT = 200
/**
 * The level the colours are worked out for: the altitude in steps of 100 ft and never above the aircraft, the ground in steps of
 * 200 ft and never below it, so that the clearance is never overstated. The step only changes when the aircraft is below it or
 * clearly above it, so that a level flight on a step's edge does not repaint the map with every fix. Null (no colours) for a fix
 * without altitude or speed and below the obstacle alert's own speed limit. Returns `prev` itself while nothing changes.
 */
export function hazardLevel(
  prev: HazardLevel | null,
  fix: { altFt: number; speedKts: number; noAlt?: boolean; noSpeed?: boolean } | null | undefined,
  terrainFt: number | null | undefined,
): HazardLevel | null {
  if (!fix || fix.noAlt || fix.noSpeed || !Number.isFinite(fix.altFt) || !(fix.speedKts >= OBSTRUCTION_MIN_SPEED_KTS)) return null
  const altFt = prev && fix.altFt >= prev.altFt && fix.altFt < prev.altFt + 120 ? prev.altFt : Math.floor(fix.altFt / 100) * 100
  const groundFt = terrainFt == null || !Number.isFinite(terrainFt) ? null : Math.ceil(Math.max(0, terrainFt) / GROUND_STEP_FT) * GROUND_STEP_FT
  return prev && prev.altFt === altFt && prev.groundFt === groundFt ? prev : { altFt, groundFt }
}

/** What a tapped symbol stands for, put on the feature handed to the card (key GROUP_INFO_KEY: no name the data uses). */
export interface GroupInfo { count: number; top?: { ft: number; estimated: boolean } }
export const GROUP_INFO_KEY = '_openvfrGroup'

/** Card row of a symbol that stands for more than itself: the card is about one of them, and must say so. */
export function groupRows(count: number | undefined, kind: 'obstacle' | 'landmark'): { label: string; value: string }[] {
  if (!count || count < 2) return []
  return [{ label: 'Group', value: kind === 'obstacle' ? `tallest of ${count} of this type here` : `${count} of this type here, zoom in for all` }]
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

/** The badge sits on the symbol's upper right shoulder. `offsetPx` follows the icon size of the platform. */
export function badgeLayers(offsetPx: number): { circle: Record<string, unknown>; text: { layout: Record<string, unknown>; paint: Record<string, unknown> } } {
  const translate = [offsetPx, -offsetPx]
  return {
    circle: {
      'circle-radius': ['step', ['zoom'], 6.5, 12, 7],
      'circle-color': GROUP_BADGE_COLORS.fill,
      'circle-stroke-color': GROUP_BADGE_COLORS.stroke,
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
      paint: { 'text-color': GROUP_BADGE_COLORS.text, 'text-translate': translate },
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
