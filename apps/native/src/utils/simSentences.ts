/**
 * Parsers for the position sentences a flight simulator sends (hooks/useSimInput): XGPS packets (X-Plane's mapping-app
 * broadcast, or a bridge add-on) and NMEA $GPRMC / $GPGGA (also the GN talker). Pure, so they can be tested without a
 * device.
 */
import type { GpsPosition } from './gpsTypes'

const M_TO_FT = 3.28084

/** NMEA ddmm.mmmm / dddmm.mmmm with its hemisphere letter; null when the field is empty or unreadable. */
function parseDMM(raw: string | undefined, dir: string | undefined): number | null {
  if (!raw) return null
  const dot = raw.indexOf('.')
  const degLen = (dot < 0 ? raw.length : dot) - 2
  if (degLen < 1) return null
  const deg = parseFloat(raw.slice(0, degLen))
  const min = parseFloat(raw.slice(degLen))
  if (!Number.isFinite(deg) || !Number.isFinite(min)) return null
  const val = deg + min / 60
  return (dir === 'S' || dir === 'W') ? -val : val
}

/** XGPSXPlane,lon,lat,alt_m_msl,track_true_deg,speed_mps -> a position, or null when it is not one. */
export function parseXgps(line: string): GpsPosition | null {
  if (!line.startsWith('XGPS')) return null
  const f = line.replace(/\0+$/, '').split(',')
  if (f.length < 6) return null
  const lon      = parseFloat(f[1])
  const lat      = parseFloat(f[2])
  const altM     = parseFloat(f[3])
  const trackDeg = parseFloat(f[4])
  const speedMps = parseFloat(f[5])
  if (!isFinite(lat) || !isFinite(lon)) return null
  return {
    lat,
    lng:      lon,
    altFt:    altM * M_TO_FT,
    speedKts: speedMps * 1.94384,
    trackDeg: trackDeg || 0,
    accuracy: 5,
  }
}

/**
 * A stateful NMEA parser for one feed: RMC gives position, speed and track, GGA altitude (and position). Altitude is
 * valid only after a GGA with a readable field 9 (an RMC-only stream has none: not 0 ft). The position comes from RMC
 * when the feed sends RMC; a GGA-only feed takes it from every GGA (it used to keep the first GGA's position for good,
 * so the aircraft never moved). Make a new parser per connection.
 */
export function createNmeaParser(): (line: string) => GpsPosition | null {
  const p = { lat: 0, lng: 0, altFt: 0, hasAlt: false, speedKts: 0, trackDeg: 0, hasPos: false, rmcSeen: false }
  return (line: string) => {
    const raw  = line.includes('*') ? line.slice(0, line.lastIndexOf('*')) : line
    const f    = raw.split(',')
    const type = f[0]

    if (type === '$GPRMC' || type === '$GNRMC') {
      if (f[2] !== 'A') return null
      const lat = parseDMM(f[3], f[4])
      const lng = parseDMM(f[5], f[6])
      if (lat == null || lng == null) return null
      p.lat = lat; p.lng = lng
      p.speedKts = parseFloat(f[7]) || 0
      p.trackDeg = parseFloat(f[8]) || 0
      p.hasPos   = true
      p.rmcSeen  = true
    } else if (type === '$GPGGA' || type === '$GNGGA') {
      if (!f[6] || f[6] === '0') return null
      // GGA field 9 is height above mean sea level (the receiver already applies its geoid model): no correction. A blank
      // or unreadable field is "no altitude", not 0 ft.
      const altM = parseFloat(f[9] ?? '')
      p.hasAlt = Number.isFinite(altM)
      p.altFt = p.hasAlt ? altM * M_TO_FT : 0
      if (!p.rmcSeen) {
        const lat = parseDMM(f[2], f[3])
        const lng = parseDMM(f[4], f[5])
        if (lat != null && lng != null) { p.lat = lat; p.lng = lng; p.hasPos = true }
      }
    } else {
      return null
    }

    if (!p.hasPos) return null
    return { lat: p.lat, lng: p.lng, altFt: p.altFt, ...(p.hasAlt ? {} : { noAlt: true as const }), speedKts: p.speedKts, trackDeg: p.trackDeg, accuracy: 5 }
  }
}
