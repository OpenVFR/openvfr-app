/**
 * Shared GPS / flying-mode types used by useGoFlying and GoFlyingPanel.
 */

export type GpsPosition = {
  lat: number
  lng: number
  /** Altitude AMSL in feet; 0 when unavailable. From GPS, it is already
   *  corrected to mean sea level where the platform reports height above the
   *  WGS-84 ellipsoid (native: @open-vfr/shared/gpsAltitude; Android browsers: @open-vfr/shared/geoid) --
   *  never feed a raw ellipsoidal value in here. */
  altFt: number
  /** Real GPS only: the altitude exactly as the platform reported it (m,
   *  before any geoid correction), for the ground check in
   *  @open-vfr/shared/gpsAltitudeReference. Not for display. */
  rawAltM?: number
  /** Real GPS only: the platform's vertical accuracy estimate (m), if any. */
  altAccuracyM?: number
  /** Real GPS only: the fix carried no altitude (`altFt` is then 0, which is not a height). */
  noAlt?: true
  /** Ground speed in knots. */
  speedKts: number
  /** Real GPS only: the fix carried no speed (`speedKts` is then 0, which is not standing still). */
  noSpeed?: true
  /** True track 0–360°. */
  trackDeg: number
  /** Horizontal accuracy in metres (0 for simulation). */
  accuracy: number
  /** Real GPS only: when the receiver took the fix (platform timestamp, epoch ms). Rates derived from fixes
   *  (speed change, track rate) use it, not the arrival time: a busy JS thread delivers fixes late and React keeps
   *  only the newest of a batch. */
  fixTimeMs?: number
}

export type FlyingMode = 'off' | 'gps' | 'sim'

export type MapOrientation = 'north' | 'track' | 'course'
