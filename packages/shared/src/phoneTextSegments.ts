/**
 * phoneTextSegments.ts -- a free-text remark cut into plain and phone-number
 * parts, so PPR remarks and local rules can make each number tappable
 * (tel: link on web, Linking on native), the way EasyVFR shows PPRTELNR.
 *
 * What counts as a phone number is deliberately narrow, because the same
 * texts carry frequencies (130.705), time ranges (2100-0600) and runway
 * designators (12/30):
 *   - an international number: `+` then 7-15 digits, separated by spaces,
 *     hyphens or parentheses ("+46 43 54 45 513"), or
 *   - a national number starting with 0 and 9-12 digits in total
 *     ("040-123 45 67") -- time ranges never start with 0 AND reach 9 digits.
 * Dots, slashes and colons end a candidate, so decimals and times stay text.
 */

export type PhoneTextSegment =
  | { kind: 'text'; text: string }
  | { kind: 'phone'; text: string; tel: string }

/** Candidate: +/digit start, then digits with space/hyphen/parenthesis separators, ending on a digit. */
const CANDIDATE = /[+0]\d?[\d ()-]*\d/g

function telOf(raw: string): string | null {
  const digits = raw.replace(/\D/g, '')
  if (raw.startsWith('+')) {
    if (digits.length < 7 || digits.length > 15) return null
    return `+${digits}`
  }
  // National format: must start with 0 ("040-123 45 67"); 9-12 digits keeps
  // out time ranges ("0600-2100" = 8) and short codes.
  if (!raw.startsWith('0')) return null
  if (digits.length < 9 || digits.length > 12) return null
  return digits
}

/** The text cut into plain and phone segments, in order; the whole text as one plain segment when it has no number. */
export function splitPhoneNumbers(text: string): PhoneTextSegment[] {
  const out: PhoneTextSegment[] = []
  let at = 0
  CANDIDATE.lastIndex = 0
  for (let m = CANDIDATE.exec(text); m; m = CANDIDATE.exec(text)) {
    const start = m.index
    let raw = m[0]
    // A candidate glued to a digit, letter or dot on either side is part of
    // something else (a decimal "130.705", a word "H24", an ICAO date).
    const before = text[start - 1] ?? ''
    const after = text[start + raw.length] ?? ''
    const after2 = text[start + raw.length + 1] ?? ''
    // A dot after the number only disqualifies a decimal (".5"), not the end of a sentence.
    if (/[\d.A-Za-z]/.test(before) || /\d/.test(after) || (after === '.' && /\d/.test(after2))) continue
    // Trailing separators are punctuation of the sentence, not the number.
    raw = raw.replace(/[ ()-]+$/, '')
    const tel = telOf(raw)
    if (!tel) continue
    if (start > at) out.push({ kind: 'text', text: text.slice(at, start) })
    out.push({ kind: 'phone', text: raw, tel })
    at = start + raw.length
  }
  if (at < text.length || out.length === 0) out.push({ kind: 'text', text: text.slice(at) })
  return out
}
