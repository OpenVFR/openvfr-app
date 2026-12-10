/**
 * Presentation helpers for country pickers (web + native): order, search and
 * the "suggested for this device" hint. The server list is unordered and will
 * keep growing, so every picker goes through these.
 */
import type { AvailableCountry } from './countries'
import { foldForSearch } from './searchFold'

/** Above this many countries a picker shows a search field. */
export const COUNTRY_SEARCH_MIN = 8

/** Alphabetical by name (accent-aware), without touching the input. */
export function sortCountries(list: readonly AvailableCountry[], locale?: string): AvailableCountry[] {
  let cmp: (a: string, b: string) => number
  try { cmp = new Intl.Collator(locale).compare } catch { cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0) }
  return [...list].sort((a, b) => cmp(a.name, b.name))
}

/** Countries whose name or code contains the query (accent- and case-insensitive). */
export function filterCountries(list: readonly AvailableCountry[], query: string): AvailableCountry[] {
  const q = foldForSearch(query.trim())
  if (!q) return [...list]
  return list.filter(c => foldForSearch(c.name).includes(q) || c.code.toUpperCase() === q)
}

/** Lower-case ISO region of a locale tag ("sv-SE" -> "se", "en_GB.UTF-8" -> "gb"), null when it has none. */
export function regionFromLocale(tag: string | null | undefined): string | null {
  const m = /^[A-Za-z]{2,3}(?:[-_][A-Za-z]{4})?[-_]([A-Za-z]{2})(?:$|[-_@.])/.exec(tag ?? '')
  return m ? m[1]!.toLowerCase() : null
}

/** Code of the served country matching the device's region, else null. */
export function suggestedCountry(
  available: readonly AvailableCountry[],
  localeTag: string | null | undefined,
): string | null {
  const region = regionFromLocale(localeTag)
  return region && available.some(c => c.code === region) ? region : null
}

/** The device's locale tag, from whatever the runtime offers (browser, Hermes). */
export function deviceLocaleTag(): string | null {
  try { return Intl.DateTimeFormat().resolvedOptions().locale || null } catch { return null }
}

/** The device's region ("se"), null when the runtime gives none. */
export function deviceRegionCode(): string | null {
  return regionFromLocale(deviceLocaleTag())
}
