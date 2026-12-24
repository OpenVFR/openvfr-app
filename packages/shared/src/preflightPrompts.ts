/**
 * Pre-flight prompts: reminders shown beside (not among) the route warnings.
 * They are informational, never a problem with the route itself, so they do
 * not turn the "No issues found" line off. Pure and shared by web and native.
 *
 *   - winds-unavailable: some leg has no wind, so ETE/fuel assume still air there
 *   - flightplan-likely: the route appears to cross an international boundary
 *   - gar-uk: a flight between the UK and another country (UK-only notice)
 *   - no-aviation-data: the route reaches a country this deployment publishes no aviation data for (no airspace,
 *     obstacles or aerodromes are drawn or checked there)
 *   - route-data-not-on-device: (native) the aviation data of a route country is not stored on the device, so it is
 *     missing if the connection drops in flight
 *   - route-data-expired: (native) the stored aviation data of a route country is from an AIRAC cycle that has ended
 *   - unverified-strip: the route departs from, lands at or refuels at a strip only OpenStreetMap knows (isOsmStrip):
 *     not verified, no runway data (so no take-off/landing distance check)
 *   - route-map-not-on-device: (native) a route country's map, or its terrain while another route country has terrain,
 *     is not stored: online the map shows it streamed, offline in flight it would be gone (./offlineReadiness)
 */

import { EUROPEAN_REGIONS } from './regions'
import { countryAt } from './countryShapes'
import { samplesAlongRoute } from './routeSamples'
import { REGION_ICAO_PREFIXES } from './notamRelevance'
import type { RouteWaypoint } from './types'
import { isOsmStrip } from './aerodromeSymbol'
import { landingPoints } from './routeCalc'

export interface PreflightPrompt {
  code:   string
  title:  string
  detail: string
  /** What the title and detail were made from (`formatPreflightPrompt`). */
  params?: PromptParams
}

/** Parameters per prompt code; `computePrompts` records these and `formatPreflightPrompt` is the only place that words them. */
export interface PromptParamsByCode {
  'winds-unavailable': { missing: number; legs: number }
  'flightplan-likely': Record<string, never>
  'gar-uk': Record<string, never>
  'no-aviation-data': { countries: string[] }
  'route-data-not-on-device': { countries: string[] }
  'route-data-expired': { countries: { country: string; cycle: string }[] }
  'route-map-not-on-device': { countries: { country: string; map: boolean; terrain: boolean }[]; storedMapOnlyInFlight?: boolean }
  'unverified-strip': { strips: { code: string; name: string; role: 'departure' | 'fuel stop' | 'destination' }[] }
}
export type PromptCode = keyof PromptParamsByCode
export type PromptParams = PromptParamsByCode[PromptCode]
export type PreflightPromptItem = { [C in PromptCode]: { code: C; params: PromptParamsByCode[C] } }[PromptCode]

