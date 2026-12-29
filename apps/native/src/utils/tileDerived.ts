/**
 * Data derived from one of the tile datasets of the active countries (an
 * aerodrome list, airspace polygons, ...), cached per data key (the set of
 * countries and each file's version, see geoJsonCache.tileDataKey).
 *
 * Replaces the per-hook "module cache + loading flag + listeners" pattern,
 * which had two problems once URLs became versioned: a reset on a manifest
 * change could not stop a load already in flight (an unversioned response
 * could land in the cache after the reset), and mounted hooks never loaded
 * again after a reset. Here the cached result belongs to the URL it was
 * loaded from: a new file version or another country is a new URL and so a
 * new load, an unchanged file keeps its result (no refetch of every dataset
 * when one file changes), and a late result of an older URL is never handed
 * out for the current one. Hooks re-run their load on `useTileDataTick()`.
 */
import { useEffect, useState } from 'react'
import { onTileDataChange } from '../config'
import { missingCountriesOf, onPartialDataRetry, tileDataSourceReady, type ObjectKey } from './geoJsonCache'
import { getSafetyCountries } from '@open-vfr/shared/countryData'
import { onDeviceDataChange } from './offlineCache'

/** Wait before a failed load is repeated. */
const RETRY_FAILED_LOAD_MS = 20_000

/**
 * `scope`: 'active' (default) = the countries the map shows too, for what is about the map (lookups, map layers);
 * 'safety' = route + position + home only, for what is about the flight (alerts, nearest aerodrome, route weather):
 * panning the map does not change that set, so the derived data is not rebuilt while panning.
 */
export function createTileDerived<T>(key: ObjectKey, derive: (fc: GeoJSON.FeatureCollection) => T, scope: 'active' | 'safety' = 'active'): () => Promise<T> {
  let cur: { key: string; p: Promise<T> } | null = null
  return async () => {
    // The data key names the countries and each file's version and source (stored copy or network).
    const safety = getSafetyCountries()
    const src = await tileDataSourceReady(key, scope === 'safety' && safety.length > 0 ? safety : undefined)
    const dataKey = src.key
    if (!cur || cur.key !== dataKey) {
      const mine: { key: string; p: Promise<T> } = {
        key: dataKey,
        p: src.load().then((fc) => {
          // without some country's file: not kept, the next tick (onPartialDataRetry) derives again
          if (missingCountriesOf(fc).length > 0) queueMicrotask(() => { if (cur === mine) cur = null })
          return derive(fc)
        }),
      }
      cur = mine
      mine.p.catch(() => { if (cur === mine) cur = null })        // a failed load is retried next time
    }
    return cur.p
  }
}

/** createTileDerived over the SAFETY set (route + position + home): for flight-related derived data. */
export function createSafetyTileDerived<T>(key: ObjectKey, derive: (fc: GeoJSON.FeatureCollection) => T): () => Promise<T> {
  return createTileDerived(key, derive, 'safety')
}

/** Ticks when data loaded earlier may be outdated (country set, manifest, a file saved to / removed from the device, or
 *  a load that missed a country is due again): put it in a load effect's deps. */
export function useTileDataTick(): number {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const bump = () => setTick(t => t + 1)
    const offData = onTileDataChange(bump)
    const offDevice = onDeviceDataChange(bump)
    const offRetry = onPartialDataRetry(bump)   // a load came back without some country: load again
    return () => { offData(); offDevice(); offRetry() }
  }, [])
  return tick
}

/** Loads with `load` on mount and on every data tick; a result of an earlier run is dropped. */
export function useTileDerived<T>(load: () => Promise<T>, enabled = true): T | null {
  const tick = useTileDataTick()
  const [value, setValue] = useState<T | null>(null)
  // A failed load (no network at start, a stalled link) is tried again: without it the data stayed missing for
  // the whole session unless a country or manifest change happened to tick.
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let alive = true
    let timer: ReturnType<typeof setTimeout> | null = null
    load().then((v) => { if (alive) setValue(v) }).catch(() => {
      /* keep what we have; with nothing yet, look again shortly */
      if (alive) timer = setTimeout(() => setRetry(r => r + 1), RETRY_FAILED_LOAD_MS)
    })
    return () => { alive = false; if (timer) clearTimeout(timer) }
  }, [tick, retry, enabled, load])
  return value
}
