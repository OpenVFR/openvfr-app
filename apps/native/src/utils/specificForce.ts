/** The specific force (raw accelerometer reading, gravity included) from Reanimated's sensors. Pure, tested. */

export type SensorVector = { x: number; y: number; z: number } | undefined

/**
 * Reanimated negates every axis against the specific force, on both platforms. `l` is its ACCELEROMETER value; `g` its
 * GRAVITY value where `l` leaves gravity out (Android), or null where `l` already includes it (iOS). Null = no sample
 * yet (both start at zero, and neither the gravity nor a total with gravity in it is ever exactly zero).
 */
export function specificForce(l: SensorVector, g: SensorVector | null): { x: number; y: number; z: number } | null {
  'worklet'
  const total = g === null ? l : g
  if (!l || !total || (total.x === 0 && total.y === 0 && total.z === 0)) return null
  return g ? { x: -(l.x + g.x), y: -(l.y + g.y), z: -(l.z + g.z) } : { x: -l.x, y: -l.y, z: -l.z }
}
