import type { HazardLevel } from '@open-vfr/shared/pointSymbolStyle'

/**
 * The build that .github/workflows/crash-check.yml starts on an emulator before an app update is published. Set at build time only, by
 * that workflow: no store build and no update has it. It opens the map without signing in (the server still wants an account for
 * everything that needs one), skips the minimum-build gate, and says in the log what scripts/crash-check.sh waits for.
 */
export const CRASH_CHECK = process.env.EXPO_PUBLIC_CRASH_CHECK === '1'

/** Obstacle warning colours on, as in flight: their layer is then really drawn. */
export const CRASH_CHECK_HAZARD: HazardLevel = { altFt: 2600, groundFt: 1200 }

/** One line for scripts/crash-check.sh (logcat tag ReactNativeJS). */
export function crashCheckLog(event: 'map healthy' | 'render error', detail = ''): void {
  if (CRASH_CHECK) console.log(`[crash-check] ${event}${detail && `: ${detail}`}`)
}
