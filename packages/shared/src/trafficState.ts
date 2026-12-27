/**
 * trafficState: how web and native read the server's traffic states
 * (apps/api/src/traffic.ts TrafficState) for ground detection and
 * altitude. Shared so both apps show the same targets.
 */

/**
 * Above this ground speed a target reported "on ground" is treated as
 * airborne. Portable ADS-B out units in ultralights and gyroplanes have no
 * weight-on-wheels switch and guess air/ground from speed; slow flyers are
 * then reported on the ground the whole flight. No taxiing aircraft goes
 * this fast, and a take-off or landing roll shown as airborne is harmless.
 */
export const TRAFFIC_GROUND_MAX_KT = 30

/** True when a target should be drawn and handled as being on the ground. */
export function trafficOnGround(reportedOnGround: boolean, speedKts: number | null): boolean {
  return reportedOnGround && (speedKts ?? 0) < TRAFFIC_GROUND_MAX_KT
}

/**
 * Altitude (metres) to compare with own GPS altitude: GNSS when known,
 * else pressure altitude. Pressure altitude is relative to 1013.25 hPa and
 * reads ~30 ft low per hPa of higher QNH, so low traffic near the coast on
 * a high-pressure day comes out below 0. Never derive "on the ground" from
 * it.
 */
export function trafficAltitudeM(baroM: number | null, geoM: number | null | undefined): number | null {
  return geoM ?? baroM
}

/** ICAO ADS-B emitter categories (the numbers both feeds use) as shown to the pilot. */
export const TRAFFIC_CATEGORY_LABEL: Readonly<Record<number, string>> = {
  0: 'No info', 1: 'Light', 2: 'Small', 3: 'Large', 4: 'B757-class',
  5: 'Heavy', 6: 'High-perf', 7: 'Rotorcraft', 8: 'Glider',
  9: 'Lighter-than-air', 10: 'Parachutist', 11: 'Ultralight',
  12: 'Ultralight', 13: 'UAV', 14: 'Space vehicle',
}

/**
 * How the target was tracked: 'FLARM' for FLARM / OGN-tracker devices (their
 * ids are namespaced `ogn-` by the api), 'ADS-B' for an ICAO address --
 * including ADS-B that an OGN ground station relayed, which arrives with
 * source 'ogn' but is still a transponder.
 */
export function trafficDeviceLabel(icao24: string): 'FLARM' | 'ADS-B' {
  return icao24.startsWith('ogn-') ? 'FLARM' : 'ADS-B'
}

/** "Airbus A350-941 (A359)": model with the type code, which is left out when the model already says it. Null = unknown. */
export function trafficAircraftLabel(model: string | null | undefined, typeCode: string | null | undefined): string | null {
  if (!model) return typeCode || null
  const plain = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '')
  return !typeCode || plain(model).includes(plain(typeCode)) ? model : `${model} (${typeCode})`
}

/** The network the position came from, for attribution. */
export function trafficNetworkLabel(source: 'opensky' | 'ogn' | string | undefined): string {
  return source === 'ogn' ? 'Open Glider Network' : 'OpenSky Network'
}

/**
 * Proximity of a target: 0 none, 1 near, 2 closer, 3 close (red). `relAltFt` null = own altitude (or the target's)
 * unknown: judged by distance alone. An own altitude that is missing must be passed as null, never as 0 ft: traffic at
 * the same height then read as thousands of feet above, lost its warning or was filtered away.
 */
export function trafficUrgency(distNm: number, relAltFt: number | null): 0 | 1 | 2 | 3 {
  const abs = relAltFt == null ? 0 : Math.abs(relAltFt)
  if (distNm < 1 && abs < 500) return 3
  if (distNm < 2 && abs < 1000) return 2
  if (distNm < 3 && abs < 3000) return 1
  return 0
}

/** The pilot's own transponder in the feed: its position is seconds old and would circle him as red traffic. */
export function isOwnTraffic(
  t: { icao24: string; callsign: string | null }, own: { modeSHex?: string | null; registration?: string | null } | null | undefined,
): boolean {
  if (!own) return false
  const hex = own.modeSHex?.trim().toLowerCase()
  if (hex && t.icao24.trim().toLowerCase() === hex) return true
  const plain = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  const reg = plain(own.registration)
  return reg.length >= 4 && plain(t.callsign) === reg
}
