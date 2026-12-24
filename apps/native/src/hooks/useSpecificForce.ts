/**
 * useSpecificForce -- the sensors behind the raw accelerometer reading (gravity included), at 50 Hz on the UI thread.
 * Read them with `specificForce(acc.value, grav && grav.value)` (utils/specificForce).
 *
 * Reanimated's ACCELEROMETER is not the same thing on the two platforms (specificForce.test.ts checks its sources):
 *  - iOS: the raw accelerometer, gravity included. Used alone; adding the gravity counted it twice (2 g), and no level
 *    could ever be set.
 *  - Android: the OS linear acceleration, without gravity. Linear acceleration + gravity add up to the raw reading (the
 *    OS computes one from the other). Only the sum is used, never the gravity estimate alone: that one levels itself in
 *    turns. Both are virtual sensors: without a sensor hub the OS may run the gyroscope at 200 Hz for them, which only a
 *    native change could avoid.
 * Works without a gyroscope.
 */
import { Platform } from 'react-native'
import { SensorType, useAnimatedSensor } from 'react-native-reanimated'
import type { SensorVector } from '../utils/specificForce'

export const SENSOR_CFG = { interval: 20, adjustToInterfaceOrientation: false }

/** A sensor's shared value, only read here. */
type Reading = { readonly value: SensorVector }
type ForceSensors = {
  acc: Reading
  /** Null where `acc` already includes gravity. */
  grav: Reading | null
  available: boolean
}

function useRawAccelerometer(): ForceSensors {
  const acc = useAnimatedSensor(SensorType.ACCELEROMETER, SENSOR_CFG)
  return { acc: acc.sensor, grav: null, available: acc.isAvailable }
}

function useLinearPlusGravity(): ForceSensors {
  const acc = useAnimatedSensor(SensorType.ACCELEROMETER, SENSOR_CFG)
  const grav = useAnimatedSensor(SensorType.GRAVITY, SENSOR_CFG)
  return { acc: acc.sensor, grav: grav.sensor, available: acc.isAvailable && grav.isAvailable }
}

export const useSpecificForce = Platform.OS === 'ios' ? useRawAccelerometer : useLinearPlusGravity
