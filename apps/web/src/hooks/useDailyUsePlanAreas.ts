/**
 * useDailyUsePlanAreas -- the charted restricted/danger areas the country's Daily Use Plan has active right now, as polygons
 * for the map's highlight source (see @open-vfr/shared/dailyUsePlan). Planned activity, not a clearance: the highlight only says
 * "in today's plan, now"; the tap text carries the plan's version and the caveat. Recomputed every minute, the plan itself is
 * re-read at most every 10 minutes.
 */
import { useEffect, useState } from 'react'
import type { Feature, MultiPolygon, Polygon } from 'geojson'
import { loadCountryGeojson } from '@open-vfr/shared/countryData'
import { watchDailyUsePlanAreas } from '@open-vfr/shared/dailyUsePlan'
import { useActiveCountries } from '../utils/countryData'

export function useDailyUsePlanAreas(enabled = true): Feature<Polygon | MultiPolygon>[] {
  const [features, setFeatures] = useState<Feature<Polygon | MultiPolygon>[]>([])
  const { key: countriesKey } = useActiveCountries()
  useEffect(() => {
    if (!enabled) { setFeatures([]); return }
    return watchDailyUsePlanAreas(() => loadCountryGeojson('airspace'), setFeatures)
  }, [countriesKey, enabled])
  return features
}
