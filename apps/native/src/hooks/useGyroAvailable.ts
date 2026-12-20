/**
 * useGyroAvailable -- whether this device has a gyroscope (null while checking). Cheap tablets often have none:
 * their "rotation" and "gravity" sensors are then accelerometer + magnetometer estimates, which cannot drive an
 * attitude indicator. Asked once per app run through expo-sensors (no permission, no sensor registration).
 */
import { useEffect, useState } from 'react'
import { Gyroscope } from 'expo-sensors'

let cached: boolean | null = null
let pending: Promise<boolean | null> | null = null

function check(): Promise<boolean | null> {
  if (cached !== null) return Promise.resolve(cached)
  pending ??= Gyroscope.isAvailableAsync()
    .then((a) => (cached = !!a))
    .catch((err: unknown) => {
      // Unknown, not "none": unknown already counts as possible, and the engine reports a missing sensor itself.
      // A failed query must not hide the instrument for the whole app run. Asked again on the next mount.
      console.warn('[useGyroAvailable] isAvailableAsync failed:', err)
      pending = null
      return null
    })
  return pending
}

export function useGyroAvailable(): boolean | null {
  const [available, setAvailable] = useState<boolean | null>(cached)
  useEffect(() => {
    if (cached !== null) return
    let live = true
    void check().then((a) => { if (live) setAvailable(a) })
    return () => { live = false }
  }, [])
  return available
}
