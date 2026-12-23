/**
 * MovableInstrument -- puts the flight instrument on the map at the pilot's own place and lets the pilot move it.
 *
 * Two steps, never a plain drag (AGENTS.md "In-flight route-edit lock": a knocked screen or a resting hand must not
 * move anything): hold the instrument, or tap Move in its sheet, to unlock it; then drag. The hold itself moves
 * nothing. Unlocked it has a dashed border and says what to do; a tap locks it, and it locks by itself
 * INSTRUMENT_UNLOCK_MS after the last touch. The picture stays live all the time.
 *
 * The drag runs on the UI thread (shared values, no state per frame); only the drop reaches JS. The position is a
 * transform on a mounted view, never a remount: the attitude filter must not restart because the instrument moved.
 */

import React, { memo, useCallback, useEffect, useRef, useState } from 'react'
import { AccessibilityInfo, Pressable, Text, View } from 'react-native'
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler'
import { LEG_UNLOCK_MS } from '@open-vfr/shared/routeNavigation'
import { clampToArea, placeToPosition, positionToPlace, type InstrumentArea, type InstrumentPlace } from '../utils/instrumentPlacement'
import { INSTRUMENT, annunciationStyle } from './instrumentShared'

/** Same time as an unlocked leg: one rule for everything a tap unlocks in flight. */
const INSTRUMENT_UNLOCK_MS = LEG_UNLOCK_MS

type Props = {
  /** Which stored place is used (portrait / landscape): a change ends a move in progress. */
  layout: string
  size: number
  area: InstrumentArea
  place: InstrumentPlace | null
  onPlaceChange: (place: InstrumentPlace) => void
  /** Draws the instrument; `unlock` (stable) starts moving it. Pass a stable function: this is memoized. */
  children: (unlock: () => void) => React.ReactNode
}

export const MovableInstrument = memo(function MovableInstrument({ layout, size, area, place, onPlaceChange, children }: Props) {
  const [unlocked, setUnlocked] = useState(false)
  const at = placeToPosition(place, area)
  const x = useSharedValue(at.x)
  const y = useSharedValue(at.y)
  const startX = useSharedValue(0)
  const startY = useSharedValue(0)
  const dragging = useSharedValue(false)
  const areaSV = useSharedValue(area)

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stopTimer = useCallback(() => { if (timer.current) { clearTimeout(timer.current); timer.current = null } }, [])
  const lock = useCallback(() => { stopTimer(); setUnlocked(false) }, [stopTimer])
  const restartTimer = useCallback(() => {
    stopTimer()
    timer.current = setTimeout(() => { timer.current = null; setUnlocked(false) }, INSTRUMENT_UNLOCK_MS)
  }, [stopTimer])
  const unlock = useCallback(() => {
    setUnlocked(true)
    restartTimer()
    AccessibilityInfo.announceForAccessibility('Instrument unlocked. Drag to move it, tap to lock.')
  }, [restartTimer])
  useEffect(() => stopTimer, [stopTimer])

  // The map area or the place changed (profile opened, rotation, reset): go there, unless a finger holds it. A
  // rotation ends a move in progress, so a drag begun in one orientation is never stored as the place of the other.
  const layoutRef = useRef(layout)
  useEffect(() => {
    areaSV.value = area
    if (layoutRef.current !== layout) {
      layoutRef.current = layout
      dragging.value = false
      lock()
    } else if (dragging.value) return
    x.value = at.x
    y.value = at.y
  }, [layout, area, at.x, at.y, areaSV, dragging, lock, x, y])

  const latest = useRef({ area, place, onPlaceChange })
  latest.current = { area, place, onPlaceChange }
  const drop = useCallback((dx: number, dy: number) => {
    // The area of now, not of the drag's start: the profile may have opened under the finger.
    const l = latest.current
    const next = positionToPlace(dx, dy, l.area, l.place)
    const p = placeToPosition(next, l.area)
    x.value = p.x
    y.value = p.y
    l.onPlaceChange(next)
    restartTimer()
  }, [restartTimer, x, y])

  const pan = usePanGesture({
    enabled: unlocked,
    onActivate: () => {
      'worklet'
      dragging.value = true
      startX.value = x.value
      startY.value = y.value
      scheduleOnRN(stopTimer)
    },
    onUpdate: (e) => {
      'worklet'
      if (!dragging.value) return
      const p = clampToArea(startX.value + e.translationX, startY.value + e.translationY, areaSV.value)
      x.value = p.x
      y.value = p.y
    },
    // Also after a cancelled drag (a call, a system gesture): it stays where it was last seen.
    onFinalize: () => {
      'worklet'
      if (!dragging.value) return
      dragging.value = false
      scheduleOnRN(drop, x.value, y.value)
    },
  })

  const moved = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }] }))
  const labelSize = Math.max(10, Math.round(size * 0.08))

  return (
    <GestureDetector gesture={pan}>
      <Animated.View style={[{ position: 'absolute', left: 0, top: 0, width: size, height: size }, moved]}>
        {children(unlock)}
        {unlocked && (
          <Pressable
            onPress={lock}
            accessibilityRole="button"
            accessibilityLabel="Moving the instrument. Drag it, or tap to lock it here."
            testID="instrument-move"
            style={{
              position: 'absolute', left: -4, top: -4, right: -4, bottom: -4, borderRadius: 12,
              borderWidth: 3, borderStyle: 'dashed', borderColor: INSTRUMENT.SYMBOL,
            }}
          >
            <View style={{ position: 'absolute', left: 0, right: 0, top: 2, alignItems: 'center' }} pointerEvents="none">
              <Text style={annunciationStyle(INSTRUMENT.SYMBOL, labelSize)} allowFontScaling={false}>DRAG TO MOVE</Text>
            </View>
            <View style={{ position: 'absolute', left: 0, right: 0, bottom: 2, alignItems: 'center' }} pointerEvents="none">
              <Text style={annunciationStyle(INSTRUMENT.MARK, labelSize)} allowFontScaling={false}>TAP TO LOCK</Text>
            </View>
          </Pressable>
        )}
      </Animated.View>
    </GestureDetector>
  )
})
