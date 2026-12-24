/**
 * One dataset of the safety set (route + position + home) for the position alerts, kept until something better arrives:
 *  - loaded again when the set changes, a data update is published, or a country's file was missing;
 *  - a load that failed altogether is tried again every RETRY_FAILED_LOAD_MS. The alerts used to load once and swallow
 *    the error: after one failed request at the field the map recovered by itself and drew every airspace, while the
 *    airspace alerts stayed off for the whole flight;
 *  - a load for an earlier set that answers late is dropped, and a failed one never clears what is there.
 *  - one country's file failing in a reload never takes away a complete set already in use.
 * `missing`: a country of the set has had no data here for MISSING_AFTER_MS, for the "alerts incomplete" line (a normal
 * load at the start or at a border is over before that and shows nothing).
 */
import { useEffect, useMemo, useState } from 'react'
import type { FeatureCollection } from 'geojson'
import { loadSafetyCountryGeojson, missingCountriesOf, onCountryDataRetry, type CountryDataset } from '@open-vfr/shared/countryData'
import { onTileManifestChanged } from '@open-vfr/shared/tileManifest'
import { useSafetyCountries } from '../utils/countryData'

export const RETRY_FAILED_LOAD_MS = 20_000
export const MISSING_AFTER_MS = 5_000

export interface SafetyCountryData {
  /** The last data loaded, also while another set is loading. */
  fc: FeatureCollection | null
  missing: boolean
  /** `fc` is for the current set of countries (a check that must not judge by another set waits for it). */
  current: boolean
  /** The last load for the current set failed altogether. */
  failed: boolean
  /** Countries of the current set whose file did not load. */
  missingCountries: string[]
}

export function useSafetyCountryData(kind: CountryDataset): SafetyCountryData {
  const { key: countriesKey } = useSafetyCountries()
  const [data, setData] = useState<{ fc: FeatureCollection; forKey: string } | null>(null)
  const [failedKey, setFailedKey] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const again = () => setTick(t => t + 1)
    const offRetry = onCountryDataRetry(again)
    const offManifest = onTileManifestChanged(again)
    return () => { offRetry(); offManifest() }
  }, [])
  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    loadSafetyCountryGeojson(kind)
      .then((fc) => {
        if (cancelled) return
        setFailedKey(null)
        setData(prev => {
          if (prev?.forKey === countriesKey && (prev.fc === fc || (missingCountriesOf(fc).length > 0 && missingCountriesOf(prev.fc).length === 0))) return prev
          return { fc, forKey: countriesKey }
        })
      })
      .catch(() => {
        if (cancelled) return
        setFailedKey(countriesKey)
        timer = setTimeout(() => setTick(t => t + 1), RETRY_FAILED_LOAD_MS)
      })
    return () => { cancelled = true; if (timer) clearTimeout(timer) }
  }, [kind, countriesKey, tick])
  const current = data !== null && data.forKey === countriesKey
  const missingCountries = useMemo(() => (current ? missingCountriesOf(data.fc) : []), [current, data])
  const ready = current && missingCountries.length === 0
  const [missing, setMissing] = useState(false)
  useEffect(() => {
    if (ready) { setMissing(false); return }
    const timer = setTimeout(() => setMissing(true), MISSING_AFTER_MS)
    return () => clearTimeout(timer)
  }, [ready])
  return { fc: data?.fc ?? null, missing, current, failed: failedKey === countriesKey && !current, missingCountries }
}
