/** Feet per nautical mile. */
const FT_PER_NM = 6076.12
/** Height above an aerodrome below which it is never offered as a glide target (ft). */
export const GLIDE_MIN_HEIGHT_FT = 200

/**
 * Still-air glide distance (NM) to an aerodrome at `elevationFt` from `altFt`
 * AMSL: the height ABOVE THAT AERODROME times the glide ratio. Using the
 * altitude above sea level instead overstated the reach to every aerodrome
 * above sea level (by about 4 NM at 1500 ft elevation and 15:1).
 * null when the aircraft is not at least GLIDE_MIN_HEIGHT_FT above it or has no glide ratio.
 */
export function glideReachNm(altFt: number, elevationFt: number, glideRatio: number): number | null {
  if (!(glideRatio > 0) || !Number.isFinite(altFt)) return null
  const heightFt = altFt - (Number.isFinite(elevationFt) ? elevationFt : 0)
  if (heightFt <= GLIDE_MIN_HEIGHT_FT) return null
  return (heightFt * glideRatio) / FT_PER_NM
}
