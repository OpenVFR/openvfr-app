/**
 * runwayClosure -- runways closed or limited by an aerodrome's own NOTAMs at
 * the time the route uses it, for the pre-flight check.
 *
 * A closure is Q-code subject MR (runway) with a closing condition, or --
 * when the Q-code is missing or generic -- text such as "RWY 09/27 CLSD".
 *
 * Fail-safe:
 *  - A runway that cannot be read from the text is reported as "a runway",
 *    never dropped.
 *  - "Closed between ...", "first 300 m closed", "except ..." and times that
 *    cannot be read never count as a full closure: the runway stays usable
 *    for the other checks, and the pilot gets a caution.
 *  - "Closed for landing" closes it for landings only.
 */
import { closureInForceDuring, closureTiming, isPartialClosure, qParts, type AerodromeClosure } from './aerodromeClosure'
import type { NotamItem } from './fetchNotam'
import type { RunwayOp } from './runwayDistances'

/** Conditions of a runway NOTAM that take it away from a VFR flight, and those that limit it. */
const CLOSED = new Set(['LC', 'LV', 'AS', 'LP'])
const LIMITED = new Set(['LL', 'LT', 'LN', 'LD', 'LR'])
const NOT_IN_FORCE = new Set(['TT', 'AW', 'CD', 'CC', 'CN'])

const DES = String.raw`(?:0?[1-9]|[12]\d|3[0-6])[LRC]?(?!\d)`
const PAIR = String.raw`${DES}(?:\s*\/\s*${DES})?`
const RUNWAYS = new RegExp(String.raw`\b(?:RWYS?|RUNWAYS?)\s*(${PAIR}(?:\s*(?:,|&|\+|AND)\s*(?:RWY\s*)?${PAIR})*)`, 'gi')
const CLOSING = /\b(?:CLSD|CLOSED|U\/S|UNSERVICEABLE|NOT\s+AVBL|NOT\s+AVAILABLE)\b/i
/** Something else on or beside the runway is closed, not the runway. */
const OTHER_THING = /\b(?:TWYS?|TAXIWAYS?|APRON|LGTS?|LIGHTS?|LIGHTING|ILS|LOC|PAPI|VASI|ALS|STAND)\b/i
const PART_OF_IT = /\b(?:BTN|BETWEEN|FIRST|LAST|PART(?:LY|IALLY)?|PORTION|WIDTH|INTERSECTION|\d+\s?(?:M|FT)\b)/i
const FOR_LANDING = /\bFOR\s+(?:LDG|LANDINGS?|ARR|ARRIVALS?)\b/i
const FOR_TAKEOFF = /\bFOR\s+(?:TKOF|T\/O|TAKE-?\s?OFFS?|DEP|DEPARTURES?)\b/i
const ALSO_LANDING = /\b(?:LDG|LANDINGS?|ARR|ARRIVALS?)\b/i
const ALSO_TAKEOFF = /\b(?:TKOF|T\/O|TAKE-?\s?OFFS?|DEP|DEPARTURES?)\b/i

export interface RunwayClosure {
  /** As written, normalised: "09/27", or one direction "09". Empty when it cannot be read. */
  runways: string[]
  /** 'closed': the runway cannot be used for `ops`. 'limited': shorter, narrower, a moved threshold, or partly closed. */
  kind: 'closed' | 'limited'
  ops: RunwayOp[]
  /** When it applies (state, end, NOTAM); `partial` for a limited one. */
  closure: AerodromeClosure
  /** Closed for certain at some moment of the time looked at (not limited, times readable). */
  sure: boolean
}

const normEnd = (d: string) => { const m = /^(\d{1,2})([LRC]?)$/.exec(d.trim().toUpperCase()); return m ? m[1]!.padStart(2, '0') + m[2]! : '' }
const normRunway = (r: string) => r.split('/').map(normEnd).filter(Boolean).join('/')
const listOf = (s: string) => [...s.matchAll(new RegExp(PAIR, 'gi'))].map(m => normRunway(m[0])).filter(Boolean)

/** Both directions of a runway: "09/27" -> 09, 27; a single "09" is that direction only. */
export const runwayEnds = (designator: string): string[] =>
  [...designator.matchAll(new RegExp(DES, 'gi'))].map(m => normEnd(m[0]))

interface Reading { runways: string[]; clause: string }

