/**
 * useDailyUsePlanAreas (native) -- the charted restricted/danger areas the country's Daily Use Plan has active right now, as polygons
 * for the map's highlight source. Mirrors apps/web/src/hooks/useDailyUsePlanAreas.ts (shared logic: @open-vfr/shared/dailyUsePlan).
 * Planned activity, not a clearance: the highlight only says "in today's plan, now".
 */
import { useEffect, useState } from 'react'
import type { Feature, MultiPolygon, Polygon } from 'geojson'
import { watchDailyUsePlanAreas } from '@open-vfr/shared/dailyUsePlan'
import { useTileDataTick } from '../utils/tileDerived'
import { loadTileGeoJson } from '../utils/geoJsonCache'

export function useDailyUsePlanAreas(enabled = true): Feature<Polygon | MultiPolygon>[] {
  const [features, setFeatures] = useState<Feature<Polygon | MultiPolygon>[]>([])
  const dataTick = useTileDataTick()
  useEffect(() => {
    if (!enabled) { setFeatures([]); return }
    return watchDailyUsePlanAreas(() => loadTileGeoJson('airspace'), setFeatures)
  }, [dataTick, enabled])
  return features
}
