/**
 * useNotamAirspaceMatch (native) -- matches regional NOTAMs to charted
 * restricted/danger/TRA areas by designator ("ESD873", "ESR22A"), so the map
 * can hide the NOTAM's coarse Q-line circle and show the real charted
 * polygon highlighted instead. Mirrors apps/web/src/hooks/
 * useNotamAirspaceMatch.ts; the matching itself is shared
 * (@open-vfr/shared/notamMapLayers).
 *
 * The airspace GeoJSON is that of the active countries (geoJsonCache: the
 * same merged data AviationMap draws and the popup queries), cached per data
 * key here, so a country or data update loads fresh. Offline-safe: a failed
 * load just means no matches, i.e. the circles stay.
 */
import { useTileDataTick } from '../utils/tileDerived'
import { useEffect, useMemo, useState } from 'react'
import type { NotamItem } from '@open-vfr/shared/fetchNotam'
import {
  buildAirspaceIndex, matchNotamsToAirspace,
  type AirspaceIndexEntry, type MatchedAirspaceNotam,
} from '@open-vfr/shared/notamMapLayers'
import type { DatasetSource } from '@open-vfr/shared/countryData'
import { tileDataSourceReady } from '../utils/geoJsonCache'

export type { MatchedAirspaceNotam }

// One entry: the index of the current data key only (an older set's index is of no use and holds memory).
let _index: { key: string; p: Promise<AirspaceIndexEntry[]> } | null = null
function loadIndex(src: DatasetSource): Promise<AirspaceIndexEntry[]> {
  if (!_index || _index.key !== src.key) {
    const mine = { key: src.key, p: src.load().then(buildAirspaceIndex) }
    mine.p.catch(() => { if (_index === mine) _index = null }) // retry on next mount
    _index = mine
  }
  return _index.p
}

export function useNotamAirspaceMatch(regionalNotams: NotamItem[], enabled = true): {
  matches: MatchedAirspaceNotam[]
  /** NOTAM nmsIds whose designators are all charted -- hide their ad-hoc circle. */
  matchedNotamIds: Set<string>
} {
  const [index, setIndex] = useState<AirspaceIndexEntry[]>([])
  // Country or manifest change: reload (the versioned URL differs then).
  const dataTick = useTileDataTick()

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    tileDataSourceReady('airspace').then(loadIndex).then(i => { if (!cancelled) setIndex(i) }).catch(() => { /* offline: circles stay */ })
    return () => { cancelled = true }
  }, [dataTick, enabled])

  return useMemo(() => matchNotamsToAirspace(index, regionalNotams), [index, regionalNotams])
}
