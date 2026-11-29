/**
 * useVoiceAlerts — speaks the alerts the stack shows (see @open-vfr/shared/voiceAlerts).
 *
 * Fed with the stack's items after its debounce (useStableItems), so what is
 * spoken is exactly what appears on screen, without flicker at trigger edges.
 * The effect runs only when the set of keys or a severity changes, never on
 * every render: distances and heights in the phrase are those of the moment
 * the alert appeared.
 *
 * While muted (map button) or filtered out (level, quiet zone), new alerts are
 * taken as heard: they are not read out later when the mute ends.
 */
import { useEffect, useRef } from 'react'
import { itemsToSpeak, type SpeakableItem, type VoiceLevel, type VoiceMemory } from '@open-vfr/shared/voiceAlerts'
import { isVoiceMuted, setTonesOnly, setVoiceId, setVoiceMuted, speakPhrase, stopSpeaking } from '../utils/voicePlayer'

export interface VoiceOptions {
  /** Flying with Settings → Voice alerts on. */
  active: boolean
  advisories: boolean
  voiceId: string
  level: VoiceLevel
  /** Near the departure or destination: red alerts only. */
  quiet: boolean
}

export function useVoiceAlerts(items: readonly SpeakableItem[], opts: VoiceOptions): void {
  const memoryRef = useRef<VoiceMemory>(new Map())
  const prevKeysRef = useRef<Set<string>>(new Set())
  const itemsRef = useRef(items)
  itemsRef.current = items
  const sig = items.filter(i => i.phrase).map(i => `${i.key}:${i.phrase?.severity}`).join('|')

  useEffect(() => { setVoiceId(opts.voiceId) }, [opts.voiceId])
  useEffect(() => { setTonesOnly(opts.level === 'tones') }, [opts.level])

  useEffect(() => {
    if (!opts.active) {
      // Off (or the flight ended): forget what was shown, so turning it on speaks what is current; a mute ends with the flight.
      prevKeysRef.current = new Set()
      stopSpeaking()
      setVoiceMuted(false)
      return
    }
    const now = Date.now()
    const current = itemsRef.current
    if (!isVoiceMuted(now)) {
      const filter = { advisories: opts.advisories, level: opts.level, quiet: opts.quiet }
      for (const it of itemsToSpeak(current, prevKeysRef.current, memoryRef.current, filter, now)) {
        if (it.phrase) speakPhrase(it.key, it.phrase)
      }
    }
    prevKeysRef.current = new Set(current.map(i => i.key))
  }, [sig, opts.active, opts.advisories, opts.level, opts.quiet])
}
