/**
 * The words of the pre-flight warnings, in one place.
 *
 * `computeWarnings` decides WHAT is wrong and records it as a code plus parameters (`PreflightWarningItem`); `formatPreflightWarning`
 * is the only function that turns that into the English `title` and `detail` the cards show. A translation, or a different wording,
 * replaces this one function; nothing else in the check builds a sentence. Every warning keeps its `params`, so a client may format
 * it itself.
 */

import type { AssistantReview } from './types'
import { assistantReviewLabel } from './types'
import { fmtNotamDate, type NotamItem } from './fetchNotam'
import { notamTitle } from './notamQCode'
import { fmtListAge } from './notamAvailability'
import { notamSummary } from './preflightNotams'
import { closureWhen, type AerodromeClosure } from './aerodromeClosure'
import type { TafPeriodKind } from './parseTaf'
import type { RunwayClosure } from './runwayClosure'
import type { RunwayOp } from './runwayDistances'
import { fmtUtcDayClock } from './notamValidity'
import { daylightText, type DaylightIssue } from './daylight'
import type { PreflightWarning, WarningFix, WarningLevel } from './preflightWarnings'
import { countryName } from './preflightPrompts'
import { NOTAM_MAP_HORIZON_MS } from './notamMapLayers'
import { fmtUtcDayClock } from './notamValidity'
import { formatNumber } from './formatNumber'
import { isClasslessControlled } from './airspaceColors'

/** Parameters per warning code. Numbers are raw values (rounding for display happens in the formatter, as before). */
export interface WarningParamsByCode {
  'terrain-unavailable': { hasMsa: boolean }
  'route-data-unavailable': { airspace: boolean; obstacles: boolean; countries?: readonly string[] }
  'aerodromes-unavailable': Record<string, never>
  'notams-unavailable': { reason: string }
  'notams-window': { fromMs: number; planned: boolean }
  'aircraft-profile-missing': Record<string, never>
  'aircraft-assistant-review': { review: AssistantReview }
  'route-assistant-review': { review: AssistantReview }
  'water-beyond-glide': {
    sea: boolean; name: string | null; maxFromLandNm: number; atNm: number; beyondGlideNm: number; altFt: number; glideRangeNm: number
    glideRatio: number; glideAssumed: boolean; windFromDeg: number | null; windKts: number | null; driftNm: number | null
    neededFt: number | null
    /** Height to climb to (the needed height, when the aircraft can reach it), else null. */
    climbToFt: number | null
  }
  'airspace-equipment': { bandClass: string; bandType: string; name: string; lacks: 'transponder' | 'radio'; plannedFt: number; lowerFt: number; upperFt: number }
  'airspace-penetration': { bandClass: string; bandType: string; name: string; plannedFt: number; lowerFt: number; upperFt: number }
  'notam-airspace': { notam: NotamItem; alongNm: number; plannedFt: number }
  'aerodrome-closed': {
    icao: string; roles: string[]; closure: AerodromeClosure
    /** Start of the time looked at: clock times are written relative to its day. */
    fromMs: number
  }
  'outside-daylight': Pick<DaylightIssue, 'name' | 'role' | 'atMs' | 'event' | 'eventMs' | 'civilMs' | 'night'>
  'closures-unavailable': {
    /** No list at all. */
    missing: string[]
    /** Checked with an older list, because the latest request failed. */
    stale: { icao: string; fetchedAtMs: number }[]
    nowMs: number
    /** The server cannot look at the planned time. */
    noWindow: boolean
  }
  'below-msa': { fromName: string; toName: string; plannedFt: number; requiredFt: number; terrainClearanceFt: number; abeamNm: number; obstacleClearanceFt: number }
  'airfield-proximity': { label: string; lateralNm: number; distNm: number; plannedFt: number; elevationFt: number }
  'fuel-insufficient': { hop: { from: string; to: string } | null; requiredL: number; availableL: number }
  'fuel-tight': { hop: { from: string; to: string } | null; requiredL: number; availableL: number }
  'crosswind': {
    icao: string; role: string; windText: string; crosswindKt: number; runway: string; limitKt: number
    /** The wind is from the TAF for the planned time; null / absent = the current report. */
    forecast?: { atMs: number; nowMs: number; kind: TafPeriodKind | null } | null
  }
  /** Planned uses no report or forecast covers. */
  'crosswind-unchecked': { uses: { icao: string; atMs: number }[]; nowMs: number }
  'runway-closed': {
    icao: string; roles: string[]; closure: RunwayClosure; fromMs: number
    /** The data has the aerodrome's runways: else it is not known whether another one is open. */
    othersKnown: boolean
  }
  /** Every known runway is closed for `ops`. */
  'no-open-runway': { icao: string; roles: string[]; ops: RunwayOp[]; closures: RunwayClosure[]; fromMs: number }
  'runway-short': {
    op: 'takeoff' | 'landing'; icao: string; role: string; requiredM: number; tempC: number | null; safety: number
    /** `tempC` is measured now, the aircraft is there later. */
    tempIsNow?: boolean
    runway: {
      designator: string | null; lengthM: number; surface: string; paved: boolean
      /** Distance compared with requiredM: the end's TORA / LDA, else the strip value, else the length (absent = lengthM). */
      availableM?: number
      /** 'TORA' / 'LDA' when availableM is a declared distance, null for the plain length. */
      distanceKind?: 'TORA' | 'LDA' | null
      /** Runway end availableM is for, when it is an end's own value. */
      end?: string | null
    }
  }
}

