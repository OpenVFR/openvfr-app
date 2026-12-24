/**
 * runwayClosure -- runways closed or limited by an aerodrome's own NOTAMs at
 * the time the route uses it, for the pre-flight check.
 *
 * Read from the Q-code (subject MR, runway) and the text ("RWY 09/27 CLSD").
 * Every runway named in a NOTAM gets its own verdict.
 *
 * Fail-safe:
 *  - closed, sure: closed to everyone, or in words this file knows.
 *  - closed, not sure ("closed except ...", "to non-based aircraft", closing
 *    times that cannot be read): the pilot is told it may be closed, and the
 *    other checks do not rely on it while another runway is open.
 *  - limited (a part closed, shorter, closed to heavier aircraft only): the
 *    runway can be used, with a caution.
 *  - A runway that cannot be read is reported as "a runway", never dropped.
 *  - "Closed for landing" closes it for landings only.
 */
import { closureCertain, closureInForceDuring, closureTiming, isPartialClosure, qParts, type AerodromeClosure } from './aerodromeClosure'
import type { NotamItem } from './fetchNotam'
import { notamScheduleFor } from './notamSchedule'
import type { RunwayOp } from './runwayDistances'

/** Conditions of a runway NOTAM that take it away from a VFR flight, and those that limit it. */
const CLOSED = new Set(['LC', 'LV', 'AS', 'AU', 'LP', 'LN'])
const LIMITED = new Set(['LL', 'LT', 'LD', 'LR', 'LH'])
const NOT_IN_FORCE = new Set(['TT', 'AW', 'CD', 'CC', 'CN'])

const DES = String.raw`(?:0?[1-9]|[12]\d|3[0-6])[LRC]?(?!\d)`
const PAIR = String.raw`${DES}(?:\s*\/\s*${DES})?`
const RUNWAYS = new RegExp(String.raw`\b(?:RWYS?|RUNWAYS?)\s*(${PAIR}(?:\s*(?:,|&|\+|AND)\s*(?:RWY\s*)?${PAIR})*)`, 'gi')
const CLOSE_WORD = String.raw`(?:CLSD|CLOSED|U\/S|UNSERVICEABLE|NOT\s+AVBL|NOT\s+AVAILABLE|NOT\s+USABLE)`
const CLOSING = new RegExp(String.raw`\b${CLOSE_WORD}\b`, 'i')
/** All runways, or one without its number. */
const ALL_RUNWAYS = new RegExp(String.raw`\b(?:(?:ALL|BOTH)\s+(?:RWYS?|RUNWAYS?)|RWYS|RUNWAYS)\b(?!\s*\d)[^.]{0,20}?\b${CLOSE_WORD}\b`, 'i')
const SOME_RUNWAY = new RegExp(String.raw`\b(?:RWY|RUNWAY)\s+(?:IS\s+|TEMPO\s+|TEMPORARILY\s+)?${CLOSE_WORD}\b`, 'i')
/** Something else on or beside the runway, not the runway ("RWY 09 PAPI U/S"). */
const OTHER_THING = /\b(?:TWYS?|TAXIWAYS?|APRON|LGTS?|LIGHTS?|LIGHTING|ILS|LOC|LLZ|GP|GLIDE|DME|PAPI|VASIS?|ALS|RVR|STAND|SHOULDERS?|MARKINGS?|SIGNS?)\b/i
/** ... unless both are closed: "RWY 09/27 AND TWY A CLSD". */
const TOGETHER_WITH = /^\s*(?:,|&|AND\b)/i
const NEGATED = /\b(?:NOT|NO\s+LONGER)\s*$/i
/** A part of the runway, beside the closing word. */
const PART_BEFORE = /\b(?:FIRST|LAST|PART(?:LY|IALLY)?|PORTION|(?:NORTH|SOUTH|EAST|WEST)(?:ERN)?|\d+\s?(?:M|FT)\b)/i
const PART_AFTER = /^\s*(?:PARTLY|PARTIALLY|FIRST|LAST|BEYOND|(?:NORTH|SOUTH|EAST|WEST)\s+OF|\d+\s?(?:M|FT)\b)/i
/** ... or "between A and B", when a place follows: mostly these words give times ("CLSD FM 1200 TO 1400"). */
const FROM_TO = /^\s*(?:BTN|BETWEEN|FM|FROM)\b/i
const FROM_PLACE = /^\s*(?:BTN|BETWEEN|FM|FROM)\s+(?:THE\s+)?(?:(?:TWYS?|TAXIWAYS?|THR|THLD|THRESHOLDS?|INT|INTERSECTIONS?|RWYS?|RUNWAYS?|END|BEGINNING)\b|[A-Z]\d{0,2}\s+(?:AND|TO)\b|\d+\s*(?:(?:AND|TO|-)\s*\d+\s*)?(?:M|FT)\b)/i
/** The words right before the runway name a part of it: "FIRST 300M OF RWY 04 CLSD". Not "300M SOUTH OF RWY 04". */
const PART_OF = /\b(?:(?:FIRST|LAST)\s+\d+\s?(?:M|FT)(?:\s+OF)?|(?:\d+\s?(?:M|FT)|(?:(?:FIRST|LAST|(?:NORTH|SOUTH|EAST|WEST)(?:ERN)?)\s+)?(?:PART|PORTION|HALF|THIRD|SECTION|END))\s+OF)\s+(?:THE\s+)?$/i
/** Who or what it is closed to: "CLSD TO ...", "CLSD FOR ... ACFT". */
const CLOSED_TO = /^\s*(TO|FOR)\s+(.*)$/i
const LANDING = /\b(?:LDG|LANDINGS?|ARR|ARRIVALS?)\b/i
const TAKEOFF = /\b(?:TKOF|T\/O|TAKE-?\s?OFFS?|DEP|DEPARTURES?)\b/i
const EVERYONE = /^(?:ALL|ANY|VFR|TFC\b|TRAFFIC\b|OPS\b|ACFT\s*$|OPERATIONS\b)/i
const HEAVIER = /\b(?:ABV|ABOVE|MORE\s+THAN|EXCEEDING|OVER|HEAVIER|GREATER)\b/i
const OTHERS_ONLY = /^(?:IFR|HEL|HELICOPTERS?|JETS?|WIDE-?\s?BODY|MIL|CODE\s+[C-F])\b/i
/** Why it is closed, so to everyone. Any other "closed for ..." can be an activity: "CLSD FOR TOUCH AND GO". */
const REASON = /^(?:MAINT|WIP\b|WORKS?\b|REPAIRS?\b|(?:RE)?CONSTRUCTION|RESURFACING|RENOVATION|INSPECTIONS?\b|MOWING|GRASS\s+CUTTING|SNOW|ICE\b|DE-?ICING|SWEEPING|CLEANING)/i
const SOMEONE = /\b(?:ACFT|AIRCRAFT|TFC|TRAFFIC|FLIGHTS?|OPS|OPERATIONS|USERS?|PILOTS?)\b/i
/** Hours in the text that nothing else has read. */
const HOURS = /\b\d{4}\s?-\s?\d{4}\b/

