import { useEffect, useRef, useState } from 'react'
import { clearTerrainCache } from '@open-vfr/shared/terrainCache'
import { onDeviceDataChange } from '../utils/offlineCache'
import { onRouteTerrainChange } from '../utils/routeTerrainStore'

/** Counts up when files were stored on the device while ground heights are `missing`: time to ask again (the terrain along
 *  the route, or a downloaded country, arrives after the profile has asked and got nothing). The shared answers of before
 *  are dropped with it: one with gaps would be handed out again. */
export function useStoredTerrainTick(missing: boolean): number {
  const [tick, setTick] = useState(0)
  const ref = useRef(missing)
  ref.current = missing
  useEffect(() => {
    const stored = () => { if (ref.current) { clearTerrainCache(); setTick((t) => t + 1) } }
    const offs = [onDeviceDataChange(stored), onRouteTerrainChange(stored)]
    return () => offs.forEach((off) => off())
  }, [])
  return tick
}
