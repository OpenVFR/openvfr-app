/** legWind -- the wind on a leg: what the pilot typed for it, completed by the global wind, else the forecast. */
import type { LegOverride } from './types'

export interface LegWind { dirDeg: number; speedKts: number }

/**
 * A leg with only a direction (or only a speed) typed takes the other half
 * from the fallback. Null when a half is missing everywhere. The one rule for
 * the route table, the fuel plan, the pre-flight check and the briefing.
 */
export function effectiveLegWind(o: LegOverride | undefined, globalWind: LegWind | null | undefined, forecast?: LegWind | null): LegWind | null {
  const fallback = globalWind ?? forecast
  const dirDeg = o?.windDir ?? fallback?.dirDeg
  const speedKts = o?.windSpd ?? fallback?.speedKts
  return dirDeg != null && speedKts != null ? { dirDeg, speedKts } : null
}
