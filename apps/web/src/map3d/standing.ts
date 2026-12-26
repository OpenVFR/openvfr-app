import { localDistanceM } from '@open-vfr/shared/scene3d/mercator'

interface Fix { lat: number; lng: number; speedKts: number; noSpeed?: boolean }

/** Below this speed an aircraft counts as standing: its receiver still wanders by a few metres with every fix. */
const STANDING_KTS = 5

const isStanding = (fix: Fix): boolean => !!fix.noSpeed || fix.speedKts < STANDING_KTS

/** A new fix within this of the one drawn is drawn as no move: the wandering while standing, else only what cannot be seen. */
export const fixSlack = (fix: Fix): { m: number; ft: number } => (isStanding(fix) ? { m: 15, ft: 50 } : { m: 0.2, ft: 1 })

/** Whether a new fix only wanders around where the aircraft was `drawn` last. */
export function standsStill(drawn: { lat: number; lng: number } | null, fix: Fix): boolean {
  return !!drawn && isStanding(fix) && localDistanceM(drawn.lng, drawn.lat, fix.lng, fix.lat) < fixSlack(fix).m
}
