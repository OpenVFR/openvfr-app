import { test, expect } from 'vitest'
import { gpsAltitudeText, groundSpeedText } from './gaugeText'

test('a fix without altitude reads "–", not 0 ft or a negative height', () => {
  expect(gpsAltitudeText({ altFt: 0, noAlt: true }, null, false)).toBe('\u2013')
  expect(gpsAltitudeText({ altFt: 0, noAlt: true }, 300, true)).toBe('\u2013')
})

test('altitude and height with an altitude', () => {
  expect(gpsAltitudeText({ altFt: 2499.6 }, null, false)).toBe('2500')
  expect(gpsAltitudeText({ altFt: 2500 }, 320.4, true)).toBe('2180')
})

test('height with the terrain unknown, and no position', () => {
  expect(gpsAltitudeText({ altFt: 2500 }, null, true)).toBe('\u2013')
  expect(gpsAltitudeText(null, 100, false)).toBe('\u2013')
})

test('a fix without speed reads "–", not 0 kt', () => {
  expect(groundSpeedText({ speedKts: 0, noSpeed: true })).toBe('\u2013')
  expect(groundSpeedText({ speedKts: 0 })).toBe('0')
  expect(groundSpeedText({ speedKts: 97.6 })).toBe('98')
  expect(groundSpeedText(null)).toBe('\u2013')
})
