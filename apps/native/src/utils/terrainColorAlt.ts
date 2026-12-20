/**
 * Live altitude (ft) the terrain colour-relief bands follow, or null when the pilot's reference altitude
 * (Map display) applies.
 *
 * Only while flying with the layer on, as on web and as the user guide says: on the ground the reference altitude is
 * the one set for planning, not the GPS altitude of a phone on the apron (which coloured almost all terrain red).
 *
 * Whole 100 ft steps that move only once the altitude is a full 100 ft away from the step shown. The value is a prop
 * of the map's memoized static layers: with plain rounding, GPS noise around a step boundary (e.g. 2,049 / 2,051 ft)
 * flipped it on every fix and rebuilt every static map layer each second in level flight.
 */
export function terrainColorLiveAltFt(prev: number | null, altFt: number | null | undefined, active: boolean): number | null {
  if (!active || altFt == null || !Number.isFinite(altFt) || altFt <= 0) return null
  if (prev != null && Math.abs(altFt - prev) < 100) return prev
  return Math.round(altFt / 100) * 100
}
