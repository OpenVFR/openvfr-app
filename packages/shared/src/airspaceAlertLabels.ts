/**
 * Badge texts for airspace alerts and entered/left notices in the notification centre, from the display class and raw type
 * (see AGENTS.md: class vs type). Shared by web and native NotificationCenter.
 */
import { isClasslessControlled } from './airspaceColors'

const CLS_LABEL: Record<string, string> = {
  A: 'Class A', B: 'Class B', C: 'Class C', D: 'Class D',
  E: 'Class E', G: 'Class G', R: 'Restricted', TRA: 'TRA', TSA: 'TSA',
  CTR: 'CTR', GLDR: 'Glider', MODEL: 'Model', PARA: 'Parachuting', NRA: 'Nature reserve', LFA: 'Low-flying area', RMZ: 'RMZ', ATZ: 'ATZ',
}

/** Short badge for an entered/left notice: "Class C", "Restricted", "CTR, unknown class". */
export function airspaceNoticeBadge(cls: string, type: string): string {
  if (isClasslessControlled(cls)) return `${type || cls}, unknown class`
  return CLS_LABEL[cls] ?? CLS_LABEL[type] ?? (cls || type)
}

/** Upper-case badge for a look-ahead / inside alert: "RESTRICTED", "CLASS C", "CTR D", "CTR UNKNOWN CLASS". */
export function airspaceAlertBadge(a: { cls: string; type: string }): string {
  if (a.cls === 'R')   return a.type === 'D' ? 'DANGER' : a.type === 'P' ? 'PROHIBITED' : 'RESTRICTED'
  if (a.cls === 'TRA') return 'TEMP RESERVED'
  if (a.cls === 'TSA') return 'TEMP SEGREGATED'
  if (isClasslessControlled(a.cls)) return `${a.type || a.cls} UNKNOWN CLASS`
  if (/^[A-F]$/.test(a.cls) && a.type !== 'CTR') return `CLASS ${a.cls}`
  if (a.type === 'ATZ') return 'ATZ'
  if (a.type === 'RMZ') return 'RMZ'
  if (a.type === 'CTR') return `CTR ${a.cls}`
  if (a.cls === 'GLDR') return 'GLIDER AREA'
  if (a.cls === 'MODEL') return 'MODEL FLYING'
  if (a.cls === 'PARA') return 'PARACHUTING'
  if (a.cls === 'NRA') return 'NATURE RESERVE'
  if (a.cls === 'LFA') return 'LOW-FLYING AREA'
  return a.cls || a.type
}
