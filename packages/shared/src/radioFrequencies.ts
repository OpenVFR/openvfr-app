/**
 * How radio frequencies are listed: one reading order and one label per service, shared by the aerodrome card
 * (its own channels and the units of the airspace over it) and the airspace popup.
 *
 * Order (what a pilot calls first on the way in): ATIS, ground, air-ground radio, air-air, tower, approach /
 * arrival / departure, radar, area control, everything else. The sort is stable, so the source's order decides
 * among equal services.
 */

export interface RadioFrequencyLike {
  service?: string
  freq_mhz?: number | null
}

/** An airspace's unit channel. `note` is a condition from the AIP ("When Såtenäs APP open"); absent when the channel always applies. */
export interface AirspaceFrequency {
  freq_mhz: number
  callsign: string
  service: string
  note?: string
}

const SERVICE_LABEL: Record<string, string> = {
  TWR: 'TWR',
  APP: 'APP',
  ARR: 'ARR',
  DEP: 'DEP',
  ATIS: 'ATIS',
  D_ATIS: 'D-ATIS',
  ATIS_ARR: 'ATIS ARR',
  ATIS_DEP: 'ATIS DEP',
  SMC: 'GROUND',
  GND: 'GROUND',
  CLD: 'CLEARANCE',
  AFIS: 'AFIS',
  FIS: 'FIS',
  ACS: 'ACC',
  ACC: 'ACC',
  RDR: 'RADAR',
  RDO: 'RADIO',
  RADIO: 'RADIO',
  CONTROL: 'CONTROL',
  INFO: 'INFO',
  MET: 'MET',
  COM: 'COM',
  SFC: 'SFC',
  OTHER: 'OTHER',
}

export function serviceLabel(code: string | null | undefined): string {
  const c = (code ?? '').trim()
  return SERVICE_LABEL[c.toUpperCase()] ?? c
}

const RANK: Record<string, number> = {
  ATIS: 0, D_ATIS: 0, ATIS_ARR: 0, ATIS_DEP: 0,
  SMC: 1, GND: 1, CLD: 1,
  AFIS: 2, RADIO: 2, RDO: 2, COM: 2,
  TWR: 3,
  APP: 4, ARR: 4, DEP: 4,
  RDR: 5,
  FIS: 6, INFO: 6,
  ACS: 7, ACC: 7, CONTROL: 7,
}

export function serviceRank(code: string | null | undefined): number {
  return RANK[(code ?? '').trim().toUpperCase()] ?? 99
}

/** A copy sorted by service in reading order (stable). */
export function sortFrequencies<F extends RadioFrequencyLike>(list: readonly F[]): F[] {
  return list
    .map((f, i) => ({ f, i }))
    .sort((a, b) => serviceRank(a.f.service) - serviceRank(b.f.service) || a.i - b.i)
    .map((x) => x.f)
}
