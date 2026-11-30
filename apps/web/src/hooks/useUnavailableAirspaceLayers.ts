import { useEffect, useState } from 'react'
import { currentUnavailableAirspaceLayers, watchUnavailableAirspaceLayers } from '@open-vfr/shared/airspaceLayers'
import { TILES_BASE_URL } from '../utils/env'

/** Ids of the optional airspace layer switches (nature reserves, ...) that none of the selected countries has data for. */
export function useUnavailableAirspaceLayers(): Set<string> {
  const [hidden, setHidden] = useState(currentUnavailableAirspaceLayers)
  useEffect(() => watchUnavailableAirspaceLayers(TILES_BASE_URL, setHidden), [])
  return hidden
}
