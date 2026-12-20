/**
 * ProfileViewToggle / ProfileModeLabel: header button of the in-flight vertical profile that
 * switches between the path ahead of the aircraft and the whole planned
 * route (MapScreen, showWholeRoute), and the notepad shortcut. Same look as the
 * profile header's own buttons.
 */

import React from 'react'
import { Text, TouchableOpacity } from 'react-native'
import IconNotes from '@tabler/icons-react-native/IconNotes'
import { theme as T, useThemedStyles, type ScaledTheme } from '../styles/theme'

/** Short in-flight mode label for the profile header (native has no title row):
 *  "ROUTE AHEAD", "OFF ROUTE · TRK 090°", "LOOK-AHEAD · TRK 090°". */
export function ProfileModeLabel({ text, warn }: { text: string; warn?: boolean }) {
  const styles = useThemedStyles(makeStyles)
  return <Text style={[styles.mode, warn && styles.modeWarn]} numberOfLines={1}>{text}</Text>
}

export function ProfileViewToggle({ label, accessibilityLabel, onPress }: {
  label: string
  accessibilityLabel: string
  onPress: () => void
}) {
  const styles = useThemedStyles(makeStyles)
  return (
    <TouchableOpacity style={styles.btn} onPress={onPress} hitSlop={{ left: 8, right: 8 }}
      accessibilityRole="button" accessibilityLabel={accessibilityLabel}>
      <Text style={styles.txt}>{label.toUpperCase()}</Text>
    </TouchableOpacity>
  )
}

/** In-flight shortcut to the notepad from the profile header (the profile is
 *  where the pilot's eyes are; the map button may be scrolled away). */
export function ProfileNotepadButton({ onPress }: { onPress: () => void }) {
  const styles = useThemedStyles(makeStyles)
  return (
    <TouchableOpacity style={styles.btn} onPress={onPress} hitSlop={{ left: 8, right: 8, top: 6, bottom: 6 }}
      accessibilityRole="button" accessibilityLabel="Notepad" testID="profile-notepad">
      <IconNotes size={16} strokeWidth={2} color={T.textSecondary} />
    </TouchableOpacity>
  )
}

function makeStyles(theme: ScaledTheme) {
  return {
    btn: {
      borderWidth:       1,
      borderColor:       theme.borderStrong,
      borderRadius:      theme.radiusSm,
      backgroundColor:   theme.surfaceHover,
      paddingHorizontal: theme.space2,
      height:            26,
      alignItems:        'center' as const,
      justifyContent:    'center' as const,
      marginLeft:        theme.space1,
    },
    txt: { color: theme.textSecondary, fontSize: theme.textXs, fontWeight: '700' as const, letterSpacing: 0.5 },
    mode: { color: theme.textSecondary, fontSize: theme.textXs, fontWeight: '700' as const, letterSpacing: 0.5 },
    modeWarn: { color: theme.accentYellow },
  }
}
