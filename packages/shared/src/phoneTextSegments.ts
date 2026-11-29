/**
 * phoneTextSegments.ts -- a free-text remark cut into plain and phone-number
 * parts, so PPR remarks and local rules can make each number tappable
 * (tel: link on web, Linking on native).
 *
 * What counts as a phone number is deliberately narrow, because the same
 * texts carry frequencies (130.705), opening hours (0800-1600), durations
 * ("24 HR") and runway designators (12/30):
 *   - an international number: `+` then 7-15 digits, separated by spaces,
 *     hyphens or parentheses ("+46 43 54 45 513"); a "(0)" trunk prefix is
 *     not dialled after the country code and is dropped from the link, or
 *   - a national number starting with 0 and 9-12 digits in total
 *     ("040-123 45 67", "(040) 123 45 67").
 * Hours ranges (HHMM-HHMM) are masked before scanning, so "0800-1600 1 HR
 * before" never runs together into one long digit string. Dots, slashes and
 * colons end a candidate, so decimals and times stay text.
 */

export type PhoneTextSegment =
  | { kind: 'text'; text: string }
  | { kind: 'phone'; text: string; tel: string }

/** Candidate: optional '(' then '+' or '0', then digits with space/hyphen/parenthesis separators, ending on a digit. */
const CANDIDATE = /\(?[+0][\d ()-]*\d/g

/** An HHMM-HHMM hours range (valid clock times on both sides, not part of a longer digit run). */
const HOURS_RANGE = /(?<!\d)([0-2]\d)([0-5]\d)\s*-\s*([0-2]\d)([0-5]\d)(?!\d)/g

/** The text with every hours range replaced by '#' (same length, so offsets stay valid). */
function maskHoursRanges(text: string): string {
  return text.replace(HOURS_RANGE, (m, h1: string, _m1: string, h2: string) =>
    Number(h1) <= 24 && Number(h2) <= 24 ? '#'.repeat(m.length) : m)
}

function telOf(raw: string): string | null {
  if (raw.startsWith('+')) {
    const digits = raw.replace(/\(0\)/g, '').replace(/\D/g, '')
    if (digits.length < 7 || digits.length > 15) return null
    return `+${digits}`
  }
  const digits = raw.replace(/\D/g, '')
  if (!raw.replace(/^\(/, '').startsWith('0')) return null
  if (digits.length < 9 || digits.length > 12) return null
  return digits
}

/** The text cut into plain and phone segments, in order; the whole text as one plain segment when it has no number. */
export function splitPhoneNumbers(text: string): PhoneTextSegment[] {
  const scan = maskHoursRanges(text)
  const out: PhoneTextSegment[] = []
  let at = 0
  const re = new RegExp(CANDIDATE.source, 'g')
  for (let m = re.exec(scan); m; m = re.exec(scan)) {
    let start = m.index
    let raw = m[0]
    // Trailing separators are punctuation of the sentence, not the number.
    raw = raw.replace(/[ ()-]+$/, '')
    // A leading '(' belongs to the number only when the number closes it ("(040) 123").
    if (raw.startsWith('(') && !raw.includes(')')) { raw = raw.slice(1); start++ }
    // A candidate glued to a digit, letter or dot on either side is part of
    // something else (a decimal "130.705", a word "H24", an ICAO date). A dot
    // after the number only disqualifies a decimal (".5"), not a sentence end.
    const before = scan[start - 1] ?? ''
    const after = scan[start + raw.length] ?? ''
    const after2 = scan[start + raw.length + 1] ?? ''
    const glued = /[\d.A-Za-z]/.test(before) || /\d/.test(after) || (after === '.' && /\d/.test(after2))
    const tel = glued ? null : telOf(raw)
    if (!tel) {
      // Retry from the next character: a real number may start inside a rejected run.
      re.lastIndex = m.index + 1
      continue
    }
    if (start > at) out.push({ kind: 'text', text: text.slice(at, start) })
    out.push({ kind: 'phone', text: text.slice(start, start + raw.length), tel })
    at = start + raw.length
    re.lastIndex = at
  }
  if (at < text.length || out.length === 0) out.push({ kind: 'text', text: text.slice(at) })
  return out
}
