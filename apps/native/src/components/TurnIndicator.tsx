/**
 * TurnIndicator -- a turn indicator driven only by the position fixes (GPS, or the simulator's position): a
 * miniature aircraft seen from behind tilts with the track rate, the "2 MIN" marks show a standard-rate turn, and
 * the bank that turn needs at the present ground speed is written underneath.
 *
 * For devices the attitude indicator must not use: one on a knee or a lap (it moves with the leg, see
 * @open-vfr/shared/attitude MAX_MOUNT_TILT_DEG) or one without a gyroscope. No motion sensor is used, so no
 * movement of the device can affect it. It lags the aircraft by a second or two and shows no pitch; the sheet
 * says so.
 *
 * Cost: re-rendered once per fix (1 Hz) at most; the marks are a static SVG and the symbol moves by a transform
 * that changes only when the tilt changes by half a degree or more.
 */

import React, { memo, useEffect, useMemo, useRef, useState } from 'react'
import { View, Text, TouchableOpacity } from 'react-native'
import Svg, { Line, Path, Circle, Text as SvgText } from 'react-native-svg'
import {
  coordinatedBankDeg, trackRateDegS, turnHealth, turnIndicatorAngleDeg,
  TURN_MARK_DEG, TURN_MIN_SPEED_KTS, type AidFix, type TurnHealth,
} from '@open-vfr/shared/attitude'
import type { GpsPosition } from '../utils/gpsTypes'
import { NativeSheet } from './NativeSheet'
import { theme, useThemedStyles } from '../styles/theme'

const FACE = 'rgb(20, 22, 26)'
const MARK = 'rgb(255, 255, 255)'
const SYMBOL = 'rgb(255, 196, 0)'
const DEAD = 'rgb(48, 52, 58)'
const RED = 'rgb(230, 40, 40)'

/** Smallest tilt change redrawn (each redraw repaints the window). */
const DRAW_STEP_DEG = 0.5
/** A missing rate (a gap in the fixes) keeps showing the last one this long. */
const RATE_HOLD_MS = 3_000

type Props = {
  size: number
  position: GpsPosition | null
  /** What drives the position: the device's GPS or a simulator. */
  sourceLabel: 'GPS' | 'SIM'
  /** Switch to the attitude indicator (absent when this device cannot show one). */
  onUseAttitude?: () => void
  onHide: () => void
}

