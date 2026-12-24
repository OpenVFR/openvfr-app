import { test, expect, vi } from 'vitest'
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }))
import { canRestartInPlace } from './updateRestart'

test('no restart in place on Android (expo-modules-v2-android#101), as before on iOS', () => {
  expect(canRestartInPlace()).toBe(false)
  expect(canRestartInPlace('ios')).toBe(true)
})
