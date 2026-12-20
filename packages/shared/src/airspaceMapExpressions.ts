/**
 * MapLibre filter and label expressions for the airspace layers, shared by the web style (apps/web map-style.ts) and the
 * native map (apps/native AviationMap.tsx) so both draw the same features with the same text.
 *
 * Native constraints apply to everything here (see AGENTS.md): no compound condition (`!`, `all`, `any`) inside a
 * multi-branch `case` in a layout/paint value (iOS), and no data-driven colours. Filters may use compound conditions.
 */
import { CLASSLESS_CONTROLLED_TYPES, CONTROLLED_LAYER_CLASSES, ZONE_TYPES } from './airspaceColors'

/** The two kinds of controlled-airspace layer set: 'ctr' = control zones, 'tma' = every other controlled polygon (TMA, CTA, ...). */
export type ControlledKind = 'ctr' | 'tma'

/** Types never drawn on the controlled layers: zones inside class G have their own layers, FIR/UIR are not drawn, type D
 *  (danger area, filed under class D) goes to the restricted layers. */
export const NON_CONTROLLED_TYPES: readonly string[] = [...ZONE_TYPES, 'FIR', 'UIR', 'D']

/** Which controlled polygons a kind's layers draw, by type only (combine with a class filter). */
export function controlledKindFilter(kind: ControlledKind): unknown[] {
  return kind === 'ctr'
    ? ['==', ['get', 'type'], 'CTR']
    : ['all', ['!=', ['get', 'type'], 'CTR'], ['!', ['in', ['get', 'type'], ['literal', [...NON_CONTROLLED_TYPES]]]]]
}

/** Filter for one kind's controlled-airspace layers: ICAO A-F and controlled airspace of unknown class. */
export function controlledFilter(kind: ControlledKind): unknown[] {
  return ['all', ['in', ['get', 'class'], ['literal', [...CONTROLLED_LAYER_CLASSES]]], controlledKindFilter(kind)]
}

/** Class filter for controlled airspace of unknown class (class = its type). */
export const CLASSLESS_CONTROLLED_FILTER: unknown[] = ['in', ['get', 'class'], ['literal', [...CLASSLESS_CONTROLLED_TYPES]]]

/**
 * Controlled-airspace label along the boundary: class (CTRs prefixed "CTR") and the vertical limits, e.g. "CTR D SFC-2000",
 * "C 1500-FL095". Without a class: "CTR unknown class SFC-2000". `match`, not `case`, so iOS reads it.
 */
export const AIRSPACE_LABEL_TEXT_FIELD: unknown[] = [
  'concat',
  ['match', ['get', 'class'],
    // one plain label per branch (no array labels): the simplest form for the iOS expression conversion
    ...CLASSLESS_CONTROLLED_TYPES.flatMap((t) => [t, ['concat', ['get', 'type'], ' unknown class']]),
    ['match', ['get', 'type'], 'CTR', ['concat', 'CTR ', ['get', 'class']], ['get', 'class']]],
  ' ',
  ['get', 'lower'],
  '-',
  ['get', 'upper'],
]
