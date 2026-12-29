/**
 * Stores the terrain along the planned route while online (routeTerrainStore), so that a flight through a country without
 * downloaded terrain keeps its ground line and heights above ground when the connection drops. Runs once the route has
 * been still for SETTLE_MS, when the manifest is first fetched or names new data, and when the app comes to the front; a failed save again
 * after RETRY_MS, then less and less often. "Online" as in useAviationAutoSave: a manifest was fetched this session.
 */
import { useEffect } from 'react'
import { AppState } from 'react-native'
import { getServedCountries } from '@open-vfr/shared/countryData'
import { loadTileManifest, manifestFetchedThisSession, onTileManifestChanged, onTileManifestFetched } from '@open-vfr/shared/tileManifest'
import { TILE_BASE } from '../config'
import { isFlightActive, onFlightActiveChange } from '../utils/flightActive'
import { saveRouteTerrain } from '../utils/routeTerrainStore'

const SETTLE_MS = 10_000
/** Between tries after a failure: twice as long each time, up to an hour. */
const RETRY_MS = 5 * 60_000
const RETRY_MAX_MS = 60 * 60_000

export function useRouteTerrainSave(waypoints: readonly { lat: number; lng: number }[]): void {
  const key = waypoints.length < 2 ? '' : waypoints.map((w) => `${w.lat.toFixed(3)},${w.lng.toFixed(3)}`).join('|')
  useEffect(() => {
    if (!key) return
    const route = key.split('|').map((p) => { const [lat, lng] = p.split(',').map(Number); return { lat: lat!, lng: lng! } })
    const ac = new AbortController()
    let timer: ReturnType<typeof setTimeout> | null = null
    let failures = 0
    const later = (ms: number) => { if (timer) clearTimeout(timer); timer = setTimeout(() => { void run() }, ms) }
    const run = async (): Promise<void> => {
      await loadTileManifest(TILE_BASE)
      if (ac.signal.aborted || !manifestFetchedThisSession()) return
      try {
        await saveRouteTerrain(route, getServedCountries(), isFlightActive(), ac.signal)
        failures = 0
      } catch (err) {
        console.warn('[routeTerrain] not all stored:', err)
        if (!ac.signal.aborted) later(Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** failures++))
      }
    }
    later(SETTLE_MS)
    const offs = [
      onTileManifestChanged(() => later(SETTLE_MS)),
      onTileManifestFetched(() => later(SETTLE_MS)),                      // started without a connection
      onFlightActiveChange((flying) => { if (!flying) later(SETTLE_MS) }), // a held-back newer version
    ]
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') later(SETTLE_MS) })
    return () => { ac.abort(); if (timer) clearTimeout(timer); offs.forEach((off) => off()); sub.remove() }
  }, [key])
}
