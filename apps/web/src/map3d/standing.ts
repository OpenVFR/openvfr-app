import { localDistanceM } from '@open-vfr/shared/scene3d/mercator'

/** Below this speed an aircraft counts as standing: its receiver still wanders by a few metres with every fix. */
export const STANDING_KTS = 5
/** Moves smaller than this while standing are that wandering: nothing is drawn again for them. */
export const STANDING_SLACK_M = 15
export const STANDING_SLACK_FT = 50

/** Whether a new fix only wanders around where the aircraft was `drawn` last. */
export function standsStill(drawn: { lat: number; lng: number } | null, fix: { lat: number; lng: number; speedKts: number }): boolean {
  return !!drawn && fix.speedKts < STANDING_KTS && localDistanceM(drawn.lng, drawn.lat, fix.lng, fix.lat) < STANDING_SLACK_M
}
