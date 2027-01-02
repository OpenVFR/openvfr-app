/**
 * Home airfield picker, shared by Settings on web and native: search of the published index (aerodromes only) and the
 * wording. Picking an airfield also makes its country the home country (the airfield's country is where the pilot
 * flies); the country can still be changed on its own afterwards.
 */
import { foldForSearch } from './searchFold'
import { matchingAlias } from './airfieldAliases'
import type { SearchEntry } from './searchIndex'

export const HOME_AIRFIELD_TITLE = 'Home airfield'
export const HOME_AIRFIELD_HELP =
  'Listed first in Direct to, and the map opens there when there is no GPS position. Choosing one also sets your home country.'
export const HOME_AIRFIELD_NONE = 'None'
export const HOME_AIRFIELD_SEARCH_PLACEHOLDER = 'ICAO code or name'

/**
 * Aerodromes matching a query: ICAO code starting with it first, then names starting with it, then names containing it
 * (accent- and case-insensitive); empty for an empty query. At most `limit`.
 */
export function searchAerodromes(entries: readonly SearchEntry[], query: string, limit = 8): SearchEntry[] {
  const q = foldForSearch(query.trim())
  if (!q) return []
  const byCode: SearchEntry[] = []
  const byNameStart: SearchEntry[] = []
  const byNameHas: SearchEntry[] = []
  for (const e of entries) {
    if (e.kind !== 'AD') continue
    if (foldForSearch(e.id).startsWith(q)) { byCode.push(e); continue }
    const name = foldForSearch(e.name)
    if (name.startsWith(q)) byNameStart.push(e)
    else if (name.includes(q)) byNameHas.push(e)
    else if (matchingAlias(e.id, q)) byNameStart.push(e)
  }
  return [...byCode, ...byNameStart, ...byNameHas].slice(0, limit)
}

/** Aerodrome entries from one country's aerodromes file (the fallback while the deployment publishes no search index). */
export function aerodromeEntriesOfFile(cc: string, fc: { features?: ReadonlyArray<{ properties?: Record<string, unknown> | null; geometry?: { type?: string; coordinates?: unknown } | null }> } | null): SearchEntry[] {
  const out: SearchEntry[] = []
  for (const f of fc?.features ?? []) {
    const p = f.properties ?? {}
    const id = String(p.icao ?? '').trim()
    const c = f.geometry?.coordinates
    if (!id || f.geometry?.type !== 'Point' || !Array.isArray(c) || typeof c[0] !== 'number' || typeof c[1] !== 'number') continue
    out.push({ kind: 'AD', id, name: String(p.name ?? id), sub: id, cc, lng: c[0], lat: c[1] })
  }
  return out
}