const WORDS: { [C in PromptCode]: (p: PromptParamsByCode[C]) => { title: string; detail: string } } = {
  'winds-unavailable': p => ({
    title:  'Wind data unavailable',
    detail: p.missing === p.legs
      ? 'No wind is known for this route, so time and fuel assume still air. Enter a wind or refresh the forecast.'
      : `No wind is known for ${p.missing} of ${p.legs} legs; time and fuel assume still air on those.`,
  }),
  'flightplan-likely': () => ({
    title:  'Route crosses a national border',
    detail: 'A flight plan may be required for a flight between these countries. Check the national rules for each.',
  }),
  'gar-uk': () => ({
    title:  'UK General Aviation Report',
    detail: 'Flights between the UK and another country normally need a General Aviation Report filed in advance. Check the deadline and where to submit it.',
  }),
  'no-aviation-data': p => ({
    title:  `No aviation data for ${listNames(p.countries)}`,
    detail: `The route reaches ${listNames(p.countries)}, which OpenVFR has no airspace, obstacle or aerodrome data for. Nothing is drawn or checked there: use the official charts for that part.`,
  }),
  'route-data-not-on-device': p => ({
    title:  `Aviation data not on this device: ${listNames(p.countries)}`,
    detail: 'Without a connection in flight there would be no airspace, obstacles or aerodromes there. Download these countries (Offline data) before take-off.',
  }),
  'route-data-expired': p => ({
    title:  `Stored aviation data expired: ${listNames(p.countries.map(c => c.country))}`,
    detail: `${p.countries.map(c => `${countryName(c.country)}: AIRAC ${c.cycle}`).join(', ')}. Update before take-off, or verify against the AIP.`,
  }),
  'unverified-strip': p => ({
    title:  p.strips.length === 1
      ? `Unverified strip: ${p.strips[0]!.name} (${p.strips[0]!.role})`
      : `Unverified strips: ${p.strips.map(s => s.name).join(', ')}`,
    detail: `${p.strips.length === 1 ? 'This strip is' : 'These strips are'} only in OpenStreetMap, not in the AIP or other aviation ` +
      'data: it may be private, need permission (PPR), be closed or no longer exist, and its runway is not known, so no ' +
      'take-off or landing distance check was made. Contact the owner before you go.',
  }),
  'route-map-not-on-device': p => {
    const noMap = p.countries.filter(c => c.map).map(c => c.country)
    const noTerrain = p.countries.filter(c => c.terrain).map(c => c.country)
    return {
      title:  `Map not on this device: ${listNames(p.countries.map(c => c.country))}`,
      detail: [
        noMap.length > 0 && (p.storedMapOnlyInFlight
          ? `${listNames(noMap)}: the map shown now is loaded online. In flight the map shows only what is on this device, so there only the coarse overview (no roads, towns or lakes).`
          : `${listNames(noMap)}: the map shown now is loaded online. Without a connection in flight only the coarse overview is left there (no roads, towns or lakes).`),
        noTerrain.length > 0 && `${listNames(noTerrain)}: no terrain stored, so offline the vertical profile has no ground line there.`,
        'Airspace and alerts are not affected. Download these countries (Offline data) before take-off.',
      ].filter(Boolean).join(' '),
    }
  },
}

export function countryName(code: string): string {
  return EUROPEAN_REGIONS.find(r => r.code === code)?.name ?? code.toUpperCase()
}

function listNames(codes: readonly string[]): string {
  return codes.map(countryName).join(', ')
}

/** The one place a prompt is worded: code + params -> the English title and detail. */
export function formatPreflightPrompt(item: PreflightPromptItem): PreflightPrompt {
  return { code: item.code, params: item.params, ...(WORDS[item.code] as (p: unknown) => { title: string; detail: string })(item.params) }
}

export interface PromptInput {
  waypoints: RouteWaypoint[]
  /** Effective wind per leg; null where none is known. Omit to skip the winds prompt. */
  legWinds?: ({ dirDeg: number; speedKts: number } | null)[]
  /** Forecast still loading: the winds prompt waits for it. */
  windsLoading?: boolean
  /** Countries the deployment serves; omit to skip the no-aviation-data prompt (e.g. the list is not known yet). */
  served?: readonly string[]
  /** (native) Route countries whose aviation data is not stored on the device. */
  notOnDevice?: readonly string[]
  /** (native) Route countries whose stored aviation data is from an ended AIRAC cycle. */
  expiredOnDevice?: readonly { country: string; cycle: string }[]
  /** (native) Route countries whose map (or terrain, see offlineReadiness) is not stored. */
  mapNotOnDevice?: readonly { country: string; map: boolean; terrain: boolean }[]
  /** (native) In flight the map shows only what is stored (setting "online map detail during flight" off). */
  storedMapOnlyInFlight?: boolean
  /** The aerodromes the route's codes refer to; omit to skip the unverified-strip prompt. */
  aerodromes?: { features: readonly { properties: Record<string, unknown> | null }[] } | null
}

/** Departure, fuel stops and destination of the route that are OpenStreetMap-only strips (isOsmStrip), by their code. */
export function unverifiedStripsOnRoute(waypoints: readonly RouteWaypoint[],
  aerodromes: { features: readonly { properties: Record<string, unknown> | null }[] }): PromptParamsByCode['unverified-strip']['strips'] {
  const osm = new Map<string, string>()
  for (const f of aerodromes.features) {
    const p = f.properties
    if (p && isOsmStrip(p) && typeof p['icao'] === 'string') osm.set(p['icao'].toUpperCase(), String(p['name'] ?? p['icao']))
  }
  if (osm.size === 0) return []
  return landingPoints(waypoints)
    .filter(l => osm.has(l.name.toUpperCase()))
    .map(l => ({ code: l.name.toUpperCase(), name: osm.get(l.name.toUpperCase())!, role: l.role }))
}

/**
 * Country of an aerodrome waypoint from its ICAO location indicator
 * (four letters, e.g. ESSA). null for other names or a prefix shared by
 * two countries.
 */
