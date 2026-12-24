import { useEffect, useRef, useState } from 'react'
import { onDeviceDataChange } from '../utils/offlineCache'

/** Counts up when files were stored on the device while ground heights are `missing`: time to ask again (the terrain along
 *  the route, or a downloaded country, arrives after the profile has asked and got nothing). */
export function useStoredTerrainTick(missing: boolean): number {
  const [tick, setTick] = useState(0)
  const ref = useRef(missing)
  ref.current = missing
  useEffect(() => onDeviceDataChange(() => { if (ref.current) setTick((t) => t + 1) }), [])
  return tick
}
