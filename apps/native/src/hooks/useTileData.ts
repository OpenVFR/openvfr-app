/**
 * The aviation datasets of several countries, merged, for the map; a route or a view across a border shows both sides:
 *  - useMapData: a file for a map source (<GeoJSONSource data={useMapData('navaids')}>), nothing held in JS;
 *  - useTileData: parsed features of the ACTIVE countries (view + route + position + home), where the code needs them;
 *  - useSafetyPoints: obstacles / landmarks of the safety set (route + position + home), as tables.
 * The last two share what utils/geoJsonCache holds with every other reader (alerts, profile, lookups).
 *
 *  - Keeps the data it has while the next set loads (no blank layer when a country is added).
 *  - Reloads when the active set or the data changes (useTileDataTick: country set, manifest, device data).
 *  - A failed load is tried again (RETRY_MS), and a load that came back without some country's file is loaded again
 *    when geoJsonCache announces the retry (useTileDataTick): MapLibre's own source fetch never retried, which left a
 *    layer empty for the whole session after one dropped request.
 *  - Stored copies are read first when current (geoJsonCache), so a downloaded or auto-saved country works offline.
 */
import { useEffect, useState } from 'react'
import { useTileDataTick } from '../utils/tileDerived'
import { loadSafetyPoints, loadTileGeoJson, mapDataUri, type ObjectKey, type PointKey, type TileKey } from '../utils/geoJsonCache'
import type { PointTable } from '@open-vfr/shared/pointTable'
import { getActiveCountries, getSafetyCountries } from '@open-vfr/shared/countryData'

const RETRY_MS = 20_000

/**
 * One dataset of the active (or safety) countries for a MAP SOURCE, as a file URI (geoJsonCache.mapDataUri): MapLibre
 * reads the file itself, no JS object or prop string is held for it (with objects a release build used ~0.5-0.8 GB more).
 * Use useTileData only where the code needs the features (declutter, the ATC ring, details). Keeps the last value while
 * the next loads; an empty collection until there is any.
 */
export function useMapData(
  key: TileKey, scope: 'active' | 'safety' = 'active',
  /** Countries left out (drawn another way, e.g. from their display tiles). */
  exclude: readonly string[] = NONE,
): string | GeoJSON.FeatureCollection {
  const tick = useTileDataTick()
  const [retry, setRetry] = useState(0)
  const [uri, setUri] = useState<string | null>(null)
  const excludeKey = exclude.join(',')
  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | null = null
    const safety = getSafetyCountries()
    const countries = (scope === 'safety' && safety.length > 0 ? safety : getActiveCountries()).filter(cc => !exclude.includes(cc))
    if (countries.length === 0) { setUri(null); return () => { alive = false } }
    mapDataUri(key, countries)
      // null (none of this set has the file) clears the source too: the previous set's file must not stay drawn
      .then((u) => { if (alive) setUri(prev => (prev === u ? prev : u)) })
      .catch(() => { if (alive) timer = setTimeout(() => setRetry(r => r + 1), RETRY_MS) })
    return () => { alive = false; if (timer) clearTimeout(timer) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick, retry, scope, excludeKey])
  return uri ?? EMPTY_TILE_DATA
}

const NONE: readonly string[] = []

/** Stable empty collection (memoized consumers). */
export const EMPTY_TILE_DATA: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] }

/** One dataset of the active countries (the countries in view too) as parsed features. */
export function useTileData(key: ObjectKey): GeoJSON.FeatureCollection {
  return useLoaded(key, loadTileGeoJson, EMPTY_TILE_DATA)
}

/**
 * The obstacles or landmarks of the safety set (route + position + home), as a table; null until loaded. Never of the view: one
 * touching a large country pulled its whole files in (Germany: 24 MB), which froze the JS thread for minutes at 1.8 GB on a device
 * (Salzburg, AT/DE border).
 */
export function useSafetyPoints(key: PointKey): PointTable | null {
  return useLoaded<PointKey, PointTable | null>(key, loadSafetyPoints, null)
}

function useLoaded<K extends TileKey, T>(key: K, load: (key: K) => Promise<T>, empty: T): T {
  const tick = useTileDataTick()
  const [retry, setRetry] = useState(0)
  const [data, setData] = useState<T>(empty)
  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | null = null
    load(key)
      .then((d) => { if (alive) setData(d) })
      .catch(() => { if (alive) timer = setTimeout(() => setRetry(r => r + 1), RETRY_MS) })
    return () => { alive = false; if (timer) clearTimeout(timer) }
  }, [key, tick, retry, load])
  return data
}
