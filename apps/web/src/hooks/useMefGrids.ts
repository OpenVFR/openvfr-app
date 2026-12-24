/**
 * useMefGrids (web) — the flight's countries' grid-maximum-elevation files
 * (`<cc>-mef.mef`, a few MB, see @open-vfr/shared/mefGrid) for the offline
 * corridor-maximum MSA. A missing file (pipeline not run yet / offline and
 * uncached) simply yields no grid: MSA then uses the centreline samples only.
 */
import { useEffect, useState } from 'react'
import { loadMefGrids, sameMefGrids, type MefGrid } from '@open-vfr/shared/mefGrid'
import { countryMefFile } from '@open-vfr/shared/countryData'
import { versionedTileUrlReady, onTileManifestChanged } from '@open-vfr/shared/tileManifest'
import { useActiveCountries, useSafetyCountries } from '../utils/countryData'
import { TILES_BASE_URL } from '../utils/env'

async function fetchBytes(url: string): Promise<Uint8Array> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return new Uint8Array(await res.arrayBuffer())
}

/** A grid that did not load is tried again this often, this many times (a country may simply have no grid). */
const RETRY_MS = 20_000
const MAX_RETRIES = 5

export function useMefGrids(): MefGrid[] {
  // The safety set (route + position + home): every user of the grids is about the flight, and panning in flight must not
  // unpack another country's grid and rebuild the obstacle set. The active set only until the safety set is known.
  const active = useActiveCountries(), safety = useSafetyCountries()
  const { countries, key } = safety.countries.length > 0 ? safety : active
  const [grids, setGrids] = useState<MefGrid[]>([])
  // A manifest change (new data, or the first manifest after an unversioned fallback) reloads with the new URLs.
  const [manifestTick, setManifestTick] = useState(0)
  useEffect(() => onTileManifestChanged(() => setManifestTick(t => t + 1)), [])
  const [retry, setRetry] = useState(0)
  useEffect(() => setRetry(0), [key, manifestTick])
  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | null = null
    // Versioned URLs only: wait for the tile manifest (bounded) before building them.
    void Promise.all(countries.map(c => versionedTileUrlReady(TILES_BASE_URL, countryMefFile(c)))).then((urls) => {
      if (!alive) return
      const sources = urls.map(url => ({ key: url, load: () => fetchBytes(url) }))
      return loadMefGrids(sources).then((g) => {
        if (!alive) return
        setGrids(prev => (sameMefGrids(prev, g) ? prev : g))   // same grids: no new array, no render
        if (g.length < countries.length && retry < MAX_RETRIES) timer = setTimeout(() => setRetry(r => r + 1), RETRY_MS)
      })
    })
    return () => { alive = false; if (timer) clearTimeout(timer) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, manifestTick, retry])
  return grids
}
