/**
 * Keeps the aviation data the pilot may need without a connection on the device, automatically.
 *
 * The pilot downloads few countries (often only the home one, at a low basemap level) and streams the rest online.
 * Airspace, obstacles and aerodromes must not depend on the connection: while online, the aviation files (a few MB per
 * country, no basemap) of every country in the SAFETY set -- own position, route, home -- are saved to the device, and
 * stored copies (downloaded or saved) are brought up to date when the manifest names a newer version. Rules in
 * @open-vfr/shared/deviceAviationData:
 *  - missing safety countries are saved also in flight (that is when they matter);
 *  - updates of stored copies wait for the ground (data does not change under the pilot mid-flight);
 *  - auto-saved countries not needed for AUTO_SAVED_KEEP_MS are removed again (the pilot's own downloads never).
 *
 * "Online" = a manifest was fetched from the network this session (the stored copy from an earlier session says nothing
 * about the connection now). After a start without a connection the manifest is asked for again when the tile host answers, when
 * the app comes to the front, and every RETRY_MS. A failed save is tried again after RETRY_MS or at the next trigger.
 * Mounted once, by MapScreen.
 */
import { useEffect } from 'react'
import { AppState } from 'react-native'
import {
  countryDatasetFile, getSafetyCountries, getServedCountries, onSafetyCountriesChange, onServedCountriesChange,
} from '@open-vfr/shared/countryData'
import { planAutoSave, pruneAutoSaved } from '@open-vfr/shared/deviceAviationData'
import {
  ensureTileManifestFetched, getCachedTileManifest, manifestFetchedThisSession, loadTileManifest, onTileManifestChanged,
} from '@open-vfr/shared/tileManifest'
import { TILE_BASE } from '../config'
import { onTileHostOnline } from '../utils/connectivity'
import { isFlightActive, onFlightActiveChange } from '../utils/flightActive'
import {
  autoSavedCountries, autoSavedLastSeen, deviceAviation, removeAutoSaved, saveAviation, setAutoSavedLastSeen,
  userDownloadedCountries,
} from '../utils/offlineCache'

const RETRY_MS = 5 * 60_000

// Module level, not per mount: a remount (or a development double mount) must not start a second loop next to one that is
// still downloading. A trigger while a loop runs only asks it for one more pass.
let running = false
let again = false
/** The run function of the mounted instance: a loop that ends while a pass is still asked for hands it over to it. */
let latestRun: (() => Promise<void>) | null = null

export function useAviationAutoSave(): void {
  useEffect(() => {
    let alive = true
    let retryTimer: ReturnType<typeof setTimeout> | null = null

    const retryLater = () => { if (alive && !retryTimer) retryTimer = setTimeout(() => { retryTimer = null; connect() }, RETRY_MS) }
    /** There may be a connection (again). */
    const connect = () => { void ensureTileManifestFetched(TILE_BASE).then(trigger) }
    const trigger = () => { void run() }
    const run = async (): Promise<void> => {
      if (!alive) return
      if (running) { again = true; return }
      running = true
      try {
        do {
          again = false
          const manifest = getCachedTileManifest()
          if (!manifest || !manifestFetchedThisSession()) { retryLater(); break }
          const safety = getSafetyCountries()
          const plan = planAutoSave({ safety, device: deviceAviation(), served: getServedCountries(), flightActive: isFlightActive() })
          let failed = false
          for (const cc of [...plan.save, ...plan.update]) {
            if (!alive) return
            // A served country whose data is not published yet has nothing to save.
            if (!manifest.files[countryDatasetFile(cc, 'airspace')]) continue
            try { await saveAviation(cc) } catch (err) {
              failed = true
              console.warn(`[autoSave] ${cc} aviation data not saved:`, err)
            }
          }
          const pruned = pruneAutoSaved({
            lastSeen: autoSavedLastSeen(), autoSaved: autoSavedCountries(), user: userDownloadedCountries(), safety, now: Date.now(),
          })
          for (const cc of pruned.remove) removeAutoSaved(cc)
          setAutoSavedLastSeen(pruned.lastSeen)
          if (failed) retryLater()
        } while (again && alive)
      } catch (err) {
        console.warn('[autoSave] failed:', err)
      } finally {
        running = false
        // A pass asked for meanwhile (also by a newer mount, while this one was ending) runs now.
        if (again) { again = false; void latestRun?.() }
      }
    }
    latestRun = run

    // First run once this session's manifest fetch has settled (its first arrival, or a fetched copy equal to the stored
    // one, notifies nobody).
    void loadTileManifest(TILE_BASE).then(trigger)
    const offs = [
      onSafetyCountriesChange(trigger),
      onServedCountriesChange(trigger),
      onTileManifestChanged(trigger),
      onTileHostOnline(connect),
      // A landing lets the held-back updates through.
      onFlightActiveChange((flying) => { if (!flying) trigger() }),
    ]
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') connect() })
    return () => {
      alive = false
      if (latestRun === run) latestRun = null
      offs.forEach(off => off())
      sub.remove()
      if (retryTimer) clearTimeout(retryTimer)
    }
  }, [])
}
