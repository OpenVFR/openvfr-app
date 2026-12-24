/**
 * TurnIndicator -- a turn indicator driven only by the position fixes (GPS, or the simulator's position): a
 * miniature aircraft seen from behind tilts with the track rate, the "2 MIN" marks show a standard-rate turn, and
 * the bank that turn needs at the present ground speed is written underneath.
 *
 * For devices the attitude indicator must not use: one on a knee or a lap (it moves with the leg, see
 * @open-vfr/shared/attitude MAX_MOUNT_TILT_DEG) or one without a gyroscope. The turn uses no motion sensor, so no
 * movement of the device can affect it. Only the optional slip ball (device in a mount) reads the accelerometer. It lags the aircraft by a second or two and shows no pitch; the sheet
 * says so.
 *
 * Cost: re-rendered once per fix (1 Hz) at most; the marks are a static SVG and the symbol moves by a transform
 * that changes only when the tilt changes by half a degree or more.
 */

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSharedValue } from 'react-native-reanimated'
import { View, Text, TouchableOpacity } from 'react-native'
import Svg, { Line, Path, Circle, Text as SvgText } from 'react-native-svg'
import {
  coordinatedBankDeg, turnIndicatorAngleDeg, TURN_MARK_DEG, TURN_MIN_SPEED_KTS, checkLevel, mountFromGravity,
  type StoredAttitudeMount, type TurnHealth,
} from '@open-vfr/shared/attitude'
import type { GpsPosition } from '../utils/gpsTypes'
import { useTrackRate } from '../hooks/useTrackRate'
import { useLevelWait } from '../hooks/useLevelWait'
import { useAppActive } from '../hooks/useAppActive'
import { SlipBallEngine, SlipBallView, type BallSnapshot } from './SlipBall'
import { NativeSheet } from './NativeSheet'
import { theme, useThemedStyles } from '../styles/theme'
import { INSTRUMENT, INSTRUMENT_HOLD_MS, LEVEL_REFUSED, LEVEL_WAITING, FailCross, PlaceButtons, annunciationStyle, makeInstrumentSheetStyles } from './instrumentShared'

const { BEZEL: FACE, MARK, SYMBOL, DEAD, RED } = INSTRUMENT

type Props = {
  size: number
  position: GpsPosition | null
  /** What drives the position: the device's GPS or a simulator. */
  sourceLabel: 'GPS' | 'SIM'
  /** Switch to the attitude indicator (absent when this device cannot show one). */
  onUseAttitude?: () => void
  /** The slip/skid ball: null where it means nothing (an external simulator flies). Off unless the pilot says the
   *  device is in a mount: on a knee it would show the leg. */
  ball: { on: boolean; mount: StoredAttitudeMount | null } | null
  onBallChange: (on: boolean, mount?: StoredAttitudeMount) => void
  onHide: () => void
  /** Unlock the instrument so it can be dragged. */
  onMove: () => void
  /** Back to the default place (absent when it is there). */
  onResetPlace?: () => void
}

