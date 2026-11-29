/** What a waypoint's type code reads as in a popup: spelled out, never the bare code ("RP"). */
export const WP_TYPE_LABEL: Readonly<Record<string, string>> = {
  MRP:  'Mandatory Reporting Point',
  RP:   'VFR Reporting Point',
  ENR:  'En-Route Waypoint',
  ICAO: 'ICAO Waypoint',
}

export function waypointTypeLabel(type: string | null | undefined): string {
  return WP_TYPE_LABEL[String(type ?? '')] ?? (type ? String(type) : 'Waypoint')
}

/** An aerodrome's type code (OFMX codeType) spelled out for a popup: AD, HP, AH. */
export const AERODROME_TYPE_LABEL: Readonly<Record<string, string>> = {
  AD: 'Aerodrome',
  HP: 'Heliport',
  AH: 'Aerodrome with heliport',
}

export function aerodromeTypeLabel(type: string | null | undefined): string {
  return AERODROME_TYPE_LABEL[String(type ?? '')] ?? String(type ?? '')
}

/** The navaid rows every popup shows the same way (web and native, plain and with the airspace): the frequency. A co-located DME is not a row:
 *  the line under the name already says "VOR/DME" (navaidSubtitle). The elevation follows as "Elevation AMSL" in the pilot's units. */
export function navaidBaseRows(n: { freq_str?: string | null }): { label: string; value: string }[] {
  return n.freq_str ? [{ label: 'Frequency', value: String(n.freq_str) }] : []
}

/** An NDB (or a homer): drawn and named differently from the VOR types. */
export function isNdbType(type: string | null | undefined): boolean {
  const t = String(type ?? '').toUpperCase()
  return t.includes('NDB') || t.includes('HOMER')
}

/** The line under a navaid's name: what it is and its identifier, "VOR/DME · SUP". The technical variant (Doppler VOR) does not change how a
 *  pilot uses it, so it is not spelled out. */
export function navaidSubtitle(n: { navaid_type?: string | null; kind?: string | null; has_dme?: boolean | null; id?: string | null }): string {
  const t = String(n.navaid_type ?? n.kind ?? '').toUpperCase()
  const base = isNdbType(t) ? 'NDB' : t.includes('VORTAC') ? 'VORTAC' : t.includes('TACAN') ? 'TACAN' : 'VOR'
  const dme = (n.has_dme || t.includes('DME')) && base === 'VOR' ? '/DME' : ''
  return n.id ? `${base}${dme} · ${n.id}` : `${base}${dme}`
}