export type WarningCode = keyof WarningParamsByCode

/** A warning before it is worded. */
export type PreflightWarningItem = {
  [C in WarningCode]: {
    level: WarningLevel
    code: C
    params: WarningParamsByCode[C]
    fix?: WarningFix
    focusNm?: number
    legIndex?: number
  }
}[WarningCode]


function classLabel(cls: string, type: string): string {
  if (isClasslessControlled(cls)) return `${type || cls} (unknown class)`
  return /^[A-F]$/.test(cls)
    ? (type === 'CTR' ? `Class ${cls} CTR` : `Class ${cls}`)
    : cls === 'R' ? 'Restricted / danger area'
    : cls === 'TRA' || cls === 'TSA' ? cls
    : (type || cls)
}

const hopLabel = (hop: { from: string; to: string } | null) => (hop ? ` (${hop.from} → ${hop.to})` : '')

const runwayNames = (c: RunwayClosure) => (c.runways.length > 0 ? `runway ${c.runways.join(', ')}` : 'a runway')
const forOps = (ops: readonly RunwayOp[]) => (ops.length === 1 ? (ops[0] === 'landing' ? ' for landing' : ' for take-off') : '')
const runwayNotam = (c: RunwayClosure, fromMs: number) => `${closureWhen(c.closure, fromMs)}. NOTAM ${c.closure.notam.id}: ${notamSummary(c.closure.notam)}`
const TAF_GROUP: Partial<Record<TafPeriodKind, string>> = { TEMPO: ' at times (TEMPO)', PROB30: ' possible (PROB30)', PROB40: ' possible (PROB40)' }

type Words = { title: string; detail: string }

/** "31 Dec 08:30Z to 16:00Z (estimated). " with what is known; '' without dates. */
function notamTimes(n: NotamItem): string {
  const from = fmtNotamDate(n.effective), to = fmtNotamDate(n.expires)
  if (!from && !to) return ''
  return `${from ?? '?'} to ${to ?? 'further notice'}${to && n.icao?.estimated ? ' (estimated end)' : ''}${n.icao?.schedule ? `, ${n.icao.schedule}` : ''}. `
}

