/**
 * Crash-loop breaker, device side (rules: @open-vfr/shared/bootGuard). Import this module first in the app.
 *
 * Only a start that mounts the map counts (reportMapMounting): the crash it guards against is the map's. A start on the login screen,
 * a headless relaunch for the location task, or a blocked "update required" start never arms it. An armed start is "unhealthy" until
 * the map style has loaded and the app stayed up HEALTHY_AFTER_MS, or the app went to the background (a normal exit, whatever the
 * map was doing). App.tsx shows SafeModeScreen (no map) for a start that finds SAFE_MODE_AFTER_UNHEALTHY_STARTS unhealthy ones, which
 * fetches an update and restarts into it. Every failure here is swallowed: this guard must never be what breaks the app.
 */
import { AppState } from 'react-native'
import * as Updates from 'expo-updates'
import { File, Paths } from 'expo-file-system'
import { crashCheckLog } from './crashCheck'
import { healthyRecord, parseBootRecord, shouldRunSafeMode, startBoot, type BootRecord } from '@open-vfr/shared/bootGuard'

const FILE = 'boot-guard.json'
const HEALTHY_AFTER_MS = 10_000

const updateKey = (): string => {
  try { return Updates.isEnabled && !Updates.isEmbeddedLaunch && Updates.updateId ? Updates.updateId : 'embedded' } catch { return 'embedded' }
}

function readFile(name: string): BootRecord | null {
  try {
    const f = new File(Paths.document, name)
    return f.exists ? parseBootRecord(JSON.parse(f.textSync())) : null
  } catch { return null }
}

/** The record, or the temporary copy of an interrupted write. */
const read = (): BootRecord | null => readFile(FILE) ?? readFile(`${FILE}.tmp`)

/** Written beside and moved over the file: a failed or killed write keeps the previous count (read falls back to the .tmp). */
function write(r: BootRecord): void {
  try {
    const tmp = new File(Paths.document, `${FILE}.tmp`)
    tmp.writeSync(JSON.stringify(r))   // File.write overwrites an existing file by itself
    const f = new File(Paths.document, FILE)
    if (f.exists) f.delete()
    tmp.moveSync(f)
  } catch (e) { console.warn('[bootGuard] could not write the record:', e) }
}

const id = updateKey()
const previous = read()
let found = startBoot(previous, id).found   // unhealthy starts of this update before this one; nothing is written until the map mounts

let safe = shouldRunSafeMode(found)
let armed = false
let healthy = false
let timer: ReturnType<typeof setTimeout> | null = null

function markHealthy(): void {
  if (!armed || healthy || safe) return
  healthy = true
  if (timer) clearTimeout(timer)
  write(healthyRecord(id))
}

AppState.addEventListener('change', (s) => { if (s === 'background') markHealthy() })

/** This start runs in safe mode: no map (App.tsx). */
export const inSafeMode = (): boolean => safe

/** The map is being mounted: from here this start counts as unhealthy until it proves healthy. */
export function reportMapMounting(): void {
  if (armed || safe) return
  armed = true
  write({ id, unhealthy: found + 1 })
}

/** The map style loaded: the start is healthy once the app stays up a moment (or goes to the background). */
export function reportMapStyleLoaded(): void {
  if (!armed || healthy || safe || timer) return
  timer = setTimeout(() => { markHealthy(); crashCheckLog('map healthy') }, HEALTHY_AFTER_MS)
}

/** "Start normally" from safe mode: forget the failures (mounting the map counts this start again). */
export function leaveSafeMode(): void {
  safe = false
  found = 0
  write(healthyRecord(id))
}
