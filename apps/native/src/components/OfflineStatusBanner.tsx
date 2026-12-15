/**
 * The map's offline status for the flight (@open-vfr/shared/offlineReadiness). Online the map streams every country in
 * full, so what the pilot sees on the ground is no promise for the air. This banner says what would be missing:
 *  - online, with a route or in flight: the route's / position's countries whose map, terrain or aviation data is not on
 *    the device ("tap to download" -> Offline data with them ticked, on the ground); with the default setting the map
 *    in flight shows only what is stored, and the text says so;
 *  - tile host unreachable: that the device's data is in use, and what is missing now.
 * Nothing when all is on the device and the connection is up. Dismissable per content (a new gap shows it again).
 * Cheap: file checks (and a few terrain lookups) only when the route, the position's country or the stored data change
 * (hooks/useOfflineGaps, shared with the pre-flight prompt).
 */
import React, { useEffect, useState } from 'react'
import { View, Text, TouchableOpacity, type ViewStyle, type TextStyle } from 'react-native'
import { EUROPEAN_REGIONS } from '@open-vfr/shared/regions'
import { offlineStatusText } from '@open-vfr/shared/offlineReadiness'
import { useTileHostOnline } from '../utils/connectivity'
import { useOfflineGaps } from '../hooks/useOfflineGaps'
import { AppIcon } from './AppIcon'
import { useScaledTheme } from '../styles/theme'
import type { RouteWaypoint } from '../types/db'

const rowStyle: ViewStyle = { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }

/** Store-screenshot build: a fresh install has nothing downloaded, so the banner would cover the map controls and
 *  aerodromes in every shot (apps/native/eas.json `screenshots` profile). */
const SCREENSHOT_MODE = process.env.EXPO_PUBLIC_SCREENSHOT_MODE === '1'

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
  const hasRoute = waypoints.length >= 2
  // The connection is probed only for a planned or flown flight: on the ground without a route nothing is shown online
  // anyway, and a request every 30 s would keep the radio awake for nothing.
  const online = useTileHostOnline(hasRoute || flying)
  const gaps = useOfflineGaps(waypoints, position)
  const offline = online === false
  // Online: only for a planned or flown flight (browsing without a route is not a flight; a pilot who never downloads
  // would see it all the time).
  const relevant = offline || (online === true && (hasRoute || flying))
  const text = relevant ? offlineStatusText(gaps, !offline, nameOf, { inFlight: storedMapInFlight, flying }) : ''
  const key = `${offline ? 'off' : 'on'}|${text}`
  const [dismissed, setDismissed] = useState<string | null>(null)
  const shown = !!text && dismissed !== key && !SCREENSHOT_MODE
  useEffect(() => { if (!shown) onHeight?.(0) }, [shown, onHeight])
  if (!shown) return null
  const warn = gaps.length > 0
  const pressable = !offline && !flying && gaps.length > 0
  const body = (
    <>
      <AppIcon name={offline ? 'cloudOff' : 'warning'} size={13} color={warn ? theme.statusWarn : theme.statusInfo} />
      {/* up to 4 lines: several countries with their parts must stay readable (in flight it cannot be tapped open) */}
      <Text style={textStyle} numberOfLines={4}>{text}</Text>
    </>
  )
  // A plain container with the message and the Dismiss button as siblings: a touchable around both made screen readers
  // read them as one element, so Dismiss could not be reached.
  return (
    <View
      style={[...(Array.isArray(style) ? style : [style]), { borderColor: warn ? theme.statusWarn : theme.statusInfo }]}
      testID="offline-status-banner"
      onLayout={(e) => onHeight?.(e.nativeEvent.layout.height)}
    >
      {pressable ? (
        <TouchableOpacity
          style={rowStyle}
          onPress={() => onOpenOfflineData(gaps.map(g => g.country))}
          accessibilityRole="button"
          accessibilityHint="Opens Offline data with these countries selected"
        >{body}</TouchableOpacity>
      ) : (
        <View style={rowStyle} accessible accessibilityRole="text">{body}</View>
      )}
      <TouchableOpacity onPress={() => setDismissed(key)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        accessibilityRole="button" accessibilityLabel="Dismiss">
        <AppIcon name="close" size={15} color={theme.textMuted} />
      </TouchableOpacity>
    </View>
  )
}
