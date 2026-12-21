import { test, expect } from 'vitest'
import { formatEtaZ } from './timeFormat'
import { formatDurationHm, formatDurationShort, splitHoursMinutes } from '@open-vfr/shared/durationFormat'

test('a duration just under the hour rounds up into the next hour, never "60m"', () => {
  expect(splitHoursMinutes(119.7)).toEqual({ h: 2, m: 0 })
  expect(formatDurationHm(119.7)).toBe('2h 0m')
  expect(formatDurationHm(59.6)).toBe('1h 0m')
  expect(formatDurationShort(119.7)).toBe('2h 00')
  expect(formatDurationShort(59.6)).toBe('1h 00')
})

test('ordinary durations', () => {
  expect(formatDurationHm(45.2)).toBe('45m')
  expect(formatDurationHm(65)).toBe('1h 5m')
  expect(formatDurationShort(65)).toBe('1h 05')
  expect(formatDurationShort(12)).toBe('12 min')
  expect(formatDurationHm(0)).toBe('0m')
})

test('an ETA just under the minute rolls into the next hour, never ":60Z"', () => {
  expect(formatEtaZ(600, 59.6)).toBe('11:00Z')
  expect(formatEtaZ(600, 12.2)).toBe('10:12Z')
})

test('an ETA past midnight wraps', () => {
  expect(formatEtaZ(23 * 60 + 30, 45)).toBe('00:15Z')
  expect(formatEtaZ(23 * 60 + 59, 0.6)).toBe('00:00Z')
})
