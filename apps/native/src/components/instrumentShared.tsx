/**
 * What the two instruments of the flight-instrument slot (AttitudeIndicator, TurnIndicator) share, so they stay
 * visually consistent: the fixed instrument colours, the red fail cross, the annunciation pill and the sheet styles.
 */

import React from 'react'
import { Text, TouchableOpacity, type TextStyle } from 'react-native'
import Svg, { Line } from 'react-native-svg'
import type { LevelRefusal } from '@open-vfr/shared/attitude'
import { theme, useThemedStyles } from '../styles/theme'

/** Instrument colours: fixed, not themed. An instrument reads the same in every theme. */
export const INSTRUMENT = {
  SKY: 'rgb(38, 120, 196)',
  GROUND: 'rgb(122, 78, 38)',
  MARK: 'rgb(255, 255, 255)',
  SYMBOL: 'rgb(255, 196, 0)',
  BEZEL: 'rgb(20, 22, 26)',
  DEAD: 'rgb(48, 52, 58)',
  RED: 'rgb(230, 40, 40)',
  AMBER: 'rgb(255, 176, 0)',
  TURN: 'rgb(230, 60, 230)',
} as const

/** Red cross over a face that shows no picture. */
export function FailCross({ size }: { size: number }) {
  const m = size * 0.2
  return (
    <Svg width={size} height={size} style={{ position: 'absolute', left: -2, top: -2 }} pointerEvents="none">
      <Line x1={m} y1={m} x2={size - m} y2={size - m} stroke={INSTRUMENT.RED} strokeWidth={4} />
      <Line x1={size - m} y1={m} x2={m} y2={size - m} stroke={INSTRUMENT.RED} strokeWidth={4} />
    </Svg>
  )
}

/** Annunciation text on the face (ALIGNING, TOO SLOW, ATT FAIL ...): a dark pill so it reads over any picture. */
export function annunciationStyle(color: string, fontSize: number): TextStyle {
  return {
    color, fontSize, fontWeight: '800',
    backgroundColor: 'rgba(0,0,0,0.72)', paddingHorizontal: 5, paddingVertical: 1, borderRadius: 3, overflow: 'hidden',
  }
}

/** A hold this long on the instrument unlocks it for moving (MovableInstrument). */
export const INSTRUMENT_HOLD_MS = 600

/** Shown while a tap on "set level" waits for the device to be steady (utils/levelWait). */
export const LEVEL_WAITING = 'Hands off: the level is set by itself once the device has been steady for two seconds.'

/** Why "set level" was refused: the same words on both instruments (checkLevel). */
export const LEVEL_REFUSED: Record<LevelRefusal, string> = {
  'no-sample': 'No reading from the motion sensors. Try again.',
  moving: 'Level not set: the device (and aircraft) must be steady for two seconds. Try again.',
  turning: 'Fly straight and level (constant track and altitude), then set the level.',
  flat: 'The device lies too flat for a fixed mount (screen less than 40° above horizontal). On a knee or lap it would show your leg, not the aircraft: use the GPS turn indicator there, without the ball. In a cradle, mount it more upright.',
  'no-gravity': 'Level not set: the motion sensor does not show normal gravity. Try again with the device at rest; if it stays, please report it.',
}

/** The sheet rows about the instrument's place on the map. */
export function PlaceButtons({ onMove, onResetPlace }: { onMove: () => void; onResetPlace?: () => void }) {
  const styles = useThemedStyles(makeInstrumentSheetStyles)
  return (
    <>
      <TouchableOpacity style={styles.secondaryBtn} onPress={onMove} accessibilityRole="button" testID="instrument-start-move">
        <Text style={styles.secondaryBtnTxt}>Move on the map (or hold the instrument)</Text>
      </TouchableOpacity>
      {onResetPlace && (
        <TouchableOpacity style={styles.secondaryBtn} onPress={onResetPlace} accessibilityRole="button" testID="instrument-reset-place">
          <Text style={styles.secondaryBtnTxt}>Back to the bottom left corner</Text>
        </TouchableOpacity>
      )}
    </>
  )
}

/** Styles of the instruments' sheets. */
export const makeInstrumentSheetStyles = (t: typeof theme) => ({
  body: { padding: t.space4, gap: t.space3 },
  status: { color: t.textPrimary, fontSize: t.textLg, fontWeight: '800' as const },
  statusAmber: { color: t.accentYellow },
  statusRed: { color: t.statusDanger },
  text: { color: t.textSecondary, fontSize: t.textMd },
  hint: { color: t.textMuted, fontSize: t.textSm },
  note: { color: t.textPrimary, fontSize: t.textSm, fontWeight: '600' as const },
  primaryBtn: { backgroundColor: t.accentBlue, borderRadius: t.radiusMd, paddingVertical: t.space3, alignItems: 'center' as const },
  primaryBtnTxt: { color: '#fff', fontSize: t.textMd, fontWeight: '700' as const },
  secondaryBtn: { borderWidth: 1, borderColor: t.borderStrong, borderRadius: t.radiusMd, paddingVertical: t.space3, paddingHorizontal: t.space3, alignItems: 'center' as const },
  secondaryBtnTxt: { color: t.textPrimary, fontSize: t.textMd, fontWeight: '600' as const, textAlign: 'center' as const },
  warnBox: { borderWidth: 1, borderColor: t.accentYellow, borderRadius: t.radiusMd, padding: t.space3, gap: t.space1 },
  warnTitle: { color: t.accentYellow, fontSize: t.textMd, fontWeight: '700' as const },
  warnText: { color: t.textSecondary, fontSize: t.textSm },
})