const BOTH: RunwayOp[] = ['takeoff', 'landing']

interface Verdict {
  /** 'closed': cannot be used for `ops`. 'limited': usable, but shorter, narrower, partly closed or not for heavier aircraft. */
  kind: 'closed' | 'limited'
  ops: RunwayOp[]
  /** False: may be closed (exceptions, or times that cannot be read). */
  sure: boolean
}
interface Reading extends Verdict {
  /** As written, normalised: "09/27", or one direction "09". Empty when it cannot be read, or with `all`. */
  runways: string[]
  all?: boolean
}

export interface RunwayClosure extends Reading {
  /** When it applies (state, end, NOTAM); `partial` for a limited one. */
  closure: AerodromeClosure
}

const normEnd = (d: string) => { const m = /^(\d{1,2})([LRC]?)$/.exec(d.trim().toUpperCase()); return m ? m[1]!.padStart(2, '0') + m[2]! : '' }
const normRunway = (r: string) => r.split('/').map(normEnd).filter(Boolean).join('/')
const listOf = (s: string) => [...s.matchAll(new RegExp(PAIR, 'gi'))].map(m => normRunway(m[0])).filter(Boolean)

/** Both directions of a runway: "09/27" -> 09, 27; a single "09" is that direction only. Empty for a helipad or a name. */
export const runwayEnds = (designator: string): string[] => {
  const m = new RegExp(String.raw`^\s*(${DES})(?:\s*\/\s*(${DES}))?(?![A-Z0-9])`, 'i').exec(designator)
  return m ? [m[1], m[2]].flatMap(d => (d ? [normEnd(d)] : [])) : []
}

const closed = (sure: boolean, ops = BOTH): Verdict => ({ kind: 'closed', ops, sure })
const LIMIT: Verdict = { kind: 'limited', ops: BOTH, sure: true }