export const TurnIndicator = memo(function TurnIndicator({ size, position, sourceLabel, onUseAttitude, onHide }: Props) {
  const fixesRef = useRef<AidFix[]>([])
  const lastFixRef = useRef(0)
  const lastRateAtRef = useRef(0)
  const [rate, setRate] = useState<number | null>(null)
  const [speedKts, setSpeedKts] = useState(0)

  useEffect(() => {
    if (!position) return
    const t = position.fixTimeMs ?? Date.now()
    const prev = fixesRef.current[fixesRef.current.length - 1]
    if (prev && t <= prev.tMs) return
    lastFixRef.current = Date.now()
    const fixes = [...fixesRef.current.filter((f) => t - f.tMs <= 6_000), { tMs: t, speedKts: position.speedKts, trackDeg: position.trackDeg }]
    fixesRef.current = fixes
    // From the newest fix back to the most recent one at least 2 s older: the shortest span that gives a usable
    // rate (least lag), whatever the spacing of the fixes.
    const newest = fixes[fixes.length - 1]
    let older: AidFix | undefined
    for (let i = fixes.length - 2; i >= 0; i--) if (newest.tMs - fixes[i].tMs >= 2_000) { older = fixes[i]; break }
    const r = older ? trackRateDegS([older, newest]) : null
    if (r != null) lastRateAtRef.current = Date.now()
    setRate((p) => {
      // A short gap keeps the last rate (for up to RATE_HOLD_MS) instead of flickering to WAIT.
      if (r == null) return p != null && Date.now() - lastRateAtRef.current < RATE_HOLD_MS ? p : null
      return p != null && Math.abs(turnIndicatorAngleDeg(r) - turnIndicatorAngleDeg(p)) < DRAW_STEP_DEG ? p : r
    })
    setSpeedKts(Math.round(position.noSpeed ? 0 : position.speedKts))
  }, [position])

  // Health once a second (a lost fix must show even when nothing re-renders this).
  const [health, setHealth] = useState<TurnHealth>('no-data')
  useEffect(() => {
    const evaluate = () => setHealth(turnHealth({ nowMs: Date.now(), lastFixMs: lastFixRef.current, speedKts, rateKnown: rate != null }))
    evaluate()
    const id = setInterval(evaluate, 1000)
    return () => clearInterval(id)
  }, [speedKts, rate])

  const draws = health === 'ok'
  const angle = draws && rate != null ? turnIndicatorAngleDeg(rate) : 0
  const bank = draws && rate != null ? Math.round(coordinatedBankDeg(speedKts, rate)) : null
  const label = health === 'no-data' ? `TURN · NO ${sourceLabel === 'SIM' ? 'SIM DATA' : 'GPS'}`
    : health === 'slow' ? 'TOO SLOW' : health === 'waiting' ? 'WAIT' : ''
  const [open, setOpen] = useState(false)
  const r = size / 2
  const marks = useMemo(() => <TurnMarks size={size} />, [size])
  const symbol = useMemo(() => <RearSymbol size={size} />, [size])
  const labelSize = Math.max(9, Math.round(size * 0.075))

  return (
    <>
      <TouchableOpacity
        activeOpacity={0.85}
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`GPS turn indicator${label ? `, ${label}` : bank == null || Math.abs(bank) < 1 ? ', wings level' : `, ${Math.abs(bank)} degrees bank ${bank < 0 ? 'left' : 'right'}`}. Tap for options.`}
        testID="turn-indicator"
      >
        <View style={{ width: size, height: size, borderRadius: r, overflow: 'hidden', backgroundColor: health === 'no-data' ? DEAD : FACE, borderWidth: 2, borderColor: 'rgb(60,64,70)' }}>
          <View style={{ position: 'absolute', left: -2, top: -2 }} pointerEvents="none">{marks}</View>
          {health !== 'no-data' && health !== 'slow' && (
            <View style={{ position: 'absolute', left: -2, top: -2, width: size, height: size, transform: [{ rotate: `${angle}deg` }] }} pointerEvents="none">
              {symbol}
            </View>
          )}
          {health === 'no-data' && (
            <Svg width={size} height={size} style={{ position: 'absolute', left: -2, top: -2 }} pointerEvents="none">
              <Line x1={size * 0.2} y1={size * 0.2} x2={size * 0.8} y2={size * 0.8} stroke={RED} strokeWidth={4} />
              <Line x1={size * 0.8} y1={size * 0.2} x2={size * 0.2} y2={size * 0.8} stroke={RED} strokeWidth={4} />
            </Svg>
          )}
          <View style={{ position: 'absolute', left: 0, right: 0, top: r * 1.28, alignItems: 'center' }} pointerEvents="none">
            {label !== '' ? (
              <Text style={{ color: health === 'no-data' ? RED : MARK, fontSize: labelSize, fontWeight: '800', backgroundColor: 'rgba(0,0,0,0.72)', paddingHorizontal: 5, borderRadius: 3, overflow: 'hidden' }} allowFontScaling={false}>
                {label}
              </Text>
            ) : (
              <Text style={{ color: MARK, fontSize: labelSize, fontWeight: '700' }} allowFontScaling={false}>
                {bank == null || Math.abs(bank) < 1 ? 'WINGS LEVEL' : `${Math.abs(bank)}° ${bank < 0 ? 'L' : 'R'} BANK`}
              </Text>
            )}
          </View>
          <View style={{ position: 'absolute', left: 0, right: 0, bottom: r * 0.12, alignItems: 'center' }} pointerEvents="none">
            <Text style={{ color: 'rgba(255,255,255,0.85)', fontSize: Math.max(7, Math.round(size * 0.05)), fontWeight: '700', letterSpacing: 0.5 }} allowFontScaling={false}>
              {sourceLabel} TURN
            </Text>
          </View>
        </View>
      </TouchableOpacity>
      <TurnSheet open={open} onClose={() => setOpen(false)} health={health} sourceLabel={sourceLabel}
        onUseAttitude={onUseAttitude ? () => { setOpen(false); onUseAttitude() } : undefined}
        onHide={() => { setOpen(false); onHide() }} />
    </>
  )
})

/** Level marks at the sides, standard-rate ("2 MIN") marks TURN_MARK_DEG below them, L and R. */
function TurnMarks({ size }: { size: number }) {
  const r = size / 2
  const ro = r * 0.96, ri = r * 0.78
  const font = Math.max(8, Math.round(size * 0.07))
  const mark = (deg: number, key: string, w: number) => {
    // deg: 0 = level, positive = below the horizontal on that side.
    const out: React.ReactNode[] = []
    for (const side of [-1, 1]) {
      const a = ((side < 0 ? 180 - deg : deg) * Math.PI) / 180
      out.push(<Line key={`${key}${side}`} x1={r + ri * Math.cos(a)} y1={r + ri * Math.sin(a)} x2={r + ro * Math.cos(a)} y2={r + ro * Math.sin(a)} stroke={MARK} strokeWidth={w} />)
    }
    return out
  }
  const la = ((180 - TURN_MARK_DEG) * Math.PI) / 180, ra = (TURN_MARK_DEG * Math.PI) / 180
  const lr = r * 0.66
  return (
    <Svg width={size} height={size}>
      {mark(0, 'lvl', 3)}
      {mark(TURN_MARK_DEG, 'std', 4)}
      <SvgText x={r + lr * Math.cos(la)} y={r + lr * Math.sin(la) + font * 0.35} fill={MARK} fontSize={font} fontWeight="800" textAnchor="middle">L</SvgText>
      <SvgText x={r + lr * Math.cos(ra)} y={r + lr * Math.sin(ra) + font * 0.35} fill={MARK} fontSize={font} fontWeight="800" textAnchor="middle">R</SvgText>
      <SvgText x={r} y={r * 0.42} fill={MARK} fontSize={font} fontWeight="700" textAnchor="middle">2 MIN</SvgText>
    </Svg>
  )
}

