/**
 * Web wiring for @open-vfr/shared/countryData: per-country tile files are
 * fetched from TILES_BASE_URL with manifest-versioned URLs (each load waits
 * for the manifest first), and the active
 * countries start as the saved Settings selection (so the very first data
 * fetches already use it) and follow useCountries() afterwards.
 *
 * Import once, early (main.tsx), before anything loads country data.
 */
import { useEffect, useState } from 'react'
import {
  configureCountryData, countryFileUrlReady, setActiveCountries, setServedCountries, getActiveCountries, onActiveCountriesChange, invalidateCountryData,
  getSafetyCountries, onSafetyCountriesChange,
} from '@open-vfr/shared/countryData'
import { configureDailyUsePlans, invalidateDailyUsePlans } from '@open-vfr/shared/dailyUsePlan'
import { resolveSelectedCountries, type AvailableCountry } from '@open-vfr/shared/countries'
import { fetchWithRetry } from '@open-vfr/shared/fetchWithRetry'
import { deviceRegionCode } from '@open-vfr/shared/countryList'
import { versionedTileUrl, waitForTileManifest, onTileManifestChanged } from '@open-vfr/shared/tileManifest'
import { TILES_BASE_URL } from './env'

// Same keys as hooks/useCountries.ts.
export const K_COUNTRIES_AVAILABLE = 'ovfr:countries:available'
export const K_COUNTRIES_SELECTED  = 'ovfr:countries:selected'

function readJson<T>(key: string): T | null {
  try {
    const v = localStorage.getItem(key)
    return v ? (JSON.parse(v) as T) : null
  } catch { return null }
}

// Every load waits for the tile manifest (bounded, see waitForTileManifest), so even the first fetches after start use
// versioned URLs. A manifest change (a data update, or the first manifest after a start that went on without one) empties
// the dataset cache so nothing loaded from an older or unversioned URL is handed out again.
configureCountryData({
  resolveUrl: (fileName) => versionedTileUrl(TILES_BASE_URL, fileName),
  whenReady: () => waitForTileManifest(TILES_BASE_URL),
})
onTileManifestChanged(() => { invalidateCountryData(); invalidateDailyUsePlans() })
onActiveCountriesChange(() => invalidateDailyUsePlans())

// Daily Use Plan of each active country (optional file `<cc>-activation.json`; a country without a plan has none: only a 404 means
// no plan, while transient network / server errors reject so loadDailyUsePlans keeps the last good plans).
configureDailyUsePlans(async () => {
  const files = await Promise.all(getActiveCountries().map(async (cc) => {
    const url = await countryFileUrlReady(`${cc}-activation.json`)
    const res = await fetchWithRetry(url, { credentials: 'same-origin' })
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
    return await res.json() as unknown
  }))
  return files.filter((f): f is NonNullable<typeof f> => f != null)
})
// Start on the home country; MapView then derives the active set from the view, route and position (countryScope).
const _home = resolveSelectedCountries(
  readJson<string[]>(K_COUNTRIES_SELECTED) ?? [],
  readJson<AvailableCountry[]>(K_COUNTRIES_AVAILABLE),
  deviceRegionCode(),
)
setActiveCountries(_home)
// Served countries from the last known list (search covers all of them from the first second); useCountries refreshes it.
setServedCountries([..._home, ...(readJson<AvailableCountry[]>(K_COUNTRIES_AVAILABLE) ?? []).map(c => c.code)])

/**
 * Active countries, re-rendering on change. Use the returned key as an
 * effect dependency wherever country data is loaded, so a new selection
 * reloads it.
 */
/** The safety set (route + position + home), re-rendering on change; key as an effect dependency (see useActiveCountries). */
export function useSafetyCountries(): { countries: string[]; key: string } {
  const [countries, setCountries] = useState(getSafetyCountries)
  useEffect(() => {
    setCountries(getSafetyCountries())
    return onSafetyCountriesChange(setCountries)
  }, [])
  return { countries, key: countries.join(',') }
}

export function useActiveCountries(): { countries: string[]; key: string } {
  const [countries, setCountries] = useState(getActiveCountries)
  useEffect(() => {
    setCountries(getActiveCountries())
    return onActiveCountriesChange(setCountries)
  }, [])
  return { countries, key: countries.join(',') }
}