const WORDS: { [C in WarningCode]: (p: WarningParamsByCode[C]) => Words } = {
  'terrain-unavailable': p => ({
    title: 'Terrain data unavailable',
    detail: p.hasMsa
      ? 'No elevation data for this route: the Minimum Safe Altitude check uses the terrain maximum grid (highest terrain per ~460 m cell, so conservative) and airspace limits given above ground (AGL) are checked at their raw height.'
      : 'No elevation data for this route: the Minimum Safe Altitude check was skipped and airspace limits given above ground (AGL) are checked at their raw height.',
  }),
  'route-data-unavailable': p => {
    const what = [p.airspace && 'airspace', p.obstacles && 'obstacles and landmarks'].filter(Boolean).join(' and ')
    const where = p.countries?.length ? ` for ${p.countries.map(countryName).join(', ')}` : ''
    return {
      title: `Route data unavailable: ${what}${where}`,
      detail: `The ${what} file${where} could not be loaded, so ${p.airspace ? 'airspace' : ''}${p.airspace && p.obstacles ? ' and ' : ''}${p.obstacles ? 'obstacle clearance' : ''} was not checked${where ? ' there' : ''}. Check the connection or download the area for offline use.`,
    }
  },
  'aerodromes-unavailable': () => ({ title: 'Aerodrome data unavailable', detail: 'Airfield proximity was not checked.' }),
  'notams-unavailable': p => ({ title: 'NOTAM restricted areas not checked', detail: p.reason }),
  'notams-window': p => ({
    title: p.planned ? 'NOTAM areas checked for the planned take-off' : 'NOTAM areas checked for now only',
    detail: p.planned
      ? `Restricted areas created by NOTAM were checked for the ${NOTAM_MAP_HORIZON_MS / 3_600_000} hours from ${fmtUtcDayClock(p.fromMs, Date.now())}. New NOTAMs can still come: check again before take-off. NOTAMs of the aerodromes, such as a closure, are on their cards and not part of this check.`
      : `Restricted areas created by NOTAM were checked for the next ${NOTAM_MAP_HORIZON_MS / 3_600_000} hours. Flying later? Set the take-off time, and check again before take-off. NOTAMs of the aerodromes, such as a closure, are on their cards and not part of this check.`,
  }),
  'aircraft-profile-missing': () => ({
    title: 'Aircraft not found',
    detail: 'This route was planned with an aircraft that is not in your account or on this device: it was deleted, or made on another device and never reached the server (that device\'s aircraft list says so). Fuel and weight & balance calculations are unavailable until you pick an aircraft.',
  }),
  'aircraft-assistant-review': p => ({
    title: 'Check the aircraft profile',
    detail: `${assistantReviewLabel(p.review)} (assistant connection). Fuel, speeds and runway checks use these values: compare them with the POH, then open and save the aircraft.`,
  }),
  'route-assistant-review': p => ({
    title: 'Check the route',
    detail: `${assistantReviewLabel(p.review)} (assistant connection). Check every point, level and fuel stop on the map, then save the route.`,
  }),
  'water-beyond-glide': p => {
    const where = p.sea ? 'the sea' : p.name || 'a lake'
    const wind = p.windFromDeg != null && p.windKts != null
    return {
      title: `Beyond gliding distance from land over ${where}`,
      detail: `Up to ${p.maxFromLandNm} NM from land (at NM ${Math.round(p.atNm)}); about ${p.beyondGlideNm} NM of the route is beyond gliding distance. `
        + `From ${formatNumber(p.altFt)} ft you glide about ${p.glideRangeNm} NM in still air (glide ratio ${p.glideRatio}:1${p.glideAssumed ? ', assumed: set it in the aircraft profile' : ''})`
        + (wind ? `; the planned wind (${String(p.windFromDeg).padStart(3, '0')}° at ${p.windKts} kt) is included and moves the area you can reach about ${p.driftNm} NM downwind. ` : '. ')
        + `Reaching land from there needs ${p.neededFt === null ? 'more than a 60 NM glide' : `about ${formatNumber(p.neededFt)} ft`}${wind ? ' with that wind' : ''}. `
        + `${p.climbToFt !== null ? `Climb to about ${formatNumber(p.climbToFt)} ft, route` : 'Route'} closer to the shore, or carry life jackets for everyone on board (required for single-engine aircraft beyond gliding distance from land) and plan for ditching.`,
    }
  },
  'airspace-equipment': p => ({
    title: `${classLabel(p.bandClass, p.bandType)} ${p.name} needs ${p.lacks === 'radio' ? 'a radio' : 'a transponder'}`,
    detail: `Planned altitude ${formatNumber(p.plannedFt)} ft enters ${formatNumber(p.lowerFt)}–${formatNumber(p.upperFt)} ft. The aircraft profile has no ${p.lacks}: route around it, or above or below it.`,
  }),
  'airspace-penetration': p => ({
    title: `${classLabel(p.bandClass, p.bandType)} penetration — ${p.name}`,
    detail: `Planned altitude ${formatNumber(p.plannedFt)} ft enters ${formatNumber(p.lowerFt)}–${formatNumber(p.upperFt)} ft`
      + (isClasslessControlled(p.bandClass) ? '. The data gives no airspace class: treat it as controlled airspace that needs a clearance' : ''),
  }),
  'notam-airspace': p => ({
    title: `${notamTitle(p.notam)} on route`,
    detail: `About ${Math.round(p.alongNm)} NM along the route, planned ${formatNumber(Math.round(p.plannedFt))} ft. ${notamTimes(p.notam)}${notamSummary(p.notam)}`,
  }),
  'aerodrome-closed': p => {
    const unread = p.closure.state === 'scheduled' && p.closure.untilMs === null
    return {
      title: `${p.icao} (${p.roles.join(', ')}) ${unread ? 'may be ' : ''}${p.closure.partial ? 'restricted' : 'closed'} by NOTAM`,
      detail: `${closureWhen(p.closure, p.fromMs)}. NOTAM ${p.closure.notam.id}: ${notamSummary(p.closure.notam)}`,
    }
  },
  'outside-daylight': p => ({
    title: `${p.role === 'departure' ? 'Departure' : p.role === 'destination' ? 'Arrival' : 'Landing'} ${p.night ? 'at night' : 'in twilight'}: ${p.name}`,
    detail: daylightText(p),
  }),
  'closures-unavailable': p => ({
    title: p.missing.length > 0 ? 'Aerodrome closures not checked' : 'Aerodrome closures: NOTAMs not up to date',
    detail: [
      p.missing.length > 0 && (p.noWindow
        ? `This server can only look up NOTAMs in force now, so closures at ${p.missing.join(', ')} were not checked for your planned flight.`
        : `The NOTAMs for ${p.missing.join(', ')} could not be loaded, so a closure there would not be shown.`),
      p.stale.length > 0 && `The latest request failed. Checked with older lists: ${p.stale.map(s => `${s.icao} from ${fmtListAge(s.fetchedAtMs, p.nowMs)}`).join(', ')}. A newer closure would not be shown.`,
    ].filter(Boolean).join(' '),
  }),
  'below-msa': p => ({
    title: `Leg ${p.fromName} → ${p.toName} below Minimum Safe Altitude`,
    detail: `Planned ${formatNumber(Math.round(p.plannedFt))} ft, minimum safe ${formatNumber(p.requiredFt)} ft (terrain + ${formatNumber(p.terrainClearanceFt)} ft within ${p.abeamNm} NM, obstacles + ${formatNumber(p.obstacleClearanceFt)} ft). Check Virtual Radar.`,
  }),
  'airfield-proximity': p => ({
    title: `Passes close to ${p.label}`,
    detail: `${p.lateralNm.toFixed(1)} NM from the track at ${Math.round(p.distNm)} NM, planned ${formatNumber(Math.round(p.plannedFt))} ft over a field at ${formatNumber(Math.round(p.elevationFt))} ft: expect circuit and arriving or departing traffic.`,
  }),
  'fuel-insufficient': p => ({
    title: `Insufficient fuel${hopLabel(p.hop)}`,
    detail: `Requires ${p.requiredL.toFixed(1)} L — available ${p.availableL.toFixed(1)} L`,
  }),
  'fuel-tight': p => ({
    title: `Tight fuel margin${hopLabel(p.hop)}`,
    detail: `Requires ${p.requiredL.toFixed(1)} L of ${p.availableL.toFixed(1)} L available`,
  }),
  'crosswind': p => ({
    title: `Crosswind at ${p.icao} (${p.role})`,
    detail: p.forecast
      ? `Forecast wind ${p.windText}${TAF_GROUP[p.forecast.kind ?? 'BASE'] ?? ''} around ${fmtUtcDayClock(p.forecast.atMs, p.forecast.nowMs)}: ${p.crosswindKt} kt across runway ${p.runway}, the best open runway, against the aircraft's ${p.limitKt} kt maximum demonstrated crosswind. Check the latest TAF before departure.`
      : `Current wind ${p.windText}: ${p.crosswindKt} kt across runway ${p.runway}, the best runway, above the aircraft's ${p.limitKt} kt maximum demonstrated crosswind. Check the forecast for your arrival time.`,
  }),
  'crosswind-unchecked': p => ({
    title: 'Crosswind not checked',
    detail: `No forecast (TAF) here for ${p.uses.map(u => `${u.icao} around ${fmtUtcDayClock(u.atMs, p.nowMs)}`).join(', ')}. A TAF is published about a day ahead, and only for larger aerodromes.`,
  }),
  'runway-closed': p => ({
    title: `${p.icao} (${p.roles.join(', ')}): ${runwayNames(p.closure)} ${p.closure.kind === 'limited' ? 'limited or partly closed' : `${p.closure.sure ? 'closed' : 'may be closed'}${forOps(p.closure.ops)}`} by NOTAM`,
    detail: `${runwayNotam(p.closure, p.fromMs)}`
      + (p.closure.kind === 'limited' ? ' The runway length check uses the published distances, not the limited ones.' : p.othersKnown ? '' : ' The data here does not show whether another runway is open.'),
  }),
  'no-open-runway': p => ({
    title: `${p.icao} (${p.roles.join(', ')}): no runway open${forOps(p.ops)}`,
    detail: `Closed by NOTAM: ${p.closures.map(c => `${runwayNames(c)}. ${runwayNotam(c, p.fromMs)}`).join(' ')}`,
  }),
  'runway-short': p => {
    const what = p.op === 'takeoff' ? 'take-off' : 'landing'
    const name = p.runway.end ? `runway ${p.runway.end}` : p.runway.designator ? `runway ${p.runway.designator}` : 'the longest runway'
    const dist = `${p.runway.distanceKind ? `${p.runway.distanceKind} ` : ''}${p.runway.availableM ?? p.runway.lengthM} m`
    const rwy = `${name} (${dist} ${p.runway.paved ? 'paved' : (p.runway.surface.toLowerCase() || 'unknown surface')})`
    return {
      title: `Runway short for ${what} at ${p.icao} (${p.role})`,
      detail: `Needs about ${formatNumber(p.requiredM)} m: the aircraft's ${what} distance ${p.op === 'takeoff' ? 'over' : 'from'} 50 ft, scaled for elevation${p.tempC != null ? `, ${p.tempC} °C${p.tempIsNow ? ' (measured now)' : ''}` : ''}, surface and a ${p.safety} safety factor. Best is ${rwy}. Check the POH for today's mass and conditions.`,
    }
  },
}

/** The one place a warning is worded: code + params -> the English title and detail (and everything else the item carries). */
export function formatPreflightWarning(item: PreflightWarningItem): PreflightWarning {
  const { params, ...rest } = item
  const words = (WORDS[item.code] as (p: unknown) => Words)(params)
  return { ...rest, params, ...words } as PreflightWarning
}
