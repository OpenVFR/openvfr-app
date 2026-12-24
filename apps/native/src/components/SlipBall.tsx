/**
 * The slip/skid ball: the view both instruments draw, and the engine that drives it on the GPS turn indicator, where
 * no attitude filter runs. Needs only the accelerometer, so it works on a device without a gyroscope, but only one
 * fixed in a mount and leveled there: on a knee it would show the leg.
 */
import React, { memo, useEffect } from 'react'
import { View } from 'react-native'
import Animated, { useAnimatedReaction, useAnimatedStyle, useSharedValue, type SharedValue } from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'
import { ATTITUDE_DRAW_MIN_MS, SNAPSHOT_MS, newSlipBall, slipBallStep, type AttitudeMount } from '@open-vfr/shared/attitude'
import { useSpecificForce } from '../hooks/useSpecificForce'
import { specificForce } from '../utils/specificForce'
import { INSTRUMENT } from './instrumentShared'

/** Ball value (tan of the slip angle) at the end of its travel: 10 degrees. */
export const BALL_FULL = 0.18

/** The ball between its two lines; `top` from the top of the face, dp. No backing: what is behind it stays readable. */
export function SlipBallView({ r, top, ball }: { r: number; top: number; ball: SharedValue<number> }) {
  const style = useAnimatedStyle(() => ({
    transform: [{ translateX: Math.max(-1, Math.min(1, ball.value / BALL_FULL)) * r * 0.3 }],
  }))
  return (
    <View style={{ position: 'absolute', left: r - 2, top: top - 2, height: r * 0.14 }} pointerEvents="none">
      {[-1, 1].map((k) => (
        <View key={k} style={{ position: 'absolute', left: k * r * 0.09 - 1, top: 0, width: 2, height: r * 0.14, backgroundColor: INSTRUMENT.MARK }} />
      ))}
      <Animated.View style={[{ position: 'absolute', left: -r * 0.07, top: 0, width: r * 0.14, height: r * 0.14, borderRadius: r * 0.07, backgroundColor: INSTRUMENT.MARK, borderWidth: 1, borderColor: INSTRUMENT.BEZEL }, style]} />
    </View>
  )
}

/** What the engine tells the JS side every SNAPSHOT_MS: the level sample and whether the device left its mount. */
export type BallSnapshot = {
  /** The engine run that sent it: one from a run that has ended is dropped. */
  key: string; lpx: number; lpy: number; lpz: number; still: number; moved: boolean
}

/** Runs only while mounted. Without a mount it only takes the level sample. */
export const SlipBallEngine = memo(function SlipBallEngine({ runKey, mount, ball, onSnapshot, onAvailable }: {
  runKey: string
  mount: AttitudeMount | null
  ball: SharedValue<number>
  onSnapshot: (s: BallSnapshot) => void
  onAvailable: (a: boolean) => void
}) {
  const { acc, grav, available } = useSpecificForce()
  useEffect(() => { onAvailable(available) }, [available, onAvailable])
  const state = useSharedValue({ ...newSlipBall(), t: 0, push: 0, drawn: 0 })
  useAnimatedReaction(
    () => acc.value,
    (l) => {
      const f = specificForce(l, grav && grav.value)
      if (!f) return
      const now = Date.now()
      state.modify((s) => {
        'worklet'
        const dt = s.t === 0 ? 0 : Math.min(0.25, (now - s.t) / 1000)
        s.t = now
        slipBallStep(s, mount, f.x, f.y, f.z, dt)
        return s
      }, false)
      const s = state.value
      if (now - s.drawn >= ATTITUDE_DRAW_MIN_MS && Math.abs(s.ball - ball.value) >= BALL_FULL / 50) {
        ball.value = s.ball
        state.modify((v) => { 'worklet'; v.drawn = now; return v }, false)
      }
      if (now - s.push >= SNAPSHOT_MS) {
        state.modify((v) => { 'worklet'; v.push = now; return v }, false)
        scheduleOnRN(onSnapshot, { key: runKey, lpx: s.lpx, lpy: s.lpy, lpz: s.lpz, still: s.still, moved: s.moved })
      }
    },
  )
  return null
})
