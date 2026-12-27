/**
 * What stands at the spot of a symbol on the vertical profile. Seen from the side, turbines across the route stand on the same spot
 * however far the chart is zoomed in, and only the highest is drawn: a tap on it lists them all (web VirtualRadar, native VerticalProfile).
 */
import { formatNumber } from './formatNumber'
import type { BoxRect } from './profileLabels'
import { LANDMARK_KIND_LABEL, OBSTACLE_KIND_LABEL } from './snapLabels'

export interface ProfileGroupMember {
  key: string
  kind: string
  name: string
  landmark: boolean
  tipFt: number
  estimated: boolean
  distNm: number
  lateralNm: number
  /** Side of the route in its direction, when known. */
  side?: 'left' | 'right'
}
/** A drawn symbol: where it is on the chart (a tap there opens the list) and everything it stands for. */
export interface ProfileGroup { key: string; box: BoxRect; members: ProfileGroupMember[] }

/** One list per drawn symbol. `groups`: groupGroundSymbols' result; `drawn`: the box of each drawn symbol. */
export function buildGroupLists(
  obstacles: readonly Omit<ProfileGroupMember, 'landmark'>[],
  landmarks: readonly Omit<ProfileGroupMember, 'landmark'>[],
  groups: ReadonlyMap<string, readonly string[]>,
  drawn: readonly { key: string; box: BoxRect }[],
): ProfileGroup[] {
  const all = new Map<string, ProfileGroupMember>()
  for (const m of obstacles) all.set(m.key, { ...m, landmark: false })
  for (const m of landmarks) all.set(m.key, { ...m, landmark: true })
  return drawn.map(({ key, box }) => ({
    key, box, members: (groups.get(key) ?? []).flatMap((id) => all.get(id) ?? []),
  }))
}

export interface ProfileGroupRow { key: string; title: string; top: string; where: string }

const label = (m: ProfileGroupMember): string => (m.landmark ? LANDMARK_KIND_LABEL[m.kind] ?? 'Landmark' : OBSTACLE_KIND_LABEL[m.kind] ?? 'Obstacle')

/** Off the line: nothing below 0.05 NM, where the side says nothing either. */
function offRoute(m: ProfileGroupMember): string {
  if (m.lateralNm < 0.05) return 'on the route'
  return `${m.lateralNm.toFixed(1)} NM ${m.side ?? 'off route'}`
}

/** The rows, highest top first (then the nearest to the route). */
export function profileGroupRows(members: readonly ProfileGroupMember[]): ProfileGroupRow[] {
  return [...members].sort((a, b) => b.tipFt - a.tipFt || a.lateralNm - b.lateralNm || a.distNm - b.distNm).map((m) => ({
    key: m.key,
    title: m.name || label(m),
    top: `${m.estimated ? '~' : ''}${formatNumber(m.tipFt)} ft`,
    where: `${offRoute(m)} · at ${m.distNm.toFixed(1)} NM`,
  }))
}

/** Heading of the list: "12 obstacles here", or landmarks / both. */
export function profileGroupTitle(members: readonly ProfileGroupMember[]): string {
  const lmk = members.filter((m) => m.landmark).length
  return members.length === 1 ? `1 ${lmk ? 'landmark' : 'obstacle'} here`
    : `${members.length} ${lmk === 0 ? 'obstacles' : lmk === members.length ? 'landmarks' : 'obstacles and landmarks'} here`
}
