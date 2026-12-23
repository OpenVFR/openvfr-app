/**
 * useSpecificForce -- the raw accelerometer (gravity included) at 50 Hz on the UI thread, in Reanimated's sign
 * convention (every axis negated against the platform's): the specific force is minus the sum of the two values.
 *
 * Reanimated has no raw accelerometer; linear acceleration + gravity add up to it exactly (both platforms compute
 * one from the other). Only the sum is used, never the gravity estimate alone: that one levels itself in turns.
 * Costs nothing extra on iOS (Core Motion's device-motion service runs anyway). On Android they are virtual sensors:
 * without a sensor hub the OS may run the gyroscope at 200 Hz for them, which only a native change could avoid.
 * Works without a gyroscope.
 */
import { SensorType, useAnimatedSensor } from 'react-native-reanimated'

export type SensorVector = { x: number; y: number; z: number } | undefined
export const SENSOR_CFG = { interval: 20, adjustToInterfaceOrientation: false }

export function useSpecificForce() {
  const acc = useAnimatedSensor(SensorType.ACCELEROMETER, SENSOR_CFG)
  const grav = useAnimatedSensor(SensorType.GRAVITY, SENSOR_CFG)
  return { acc: acc.sensor, grav: grav.sensor, available: acc.isAvailable && grav.isAvailable }
}

/** Both sensors have delivered (gravity is never zero). */
export function hasSample(l: SensorVector, g: SensorVector): boolean {
  'worklet'
  return !!l && !!g && !(g.x === 0 && g.y === 0 && g.z === 0)
}
