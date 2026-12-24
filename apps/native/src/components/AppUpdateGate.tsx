/**
 * When app updates (expo-updates) are checked and applied beyond the one check
 * expo-updates makes at every cold start. Renders nothing.
 *
 *  - Back in the foreground after at least an hour in the background: check
 *    once and download (a pilot who keeps the app in the background for days
 *    would otherwise run old code until the system closes it). A check that
 *    fails (offline) or is skipped in flight stays due for the next return.
 *  - An urgent update (published with --urgent, or a roll back to the built-in
 *    bundle) is applied by restarting the app at a safe moment: when the app
 *    comes back from at least MIN_BACKGROUND_MS in the background, or when the
 *    download finishes within JUST_OPENED_MS of a cold start or of such a
 *    return (the pilot has only just opened the app). Other updates are used
 *    from the next cold start, as before.
 *  - Not on Android (canRestartInPlace): an urgent update is used from the next cold start there, and AppUpdateBanner asks for it.
 *  - "Back in the foreground" means a real stay in `background`: inactive ->
 *    active (iOS Control Centre, system prompts) and short background trips
 *    (Android permission dialogs, pickers, the passkey sheet) do not count, so
 *    a restart never discards the result of such an action.
 *  - Nothing of this while a flight is active (isFlightActive). An update is
 *    restarted into at most once, across processes (RESTART_FILE): if it fails
 *    to launch and expo-updates falls back to older code, it is not retried
 *    on every start. No restart when that record cannot be written; a restart
 *    that is refused (reloadAsync fails) clears it again.
 *  The route in progress is saved on the device and survives a restart; its
 *  undo history does not.
 *
 * components/AppUpdateBanner.tsx tells the pilot (never in flight) that a downloaded update is ready, with Restart / Later.
 *
 * Event-driven only (AppState, expo-updates state events): no timers, no
 * polling. Mount only when updates are enabled (Updates.isEnabled).
 */
import { useEffect, useRef } from 'react'
import { AppState, type AppStateStatus } from 'react-native'
import * as Updates from 'expo-updates'
import { File, Paths } from 'expo-file-system'
import { isFlightActive } from '../utils/flightActive'
import { canRestartInPlace } from '../utils/updateRestart'
import { PROCESS_STARTED_AT, isUrgentUpdate } from '../appUpdates'

const FOREGROUND_CHECK_AFTER_MS = 60 * 60 * 1000
const JUST_OPENED_MS = 30 * 1000
const MIN_BACKGROUND_MS = 5 * 1000
const RESTART_FILE = 'app-update-restart.json'

let restarting = false
// Cold start, or the last real return from the background.
let openedAt = PROCESS_STARTED_AT

/** Identifies a pending update: its id, or the commit time of a rollback. */
function updateKey(u: Updates.UpdateInfo | undefined): string | null {
  if (!u) return null
  return u.type === Updates.UpdateInfoType.ROLLBACK ? `rollback:${u.createdAt.toISOString()}` : u.updateId
}

function lastRestartedInto(): string | null {
  try {
    const f = new File(Paths.document, RESTART_FILE)
    return f.exists ? ((JSON.parse(f.textSync()) as { key?: string }).key ?? null) : null
  } catch {
    return null
  }
}

/** Record `key` (or clear the record with null); false when that failed. */
function rememberRestart(key: string | null): boolean {
  try {
    const f = new File(Paths.document, RESTART_FILE)
    if (f.exists) f.delete()
    if (key !== null) f.writeSync(JSON.stringify({ key }))
    return true
  } catch (e) {
    console.warn('[appUpdates] could not record the restart:', e)
    return false
  }
}

function restartIntoUpdate(key: string | null, why: string): void {
  if (!canRestartInPlace() || restarting || !key || isFlightActive()) return
  if (lastRestartedInto() === key) return  // tried before: not again
  // Without the record, an update that fails to launch could restart the app
  // on every start: no record, no restart (it is used from the next cold start).
  if (!rememberRestart(key)) return
  restarting = true
  console.log(`[appUpdates] restarting into an urgent update (${why})`)
  Updates.reloadAsync().catch((e) => {
    // Not restarted: forget it, so a later safe moment can try again.
    restarting = false
    rememberRestart(null)
    console.warn('[appUpdates] restart failed:', e)
  })
}

/** true when the check ran (whatever it found), false when it failed. */
async function checkAndDownload(): Promise<boolean> {
  try {
    const check = await Updates.checkForUpdateAsync()
    if (check.isAvailable || check.isRollBackToEmbedded) await Updates.fetchUpdateAsync()
    return true
  } catch (e) {
    console.warn('[appUpdates] foreground check failed:', e)
    return false
  }
}

export function AppUpdateGate(): null {
  const { isUpdatePending, downloadedUpdate, isUpdateAvailable, availableUpdate } = Updates.useUpdates()
  // A roll back to the built-in bundle found by the cold-start check is only
  // reported as available, never as pending (expo-updates 58, Android startup
  // procedure), although it is already stored and used from the next start.
  const rollbackFound = isUpdateAvailable && availableUpdate?.type === Updates.UpdateInfoType.ROLLBACK
  const urgentKey = isUpdatePending && isUrgentUpdate(downloadedUpdate) ? updateKey(downloadedUpdate)
    : rollbackFound ? updateKey(availableUpdate) : null
  const urgentRef = useRef(urgentKey)
  urgentRef.current = urgentKey

  // Downloaded right after the app was opened: the pilot has only just opened it.
  useEffect(() => {
    if (urgentKey && Date.now() - openedAt < JUST_OPENED_MS) restartIntoUpdate(urgentKey, 'just opened')
  }, [urgentKey])

  useEffect(() => {
    let backgroundSince: number | null = null
    let lastCheckAt = PROCESS_STARTED_AT
    let checkDue = false
    let checking = false
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      if (next === 'background') {
        backgroundSince ??= Date.now()
        return
      }
      if (next !== 'active' || backgroundSince === null) return  // inactive -> active: never left
      const away = Date.now() - backgroundSince
      backgroundSince = null
      if (away < MIN_BACKGROUND_MS) return  // a dialog, picker or sheet: not a return
      openedAt = Date.now()
      if (urgentRef.current) {
        restartIntoUpdate(urgentRef.current, 'back in the foreground')
        return
      }
      if (Date.now() - lastCheckAt >= FOREGROUND_CHECK_AFTER_MS) checkDue = true
      if (checkDue && !checking && !isFlightActive()) {
        checking = true
        void checkAndDownload().then((ok) => {
          checking = false
          if (ok) { checkDue = false; lastCheckAt = Date.now() }
        })
      }
    })
    return () => sub.remove()
  }, [])

  return null
}
