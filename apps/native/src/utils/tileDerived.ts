/**
 * Data derived from one of the active country's tile files (an aerodrome list,
 * airspace polygons, ...), cached per versioned URL.
 *
 * Replaces the per-hook "module cache + loading flag + listeners" pattern,
 * which had two problems once URLs became versioned: a reset on a manifest
 * change could not stop a load already in flight (an unversioned response
 * could land in the cache after the reset), and mounted hooks never loaded
 * again after a reset. Here the cached result belongs to the URL it was
 * loaded from: a new file version or another country is a new URL and so a
 * new load, an unchanged file keeps its result (no refetch of every dataset
 * when one file changes), and a late result of an older URL is never handed
 * out for the current one. Hooks re-run their load on `useTileDataTick()`.
 */
import { useEffect, useState } from 'react'
import { tileUrlReady, onTileDataChange, type TileKey } from '../config'
import { loadTileGeoJsonAt } from './geoJsonCache'

/** Wait before a failed load is repeated. */
const RETRY_FAILED_LOAD_MS = 20_000

export function createTileDerived<T>(key: TileKey, derive: (fc: GeoJSON.FeatureCollection) => T): () => Promise<T> {
  let cur: { url: string; p: Promise<T> } | null = null
  return async () => {
    const url = await tileUrlReady(key)
    if (!cur || cur.url !== url) {
      const mine = { url, p: loadTileGeoJsonAt(key, url).then(derive) }
      cur = mine
      mine.p.catch(() => { if (cur === mine) cur = null })        // a failed load is retried next time
    }
    return cur.p
  }
}

/** Ticks when data loaded earlier may be outdated (country or manifest change): put it in a load effect's deps. */
export function useTileDataTick(): number {
  const [tick, setTick] = useState(0)
  useEffect(() => onTileDataChange(() => setTick(t => t + 1)), [])
  return tick
}

/** Loads with `load` on mount and on every data tick; a result of an earlier run is dropped. */
export function useTileDerived<T>(load: () => Promise<T>, enabled = true): T | null {
  const tick = useTileDataTick()
  const [value, setValue] = useState<T | null>(null)
  // A failed load (no network at start, a stalled link) is tried again: without it the data stayed missing for
  // the whole session unless a country or manifest change happened to tick.
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let alive = true
    let timer: ReturnType<typeof setTimeout> | null = null
    load().then((v) => { if (alive) setValue(v) }).catch(() => {
      /* keep what we have; with nothing yet, look again shortly */
      if (alive) timer = setTimeout(() => setRetry(r => r + 1), RETRY_FAILED_LOAD_MS)
    })
    return () => { alive = false; if (timer) clearTimeout(timer) }
  }, [tick, retry, enabled, load])
  return value
}