export const TurnIndicator = memo(function TurnIndicator({ size, position, sourceLabel, onUseAttitude, ball: ballCfg, onBallChange, onHide, onMove, onResetPlace }: Props) {
  const { rate, speedKts, health } = useTrackRate(position)

  const draws = health === 'ok'
  const angle = draws && rate != null ? turnIndicatorAngleDeg(rate) : 0
  const bank = draws && rate != null ? Math.round(coordinatedBankDeg(speedKts, rate)) : null
  const label = health === 'no-data' ? `TURN · NO ${sourceLabel === 'SIM' ? 'SIM DATA' : 'GPS'}`
    : health === 'slow' ? 'TOO SLOW' : health === 'waiting' ? 'WAIT' : ''
  const [open, setOpen] = useState(false)
  const r = size / 2

  // ── Ball ──
  const appActive = useAppActive()
  const ball = useSharedValue(0)
  const stored = ballCfg?.mount ?? null
  const mount = useMemo(() => {
    if (!stored) return null
    const m = mountFromGravity(stored.gx, stored.gy, stored.gz, stored.yawDeg ?? 0)
    return m.ok ? m.mount : null
  }, [stored])
  const ballOn = ballCfg?.on === true && mount != null
  const [ballAvailable, setBallAvailable] = useState(true)
  const [ballMsg, setBallMsg] = useState<string | null>(null)
  const snapRef = useRef<(BallSnapshot & { atMs: number }) | null>(null)
  // One engine run per level (it starts without the old "moved") and per on / off. Snapshots carry the run's key: one
  // a finished run had already queued must not turn the ball off right after a new level.
  const runKey = `${stored?.at ?? 0}:${ballOn}`
  const runKeyRef = useRef(runKey)
  runKeyRef.current = runKey
  const movedKeyRef = useRef<string | null>(null)
  const onSnapshot = useCallback((s: BallSnapshot) => {
    if (s.key !== runKeyRef.current) return
    snapRef.current = { ...s, atMs: Date.now() }
    if (!s.moved || movedKeyRef.current === s.key) return
    movedKeyRef.current = s.key  // once per run: the setting takes a moment to come back
    // Out of its mount: off until the pilot levels it again, not back by itself on a knee that happens to match.
    onBallChange(false)
    setBallMsg('The ball went off: the device was moved out of its mount. Set the level again.')
  }, [onBallChange])
  // Off (or gone to the background): the next picture starts from the centre and from fresh samples.
  useEffect(() => { if (!ballOn) ball.value = 0 }, [ballOn, ball])
  const setBallLevel = useLevelWait(open, () => {
    const r = checkLevel(snapRef.current, Date.now(), sourceLabel === 'GPS' ? { speedKts, rateDegS: rate } : null)
    if (!r.ok) return r.reason
    onBallChange(true, { ...r.level, pitchTrimDeg: stored?.pitchTrimDeg ?? 0, at: Date.now() })
    return null
  }, (e) => setBallMsg(e.state === 'set' ? 'Level set.' : e.state === 'waiting' ? LEVEL_WAITING : LEVEL_REFUSED[e.reason]))
  const marks = useMemo(() => <TurnMarks size={size} />, [size])
  const symbol = useMemo(() => <RearSymbol size={size} />, [size])
  const labelSize = Math.max(9, Math.round(size * 0.075))

  return (
    <>
      {ballCfg != null && appActive && (ballOn || open) && (
        <SlipBallEngine key={runKey} runKey={runKey} mount={ballOn ? mount : null} ball={ball} onSnapshot={onSnapshot} onAvailable={setBallAvailable} />
      )}
      <TouchableOpacity
        activeOpacity={0.85}
        onPress={() => setOpen(true)}
        onLongPress={onMove}
        delayLongPress={INSTRUMENT_HOLD_MS}
        accessibilityRole="button"
        accessibilityLabel={`GPS turn indicator${label ? `, ${label}` : bank == null || Math.abs(bank) < 1 ? ', wings level' : `, ${Math.abs(bank)} degrees bank ${bank < 0 ? 'left' : 'right'}`}. Tap for options, hold to move.`}
        testID="turn-indicator"
      >
        <View style={{ width: size, height: size, borderRadius: r, overflow: 'hidden', backgroundColor: health === 'no-data' ? DEAD : FACE, borderWidth: 2, borderColor: 'rgb(60,64,70)' }}>
          <View style={{ position: 'absolute', left: -2, top: -2 }} pointerEvents="none">{marks}</View>
          {health !== 'no-data' && health !== 'slow' && (
            <View style={{ position: 'absolute', left: -2, top: -2, width: size, height: size, transform: [{ rotate: `${angle}deg` }] }} pointerEvents="none">
              {symbol}
            </View>
          )}
          {ballOn && ballAvailable && health !== 'no-data' && <SlipBallView r={r} top={r * 1.55} ball={ball} />}
          {health === 'no-data' && <FailCross size={size} />}
          <View style={{ position: 'absolute', left: 0, right: 0, top: r * 1.28, alignItems: 'center' }} pointerEvents="none">
            {label !== '' ? (
              <Text style={annunciationStyle(health === 'no-data' ? RED : MARK, labelSize)} allowFontScaling={false}>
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
      <TurnSheet open={open} onClose={() => { setOpen(false); setBallMsg(null) }} health={health} sourceLabel={sourceLabel}
        ball={ballCfg == null ? null : { on: ballOn, available: ballAvailable, msg: ballMsg }}
        onBallLevel={setBallLevel} onBallOff={() => { onBallChange(false); setBallMsg(null) }}
        onUseAttitude={onUseAttitude ? () => { setOpen(false); onUseAttitude() } : undefined}
        onMove={() => { setOpen(false); onMove() }}
        onResetPlace={onResetPlace ? () => { setOpen(false); onResetPlace() } : undefined}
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

function TurnSheet({ open, onClose, health, sourceLabel, ball, onBallLevel, onBallOff, onUseAttitude, onHide, onMove, onResetPlace }: {
  open: boolean; onClose: () => void; health: TurnHealth; sourceLabel: 'GPS' | 'SIM'
  ball: { on: boolean; available: boolean; msg: string | null } | null; onBallLevel: () => void; onBallOff: () => void
  onUseAttitude?: () => void; onHide: () => void; onMove: () => void; onResetPlace?: () => void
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
          that turn needs at your ground speed is written underneath. The turn uses no motion sensor, so it works
          with the device on a knee or a lap.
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
        {ball != null && !ball.available && <Text style={styles.hint}>No slip ball: this device has no usable accelerometer.</Text>}
        {ball != null && ball.available && (
          <>
            {ball.msg != null && <Text style={styles.note} testID="turn-ball-msg">{ball.msg}</Text>}
            <TouchableOpacity style={styles.secondaryBtn} onPress={onBallLevel} accessibilityRole="button" testID="turn-ball-level">
              <Text style={styles.secondaryBtnTxt}>{ball.on ? 'Set the ball\'s level again' : 'Device in a fixed mount? Set level and show the slip ball'}</Text>
            </TouchableOpacity>
            {ball.on ? (
              <TouchableOpacity style={styles.secondaryBtn} onPress={onBallOff} accessibilityRole="button" testID="turn-ball-off">
                <Text style={styles.secondaryBtnTxt}>Hide the ball (on a knee or lap)</Text>
              </TouchableOpacity>
            ) : (
              <Text style={styles.hint}>Set it with the wings level, the screen facing straight back. On a knee or lap leave the ball off: it would show your leg.</Text>
            )}
          </>
        )}
        {onUseAttitude && (
          <TouchableOpacity style={styles.secondaryBtn} onPress={onUseAttitude} accessibilityRole="button" testID="turn-use-attitude">
            <Text style={styles.secondaryBtnTxt}>Device fixed to the aircraft? Use the attitude indicator (experimental)</Text>
          </TouchableOpacity>
        )}
        <PlaceButtons onMove={onMove} onResetPlace={onResetPlace} />
        <TouchableOpacity style={styles.secondaryBtn} onPress={onHide} accessibilityRole="button">
          <Text style={styles.secondaryBtnTxt}>Hide the turn indicator</Text>
        </TouchableOpacity>
      </View>
    </NativeSheet>
  )
}

const makeStyles = (t: typeof theme) => makeInstrumentSheetStyles(t)
