/**
 * What of the flight's countries would be missing without a connection (@open-vfr/shared/offlineReadiness), for the map's
 * offline status and the pre-flight prompt -- one source, so both say the same.
 *
 * Countries: those the route surely reaches (land outlines along the legs) plus the one under `position`. The per-country
 * answer comes at once (file checks); terrain is then checked against the stored terrain itself, because archives overlap
 * at borders (Denmark's covers the Skåne coast): a country whose route points the stored terrain answers is not a terrain
 * gap. Recomputed when the route, the position's country or the stored files change -- not per frame.
 */
import { useEffect, useMemo, useState } from 'react'
import { offlineGaps, refineTerrainGaps, type CountryGap } from '@open-vfr/shared/offlineReadiness'
import { samplesAlongRoute } from '@open-vfr/shared/routeSamples'
import { POINT_MARGIN_KM } from '@open-vfr/shared/countryScope'
import { routeCountriesAlong } from '@open-vfr/shared/preflightPrompts'
import { countryAt, nearestCountry } from '@open-vfr/shared/countryShapes'
import { countryOnDevice } from '../utils/offlineCache'
import { getDownloadedDem } from '../utils/terrainDem'
import { useTileDataTick } from '../utils/tileDerived'
import { useServedCountries } from './useCountries'

type Pt = { lat: number; lng: number }

/** The country under a point, offshore the nearest coast within POINT_MARGIN_KM (not every neighbour near a border). */
export function countryUnder(p: Pt | null): string | null {
  return p ? countryAt(p.lat, p.lng) ?? nearestCountry(p.lat, p.lng, POINT_MARGIN_KM) : null
}

export function useOfflineGaps(route: readonly Pt[], position: Pt | null, enabled = true): CountryGap[] {
  const tick = useTileDataTick()
  const served = useServedCountries()
  const posCc = countryUnder(position)
  const routeKey = route.map(p => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join('|')
  const samples = useMemo(() => (route.length >= 2 ? samplesAlongRoute(route, 5) : []),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [routeKey])
  const countries = useMemo(() => {
    const out = route.length >= 2 ? routeCountriesAlong(route as { lat: number; lng: number; name?: string }[]) : []
    if (posCc && !out.includes(posCc)) out.push(posCc)
    return out.filter(c => served.includes(c))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey, posCc, served])
  const base = useMemo(() => (enabled ? offlineGaps(countries, countryOnDevice) : []),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [countries, tick, enabled])
  const [refined, setRefined] = useState<CountryGap[]>(base)
  useEffect(() => {
    setRefined(base)
    if (!base.some(g => g.terrain)) return
    let cancelled = false
    const pointsOf = (cc: string): Pt[] => {
      const pts = samples.filter(p => countryAt(p.lat, p.lng) === cc)
      if (cc === posCc && position) pts.push(position)
      return pts
    }
    // Downloaded archives only: the strip stored along a route does not make the country's terrain complete.
    refineTerrainGaps(base, pointsOf, getDownloadedDem())
      .then(r => { if (!cancelled) setRefined(r) })
      .catch(() => { /* keep the per-country answer */ })
    return () => { cancelled = true }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, samples])
  return refined
}
