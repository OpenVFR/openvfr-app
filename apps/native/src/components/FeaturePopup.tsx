/**
 * FeaturePopup — info popup for obstacles, navaids and traffic tapped on the map.
 */

import React from 'react'
import { View, Text, TouchableOpacity, Image, type ImageSourcePropType } from 'react-native'
import { NativeSheet } from './NativeSheet'
import { useThemedStyles, type ScaledTheme } from '../styles/theme'

// 'notam' kind removed -- all NOTAM point/circle/polygon taps now render
// through AirspacePopup's regionalNotams rows instead (see MapScreen.tsx's
// handleFeatureTap notamHits collection), matching web's fef381a commit
// which removed the equivalent parallel path in FeaturePopup.tsx there.
export type FeatureKind = 'navaid' | 'obstacle' | 'waypoint' | 'traffic' | null

export interface FeatureInfo {
  kind:     FeatureKind
  /** The map's own symbol for this object (obstacle / landmark kind); without it the kind's emoji. */
  icon?:    ImageSourcePropType
  name:     string
  subtitle: string
  rows:     { label: string; value: string }[]
  /** If set, show an "Add to route" button */
  canAddToRoute?: boolean
  lngLat?: [number, number]
}

interface Props {
  feature: FeatureInfo | null
  onClose: () => void
  onAddToRoute?: (lngLat: [number, number], name?: string) => void
  /** Button text, e.g. "Start route here", "Direct to" (default "+ Add to route"). */
  addLabel?: string
}

const KIND_ICON: Record<NonNullable<FeatureKind>, string> = {
  navaid:   '📡',
  obstacle: '⚠️',
  waypoint: '📍',
  traffic:  '✈️',
}

export function FeaturePopup({ feature, onClose, onAddToRoute, addLabel = '+ Add to route' }: Props) {
  const styles = useThemedStyles(makeStyles)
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
            {feature.icon
              ? <Image source={feature.icon} style={styles.iconImg} resizeMode="contain" />
              : <Text style={styles.icon}>{icon}</Text>}
            <View style={{ flex: 1 }}>
              <Text style={styles.name} numberOfLines={2}>{feature.name || feature.subtitle}</Text>
              {feature.name && feature.subtitle ? <Text style={styles.subtitle}>{feature.subtitle}</Text> : null}
            </View>
          </View>
          <TouchableOpacity onPress={onClose} style={styles.closeBtn} accessibilityLabel="Close" testID="feature-sheet-close">
            <Text style={styles.closeTxt}>✕</Text>
          </TouchableOpacity>
        </View>
      )}
    >
      <View style={styles.body}>
        {feature.rows.map((r, i) => (
          <View key={i} style={styles.row}>
            <Text style={styles.rowLabel}>{r.label}</Text>
            <Text style={styles.rowValue}>{r.value}</Text>
          </View>
        ))}

        {feature.canAddToRoute && feature.lngLat && onAddToRoute && (
          <TouchableOpacity
            style={styles.addBtn}
            onPress={() => { onAddToRoute(feature.lngLat!, feature.name); onClose() }}
          >
            <Text style={styles.addBtnTxt}>{addLabel}</Text>
          </TouchableOpacity>
        )}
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
  headerLeft: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: theme.space2, flex: 1 },
  icon:     { fontSize: theme.scale(24) },
  iconImg:  { width: theme.scale(32), height: theme.scale(32) },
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
  // big, bold, full-contrast values; labels one step down.
  rowLabel: { color: theme.textSecondary, fontSize: theme.textMd },
  rowValue: { color: theme.textPrimary, fontSize: theme.textXl - 2, fontWeight: '700' as const, fontVariant: ['tabular-nums' as const] },
  addBtn: {
    marginTop: theme.space3, backgroundColor: theme.accentBlue, minHeight: theme.scale(48), justifyContent: 'center' as const,
    borderRadius: theme.radiusSm, padding: theme.space3, alignItems: 'center' as const,
  },
  addBtnTxt: { color: '#fff', fontSize: theme.textMd, fontWeight: '700' as const },
 }
}
