/**
 * BaroPromptModal — one-time first-run offer to enable the device's internal
 * barometer. Shown only when the sensor is detected, the pilot hasn't already
 * enabled it, and the prompt hasn't been answered before. Either answer is
 * remembered (settings.baroPromptSeen); the Settings toggle stays the
 * single place to change it later. Android needs no OS permission; iOS shows its own Motion & Fitness prompt.
 */

import { CRASH_CHECK } from '../utils/crashCheck'
import React from 'react'
import { Modal, View, Text, TouchableOpacity, Platform, ScrollView } from 'react-native'
import { MODAL_ORIENTATIONS } from '../utils/modalOrientations'
import { useSettingsContext } from '../context/SettingsContext'
import { useInternalBarometer, type BaroAvailability } from '../hooks/useInternalBarometer'
import { PROMPT_MAX_FONT_SCALE, usePromptBackdropInsets } from './promptModal'
import { useThemedStyles, type ScaledTheme } from '../styles/theme'

/** Whether the first-run barometer offer is showing. Other first-run offers wait on this. */
export function baroOfferVisible(
  settings: { baroPromptSeen?: boolean; useInternalBarometer?: boolean },
  loaded: boolean,
  availability: BaroAvailability,
): boolean {
  return loaded && !CRASH_CHECK && !settings.baroPromptSeen && !settings.useInternalBarometer && availability === 'available'
}

export function BaroPromptModal() {
  const { settings, update, loaded } = useSettingsContext()
  const baro = useInternalBarometer(false)
  const styles = useThemedStyles(makeStyles)
  const backdropInsets = usePromptBackdropInsets()

  const visible = baroOfferVisible(settings, loaded, baro.availability)

  return (
    <Modal supportedOrientations={MODAL_ORIENTATIONS} visible={visible} transparent animationType="fade" onRequestClose={() => update({ baroPromptSeen: true })}>
      <View style={[styles.backdrop, backdropInsets]}>
        <View style={styles.card}>
          <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator>
            <Text maxFontSizeMultiplier={PROMPT_MAX_FONT_SCALE} style={styles.title}>Use device barometer?</Text>
            <Text maxFontSizeMultiplier={PROMPT_MAX_FONT_SCALE} style={styles.body}>
              This device has a barometric sensor. Using it gives smoother, faster-reacting
              altitude than GPS, plus a vertical-speed (VS) readout.
            </Text>
            <Text maxFontSizeMultiplier={PROMPT_MAX_FONT_SCALE} style={styles.heading}>Limitations</Text>
            <Text maxFontSizeMultiplier={PROMPT_MAX_FONT_SCALE} style={styles.body}>
              {'• Measures pressure at the device: cabin pressure, vents, a pocket or a case can cause drift and spikes.\n'}
              {'• Altitude depends on QNH. Keep QNH set (auto from nearest METAR by default).\n'}
              {'• The sensor updates about once a second, so VS lags a few seconds.\n'}
              {'• Slightly higher battery use.\n'}
              {Platform.OS === 'ios'
                ? '• iOS will ask for Motion & Fitness access. It is only used to read the pressure sensor.\n'
                : ''}
              {'• Advisory only. Not a certified altimeter.'}
            </Text>
            <Text maxFontSizeMultiplier={PROMPT_MAX_FONT_SCALE} style={styles.body}>
              A BlueFly Vario (Bluetooth, external vented sensor) is faster and more
              accurate for VS, and is always preferred over the device barometer when connected: Settings → Vario.
            </Text>
          </ScrollView>
          <View style={styles.actions}>
            <TouchableOpacity style={styles.btn} onPress={() => update({ baroPromptSeen: true })}>
              <Text maxFontSizeMultiplier={PROMPT_MAX_FONT_SCALE} style={styles.btnText}>Not now</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.btn, styles.btnPrimary]}
              onPress={() => update({ baroPromptSeen: true, useInternalBarometer: true })}
            >
              <Text maxFontSizeMultiplier={PROMPT_MAX_FONT_SCALE} style={[styles.btnText, styles.btnPrimaryText]}>Enable</Text>
            </TouchableOpacity>
          </View>
          <Text maxFontSizeMultiplier={PROMPT_MAX_FONT_SCALE} style={styles.hint}>You can change this anytime in Settings.</Text>
        </View>
      </View>
    </Modal>
  )
}

function makeStyles(theme: ScaledTheme) {
  return {
    backdrop: {
      flex: 1, justifyContent: 'center' as const, padding: theme.space4,
      backgroundColor: 'rgba(0,0,0,0.6)',
    },
    card: {
      padding: theme.space4, gap: theme.space2, borderRadius: theme.radiusLg,
      flexShrink: 1, maxHeight: '100%' as const,
      backgroundColor: theme.surfacePanel, borderWidth: 1, borderColor: theme.borderDefault,
    },
    scroll: { flexGrow: 0, flexShrink: 1 },
    scrollContent: { gap: theme.space2 },
    title:   { color: theme.textPrimary, fontSize: theme.textXl, fontWeight: '700' as const },
    heading: { color: theme.textPrimary, fontSize: theme.textMd, fontWeight: '700' as const },
    body:    { color: theme.textSecondary, fontSize: theme.textSm, lineHeight: theme.scale(18) },
    hint:    { color: theme.textSecondary, fontSize: theme.textXs, textAlign: 'center' as const },
    actions: { flexDirection: 'row' as const, justifyContent: 'flex-end' as const, flexWrap: 'wrap' as const, gap: theme.space2, marginTop: theme.space2 },
    btn: {
      paddingVertical: theme.space2, paddingHorizontal: theme.space4,
      borderRadius: theme.radiusSm, borderWidth: 1, borderColor: theme.borderDefault,
    },
    btnText: { color: theme.textPrimary, fontSize: theme.textMd, fontWeight: '600' as const },
    btnPrimary: { borderColor: theme.accentBlue },
    btnPrimaryText: { color: theme.accentBlue },
  } as const
}
