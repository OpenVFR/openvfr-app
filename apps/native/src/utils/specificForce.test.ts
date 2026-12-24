import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { mountFromGravity } from '@open-vfr/shared/attitude'
import { specificForce } from './specificForce'

const lib = (p: string) => readFileSync(new URL(`../../node_modules/react-native-reanimated/${p}`, import.meta.url), 'utf8')
// A phone upright in its cradle, leaning back 20 degrees: up is +y and a little +z of the device.
const UP = { x: 0, y: 9.81 * Math.cos(0.35), z: 9.81 * Math.sin(0.35) }
const neg = (v: typeof UP) => ({ x: -v.x, y: -v.y, z: -v.z })
const ZERO = { x: 0, y: 0, z: 0 }

describe('specificForce', () => {
  it('is 1 g up for a device at rest on both platforms, and a level can be set with it', () => {
    const ios = specificForce(neg(UP), null)
    const android = specificForce(ZERO, neg(UP))
    for (const f of [ios, android]) {
      expect(f?.y).toBeCloseTo(UP.y)
      expect(f?.z).toBeCloseTo(UP.z)
      expect(mountFromGravity(f!.x, f!.y, f!.z).ok).toBe(true)
    }
  })

  it('has no sample until the sensor that carries gravity has delivered', () => {
    expect(specificForce(ZERO, null)).toBeNull()
    expect(specificForce(undefined, null)).toBeNull()
    expect(specificForce(ZERO, ZERO)).toBeNull()
    expect(specificForce(ZERO, undefined)).toBeNull()
  })
})

// useSpecificForce relies on this. If it fails after an upgrade: check what the new version delivers, then change the
// hook and this test together.
describe('what Reanimated\'s ACCELEROMETER is', () => {
  it('iOS: the raw accelerometer, gravity included', () => {
    const src = lib('apple/reanimated/apple/sensor/ReanimatedSensor.m')
    const body = src.slice(src.indexOf('- (bool)initializeAccelerometer'), src.indexOf('- (bool)initializeGravity'))
    expect(body).toMatch(/startAccelerometerUpdatesToQueue/)
    expect(body).toMatch(/sensorData\.acceleration\.x \* G/)
    expect(body).not.toMatch(/userAcceleration/)
  })

  it('Android: the linear acceleration, without gravity', () => {
    const src = lib('android/src/main/java/com/swmansion/reanimated/sensor/ReanimatedSensorType.kt')
    expect(src).toMatch(/\bACCELEROMETER\(Sensor\.TYPE_LINEAR_ACCELERATION\)/)
    expect(src).toMatch(/\bGRAVITY\(Sensor\.TYPE_GRAVITY\)/)
  })
})