/** The runways the text closes, with the sentence that says so; null when no sentence closes one. */
function readClosed(text: string): Reading | null {
  const runways = new Set<string>()
  const clauses: string[] = []
  for (const sentence of text.replace(/\s+/g, ' ').split(/\.(?=\s|$)/)) {
    const found = [...sentence.matchAll(RUNWAYS)]
    let hit = false
    for (const [i, m] of found.entries()) {
      const end = m.index! + m[0].length
      // Up to the next runway: "RWY 09/27 CLSD, RWY 01/19 AVBL".
      const after = sentence.slice(end, found[i + 1]?.index ?? sentence.length)
      const c = CLOSING.exec(after)
      const before = i === 0 ? sentence.slice(0, m.index!) : ''
      if ((c && !OTHER_THING.test(after.slice(0, c.index))) || /\b(?:CLSD|CLOSED|CLOSURE OF)\s*:?\s*$/i.test(before)) {
        listOf(m[1]!).forEach(r => runways.add(r)); hit = true
      }
    }
    if (hit) clauses.push(sentence)
  }
  return clauses.length > 0 ? { runways: [...runways], clause: clauses.join('. ') } : null
}

function mentioned(text: string): string[] {
  const m = [...text.replace(/\s+/g, ' ').matchAll(RUNWAYS)][0]
  return m ? listOf(m[1]!) : []
}

function classify(n: NotamItem): Pick<RunwayClosure, 'runways' | 'kind' | 'ops'> | null {
  const q = qParts(n.qCode)
  if (q && NOT_IN_FORCE.has(q.cond)) return null
  const both: RunwayOp[] = ['takeoff', 'landing']
  const generic = !q || q.subject === 'XX' || (q.subject === 'FA' && q.cond !== 'LC') || (q.subject === 'MR' && q.cond === 'XX')
  if (q && !generic) {
    // Declared distances changed, a displaced threshold: the length used by the runway check is not today's.
    if (q.subject === 'MD' || (q.subject === 'MT' && q.cond === 'CM')) return { runways: mentioned(n.text), kind: 'limited', ops: both }
    if (q.subject !== 'MR' || !(CLOSED.has(q.cond) || LIMITED.has(q.cond))) return null
    if (LIMITED.has(q.cond)) return { runways: mentioned(n.text), kind: 'limited', ops: both }
  }
  const read = readClosed(n.text)
  if (!read && generic) return null
  const clause = read?.clause ?? n.text
  const runways = read?.runways ?? mentioned(n.text)
  if (PART_OF_IT.test(clause) || isPartialClosure(clause)) return { runways, kind: 'limited', ops: both }
  if (FOR_LANDING.test(clause) && !ALSO_TAKEOFF.test(clause)) return { runways, kind: 'closed', ops: ['landing'] }
  if (FOR_TAKEOFF.test(clause) && !ALSO_LANDING.test(clause)) return { runways, kind: 'closed', ops: ['takeoff'] }
  return { runways, kind: 'closed', ops: both }
}

/** Runways closed or limited at some moment of [fromMs, toMs]. */
export function runwayClosuresInWindow(
  notams: readonly NotamItem[], aerodrome: { lat: number; lon: number }, fromMs: number, toMs: number,
): RunwayClosure[] {
  return notams.flatMap(n => {
    const c = classify(n)
    if (!c || !closureInForceDuring(n, aerodrome, fromMs, toMs)) return []
    const closure = closureTiming(n, aerodrome, fromMs, c.kind === 'limited')
    if (!closure) return []
    const unread = closure.state === 'scheduled' && closure.untilMs === null
    return [{ ...c, closure, sure: c.kind === 'closed' && !unread }]
  })
}

export interface RunwayState {
  /** Is this direction closed for the operation? */
  endClosed: (end: string, op: RunwayOp) => boolean
  /** Are all directions of this runway closed for the operation? */
  runwayClosed: (designator: string, op: RunwayOp) => boolean
  /** Every known runway is closed for the operation. False when the runways are not known. */
  noneLeft: (op: RunwayOp) => boolean
}

/**
 * The aerodrome's runways (designators from the data) under its closures.
 * With one runway in the data, a closure whose runway is not read or not in
 * the data (renumbered since) means that one.
 */
export function runwayState(designators: readonly string[], closures: readonly RunwayClosure[]): RunwayState {
  const known = designators.map(runwayEnds).filter(e => e.length > 0)
  const allEnds = new Set(known.flat())
  const closed = new Set<string>()
  for (const c of closures) {
    if (!c.sure) continue
    let ends = c.runways.flatMap(runwayEnds)
    if (known.length === 1 && !ends.some(e => allEnds.has(e))) ends = known[0]!
    for (const e of ends) for (const op of c.ops) closed.add(`${e}|${op}`)
  }
  const endClosed = (end: string, op: RunwayOp) => closed.has(`${normEnd(end)}|${op}`)
  const runwayClosed = (designator: string, op: RunwayOp) => { const e = runwayEnds(designator); return e.length > 0 && e.every(x => endClosed(x, op)) }
  return {
    endClosed, runwayClosed,
    noneLeft: op => known.length > 0 && known.length === designators.length && known.every(e => e.every(x => endClosed(x, op))),
  }
}
