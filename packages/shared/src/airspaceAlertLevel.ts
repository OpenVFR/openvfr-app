/**
 * Per-category alert level for look-ahead airspace warnings.
 *
 *   alert  - full warning (red or yellow, by category)
 *   info   - quiet: a one-line blue chip, no card
 *   ignore - no look-ahead warning at all
 *
 * Entered / left notices are separate (their own on/off setting). Categories
 * that are dangerous to miss (restricted areas, class A) can be quietened to
 * `info` but never ignored.
 */

export type AirspaceCategory = 'restricted' | 'classA' | 'controlled' | 'classEF' | 'zones' | 'glider' | 'gliding' | 'model' | 'parachute' | 'activity'
import { DRONE_RULE_TYPE, GLIDING_SECTOR_TYPE, isClasslessControlled, isTemporaryReserved } from './airspaceColors'

export type AlertLevel = 'alert' | 'info' | 'ignore'
export type AirspaceAlertLevels = Record<AirspaceCategory, AlertLevel>

export const AIRSPACE_CATEGORIES: ReadonlyArray<{ key: AirspaceCategory; label: string; canIgnore: boolean }> = [
  { key: 'restricted', label: 'Restricted / danger / TRA / TSA', canIgnore: false },
  { key: 'classA',     label: 'Class A',                   canIgnore: false },
  { key: 'controlled', label: 'Class B / C / D, CTR, TMA', canIgnore: true },
  { key: 'classEF',    label: 'Class E / F',               canIgnore: true },
  { key: 'zones',      label: 'ATZ / RMZ / TMZ',           canIgnore: true },
  { key: 'glider',     label: 'Glider areas',              canIgnore: true },
  { key: 'gliding',    label: 'Gliding sectors',           canIgnore: true },
  { key: 'model',      label: 'Model flying areas',        canIgnore: true },
  { key: 'parachute',  label: 'Parachute drop zones',      canIgnore: false },
  { key: 'activity',   label: 'Nature reserves / low-flying / other', canIgnore: true },
]

export const DEFAULT_AIRSPACE_LEVELS: AirspaceAlertLevels = {
  restricted: 'alert',
  classA:     'alert',
  controlled: 'alert',
  classEF:    'ignore',
  zones:      'info',
  glider:     'info',
  // Large soaring sectors agreed with the ATS (a federation's file, 100+ of them): by default no look-ahead alert and no entered/left
  // notice for powered traffic; a glider pilot turns it up. The route profile and the pre-flight route check never include them (see
  // buildVirtualRadarProfile), whatever this level is.
  gliding:    'ignore',
  model:      'info',
  // A drop zone is a hazard to everyone and the data has no activity times: a (yellow) alert by default, never fully off.
  parachute:  'alert',
  activity:   'info',
}

const LEVELS: readonly AlertLevel[] = ['alert', 'info', 'ignore']
const isLevel = (v: unknown): v is AlertLevel => typeof v === 'string' && (LEVELS as readonly string[]).includes(v)

/** Category of an airspace from its display class and type. */
export function airspaceCategory(cls: string, type: string): AirspaceCategory {
  if (cls === 'R' || isTemporaryReserved(cls)) return 'restricted'   // TRA, and TSA treated the same
  if (cls === 'A') return 'classA'
  // controlled airspace whose class the source does not give (class = CTR/TMA/CTA): assume a clearance is needed
  if (cls === 'B' || cls === 'C' || cls === 'D' || isClasslessControlled(cls)) return 'controlled'
  if (cls === 'E' || cls === 'F') return 'classEF'
  if (['ATZ', 'RMZ', 'TMZ'].includes(cls) || ['ATZ', 'RMZ', 'TMZ'].includes(type)) return 'zones'
  if (type === GLIDING_SECTOR_TYPE) return 'gliding'          // a federation's soaring sector (class GLDR)
  if (cls === 'GLDR') return 'glider'
  if (cls === 'MODEL') return 'model'
  if (cls === 'PARA') return 'parachute'
  return 'activity'
}

/**
 * Default severity of an airspace alert or notice by display class, before the per-category level is applied: restricted /
 * danger / TRA / TSA and class A red; airspace that needs a clearance (B, C, D, and controlled airspace of unknown class)
 * yellow; everything else (E, F, zones, activity areas) blue. Shared by the web and native alert hooks.
 */
export function airspaceSeverity(cls: string): 'red' | 'yellow' | 'blue' {
  const cat = airspaceCategory(cls, '')
  if (cat === 'restricted' || cat === 'classA') return 'red'
  if (cat === 'controlled') return 'yellow'
  return 'blue'
}

/** Fill gaps with defaults and refuse `ignore` where it is not allowed. */
export function resolveAirspaceLevels(raw?: Partial<Record<string, unknown>> | null): AirspaceAlertLevels {
  const out = { ...DEFAULT_AIRSPACE_LEVELS }
  for (const c of AIRSPACE_CATEGORIES) {
    const v = raw?.[c.key]
    if (isLevel(v)) out[c.key] = v
    if (!c.canIgnore && out[c.key] === 'ignore') out[c.key] = 'info'
  }
  // 'activity' was one setting for glider and model areas; it is now two (and the sectors have their own). A stored choice carries over
  // to the two it covered, so nobody's warnings change on upgrade; the sectors keep their own default.
  const legacy = raw?.['activity']
  if (isLevel(legacy)) {
    if (!isLevel(raw?.['glider'])) out.glider = legacy
    if (!isLevel(raw?.['model'])) out.model = legacy
  }
  return out
}

const ALERT_SEVERITY: Record<AirspaceCategory, 'red' | 'yellow'> = {
  restricted: 'red', classA: 'red', controlled: 'yellow', classEF: 'yellow', zones: 'yellow', glider: 'yellow', gliding: 'yellow', model: 'yellow',
  parachute: 'yellow', activity: 'yellow',
}

/** The alert with its severity set by the category's level, or null to drop it. */
export function applyAirspaceLevel<T extends { cls: string; type: string; severity: 'red' | 'yellow' | 'blue' }>(
  alert: T,
  levels: AirspaceAlertLevels,
): T | null {
  if (alert.type === DRONE_RULE_TYPE) return null
  const cat = airspaceCategory(alert.cls, alert.type)
  const level = levels[cat]
  if (level === 'ignore') return null
  return { ...alert, severity: level === 'info' ? 'blue' : ALERT_SEVERITY[cat] }
}

/** Whether entered / left notices are given for an airspace. They have no per-category setting of their own, except that a category
 *  set to "ignore" for the large soaring sectors stays quiet here too (130 of them: a notice every few minutes over Skane). */
export function noticeWanted(cls: string, type: string, levels: AirspaceAlertLevels): boolean {
  if (type === DRONE_RULE_TYPE) return false
  return airspaceCategory(cls, type) !== 'gliding' || levels.gliding !== 'ignore'
}
