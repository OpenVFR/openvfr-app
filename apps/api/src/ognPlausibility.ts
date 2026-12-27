/**
 * ognPlausibility.ts -- keeps ghosts out of the OGN traffic (pure state machine, no I/O).
 *
 * A faulty or test device, or a receiver decoding noise, can put a target on the map that does not exist: seen live, a
 * "drone" at 40 to 528 kt jumping 250 km back and forth. In flight that is a false traffic warning.
 *
 * Hiding a real aircraft is worse than showing a ghost, so the filter is slow to judge:
 *  - A report that cannot follow from the track so far, or with values impossible for its type, is dropped; the target
 *    stays where it was. One GPS glitch costs nothing more.
 *  - If the reports settle at the new place, the track moves there (the first report was the wrong one).
 *  - A report older than the one shown (receivers deliver late) is dropped and says nothing about the device.
 *  - Only a FLARM or OGN tracker that keeps doing it (STRIKES_TO_HIDE separate times in STRIKE_WINDOW_S, and at least
 *    HIDE_SHARE of its reports) is hidden, until it has behaved for STRIKE_CLEAR_S. Never a device its owner registered
 *    in the OGN device database (a real aircraft, whatever one receiver makes of it), and never a transponder: there the odd reports come from single receivers with
 *    a wrong position or clock, while others track the real aircraft.
 * Height above ground is deliberately not judged: altitude errors are common, and low traffic matters most.
 */
import type { TrafficState } from './traffic'

/** Faster than any aircraft in the feed over the ground (780 kt). */
const MAX_SPEED_MS = 400
/** Receiver clocks differ by seconds. */
const TIME_SLACK_S = 10
const POSITION_SLACK_M = 1_000

const STRIKES_TO_HIDE = 4
const STRIKE_WINDOW_S = 600
const STRIKE_CLEAR_S  = 300
const HIDE_SHARE = 0.25
/** The share is taken over about this many recent reports. */
const SHARE_REPORTS = 200

/** The track moves to a new place after this many reports there, over this long. */
const SETTLE_REPORTS = 5
const SETTLE_S = 5

/** Forget a device not heard for this long. */
const FORGET_S = 900

/**
 * Highest believable ground speed (kt) and vertical rate (fpm) per category for FLARM and OGN trackers, tailwind and
 * aerobatics included. Not applied to ICAO addresses: those are transponders, with any kind of aircraft behind them.
 */
const TYPE_LIMITS: Readonly<Record<number, { kt: number; fpm: number }>> = {
  7:  { kt: 260, fpm: 9_000 },    // helicopter
  8:  { kt: 280, fpm: 20_000 },   // glider: aerobatic dives
  9:  { kt: 160, fpm: 5_000 },    // balloon, airship
  11: { kt: 160, fpm: 9_000 },    // hang glider, paraglider: spirals
  13: { kt: 200, fpm: 5_000 },    // drone
}

interface Fix { lat: number; lon: number; t: number }
interface Track {
  accepted: Fix | null
  /** Where the dropped reports are, while they agree with each other. */
  candidate: { last: Fix; since: number; reports: number } | null
  /** Times of the separate implausible episodes. */
  strikes: number[]
  /** Recent believable and unbelievable reports (halved together at SHARE_REPORTS). */
  good: number
  bad: number
  hidden: boolean
  heard: number
}

function distanceM(a: Fix, b: Fix): number {
  const rad = Math.PI / 180
  const x = (b.lon - a.lon) * rad * Math.cos((a.lat + b.lat) / 2 * rad)
  return Math.hypot(x, (b.lat - a.lat) * rad) * 6_371_008.8
}

const reachable = (a: Fix, b: Fix) => distanceM(a, b) <= POSITION_SLACK_M + MAX_SPEED_MS * (Math.abs(b.t - a.t) + TIME_SLACK_S)

function valuesPossible(s: TrafficState): boolean {
  const limit = s.icao24.startsWith('ogn-') ? TYPE_LIMITS[s.category ?? 0] : undefined
  if (!limit) return true
  return (s.velocityMs ?? 0) / 0.5144 <= limit.kt && Math.abs(s.vertRateMs ?? 0) / 0.3048 * 60 <= limit.fpm
}

export type Verdict = 'show' | 'drop' | 'hide'

export class OgnPlausibility {
  private readonly tracks = new Map<string, Track>()
  private prunedAt = 0

  /**
   * 'show' = use this report, 'drop' = ignore it but keep the target, 'hide' = remove the target. `nowS` = arrival;
   * `registered` = the device is in the OGN device database (or that is not known yet).
   */
  judge(s: TrafficState, nowS: number, registered = false): Verdict {
    if (s.lat == null || s.lon == null) return 'drop'
    this.prune(nowS)
    let track = this.tracks.get(s.icao24)
    if (!track) { track = { accepted: null, candidate: null, strikes: [], good: 0, bad: 0, hidden: false, heard: nowS }; this.tracks.set(s.icao24, track) }
    track.heard = nowS

    const fix: Fix = { lat: s.lat, lon: s.lon, t: s.posTime ?? nowS }
    if (track.accepted && fix.t < track.accepted.t) return track.hidden ? 'hide' : 'drop'
    const possible = valuesPossible(s)
    const follows = !track.accepted || reachable(track.accepted, fix)
    let use = possible && follows
    if (use) track.good++; else track.bad++
    if (track.good + track.bad > SHARE_REPORTS) { track.good /= 2; track.bad /= 2 }

    if (use) {
      track.accepted = fix
      track.candidate = null
    } else {
      const c = track.candidate
      if (c && reachable(c.last, fix)) {
        c.last = fix
        c.reports++
        if (possible && c.reports >= SETTLE_REPORTS && nowS - c.since >= SETTLE_S) {
          track.accepted = fix
          track.candidate = null
          use = true
        }
      } else {
        track.candidate = { last: fix, since: nowS, reports: 1 }
        track.strikes.push(nowS)
      }
    }

    track.strikes = track.strikes.filter(t => nowS - t <= STRIKE_WINDOW_S)
    if (track.hidden && nowS - (track.strikes.at(-1) ?? 0) >= STRIKE_CLEAR_S) { track.hidden = false; track.strikes = [] }
    if (track.strikes.length >= STRIKES_TO_HIDE && track.bad >= HIDE_SHARE * (track.good + track.bad)
      && s.icao24.startsWith('ogn-') && !registered) track.hidden = true
    return track.hidden ? 'hide' : use ? 'show' : 'drop'
  }

  private prune(nowS: number): void {
    if (nowS - this.prunedAt < 60) return
    this.prunedAt = nowS
    for (const [id, t] of this.tracks) if (nowS - t.heard > FORGET_S) this.tracks.delete(id)
  }
}
