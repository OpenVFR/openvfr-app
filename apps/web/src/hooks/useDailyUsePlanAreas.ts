/**
 * useDailyUsePlanAreas -- the charted restricted/danger areas the country's Daily Use Plan has active right now, as polygons
 * for the map's highlight source (see @open-vfr/shared/dailyUsePlan). Planned activity, not a clearance: the highlight only says
 * "in today's plan, now"; the tap text carries the plan's version and the caveat. Recomputed every minute, the plan itself is
 * re-read at most every 10 minutes.
 */
import { useEffect, useState } from 'react'
import type { Feature, MultiPolygon, Polygon } from 'geojson'
import { loadCountryGeojson } from '@open-vfr/shared/countryData'
import { buildAirspaceIndex, type AirspaceIndexEntry } from '@open-vfr/shared/notamMapLayers'
import { loadDailyUsePlans, plannedActiveFeatures } from '@open-vfr/shared/dailyUsePlan'
import { useActiveCountries } from '../utils/countryData'

const EVERY_MS = 60_000

export function useDailyUsePlanAreas(enabled = true): Feature<Polygon | MultiPolygon>[] {
  const [index, setIndex] = useState<AirspaceIndexEntry[]>([])
  const [features, setFeatures] = useState<Feature<Polygon | MultiPolygon>[]>([])
  const { key: countriesKey } = useActiveCountries()

  useEffect(() => {
    if (!enabled) return
    let live = true
    loadCountryGeojson('airspace').then((fc) => { if (live) setIndex(buildAirspaceIndex(fc)) }).catch(() => { /* offline-safe */ })
    return () => { live = false }
  }, [countriesKey, enabled])

  useEffect(() => {
    if (!enabled || index.length === 0) { setFeatures([]); return }
    let live = true
    const tick = () => {
      loadDailyUsePlans().then((plans) => { if (live) setFeatures(plannedActiveFeatures(index, plans)) })
    }
    tick()
    const t = setInterval(tick, EVERY_MS)
    return () => { live = false; clearInterval(t) }
  }, [index, enabled])

  return features
}
