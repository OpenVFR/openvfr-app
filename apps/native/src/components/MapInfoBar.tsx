/**
 * MapInfoBar (native) -- bottom-right map status pill, same content as web's
 * MapInfoBar: info (i) button, active airspace altitude band, scale bar and
 * representative-fraction scale (1:N).
 *
 * The camera is pushed in imperatively via the ref (`setCamera`) instead of
 * lifting it into AviationMap state: region-change events arrive at display
 * rate during a pan, and a state update in AviationMap re-renders the whole
 * map. Here only this small pill re-renders, and only when the rounded scale
 * actually changes.
 */
import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { View, Text, TouchableOpacity } from 'react-native'
import { computeMapScale } from '@open-vfr/shared/mapScale'
import { useThemedStyles, type ScaledTheme } from '../styles/theme'
import { periodLabel, setShowNow } from '@open-vfr/shared/notamView'
import { useNotamView } from '../hooks/useNotamView'
import { MAX_FT, ftToLabel } from './AltitudeSlider'

const MAX_BAR_DP = 60
const MIN_UPDATE_MS = 100

/** The pill is a map HUD that must stay on one line: its text scales with the system font only up to this. */
const PILL_MAX_FONT_SCALE = 1.2

/** Gap between the pill and the map's bottom edge, dp. */
export const MAP_INFO_BAR_BOTTOM_MARGIN = 8
/** Height of the pill (one text row + padding) and the gap above it, dp. */
export const MAP_INFO_BAR_H = 32
export const MAP_INFO_BAR_GAP = 8

export interface MapInfoBarHandle {
  setCamera: (lat: number, zoom: number) => void
}

interface Props {
  ceilingFt:    number
  distanceUnit: 'nm' | 'km'
  initialCamera: { lat: number; zoom: number }
  onInfoPress:  () => void
  /** Altitude the wind arrows show, e.g. "WIND 4,500 ft PLAN"; omit when the layer is off. */
  windLabel?:   string
  /** True while the pilot forced ground wind; the label is a button that toggles it. */
  windSurface?: boolean
  onToggleWindSurface?: () => void
  /** State of the NOTAM list drawn; omit when the layer is off. */
  notamStatus?: 'ok' | 'loading' | 'unavailable'
  /** Extra distance above the bottom edge, when the map bleeds under the bottom inset. */
  bottomOffset?: number
  /** Extra distance from the right edge (the iPhone Duo cover's rail). */
  rightOffset?: number
  /** Stacked directly above the pill, right-aligned (the compass button). */
  above?: React.ReactNode
}

export const MapInfoBar = forwardRef<MapInfoBarHandle, Props>(function MapInfoBar(
  { ceilingFt, distanceUnit, initialCamera, onInfoPress, windLabel, windSurface, onToggleWindSurface, notamStatus, bottomOffset = 0, rightOffset = 0, above }, ref,
) {
  const styles = useThemedStyles(makeStyles)
  const [cam, setCam] = useState(initialCamera)
  const lastAtRef = useRef(0)
  const lastKeyRef = useRef('')

  // A throttled value is applied once the throttle window ends, so the label
  // shows where an animation stopped (dropping it left e.g. 1:316k on screen
  // while the map had settled at 1:350k).
  const trailingRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (trailingRef.current) clearTimeout(trailingRef.current) }, [])
  useImperativeHandle(ref, () => ({
    setCamera: (lat, zoom) => {
      const key = `${lat.toFixed(1)},${zoom.toFixed(2)}`
      if (key === lastKeyRef.current) return
      const apply = () => {
        trailingRef.current = null
        lastKeyRef.current = key
        lastAtRef.current = Date.now()
        setCam({ lat, zoom })
      }
      if (trailingRef.current) clearTimeout(trailingRef.current)
      const wait = MIN_UPDATE_MS - (Date.now() - lastAtRef.current)
      if (wait <= 0) apply()
      else trailingRef.current = setTimeout(apply, wait)
    },
  }), [])

  const scale = useMemo(
    () => computeMapScale(cam.lat, cam.zoom, distanceUnit === 'nm', MAX_BAR_DP),
    [cam, distanceUnit],
  )
  const unlimited = ceilingFt >= MAX_FT
  const altLabel = `SFC \u2013 ${unlimited ? 'UNL' : ftToLabel(ceilingFt)}`

  return (
    <View style={[styles.wrap, { bottom: MAP_INFO_BAR_BOTTOM_MARGIN + bottomOffset, right: 8 + rightOffset }]} pointerEvents="box-none">
    {above}
    {notamStatus && <NotamPeriodPill status={notamStatus} />}
    <View style={styles.bar} pointerEvents="box-none">
      <TouchableOpacity
        style={styles.infoBtn}
        onPress={onInfoPress}
        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        accessibilityRole="button"
        accessibilityLabel="Map data & attribution"
        testID="map-info-button"
      >
        <Text style={styles.infoText} maxFontSizeMultiplier={PILL_MAX_FONT_SCALE}>i</Text>
      </TouchableOpacity>
      <Text style={[styles.alt, styles.noShrink, !unlimited && styles.altFiltered]} numberOfLines={1} maxFontSizeMultiplier={PILL_MAX_FONT_SCALE} testID="map-altitude-filter">{altLabel}</Text>
      {windLabel ? (
        <TouchableOpacity
          onPress={onToggleWindSurface}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          style={styles.windBtn}
          accessibilityRole="button"
          accessibilityLabel={windSurface ? 'Wind arrows show ground wind, tap to follow altitude' : 'Wind arrows follow altitude, tap to show ground wind'}
          testID="map-wind-altitude"
        >
          {/* The one item that may give way on a narrow screen: it shortens ("WIND 10,0…") instead of the pill breaking over two lines. */}
          <Text style={[styles.alt, windSurface && styles.altFiltered]} numberOfLines={1} ellipsizeMode="tail" maxFontSizeMultiplier={PILL_MAX_FONT_SCALE}>{windLabel}</Text>
        </TouchableOpacity>
      ) : null}
      <View style={[styles.scale, styles.noShrink]} pointerEvents="none">
        <View style={[styles.scaleBar, { width: scale.barPx }]} />
        <Text style={styles.scaleLabel} maxFontSizeMultiplier={PILL_MAX_FONT_SCALE}>{scale.label}</Text>
      </View>
      <Text style={[styles.ratio, styles.noShrink]} numberOfLines={1} maxFontSizeMultiplier={PILL_MAX_FONT_SCALE} pointerEvents="none">{scale.ratio}</Text>
    </View>
    </View>
  )
})

