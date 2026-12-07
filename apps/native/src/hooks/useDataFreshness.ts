/**
 * Data-freshness state for the map screen.
 *
 *  - outdatedAirac: countries whose PUBLISHED airspace data (server manifest) is from a superseded AIRAC cycle.
 *  - expiredOnDevice: countries whose airspace copy STORED on the device (downloaded or saved automatically) is from an
 *    AIRAC cycle that has ended. Judged by the cycle recorded with the copy and the clock, so it also works offline,
 *    which is exactly when the stored copy is what the app uses. Online, useAviationAutoSave replaces outdated copies
 *    (on the ground), and the entry goes away by itself. Countries already in outdatedAirac are left out (one notice).
 *  - lastCheck: when a manifest was last fetched from the network (ms), for "last checked" in the notice.
 *
 * Re-fetches manifest.json when the app returns to the foreground (throttled) instead of relying only on the bootstrap
 * fetch -- a phone woken at the aircraft after days in a bag otherwise keeps judging freshness against the manifest it
 * saw days ago. Native counterpart of the visibilitychange re-check in @open-vfr/shared/tileManifest's
 * startTileManifestPolling().
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import {
  getCachedTileManifest, isTileManifestFromStorage, loadTileManifest, onTileManifestChanged, refreshTileManifest,
} from '@open-vfr/shared/tileManifest'
import { currentAiracCycle, findOutdatedAirac } from '@open-vfr/shared/airac'
import { expiredOnDevice as findExpiredOnDevice } from '@open-vfr/shared/deviceAviationData'
import { TILE_BASE } from '../config'
import { deviceAviation, lastManifestCheck, onDeviceDataChange, recordManifestCheck } from '../utils/offlineCache'

const MIN_RECHECK_MS = 5 * 60 * 1000

export interface DataFreshness {
  outdatedAirac: { country: string; cycle: string }[]
  expiredOnDevice: { country: string; cycle: string }[]
  /** Last manifest fetched from the network (ms), null if never. */
  lastCheck: number | null
  currentAirac: string
  checking: boolean
  recheck: () => void
}

function deviceExpired(outdated: { country: string }[]): { country: string; cycle: string }[] {
  const published = new Set(outdated.map(o => o.country))
  try {
    return findExpiredOnDevice(deviceAviation()).filter(e => !published.has(e.country))
  } catch { return [] }
}

export function useDataFreshness(): DataFreshness {
  const [outdatedAirac, setOutdated] = useState(() => findOutdatedAirac(getCachedTileManifest()))
  const [expiredOnDevice, setExpired] = useState(() => deviceExpired(findOutdatedAirac(getCachedTileManifest())))
  const [lastCheck, setLastCheck] = useState<number | null>(() => { try { return lastManifestCheck() } catch { return null } })
  const [checking, setChecking] = useState(false)
  const lastCheckRef = useRef(0)

  const apply = useCallback(() => {
    // A manifest fetched now (not the stored copy of an earlier session) counts as a check.
    if (getCachedTileManifest() && !isTileManifestFromStorage()) {
      try { recordManifestCheck() } catch { /* bookkeeping only */ }
    }
    const outdated = findOutdatedAirac(getCachedTileManifest())
    setOutdated(outdated)
    setExpired(deviceExpired(outdated))
    try { setLastCheck(lastManifestCheck()) } catch { /* keep */ }
  }, [])

  const recheck = useCallback(() => {
    lastCheckRef.current = Date.now()
    setChecking(true)
    refreshTileManifest(TILE_BASE).then(apply).finally(() => setChecking(false))
  }, [apply])

  useEffect(() => {
    // Bootstrap fetch is already in flight from index.js -- reuse it.
    lastCheckRef.current = Date.now()
    loadTileManifest(TILE_BASE).then(apply)
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return
      if (Date.now() - lastCheckRef.current >= MIN_RECHECK_MS) recheck()
      // The clock moves on while the app sleeps: a stored copy can expire without any data change.
      else setExpired(deviceExpired(findOutdatedAirac(getCachedTileManifest())))
    })
    // A stored copy replaced (automatic update) or removed.
    const offDevice = onDeviceDataChange(() => setExpired(deviceExpired(findOutdatedAirac(getCachedTileManifest()))))
    const offManifest = onTileManifestChanged(apply)
    return () => { sub.remove(); offDevice(); offManifest() }
  }, [apply, recheck])

  return { outdatedAirac, expiredOnDevice, lastCheck, currentAirac: currentAiracCycle(), checking, recheck }
}
