/**
 * trafficInfo — turns a tapped traffic feature (properties set by
 * hooks/useTraffic.ts) into the rows the generic FeaturePopup shows.
 * Same fields and wording as web's FeaturePopup traffic panel.
 */

import type { FeatureInfo } from '../components/FeaturePopup'
import { TRAFFIC_CATEGORY_LABEL, trafficAircraftLabel, trafficDeviceLabel, trafficNetworkLabel } from '@open-vfr/shared/trafficState'
import { formatNumber } from '@open-vfr/shared/formatNumber'

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** A feature from the traffic source: every one carries icao24 + iconId. */
export function isTrafficFeature(p: Record<string, unknown>): boolean {
  return typeof p.icao24 === 'string' && typeof p.iconId === 'string'
}

export function trafficFeatureInfo(p: Record<string, unknown>, lngLat: [number, number]): FeatureInfo {
  const icao24   = String(p.icao24 ?? '')
  const callsign = typeof p.callsign === 'string' && p.callsign ? p.callsign : null
  const onGround = p.onGround === true
  const altFt    = num(p.altFt)
  const relAltFt = num(p.relAltFt)
  const speedKts = num(p.speedKts)
  const trackDeg = num(p.trackDeg)
  const vertFpm  = num(p.vertFpm)
  const category = num(p.category)

  const registration = str(p.registration)
  const aircraft = trafficAircraftLabel(str(p.model), str(p.typeCode))

  const vertArrow = vertFpm == null ? '' : vertFpm > 100 ? ' ↑' : vertFpm < -100 ? ' ↓' : ' →'
  const signed = (n: number) => `${n > 0 ? '+' : ''}${formatNumber(n)}`
  const rows: (FeatureInfo['rows'][number] | null)[] = [
    { label: 'Altitude', value: onGround ? 'On ground' : altFt != null ? `${formatNumber(altFt)} ft${vertArrow}` : 'Unknown' },
    !onGround && relAltFt != null ? { label: 'Relative alt', value: `${signed(relAltFt)} ft` } : null,
    speedKts != null ? { label: 'Speed', value: `${speedKts} kt` } : null,
    trackDeg != null ? { label: 'Track', value: `${trackDeg}°` } : null,
    !onGround && vertFpm != null ? { label: 'Vert rate', value: `${signed(vertFpm)} fpm` } : null,
    aircraft ? { label: 'Aircraft', value: aircraft, plain: true } : null,
    category != null && category > 0 ? { label: 'Category', value: TRAFFIC_CATEGORY_LABEL[category] ?? `Cat ${category}`, plain: true } : null,
    { label: 'Source', value: `${trafficDeviceLabel(icao24)} (${trafficNetworkLabel(typeof p.source === 'string' ? p.source : undefined)})`, plain: true },
  ]

  return {
    kind:     'traffic',
    name:     callsign ?? icao24.toUpperCase(),
    subtitle: [registration, callsign ? `ICAO ${icao24.toUpperCase()}` : registration ? null : 'Traffic'].filter(Boolean).join(' · '),
    rows:     rows.filter((r): r is FeatureInfo['rows'][number] => r !== null),
    canAddToRoute: false,
    lngLat,
  }
}
