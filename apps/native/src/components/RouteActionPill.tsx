/**
 * The route action as a pill in a popup's header ("+ Route" on the ground, "Direct" / "Shortcut" in flight): the same button on the
 * aerodrome card, the feature sheets and the airspace sheet, so anything tapped on the map can be added to the route the same way.
 */
import React from 'react'
import { Text, TouchableOpacity } from 'react-native'
import { useThemedStyles, type ScaledTheme } from '../styles/theme'
import { AppIcon } from './AppIcon'

export interface RouteActionData { short: string; label: string; icon: 'add' | 'planeFilled'; onPress: () => void }

export function RouteActionPill({ action, onDone, testID }: { action: RouteActionData; onDone?: () => void; testID?: string }) {
  const styles = useThemedStyles(makeStyles)
  return (
    <TouchableOpacity
      onPress={() => { action.onPress(); onDone?.() }}
      style={styles.btn}
      accessibilityLabel={action.label}
      testID={testID}
    >
      <AppIcon name={action.icon} size={14} color="#0b1220" />
      <Text style={styles.txt}>{action.short}</Text>
    </TouchableOpacity>
  )
}

function makeStyles(theme: ScaledTheme) {
  return {
    btn: {
      flexDirection: 'row' as const, alignItems: 'center' as const, gap: 3,
      paddingHorizontal: theme.space2, paddingVertical: theme.space1,
      height: 32,
      borderRadius: theme.radiusFull, backgroundColor: theme.accentBlue,
    },
    txt: { color: '#0b1220', fontSize: theme.textXs, fontWeight: '700' as const },
  }
}
