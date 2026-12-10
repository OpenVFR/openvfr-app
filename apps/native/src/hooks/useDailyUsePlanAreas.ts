/**
 * useDailyUsePlanAreas (native) -- the charted restricted/danger areas the country's Daily Use Plan has active right now, as polygons
 * for the map's highlight source. Mirrors apps/web/src/hooks/useDailyUsePlanAreas.ts (shared logic: @open-vfr/shared/dailyUsePlan).
 * Planned activity, not a clearance: the highlight only says "in today's plan, now".
 */
import { useEffect, useState } from 'react'
import type { Feature, MultiPolygon, Polygon } from 'geojson'
import { buildAirspaceIndex, type AirspaceIndexEntry } from '@open-vfr/shared/notamMapLayers'
import { loadDailyUsePlans, plannedActiveFeatures } from '@open-vfr/shared/dailyUsePlan'
import { useTileDataTick } from '../utils/tileDerived'
import { loadTileGeoJson } from '../utils/geoJsonCache'

const EVERY_MS = 60_000

export function useDailyUsePlanAreas(enabled = true): Feature<Polygon | MultiPolygon>[] {
  const [index, setIndex] = useState<AirspaceIndexEntry[]>([])
  const [features, setFeatures] = useState<Feature<Polygon | MultiPolygon>[]>([])
  const dataTick = useTileDataTick()

  useEffect(() => {
    if (!enabled) return
    let live = true
    loadTileGeoJson('airspace').then((fc) => { if (live) setIndex(buildAirspaceIndex(fc)) }).catch(() => { /* offline: no highlight */ })
    return () => { live = false }
  }, [dataTick, enabled])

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