/** Which time the NOTAMs on the map are for, while a planned flight is known. Tap to switch between it and now. */
function NotamPeriodPill({ status }: { status: 'ok' | 'loading' | 'unavailable' }) {
  const styles = useThemedStyles(makeStyles)
  const { planned, showNow: shownNow } = useNotamView()
  if (!planned) return null
  return (
    <TouchableOpacity
      style={[styles.bar, styles.notamPill]}
      onPress={() => setShowNow(!shownNow)}
      hitSlop={{ top: 6, bottom: 6, left: 8, right: 8 }}
      accessibilityRole="button"
      accessibilityLabel={shownNow ? 'NOTAMs in force now, tap for the planned flight' : `NOTAMs for the planned flight, ${periodLabel(planned.window)}, tap for now`}
      testID="map-notam-period"
    >
      <Text style={[styles.alt, !shownNow && styles.altFiltered]} maxFontSizeMultiplier={PILL_MAX_FONT_SCALE}>
        {shownNow ? 'NOTAMs: now' : `NOTAMs: ${periodLabel(planned.window)}${status === 'ok' ? '' : ` (${status})`}`}
      </Text>
    </TouchableOpacity>
  )
}

const makeStyles = (t: ScaledTheme) => ({
  wrap: {
    position: 'absolute' as const,
    // Both edges set: the (click-through) strip is as wide as the free screen, so the bar inside is limited to that width.
    left: 8,
    right: 8,
    zIndex: 20,
    alignItems: 'flex-end' as const,
    gap: MAP_INFO_BAR_GAP,
  },
  bar: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 7,
    paddingVertical: 2,
    paddingLeft: 4,
    paddingRight: 8,
    borderRadius: 6,
    backgroundColor: t.surfacePanel,
    borderWidth: 1,
    borderColor: t.borderStrong,
  },
  notamPill: { paddingVertical: 5, paddingLeft: 8 },
  noShrink: { flexShrink: 0 },
  windBtn: { flexShrink: 1 },
  infoBtn: {
    width: 16, height: 16, borderRadius: 8,
    alignItems: 'center' as const, justifyContent: 'center' as const,
  },
  infoText: { color: t.textMuted, fontSize: 11, fontWeight: '700' as const, fontStyle: 'italic' as const },
  alt: { color: t.textSecondary, fontSize: t.scale(9), fontWeight: '600' as const },
  altFiltered: { color: t.accentYellow },
  scale: { alignItems: 'center' as const, gap: 1 },
  scaleBar: {
    height: 3,
    borderWidth: 1,
    borderColor: t.textPrimary,
    borderTopWidth: 0,
  },
  scaleLabel: { color: t.textMuted, fontSize: t.scale(7), fontWeight: '500' as const },
  ratio: { color: t.textSecondary, fontSize: t.scale(9), fontWeight: '600' as const },
})
