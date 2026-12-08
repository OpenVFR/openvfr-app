/**
 * The map's offline status for the flight (@open-vfr/shared/offlineReadiness). Online the map streams every country in
 * full, so what the pilot sees on the ground is no promise for the air. This banner says what would be missing:
 *  - online, with a route or in flight: the route's / position's countries whose map, terrain or aviation data is not on
 *    the device ("tap to download" -> Offline data with them ticked, on the ground); with the default setting the map
 *    in flight shows only what is stored, and the text says so;
 *  - tile host unreachable: that the device's data is in use, and what is missing now.
 * Nothing when all is on the device and the connection is up. Dismissable per content (a new gap shows it again).
 * Cheap: file checks only when the route, position country, connection or stored data change.
 */
import React, { useEffect, useMemo, useState } from 'react'
import { View, Text, TouchableOpacity, type ViewStyle, type TextStyle } from 'react-native'
import { offlineGaps, offlineStatusText } from '@open-vfr/shared/offlineReadiness'
import { routeCountriesAlong } from '@open-vfr/shared/preflightPrompts'
import { countryAt, nearestCountry } from '@open-vfr/shared/countryShapes'
import { EUROPEAN_REGIONS } from '@open-vfr/shared/regions'
import { useTileHostOnline } from '../utils/connectivity'
import { useTileDataTick } from '../utils/tileDerived'
import { useServedCountries } from '../hooks/useCountries'
import { countryOnDevice } from '../utils/offlineCache'
import { AppIcon } from './AppIcon'
import { useScaledTheme } from '../styles/theme'
import type { RouteWaypoint } from '../types/db'

const nameOf = (cc: string) => EUROPEAN_REGIONS.find(r => r.code === cc)?.name ?? cc.toUpperCase()

export function OfflineStatusBanner({ waypoints, position, flying, storedMapInFlight, style, textStyle, onOpenOfflineData, onHeight }: {
  waypoints: readonly RouteWaypoint[]
  /** Own position (rounded is fine), null when unknown. */
  position: { lat: number; lng: number } | null
  flying: boolean
  /** Setting "online map detail during flight" is off: in flight only the stored map is shown. */
  storedMapInFlight: boolean
  style: ViewStyle | ViewStyle[]
  textStyle: TextStyle
  onOpenOfflineData: (countries: string[]) => void
  /** Height of the banner when shown, 0 when not: the alert cards below move down by it (they were drawn under it). */
  onHeight?: (h: number) => void
}) {
  const theme = useScaledTheme()
  const online = useTileHostOnline()
  const tick = useTileDataTick()
  const served = useServedCountries()
  // the country under the aircraft, offshore the nearest coast within 30 km (not every neighbour near a border)
  const posCc = position ? countryAt(position.lat, position.lng) ?? nearestCountry(position.lat, position.lng, 30) : null
  const hasRoute = waypoints.length >= 2
  const countries = useMemo(() => {
    const out = hasRoute ? routeCountriesAlong(waypoints as RouteWaypoint[]) : []
    if (posCc && !out.includes(posCc)) out.push(posCc)
    return out.filter(c => served.includes(c))
  }, [waypoints, hasRoute, posCc, served])
  const gaps = useMemo(() => offlineGaps(countries, countryOnDevice),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [countries, tick, online])
  const offline = online === false
  // Online: only for a planned or flown flight (browsing without a route is not a flight; a pilot who never downloads
  // would see it all the time).
  const relevant = offline || (online === true && (hasRoute || flying))
  const text = relevant ? offlineStatusText(gaps, !offline, nameOf, { inFlight: storedMapInFlight, flying }) : ''
  const key = `${offline ? 'off' : 'on'}|${text}`
  const [dismissed, setDismissed] = useState<string | null>(null)
  const shown = !!text && dismissed !== key
  useEffect(() => { if (!shown) onHeight?.(0) }, [shown, onHeight])
  if (!shown) return null
  const warn = gaps.length > 0
  return (
    <TouchableOpacity
      style={[...(Array.isArray(style) ? style : [style]), { borderColor: warn ? theme.statusWarn : theme.statusInfo }]}
      activeOpacity={!offline && !flying ? 0.7 : 1}
      onPress={() => { if (!offline && !flying && gaps.length > 0) onOpenOfflineData(gaps.map(g => g.country)) }}
      accessibilityRole={!offline && !flying ? 'button' : 'text'}
      testID="offline-status-banner"
      onLayout={(e) => onHeight?.(e.nativeEvent.layout.height)}
    >
      <AppIcon name={offline ? 'cloudOff' : 'warning'} size={13} color={warn ? theme.statusWarn : theme.statusInfo} />
      <Text style={textStyle} numberOfLines={2}>{text}</Text>
      <TouchableOpacity onPress={() => setDismissed(key)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }} accessibilityLabel="Dismiss">
        <AppIcon name="close" size={15} color={theme.textMuted} />
      </TouchableOpacity>
    </TouchableOpacity>
  )
}
