import { useEffect, useState } from 'react'
import { groundHere } from '@open-vfr/shared/groundHere'
import { pointElevationFt } from '@open-vfr/shared/pointElevation'
import type { Units } from '@open-vfr/shared/units'
import { API_BASE } from '../config'
import { authHeaders } from '../utils/authClient'
import { getOfflineDem } from '../utils/terrainDem'
import { useMefGrids } from './useMefGrids'

/** The ground at a tapped point, null when nothing is tapped (texts of @open-vfr/shared/groundHere); `loading` until the lookup has answered. */
export function useGroundHere(point: { lat: number; lng: number } | null, units: Units): { ground: string | null; around: string | null; loading: boolean } {
  const lat = point?.lat ?? null, lng = point?.lng ?? null
  const grids = useMefGrids()
  const [at, setAt] = useState<{ lat: number; lng: number; ft: number | null } | null>(null)
  useEffect(() => {
    if (lat == null || lng == null) return
    let alive = true
    void pointElevationFt(lat, lng, { dem: getOfflineDem(), baseUrl: API_BASE, headers: authHeaders }).then((ft) => { if (alive) setAt({ lat, lng, ft }) })
    return () => { alive = false }
  }, [lat, lng])
  const here = at?.lat === lat && at.lng === lng ? at : null
  if (lat == null || lng == null) return { ground: null, around: null, loading: false }
  return { ...groundHere(here?.ft ?? null, grids, lat, lng, units), loading: !here }
}
