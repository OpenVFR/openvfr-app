/**
 * useMefGrids (native) — the grid-maximum-elevation files (`<cc>-mef.mef`, a
 * few MB each, see @open-vfr/shared/mefGrid) of the safety set (route + position + home; the active
 * countries until that is known), for the
 * offline corridor-maximum MSA: a route across a border has the grid of both
 * sides. Each file is read from the device when its stored copy is current
 * (downloaded, or saved automatically with the safety set's aviation data),
 * else fetched by its versioned URL; a failed fetch falls back to an older
 * stored copy. Small enough for fetch(); unlike the large pmtiles archives
 * it is never read in ranges. A missing file yields no grid for that country,
 * so MSA there falls back to the centreline samples only.
 */
import { useTileDataTick } from '../utils/tileDerived'
import { useEffect, useState } from 'react'
import { loadMefGrids, sameMefGrids, type MefGrid } from '@open-vfr/shared/mefGrid'
import { countryMefFile, getActiveCountries, getSafetyCountries } from '@open-vfr/shared/countryData'
import { waitForTileManifest } from '@open-vfr/shared/tileManifest'
import { TILE_BASE, tileFileUrl } from '../config'
import { currentLocalUri, localUriIfCached } from '../utils/offlineCache'

async function fetchBytes(uri: string): Promise<Uint8Array> {
  const res = await fetch(uri)
  if (!res.ok && !uri.startsWith('file:')) throw new Error(`HTTP ${res.status}`)
  return new Uint8Array(await res.arrayBuffer())
}

/** One country's grid source: the current stored copy, else the network with an older stored copy as the fallback. */
function mefSource(cc: string): { key: string; load: () => Promise<Uint8Array> } {
  const fileName = countryMefFile(cc)
  const local = currentLocalUri(fileName)
  if (local) return { key: local, load: () => fetchBytes(local) }
  const url = tileFileUrl(fileName)
  return {
    key: url,
    load: () => fetchBytes(url).catch((err: unknown) => {
      const stored = localUriIfCached(fileName)
      if (stored) {
        console.warn(`[useMefGrids] ${fileName}: network failed, using the OLDER stored grid:`, err)
        return fetchBytes(stored)
      }
      throw err
    }),
  }
}

export function useMefGrids(): MefGrid[] {
  const [grids, setGrids] = useState<MefGrid[]>([])
  const tick = useTileDataTick()
  useEffect(() => {
    let alive = true
    // Remote files only by their versioned URL (waits for the manifest, bounded); stored copies need no wait but the
    // same wait keeps the order simple.
    void waitForTileManifest(TILE_BASE).then(() => {
      if (!alive) return
      // The same grids (cached per file in loadMefGrids) keep the same array: every data tick (a pan that changes the
      // active countries, a manifest check) otherwise handed out a new one and re-ran the MSA, the obstacle set and the
      // profile in every user of this hook for unchanged data.
      return loadMefGrids((getSafetyCountries().length > 0 ? getSafetyCountries() : getActiveCountries()).map(mefSource))
        .then((g) => { if (alive) setGrids(prev => (sameMefGrids(prev, g) ? prev : g)) })
    }).catch((err: unknown) => { console.warn('[useMefGrids] grids not loaded:', err) })
    return () => { alive = false }
  }, [tick])
  return grids
}
