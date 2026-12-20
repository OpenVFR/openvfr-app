import type { GpsPosition } from './gpsTypes'

const DASH = '\u2013'

/**
 * GPS altitude (ft above sea level) or, with `showHeight`, GPS height above the terrain for the gauge strip. A fix
 * without an altitude carries altFt 0 (useGps: `noAlt`): it reads "–", never "0" or a negative height, as does a
 * height while the terrain under the aircraft is unknown.
 */
export function gpsAltitudeText(position: Pick<GpsPosition, 'altFt' | 'noAlt'> | null | undefined, terrainFt: number | null | undefined, showHeight: boolean): string {
  if (!position || position.noAlt) return DASH
  if (showHeight) return terrainFt == null ? DASH : `${Math.round(position.altFt - terrainFt)}`
  return `${Math.round(position.altFt)}`
}

/** Ground speed (kt) for the gauge strip: "–" when the fix carries no speed (useGps: `noSpeed`, speedKts 0). */
export function groundSpeedText(position: Pick<GpsPosition, 'speedKts' | 'noSpeed'> | null | undefined): string {
  if (!position || position.noSpeed) return DASH
  return `${Math.round(position.speedKts)}`
}
