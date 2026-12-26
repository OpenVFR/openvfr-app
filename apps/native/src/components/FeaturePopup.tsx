/**
 * FeaturePopup — info popup for obstacles, navaids and traffic tapped on the map.
 */

import { SYMBOL_PLATE_COLOR } from '@open-vfr/shared/featureColors'
import React from 'react'
import { View, Text, TouchableOpacity, Image, type ImageSourcePropType } from 'react-native'
import { NativeSheet } from './NativeSheet'
import { RouteActionPill, type RouteActionData } from './RouteActionPill'
import { PlaceSymbol, PLACE_ICON } from './PlaceSymbol'
import { obstacleFigureRows, type ObstacleFigures } from '@open-vfr/shared/obstaclePopup'
import { useSettingsContext } from '../context/SettingsContext'
import { useThemedStyles, useScaledTheme, type ScaledTheme } from '../styles/theme'

// 'notam' kind removed -- all NOTAM point/circle/polygon taps now render
// through AirspacePopup's regionalNotams rows instead (see MapScreen.tsx's
// handleFeatureTap notamHits collection), matching web's fef381a commit
// which removed the equivalent parallel path in FeaturePopup.tsx there.
export type FeatureKind = 'navaid' | 'obstacle' | 'waypoint' | 'traffic' | null

export interface FeatureInfo {
  kind:     FeatureKind
  /** The map's own symbol for this object (obstacle / landmark kind); without it the kind's emoji. */
  icon?:    ImageSourcePropType | typeof PLACE_ICON
  name:     string
  /** What the route waypoint is called when it is added (the identifier of a navaid), if not `name`. */
  routeName?: string
  subtitle: string
  /** Plain rows (a VOR's frequency, a reporting point's aerodrome ...). */
  rows:     { label: string; value: string; plain?: boolean }[]
  /** Obstacle / landmark / navaid figures in ft, formatted in the pilot's units where they are drawn (after `rows`). */
  figures?: ObstacleFigures
  /** If set, show an "Add to route" button */
  canAddToRoute?: boolean
  lngLat?: [number, number]
}

interface Props {
  feature: FeatureInfo | null
  onClose: () => void
  /** The route action for this point (shown as a pill in the header); none = no button. */
  routeAction?: RouteActionData
}

const KIND_ICON: Record<NonNullable<FeatureKind>, string> = {
  navaid:   '📡',
  obstacle: '⚠️',
  waypoint: '📍',
  traffic:  '✈️',
}

export function FeaturePopup({ feature, onClose, routeAction }: Props) {
  const styles = useThemedStyles(makeStyles)
  const scaledTheme = useScaledTheme()
  const { settings } = useSettingsContext()
  if (!feature) return null

  const icon = feature.kind ? KIND_ICON[feature.kind] : '📌'

  return (
    <NativeSheet
      isPresented
      onDismiss={onClose}
      testID="feature-sheet"
      header={(
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            {feature.icon === PLACE_ICON
              ? <PlaceSymbol size={scaledTheme.scale(32)} />
              : feature.icon
                ? <View style={styles.iconPlate}><Image source={feature.icon} style={styles.iconImg} resizeMode="contain" /></View>
                : <Text style={styles.icon}>{icon}</Text>}
            <View style={{ flex: 1 }}>
              <Text style={styles.name} numberOfLines={2}>{feature.name || feature.subtitle}</Text>
              {feature.name && feature.subtitle ? <Text style={styles.subtitle}>{feature.subtitle}</Text> : null}
            </View>
          </View>
          {routeAction && <RouteActionPill action={routeAction} onDone={onClose} testID="feature-route-action" />}
          <TouchableOpacity onPress={onClose} style={styles.closeBtn} accessibilityLabel="Close" testID="feature-sheet-close">
            <Text style={styles.closeTxt}>✕</Text>
          </TouchableOpacity>
        </View>
      )}
    >
      <View style={styles.body}>
        {[...feature.rows, ...obstacleFigureRows(feature.figures ?? {}, settings.units)].map((r, i) => (
          <View key={i} style={styles.row}>
            <Text style={styles.rowLabel}>{r.label}</Text>
            <Text style={'plain' in r && r.plain ? styles.rowValuePlain : styles.rowValue}>{r.value}</Text>
          </View>
        ))}
      </View>

    </NativeSheet>
  )
}

function makeStyles(theme: ScaledTheme) {
 return {
  backdrop:   { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: {
    backgroundColor: theme.surfaceSheet,
    borderTopLeftRadius: theme.radiusLg, borderTopRightRadius: theme.radiusLg,
    borderTopWidth: 1, borderColor: theme.borderDefault,
  },
  header: {
    flexDirection: 'row' as const, alignItems: 'center' as const, justifyContent: 'space-between' as const,
    paddingHorizontal: theme.space4, paddingVertical: theme.space3, borderBottomWidth: 1, borderBottomColor: theme.borderSubtle,
  },
  headerLeft: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: theme.space3, flex: 1 },
  icon:     { fontSize: theme.scale(24) },
  // a light plate: most symbols are dark, the card too
  iconPlate: { padding: theme.scale(3), borderRadius: theme.scale(6), backgroundColor: SYMBOL_PLATE_COLOR },
  iconImg:  { width: theme.scale(28), height: theme.scale(28) },
  name:     { color: theme.textPrimary, fontSize: theme.textLg, fontWeight: '700' as const },
  subtitle: { color: theme.textSecondary, fontSize: theme.textMd, marginTop: theme.scale(2), textTransform: 'capitalize' as const },
  closeBtn: {
    minWidth: theme.scale(44), minHeight: theme.scale(44),
    alignItems: 'center' as const, justifyContent: 'center' as const,
  },
  closeTxt: { color: theme.textSecondary, fontSize: theme.textXl },
  body:     { padding: theme.space4, gap: theme.space1 },
  row: {
    flexDirection: 'row' as const, justifyContent: 'space-between' as const, alignItems: 'baseline' as const,
    paddingVertical: theme.scale(6), borderBottomWidth: 1, borderBottomColor: theme.borderSubtle,
  },
  // In flight the numbers (height, elevation, frequency) are what matters:
  // bold, full-contrast values; labels one step down. A long value wraps
  // beside its label instead of running over it and off the screen.
  rowLabel: { color: theme.textSecondary, fontSize: theme.textMd },
  rowValuePlain: { color: theme.textPrimary, fontSize: theme.textMd, flex: 1, textAlign: 'right' as const, marginLeft: theme.space3 },
  rowValue: { color: theme.textPrimary, fontSize: theme.textLg, fontWeight: '700' as const, fontVariant: ['tabular-nums' as const], flex: 1, textAlign: 'right' as const, marginLeft: theme.space3 },
  addBtn: {
    marginTop: theme.space3, backgroundColor: theme.accentBlue, minHeight: theme.scale(48), justifyContent: 'center' as const,
    borderRadius: theme.radiusSm, padding: theme.space3, alignItems: 'center' as const,
  },
  addBtnTxt: { color: '#fff', fontSize: theme.textMd, fontWeight: '700' as const },
 }
}