/** Miniature aircraft seen from behind: wings, fuselage, fin. */
function RearSymbol({ size }: { size: number }) {
  const r = size / 2
  const w = r * 0.74, th = Math.max(3, r * 0.06), body = r * 0.09
  return (
    <Svg width={size} height={size}>
      <Path d={`M ${r - w} ${r - th / 2} L ${r + w} ${r - th / 2} L ${r + w} ${r + th / 2} L ${r - w} ${r + th / 2} Z`} fill={SYMBOL} stroke={FACE} strokeWidth={1} />
      <Circle cx={r} cy={r} r={body} fill={SYMBOL} stroke={FACE} strokeWidth={1} />
      <Path d={`M ${r - th / 2} ${r - body} L ${r - th / 2} ${r - body - r * 0.16} L ${r + th / 2} ${r - body - r * 0.16} L ${r + th / 2} ${r - body} Z`} fill={SYMBOL} />
    </Svg>
  )
}

function TurnSheet({ open, onClose, health, sourceLabel, onUseAttitude, onHide }: {
  open: boolean; onClose: () => void; health: TurnHealth; sourceLabel: 'GPS' | 'SIM'
  onUseAttitude?: () => void; onHide: () => void
}) {
  const styles = useThemedStyles(makeStyles)
  return (
    <NativeSheet isPresented={open} onDismiss={onClose} title="GPS turn indicator" testID="turn-sheet">
      <View style={styles.body}>
        <Text style={styles.status}>
          {health === 'ok' ? 'Normal' : health === 'slow' ? 'Too slow' : health === 'waiting' ? 'Waiting for fixes' : `No ${sourceLabel === 'SIM' ? 'simulator' : 'GPS'} position`}
        </Text>
        <Text style={styles.text}>
          Shows how fast your track turns, from the {sourceLabel === 'SIM' ? 'simulator\'s' : 'GPS'} positions only: the
          aircraft symbol on the 2 MIN mark is a standard-rate turn (a full circle in two minutes), and the bank
          that turn needs at your ground speed is written underneath. No motion sensor is used, so it works with
          the device on a knee or a lap.
        </Text>
        <Text style={styles.hint}>
          It lags your aircraft by a second or two, shows no pitch, and wind bends the track it measures. Below{' '}
          {TURN_MIN_SPEED_KTS} kt it shows nothing.
        </Text>
        <View style={styles.warnBox}>
          <Text style={styles.warnTitle}>Supplementary only</Text>
          <Text style={styles.warnText}>
            Not a certified instrument and not for flight in cloud. Use it to cross-check, and as a last aid to keep
            the wings level and turn back toward clear weather.
          </Text>
        </View>
        {onUseAttitude && (
          <TouchableOpacity style={styles.secondaryBtn} onPress={onUseAttitude} accessibilityRole="button" testID="turn-use-attitude">
            <Text style={styles.secondaryBtnTxt}>Device fixed to the aircraft? Use the attitude indicator (experimental)</Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity style={styles.secondaryBtn} onPress={onHide} accessibilityRole="button">
          <Text style={styles.secondaryBtnTxt}>Hide the turn indicator</Text>
        </TouchableOpacity>
      </View>
    </NativeSheet>
  )
}

const makeStyles = (t: typeof theme) => ({
  body: { padding: t.space4, gap: t.space3 },
  status: { color: t.textPrimary, fontSize: t.textLg, fontWeight: '800' as const },
  text: { color: t.textSecondary, fontSize: t.textMd },
  hint: { color: t.textMuted, fontSize: t.textSm },
  secondaryBtn: { borderWidth: 1, borderColor: t.borderStrong, borderRadius: t.radiusMd, paddingVertical: t.space3, paddingHorizontal: t.space3, alignItems: 'center' as const },
  secondaryBtnTxt: { color: t.textPrimary, fontSize: t.textMd, fontWeight: '600' as const, textAlign: 'center' as const },
  warnBox: { borderWidth: 1, borderColor: t.accentYellow, borderRadius: t.radiusMd, padding: t.space3, gap: t.space1 },
  warnTitle: { color: t.accentYellow, fontSize: t.textMd, fontWeight: '700' as const },
  warnText: { color: t.textSecondary, fontSize: t.textSm },
})