/** What the words after "closed" say. Null: closed to others only (IFR), nothing for this flight. `toRunway`: the words end
 *  where another runway is named ("CLSD BTN | RWY 04R/22L AND TWY B"). */
function verdictOf(tail: string, toRunway = false): Verdict | null {
  if (PART_AFTER.test(tail)) return LIMIT
  // Times this file does not read: closed, but when is not sure.
  if (FROM_TO.test(tail)) return FROM_PLACE.test(toRunway ? `${tail} RWY` : tail) ? LIMIT : closed(false)
  const exceptions = isPartialClosure(`CLSD${tail.replace(CLOSED_TO, ' $2')}`)   // EXC, PPR
  const m = CLOSED_TO.exec(tail)
  if (!m) return closed(!exceptions)
  const group = m[2]!
  const ldg = LANDING.test(group), tkof = TAKEOFF.test(group)
  if (ldg !== tkof) return closed(!exceptions, [ldg ? 'landing' : 'takeoff'])
  if (HEAVIER.test(group)) return LIMIT
  if (OTHERS_ONLY.test(group)) return /^IFR\b/i.test(group) ? null : LIMIT
  if (ldg || EVERYONE.test(group)) return closed(!exceptions)
  // "closed for maintenance" is a reason; "closed to non-based aircraft" or "for glider towing" may or may not mean this pilot.
  return closed(!exceptions && m[1]!.toUpperCase() === 'FOR' && REASON.test(group) && !SOMEONE.test(group))
}

/** The runways the text closes, each with its verdict; empty when no sentence closes one. */
function readClosed(raw: string): Reading[] {
  const text = raw.replace(/\s+/g, ' ')
  const out: Reading[] = []
  for (const sentence of text.split(/\.(?=\s|$)/)) {
    const found = [...sentence.matchAll(RUNWAYS)]
    for (const [i, m] of found.entries()) {
      // Up to the next runway: "RWY 09/27 CLSD, RWY 01/19 AVBL".
      const after = sentence.slice(m.index! + m[0].length, found[i + 1]?.index ?? sentence.length)
      const before = i === 0 ? sentence.slice(0, m.index!) : ''
      let v: Verdict | null = null
      const c = CLOSING.exec(after)
      if (c) {
        const between = after.slice(0, c.index).replace(/\([^)]*\)/g, ' ')   // "(GRASS 600M)" describes the runway
        if (NEGATED.test(between) || (OTHER_THING.test(between) && !TOGETHER_WITH.test(between))) continue
        v = PART_BEFORE.test(between) || PART_OF.test(sentence.slice(0, m.index!)) ? LIMIT
          : verdictOf(after.slice(c.index + c[0].length).replace(/[,;]\s*(?:AND\s*)?$/i, ''), i + 1 < found.length)
      } else if (/\b(?:CLSD|CLOSED|CLOSURE\s+OF)\s*:?\s*$/i.test(before) && !NEGATED.test(before.replace(/\S+\s*:?\s*$/, ''))) {
        v = verdictOf(after, i + 1 < found.length)
      }
      if (v) out.push({ ...v, runways: listOf(m[1]!) })
    }
    if (found.length > 0) continue
    const some = ALL_RUNWAYS.exec(sentence) ?? SOME_RUNWAY.exec(sentence)
    const v = some && !NEGATED.test(sentence.slice(0, some.index + some[0].length).replace(/\S+$/, '')) ? verdictOf(sentence.slice(some.index + some[0].length)) : null
    if (v) out.push({ ...v, runways: [], ...(ALL_RUNWAYS.test(sentence) ? { all: true } : {}) })
  }
  return out
}

function mentioned(text: string): string[] {
  const m = [...text.replace(/\s+/g, ' ').matchAll(RUNWAYS)][0]
  return m ? listOf(m[1]!) : []
}

/** The same verdict for several runways is one entry. */
function grouped(rs: Reading[]): Reading[] {
  const by = new Map<string, Reading>()
  for (const r of rs) {
    const key = `${r.kind}|${r.ops}|${r.sure}|${!!r.all}|${r.runways.length === 0}`
    const known = by.get(key)
    if (known) known.runways = [...new Set([...known.runways, ...r.runways])]
    else by.set(key, { ...r })
  }
  return [...by.values()]
}

