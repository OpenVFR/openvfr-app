/**
 * Height of the altitude profile's chart, so that the map above it always keeps room.
 *
 * The map, the chart and the bars below them share the screen. The chart used to keep the height it got when the screen
 * was opened: after turning a phone to landscape in flight the map was left with a strip (28 dp with the simulator's
 * panel) and the alert cards on it were squashed until their text was gone.
 */
import { MAX_CHART_H, defaultChartHeight } from './chartHeight'

/** The map is never made shorter than this by the chart (dp): room for one full red alert below the controls. */
export const MAP_MIN_H = 130
/** A chart lower than this shows no usable plot (its margins alone take 40). */
export const CHART_USABLE_H = 90
/** By default the map gets this share of the window, within the limits. */
const MAP_SHARE = 0.4
const MAP_TARGET_MIN = 150
const MAP_TARGET_MAX = 260

/** The most the pilot can drag the chart to. `freeH`: map plus chart as measured, null = not measured yet. */
export function maxProfileHeight(freeH: number | null): number {
  return freeH == null ? MAX_CHART_H : Math.max(0, Math.min(MAX_CHART_H, Math.round(freeH - MAP_MIN_H)))
}

/** The height the chart starts with; 0 (closed) when not even a usable one fits. */
export function defaultProfileHeight(windowH: number, freeH: number | null): number {
  const wanted = defaultChartHeight(windowH)
  if (freeH == null) return wanted
  const target = Math.min(MAP_TARGET_MAX, Math.max(MAP_TARGET_MIN, windowH * MAP_SHARE))
  const fits = Math.min(wanted, Math.round(freeH - target))
  if (fits >= CHART_USABLE_H) return fits
  return maxProfileHeight(freeH) >= CHART_USABLE_H ? CHART_USABLE_H : 0
}

/** The height to draw: the pilot's own choice for this orientation (null = none yet), never at the map's expense. */
export function profileHeightFor(chosen: number | null, windowH: number, freeH: number | null): number {
  return Math.min(chosen ?? defaultProfileHeight(windowH, freeH), maxProfileHeight(freeH))
}

/** The height the "show profile" arrow opens a closed chart to, or null when there is no room for one. */
export function reopenProfileHeight(windowH: number, freeH: number | null): number | null {
  return defaultProfileHeight(windowH, freeH) || null
}
