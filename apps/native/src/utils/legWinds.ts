/**
 * Wind per route leg when the leg has no manual wind of its own: the global
 * (whole-route) wind when one is set, else the forecast for that leg, else
 * none (still air). One entry per leg.
 *
 * The forecast is not fetched while a global wind is set (its list is then
 * empty), so the result must be built from the leg count, never by mapping
 * over the forecast list: that dropped the global wind from the fuel plan.
 */

export interface LegWind { dirDeg: number; speedKts: number }

export function autoLegWinds(
  legCount: number,
  globalWind: LegWind | null | undefined,
  forecast: readonly (LegWind | null | undefined)[],
): (LegWind | null)[] {
  return Array.from({ length: Math.max(0, legCount) }, (_, i) =>
    globalWind ? { dirDeg: globalWind.dirDeg, speedKts: globalWind.speedKts } : forecast[i] ?? null)
}
