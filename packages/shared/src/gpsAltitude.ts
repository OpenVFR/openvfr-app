/**
 * gpsAltitude — altitude above mean sea level (AMSL) from one native GPS fix,
 * the same way on iOS and Android.
 *
 * expo-location's `next` API (SDK 58) reports two heights per fix:
 *   - `altitude`: above the WGS-84 ellipsoid, on both platforms;
 *   - `mslAltitude`: above mean sea level as the OS itself computes it
 *     (iOS always, Android 14+ when the device has a value), else null.
 *
 * Preference: the OS's own MSL value; otherwise the ellipsoidal height minus
 * the EGM96 geoid height (./geoid.ts), which is what Android 13 and older need.
 * `altitudeReference` is the verdict of the on-ground check
 * (./gpsAltitudeReference.ts): when it finds `altitude` is already sea level
 * (a library change), it is used as it is.
 */

import { geoidHeightM } from './geoid'
import type { GpsAltitudeRef } from './gpsAltitudeReference'

export type GpsAltitudeSource = 'os-msl' | 'geoid' | 'raw'

export interface NativeFixAltitude {
  /** Height above the WGS-84 ellipsoid (m), or null. */
  altitude: number | null
  /** Height above mean sea level as the OS reports it (m), or null. */
  mslAltitude: number | null
  lat: number
  lng: number
}

export function mslAltitudeFromFix(
  fix: NativeFixAltitude,
  altitudeReference: GpsAltitudeRef = 'ellipsoid',
): { mslM: number; source: GpsAltitudeSource } | null {
  if (fix.mslAltitude != null && Number.isFinite(fix.mslAltitude)) return { mslM: fix.mslAltitude, source: 'os-msl' }
  if (fix.altitude == null || !Number.isFinite(fix.altitude)) return null
  if (altitudeReference === 'msl') return { mslM: fix.altitude, source: 'raw' }
  const mslM = gpsAltitudeToMslM(fix.altitude, fix.lat, fix.lng, 'ellipsoid')
  return mslM == null ? null : { mslM, source: 'geoid' }
}

/**
 * One raw GPS altitude (m, as the platform reported it) to altitude AMSL (m). Where the reference is the ellipsoid but the
 * geoid height is unknown (outside the grid, ./geoid.ts), there is NO altitude (null) rather than the uncorrected value:
 * that would be 20-40 m (60-125 ft) too high and look valid. Callers treat null as "no GPS altitude" (alerts then judge on
 * position only and the app says so).
 */
export function gpsAltitudeToMslM(rawM: number, lat: number, lng: number, reference: GpsAltitudeRef): number | null {
  if (!Number.isFinite(rawM)) return null
  if (reference === 'msl') return rawM
  const n = geoidHeightM(lat, lng)
  return n == null ? null : rawM - n
}
