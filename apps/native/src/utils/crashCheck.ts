import type { HazardLevel } from '@open-vfr/shared/pointSymbolStyle'
import type { RouteWaypoint } from '../types/db'

/**
 * The build that .github/workflows/crash-check.yml starts on an emulator before an app update is published. Set at build time only, by
 * that workflow: no store build and no update has it. It opens the map without signing in (the server still wants an account for
 * everything that needs one), skips the minimum-build gate, and says in the log what scripts/crash-check.sh waits for.
 */
export const CRASH_CHECK = process.env.EXPO_PUBLIC_CRASH_CHECK === '1'

/** Obstacle warning colours on, as in flight: their layer is then really drawn. */
export const CRASH_CHECK_HAZARD: HazardLevel = { altFt: 2600, groundFt: 1200 }

/**
 * About 1,200 NM, from the dense part of Germany to the north of Sweden. The profile chart is one bitmap on Android, and one that is
 * too large crashes the app, at every start after it too because the route is stored (maxBitmapPlotW in shared/profileChart).
 */
export const CRASH_CHECK_ROUTE: RouteWaypoint[] = [
  { name: 'EDDF', lat: 50.033, lng: 8.571 },
  { name: 'EDDH', lat: 53.63, lng: 9.988 },
  { name: 'EKCH', lat: 55.618, lng: 12.656 },
  { name: 'ESSB', lat: 59.354, lng: 17.942 },
  { name: 'ESNU', lat: 63.792, lng: 20.283 },
  { name: 'ESNQ', lat: 67.822, lng: 20.337 },
]

/** The link scripts/crash-check.sh opens to put that route on the map. Any other build ignores it. */
export function isCrashCheckRouteLink(url: string): boolean {
  return CRASH_CHECK && url === 'openvfr://map?crash-check=route'
}

/** One line for scripts/crash-check.sh (logcat tag ReactNativeJS). */
export function crashCheckLog(event: 'map healthy' | 'render error' | 'profile shown', detail = ''): void {
  if (CRASH_CHECK) console.log(`[crash-check] ${event}${detail && `: ${detail}`}`)
}
