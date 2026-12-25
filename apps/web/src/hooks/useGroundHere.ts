import { useEffect, useState } from 'react'
import { groundHere } from '@open-vfr/shared/groundHere'
import { pointElevationFt } from '@open-vfr/shared/pointElevation'
import type { Units } from '@open-vfr/shared/units'
import { API_BASE_URL } from '../utils/env'
import { getRemoteDem } from '../utils/terrainDem'
import { useMefGrids } from './useMefGrids'

/** The ground at a tapped point (texts of @open-vfr/shared/groundHere); `loading` until the lookup has answered. */
export function useGroundHere(lat: number, lng: number, units: Units): { ground: string | null; around: string | null; loading: boolean } {
  const grids = useMefGrids()
  const [at, setAt] = useState<{ lat: number; lng: number; ft: number | null } | null>(null)
  useEffect(() => {
    let alive = true
    void pointElevationFt(lat, lng, { dem: getRemoteDem(), baseUrl: API_BASE_URL }).then((ft) => { if (alive) setAt({ lat, lng, ft }) })
    return () => { alive = false }
  }, [lat, lng])
  const here = at?.lat === lat && at.lng === lng ? at : null
  return { ...groundHere(here?.ft ?? null, grids, lat, lng, units), loading: !here }
}