export function regionFromIcao(name: string | undefined): string | null {
  if (!name || !/^[A-Z]{4}$/.test(name)) return null
  const hits = Object.entries(REGION_ICAO_PREFIXES)
    .filter(([, prefixes]) => prefixes.some((p) => name.startsWith(p)))
    .map(([code]) => code)
  return hits.length === 1 ? hits[0]! : null
}

/**
 * Distinct countries the route's waypoints are in, in route order. An
 * aerodrome's ICAO prefix decides first (exact); otherwise the position
 * must fall in exactly one region box. Unknown points are left out, so the
 * result can miss a crossing but never invents one.
 */
export function routeCountries(waypoints: RouteWaypoint[]): string[] {
  const out: string[] = []
  for (const w of waypoints) {
    const c = regionFromIcao(w.name) ?? countryAt(w.lat, w.lng)
    if (c && !out.includes(c)) out.push(c)
  }
  return out
}

// 5 km: a border corner a leg cuts (the Czech tip by Cheb on a Salzburg-Malmö leg) is still caught.
const LEG_STEP_KM = 5

/**
 * Countries the route reaches: the waypoints (aerodrome ICAO prefix first, else the country outline containing it) and
 * points every LEG_STEP_KM along the legs (outline only). A crossing shorter than a step, or within the outlines'
 * ~3-4 km simplification, can be missed; over the sea nothing is counted. In route order, no duplicates.
 */
export function routeCountriesAlong(waypoints: readonly RouteWaypoint[]): string[] {
  const out: string[] = []
  const add = (c: string | null) => { if (c && !out.includes(c)) out.push(c) }
  for (let i = 0; i < waypoints.length; i++) {
    const w = waypoints[i]!
    // the leg's inner points (its end is the waypoint below, by ICAO first)
    if (i > 0) for (const p of samplesAlongRoute([waypoints[i - 1]!, w], LEG_STEP_KM).slice(1, -1)) add(countryAt(p.lat, p.lng))
    add(regionFromIcao(w.name) ?? countryAt(w.lat, w.lng))
  }
  return out
}

/** Countries the route reaches (routeCountriesAlong) that are not served. */
export function routeUnservedCountries(waypoints: readonly RouteWaypoint[], served: readonly string[]): string[] {
  const isServed = new Set(served.map(c => c.toLowerCase()))
  return routeCountriesAlong(waypoints).filter(c => !isServed.has(c))
}

export function computePrompts(input: PromptInput): PreflightPrompt[] {
  const { waypoints, legWinds, windsLoading } = input
  const prompts: PreflightPromptItem[] = []
  if (waypoints.length < 2) return []

  if (legWinds && !windsLoading) {
    const missing = legWinds.filter((w) => w == null).length
    if (missing > 0) prompts.push({ code: 'winds-unavailable', params: { missing, legs: legWinds.length } })
  }

  const countries = routeCountries(waypoints)
  if (countries.length > 1) {
    prompts.push({ code: 'flightplan-likely', params: {} })
    if (countries.includes('gb')) prompts.push({ code: 'gar-uk', params: {} })
  }

  if (input.aerodromes) {
    const strips = unverifiedStripsOnRoute(waypoints, input.aerodromes)
    if (strips.length > 0) prompts.push({ code: 'unverified-strip', params: { strips } })
  }

  if (input.served && input.served.length > 0) {
    const unserved = routeUnservedCountries(waypoints, input.served)
    if (unserved.length > 0) prompts.push({ code: 'no-aviation-data', params: { countries: unserved } })
  }
  if (input.notOnDevice && input.notOnDevice.length > 0) {
    prompts.push({ code: 'route-data-not-on-device', params: { countries: [...input.notOnDevice] } })
  }
  if (input.expiredOnDevice && input.expiredOnDevice.length > 0) {
    prompts.push({ code: 'route-data-expired', params: { countries: [...input.expiredOnDevice] } })
  }
  const mapGaps = (input.mapNotOnDevice ?? []).filter(g => g.map || g.terrain)
  if (mapGaps.length > 0) {
    prompts.push({ code: 'route-map-not-on-device', params: {
      countries: mapGaps.map(g => ({ country: g.country, map: g.map, terrain: g.terrain })),
      ...(input.storedMapOnlyInFlight ? { storedMapOnlyInFlight: true } : {}),
    } })
  }

  return prompts.map(formatPreflightPrompt)
}
