/**
 * VoiceMuteButton — the map control that mutes voice alerts for VOICE_MUTE_MS
 * (a long radio exchange), or unmutes them. Shown in the control column only
 * while voice alerts are active in flight.
 *
 * Reads the mute from its own store, so muting re-renders only this button,
 * not the map screen. While muted, one timer flips the icon back when the
 * mute runs out; none runs otherwise.
 */
import React, { useEffect, useReducer } from 'react'
import { TouchableOpacity } from 'react-native'
import { AppIcon } from './AppIcon'
import { setVoiceMuted, voiceMutedUntil } from '../utils/voicePlayer'
import { useStoreValue } from '../utils/valueStore'
import { theme } from '../styles/theme'

/** Mute state, re-rendering the caller when it changes and when a mute runs out. */
export function useVoiceMuted(): { muted: boolean; until: number } {
  const until = useStoreValue(voiceMutedUntil)
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  const muted = until > Date.now()
  useEffect(() => {
    if (!muted) return
    const id = setTimeout(rerender, until - Date.now() + 50)
    return () => clearTimeout(id)
  }, [muted, until])
  return { muted, until }
}

export function VoiceMuteButton({ style, activeStyle }: { style: object; activeStyle: object }) {
  const { muted, until } = useVoiceMuted()
  const untilLabel = new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return (
    <TouchableOpacity
      style={[style, muted && activeStyle]}
      activeOpacity={0.85}
      onPress={() => setVoiceMuted(!muted)}
      accessibilityLabel={muted ? `Voice alerts muted until ${untilLabel}. Tap to unmute.` : 'Mute voice alerts for 10 minutes'}
    >
      <AppIcon name={muted ? 'volumeOff' : 'volume'} size={18} color={muted ? theme.accentYellow : theme.textPrimary} />
    </TouchableOpacity>
  )
}
