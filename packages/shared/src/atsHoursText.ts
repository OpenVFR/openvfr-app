/**
 * Tower hours from the published text, e.g. "ATS: MON-FRI 0545-2100 (0445-2000), SAT 0745-1600 (0645-1500)":
 * UTC, winter time first and summer time in brackets. Strict on purpose, because "closed" shown for an open tower is
 * dangerous: the whole line must be understood, the summer times must be the winter times minus one hour (which proves
 * what the brackets mean), and anything else ("day before HOL", "O/R", date ranges) gives null.
 */

/** Minutes UTC in winter time, end exclusive; summer time is one hour earlier. */
interface Range { start: number; end: number }
/** Index = Date.getUTCDay(); null = the text says nothing about that day. */
export type WeekHours = (Range[] | null)[]

const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']
const DAY = '(?:MON|TUE|WED|THU|FRI|SAT|SUN)'
const RANGES = String.raw`\d{4}-\d{4}(?:\s*,\s*\d{4}-\d{4})*`
const GROUP = new RegExp(String.raw`^(?:(DAILY|${DAY}(?:-${DAY})?)\s+)?(${RANGES})\s*\((${RANGES})\)\s*(?:[,;.]\s*|$)`, 'i')

function parseRanges(s: string): Range[] | null {
  const out: Range[] = []
  for (const m of s.matchAll(/(\d\d)(\d\d)-(\d\d)(\d\d)/g)) {
    const [h1, m1, h2, m2] = m.slice(1).map(Number) as [number, number, number, number]
    const start = h1 * 60 + m1, end = h2 * 60 + m2
    if (m1 > 59 || m2 > 59 || end > 1440 || start >= end) return null
    out.push({ start, end })
  }
  return out
}

function daysOf(s: string | undefined): number[] {
  if (!s || /^DAILY$/i.test(s)) return [0, 1, 2, 3, 4, 5, 6]
  const [a, b] = s.toUpperCase().split('-').map((d) => DAYS.indexOf(d)) as [number, number?]
  if (b === undefined) return [a]
  const out = [a]
  for (let d = a; d !== b;) { d = (d + 1) % 7; out.push(d) }
  return out
}

/** The week of one "ATS ..." / "TWR ..." line, or null when any part of it is not understood. */
export function parseAtsHoursLine(line: string): WeekHours | null {
  let rest = line.trim().replace(/^(?:ATS|TWR)\s*:?\s*/i, '').replace(/[\u2013\u2014]/g, '-')
  if (!rest) return null
  const week: WeekHours = [null, null, null, null, null, null, null]
  while (rest) {
    const m = GROUP.exec(rest)
    if (!m) return null
    const winter = parseRanges(m[2]!), summer = parseRanges(m[3]!)
    if (!winter || !summer || winter.length !== summer.length) return null
    if (winter.some((r, i) => r.start - summer[i]!.start !== 60 || r.end - summer[i]!.end !== 60)) return null
    for (const d of daysOf(m[1])) {
      if (week[d]) return null   // a day given twice
      week[d] = winter
    }
    rest = rest.slice(m[0].length)
  }
  return week
}

/** European summer time: last Sunday of March to last Sunday of October, 01:00 UTC. */
export function isEuSummerTime(now: Date): boolean {
  const y = now.getUTCFullYear()
  const lastSunday = (month: number) => {
    const d = new Date(Date.UTC(y, month + 1, 0, 1))
    return d.getTime() - d.getUTCDay() * 86_400_000
  }
  return now.getTime() >= lastSunday(2) && now.getTime() < lastSunday(9)
}

/** Easter Sunday (Gregorian), as a UTC day number. */
function easterDay(y: number): number {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const n = h + l - 7 * m + 114
  return Date.UTC(y, Math.floor(n / 31) - 1, (n % 31) + 1) / 86_400_000
}

/** Public holidays, and the eves on which hours are commonly reduced: fixed 'M-D', days from Easter Sunday, and those that move
 *  otherwise. Keyed by ICAO prefix, not country code: ES is Sweden, LO Austria. `dow` as Date.getUTCDay(). */
const HOLIDAYS: Record<string, { fixed: string[]; easter: number[]; movable?: (month: number, day: number, dow: number) => boolean }> = {
  ES: {
    fixed: ['1-1', '1-6', '5-1', '6-6', '12-24', '12-25', '12-26', '12-31'], easter: [-2, -1, 0, 1, 39, 49],
    movable: (m, d, dow) => (m === 6 && ((dow === 5 && d >= 19 && d <= 25) || (dow === 6 && d >= 20 && d <= 26)))   // Midsummer Eve and Day
      || (dow === 6 && ((m === 10 && d === 31) || (m === 11 && d <= 6))),                                          // All Saints' Day
  },
  LO: { fixed: ['1-1', '1-6', '5-1', '8-15', '10-26', '11-1', '12-8', '12-24', '12-25', '12-26', '12-31'], easter: [-2, 0, 1, 39, 49, 50, 60] },
}

/** True on a holiday or eve in the aerodrome's country; null for a country whose holidays are not listed here. */
export function isHoliday(icao: string, now: Date): boolean | null {
  const h = HOLIDAYS[icao.slice(0, 2).toUpperCase()]
  if (!h) return null
  const m = now.getUTCMonth() + 1, d = now.getUTCDate(), dow = now.getUTCDay()
  if (h.fixed.includes(`${m}-${d}`)) return true
  if (h.easter.includes(Math.floor(now.getTime() / 86_400_000) - easterDay(now.getUTCFullYear()))) return true
  return h.movable?.(m, d, dow) ?? false
}

/** Open or closed by one tower line now; null = cannot tell (text, day, holiday or country). */
export function atsLineStatus(line: string, icao: string, now: Date): 'open' | 'closed' | null {
  if (isHoliday(icao, now) !== false) return null
  const ranges = parseAtsHoursLine(line)?.[now.getUTCDay()]
  if (!ranges) return null
  const min = now.getUTCHours() * 60 + now.getUTCMinutes() + (isEuSummerTime(now) ? 60 : 0)
  return ranges.some((r) => min >= r.start && min < r.end) ? 'open' : 'closed'
}