function classify(n: NotamItem): Reading[] {
  const q = qParts(n.qCode)
  if (q && NOT_IN_FORCE.has(q.cond)) return []
  // Declared distances changed, a displaced threshold: the length used by the runway check is not today's.
  if (q && (q.subject === 'MD' || (q.subject === 'MT' && q.cond === 'CM'))) return [{ ...LIMIT, runways: mentioned(n.text) }]
  const runwayCode = q?.subject === 'MR'
  if (q && !runwayCode && q.subject !== 'XX' && (q.subject !== 'FA' || q.cond === 'LC')) return []
  if (runwayCode && q.cond === 'LI') return []
  const read = readClosed(n.text)
  if (runwayCode && read.length === 0) {
    if (CLOSED.has(q.cond)) return [{ ...closed(!PART_BEFORE.test(n.text) && !/\bNOT\s+CL(?:SD|OSED)\b/i.test(n.text)), runways: mentioned(n.text) }]
    if (LIMITED.has(q.cond)) return [{ ...LIMIT, runways: mentioned(n.text) }]
  }
  // Closed at night, or hours only the text gives: when is not known here.
  const unreadHours = (runwayCode && q.cond === 'LN') || (HOURS.test(n.text) && !notamScheduleFor(n))
  return grouped(unreadHours ? read.map(r => (r.kind === 'closed' ? { ...r, sure: false } : r)) : read)
}

/** Runways closed or limited at some moment of [fromMs, toMs]. */
export function runwayClosuresInWindow(
  notams: readonly NotamItem[], aerodrome: { lat: number; lon: number }, fromMs: number, toMs: number,
): RunwayClosure[] {
  return notams.flatMap(n => {
    const readings = classify(n)
    if (readings.length === 0 || !closureInForceDuring(n, aerodrome, fromMs, toMs)) return []
    return readings.flatMap(r => {
      const closure = closureTiming(n, aerodrome, fromMs, r.kind === 'limited')
      return closure ? [{ ...r, closure, sure: r.sure && (r.kind === 'limited' || closureCertain(closure)) }] : []
    })
  })
}

export interface RunwayState {
  /** Is this direction out for the other checks: closed, or perhaps closed while another runway is open? */
  endClosed: (end: string, op: RunwayOp) => boolean
  /** The same for all directions of this runway. */
  runwayClosed: (designator: string, op: RunwayOp) => boolean
  /** No known runway is left: 'sure' closed, 'maybe' (some only perhaps closed), or null. Null when the runways are not known. */
  noneLeft: (op: RunwayOp) => 'sure' | 'maybe' | null
  /** A closure whose runway cannot be read, at an aerodrome with several: the other checks may use a closed runway. */
  unknownRunway: boolean
}

/**
 * The aerodrome's runways (designators from the data) under its closures.
 * With one runway in the data, a closure whose runway is not read or not in
 * the data (renumbered since) means that one.
 */
export function runwayState(designators: readonly string[], closures: readonly RunwayClosure[]): RunwayState {
  const known = designators.map(runwayEnds).filter(e => e.length > 0)
  const allEnds = new Set(known.flat())
  const sure = new Set<string>(), maybe = new Set<string>()
  let unknownRunway = false
  for (const c of closures) {
    if (c.kind !== 'closed') continue
    let ends = c.all ? [...allEnds] : c.runways.flatMap(runwayEnds)
    if (known.length === 1 && !ends.some(e => allEnds.has(e))) ends = known[0]!
    if (known.length > 1 && !ends.some(e => allEnds.has(e))) unknownRunway = true
    for (const e of ends) for (const op of c.ops) (c.sure ? sure : maybe).add(`${e}|${op}`)
  }
  // A strip without a number cannot be told open or closed; a helipad is not a runway.
  const unnamed = designators.some(d => runwayEnds(d).length === 0 && !/^\s*(?:H|FATO|TLOF)/i.test(d))
  const out = (e: string, op: RunwayOp) => sure.has(`${e}|${op}`) || maybe.has(`${e}|${op}`)
  const noneLeft = (op: RunwayOp) => {
    const ends = [...allEnds]
    if (ends.length === 0 || !ends.every(e => out(e, op))) return null
    return !unnamed && ends.every(e => sure.has(`${e}|${op}`)) ? 'sure' as const : 'maybe' as const
  }
  // Perhaps closed counts as closed only while something else is open: else there would be nothing left to check.
  const endClosed = (end: string, op: RunwayOp) => { const e = normEnd(end); return sure.has(`${e}|${op}`) || (maybe.has(`${e}|${op}`) && noneLeft(op) === null) }
  return {
    endClosed, noneLeft, unknownRunway,
    runwayClosed: (designator, op) => { const e = runwayEnds(designator); return e.length > 0 && e.every(x => endClosed(x, op)) },
  }
}
