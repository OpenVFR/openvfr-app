/**
 * aircraftIdentity.ts -- adds registration, type code and model to a traffic target.
 *
 * Two sources: the aircraft database by ICAO address (aircraftDb.ts) and the OGN device database (ognDdbPrivacy.ts),
 * the only one that knows FLARM and OGN tracker ids. An owner who asked not to be identified there is respected for
 * both. Sent with every batch rather than looked up on tap: the popup then opens complete, also when the connection
 * has just dropped, and the few targets in a client's area make it a few kB at most.
 */
import { lookupAircraft, type AircraftIdentity } from './aircraftDb'
import { ddbIdentity, type DdbDevice } from './ognDdbPrivacy'
import type { TrafficState } from './traffic'

/** Pure part, for tests. Unknown fields are left out, not sent as null. */
export function mergeIdentity(db: AircraftIdentity | null, ddb: DdbDevice | 'withheld' | null): Pick<TrafficState, 'registration' | 'typeCode' | 'model'> {
  if (ddb === 'withheld') return {}
  const registration = db?.registration ?? ddb?.registration
  const model = db?.model ?? ddb?.model
  return {
    ...(registration ? { registration } : {}),
    ...(db?.typeCode ? { typeCode: db.typeCode } : {}),
    ...(model ? { model } : {}),
  }
}

export function withIdentity(state: TrafficState): TrafficState {
  return { ...state, ...mergeIdentity(lookupAircraft(state.icao24), ddbIdentity(state.icao24)) }
}
