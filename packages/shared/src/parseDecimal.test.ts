import { expect, it } from 'vitest'
import { parseDecimal, parseDegrees } from './parseDecimal'

it('reads a decimal comma like a point', () => {
  expect(parseDecimal('12,9')).toBe(12.9)
  expect(parseDecimal(' 12.9 ')).toBe(12.9)
  expect(parseDecimal('')).toBeNaN()
})
it('degrees: one number within the limit, or nothing', () => {
  expect(parseDegrees('59,3544', 90)).toBe(59.3544)
  expect(parseDegrees('-17.9417', 180)).toBe(-17.9417)
  for (const bad of ['', '91', '59 21', "59°21'", '1.2.3', 'x']) expect(parseDegrees(bad, 90)).toBeNull()
})
