/**
 * Is the flight's data on the device? (native). Online the map shows every served country in full detail, streamed, so
 * what a pilot sees on the ground says nothing about what is left when the connection drops in flight. This says it:
 * per country of the flight (route, own position), what would be missing without a connection.
 *
 *  - aviation: airspace, aerodromes, obstacles (the alerts' data). Normally saved automatically within seconds online.
 *  - map: no basemap stored at all -> offline only the coarse Europe overview there (no roads, towns, lakes).
 *  - terrain: no terrain elevation stored for this country while another country of the flight has it -> the vertical
 *    profile's ground line would end at the border (it continues the last height). Not reported when no country of the
 *    flight has terrain: the pilot chose to fly without it and the profile says so plainly ("No terrain data").
 *
 * A basemap stored at a lower detail level than High is NOT a gap: Low/Medium were chosen on purpose; offline the map
 * enlarges what it has. It is reported as `level` so a summary can name it.
 * Pure: the caller passes what is on the device.
 */

export type DetailLevel = 'low' | 'medium' | 'high'

export interface CountryOnDevice {
  country: string
  /** Aviation files complete on the device (downloaded or saved automatically). */
  aviation: boolean
  /** Level the basemap is stored at, null when not stored. */
  map: DetailLevel | null
  /** Terrain elevation (hillshade archive) stored. */
  terrain: boolean
}

export interface CountryGap {
  country: string
  aviation: boolean
  map: boolean
  terrain: boolean
}

/** The countries of the flight with something missing offline, in the given order. */
export function offlineGaps(countries: readonly string[], onDevice: (cc: string) => CountryOnDevice): CountryGap[] {
  const states = [...new Set(countries)].map(onDevice)
  const anyTerrain = states.some(s => s.terrain)
  return states
    .map(s => ({ country: s.country, aviation: !s.aviation, map: s.map == null, terrain: anyTerrain && !s.terrain }))
    .filter(g => g.aviation || g.map || g.terrain)
}

/** "map", "map, terrain", "airspace & obstacles, map" -- what one country lacks, for short texts. */
export function gapParts(g: CountryGap): string {
  return [g.aviation && 'airspace & obstacles', g.map && 'map', g.terrain && 'terrain'].filter(Boolean).join(', ')
}

/**
 * The map's one-line status for the flight's countries, or '' when everything is on the device and the connection is up.
 *  - online, gaps: what to download before take-off (in flight with the map limited to what is stored: what is not shown);
 *  - offline, gaps: what is missing now (and that airspace and alerts are kept where they are);
 *  - offline, no gaps: that the device's data is in use.
 */
export function offlineStatusText(
  gaps: readonly CountryGap[], online: boolean, name: (cc: string) => string,
  /** In flight the map shows only what is stored (the default; setting "online map detail during flight" off), and
   *  whether the flight is on now. */
  storedMap: { inFlight: boolean; flying: boolean } = { inFlight: false, flying: false },
): string {
  const list = gaps.map(g => `${name(g.country)} (${gapParts(g)})`).join(', ')
  if (online && gaps.length > 0 && storedMap.inFlight) {
    return storedMap.flying
      ? `In flight the map shows only what is on this device. Not stored: ${list}.`
      : `Not on this device, so not shown in flight: ${list}. Tap to download.`
  }
  if (online) return gaps.length === 0 ? '' : `Not on this device for flying without a connection: ${list}. Tap to download.`
  if (gaps.length === 0) return 'No connection: using the data on this device.'
  const aviationKept = gaps.every(g => !g.aviation)
  return `No connection. Missing on this device: ${list}.${aviationKept ? ' Airspace and alerts are complete.' : ''}`
}
