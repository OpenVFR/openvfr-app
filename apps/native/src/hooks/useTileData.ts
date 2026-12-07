/**
 * One aviation dataset of the ACTIVE countries (view + route + position + home), merged, for a map source:
 * <GeoJSONSource data={useTileData('airspace')}>. Shares the parsed files with every other reader (alerts, profile,
 * lookups) through utils/geoJsonCache, so the map costs no second copy.
 *
 * Replaces handing MapLibre one country's file URL: the map now draws every active country's airspace, aerodromes,
 * obstacles, ... -- a route or a view across a border shows both sides.
 *
 *  - Keeps the data it has while the next set loads (no blank layer when a country is added).
 *  - Reloads when the active set or the data changes (useTileDataTick: country set, manifest, device data).
 *  - A failed load is tried again (RETRY_MS): MapLibre's own source fetch never retried, which left a layer empty for
 *    the whole session after one dropped request; the same holds here without a retry.
 *  - Stored copies are read first when current (geoJsonCache), so a downloaded or auto-saved country works offline.
 */
import { useEffect, useState } from 'react'
import { useTileDataTick } from '../utils/tileDerived'
import { loadSafetyGeoJson, loadTileGeoJson, type TileKey } from '../utils/geoJsonCache'

const RETRY_MS = 20_000

/** Stable empty collection (memoized consumers). */
export const EMPTY_TILE_DATA: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] }

/**
 * `scope`: 'active' (default) = also the countries in view; 'safety' = route + position + home only. The heavy point
 * datasets (obstacles, landmarks, taxiways) use 'safety': a view touching a large country pulled its whole files in
 * (Germany: 24 MB of them), which froze the JS thread for minutes at 1.8 GB on a device (Salzburg, AT/DE border).
 */
export function useTileData(key: TileKey, enabled = true, scope: 'active' | 'safety' = 'active'): GeoJSON.FeatureCollection {
  const tick = useTileDataTick()
  const [retry, setRetry] = useState(0)
  const [data, setData] = useState<GeoJSON.FeatureCollection>(EMPTY_TILE_DATA)
  useEffect(() => {
    if (!enabled) return
    let alive = true
    let timer: ReturnType<typeof setTimeout> | null = null
    ;(scope === 'safety' ? loadSafetyGeoJson(key) : loadTileGeoJson(key))
      .then((d) => { if (alive) setData(prev => (prev === d ? prev : d)) })
      .catch(() => { if (alive) timer = setTimeout(() => setRetry(r => r + 1), RETRY_MS) })
    return () => { alive = false; if (timer) clearTimeout(timer) }
  }, [key, tick, retry, enabled, scope])
  return data
}
