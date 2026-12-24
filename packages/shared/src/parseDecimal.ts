/**
 * Numbers a pilot types. The decimal comma is the normal sign in all served countries, and a phone's decimal keypad may
 * offer nothing else; parseFloat stops at it ("12,9" -> 12, "59,3544" -> 59, 36 NM away).
 */
export function parseDecimal(s: string): number {
  return parseFloat(s.trim().replace(',', '.'))
}

/** A latitude or longitude in decimal degrees, or null: nothing but one number, within the limit. */
export function parseDegrees(s: string, max: 90 | 180): number | null {
  const t = s.trim().replace(',', '.')
  if (!/^[+-]?\d{1,3}(\.\d*)?$/.test(t)) return null
  const n = Number(t)
  return Math.abs(n) <= max ? n : null
}
