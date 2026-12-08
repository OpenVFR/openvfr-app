import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type * as maplibregl from 'maplibre-gl'
import {
  subscribePmtilesHealth, getPmtilesHealth, pmtilesSourceIds, recoveryDelayMs,
} from '../utils/pmtilesRetry'
import css from './MapDataNotice.module.css'
import { useOnlineStatus } from '../hooks/useOnlineStatus'

/**
 * Reads every PMTiles-backed source again: `setUrl` with the source's own URL fetches its header again (a header read that
 * failed leaves the source without tile information) and then reloads its tiles, errored ones included.
 */
function reloadPmtilesSources(map: maplibregl.Map): void {
  const style = map.getStyle()
  for (const id of pmtilesSourceIds(style?.sources as Record<string, { type?: string; url?: string }> | undefined)) {
    const src = map.getSource(id) as maplibregl.VectorTileSource | undefined
    if (!src) continue
    try {
      if (src.url) src.setUrl(src.url)
      else map.refreshTiles(id)
    } catch { /* source removed meanwhile (country switch): nothing to reload */ }
  }
}

/**
 * Says so when map data cannot be read, instead of leaving blank tiles unexplained, and brings it back by itself:
 *  - the connection returns (`online`): the sources are reloaded at once;
 *  - every attempt failed while online: reloaded after 15 s, then 30 s, 60 s, at most every 2 minutes, only while the
 *    failure lasts (no timer runs when all is well);
 *  - the person taps Retry.
 * Offline it says that instead: the web app keeps no map data of its own for offline use (flying without a connection is
 * what the native app's offline data is for). What was loaded earlier can still come from the browser's cache (the
 * data files are versioned and cached for a long time), anything else does not load.
 * Retry timing and health tracking: utils/pmtilesRetry.ts.
 */
export default function MapDataNotice({ map }: { map: maplibregl.Map | null }) {
  const health = useSyncExternalStore(subscribePmtilesHealth, getPmtilesHealth)
  const online = useOnlineStatus()
  // The offline notice can be closed; it comes back with the next offline spell.
  const [offlineDismissed, setOfflineDismissed] = useState(false)
  useEffect(() => { if (online) setOfflineDismissed(false) }, [online])
  const mapRef = useRef(map)
  mapRef.current = map

  useEffect(() => {
    const onOnline = () => { if (mapRef.current) reloadPmtilesSources(mapRef.current) }
    window.addEventListener('online', onOnline)
    return () => window.removeEventListener('online', onOnline)
  }, [])

  const failed = health === 'failed'
  useEffect(() => {
    if (!failed) return
    let episode = 0
    let timer: ReturnType<typeof setTimeout>
    const schedule = () => {
      timer = setTimeout(() => {
        if (navigator.onLine !== false && mapRef.current) reloadPmtilesSources(mapRef.current)
        episode++
        schedule()
      }, recoveryDelayMs(episode))
    }
    schedule()
    return () => clearTimeout(timer)
  }, [failed])

  if (!online) {
    if (offlineDismissed) return null
    return (
      <div className={`${css.notice} ${css.failed}`} role="status" data-testid="map-offline-notice">
        <span>Offline: only map data loaded earlier is available</span>
        <button type="button" className={css.retry} aria-label="Dismiss" onClick={() => setOfflineDismissed(true)}>×</button>
      </div>
    )
  }
  if (health === 'ok' || !map) return null
  return (
    <div className={`${css.notice} ${failed ? css.failed : ''}`} role="status" data-testid="map-data-notice">
      <span>{failed ? 'Some map data could not be loaded' : 'Map data is slow to load, retrying…'}</span>
      <button type="button" className={css.retry} onClick={() => reloadPmtilesSources(map)}>Retry</button>
    </div>
  )
}
