/**
 * useVoiceAlerts — speaks the alerts the stack shows (see @open-vfr/shared/voiceAlerts).
 *
 * Fed with the stack's items after its debounce (useStableItems), so what is
 * spoken is exactly what appears on screen, without flicker at trigger edges.
 * The effect runs only when the set of keys or a severity changes, never on
 * every render: distances and heights in the phrase are those of the moment
 * the alert appeared.
 */
import { useEffect, useRef } from 'react'
import { itemsToSpeak, type SpeakableItem, type VoiceMemory } from '@open-vfr/shared/voiceAlerts'
import { setVoiceId, speakPhrase, stopSpeaking } from '../utils/voicePlayer'

export function useVoiceAlerts(
  items: readonly SpeakableItem[],
  opts: { active: boolean; advisories: boolean; voiceId: string },
): void {
  const memoryRef = useRef<VoiceMemory>(new Map())
  const prevKeysRef = useRef<Set<string>>(new Set())
  const itemsRef = useRef(items)
  itemsRef.current = items
  const sig = items.filter(i => i.phrase).map(i => `${i.key}:${i.phrase?.severity}`).join('|')

  useEffect(() => { setVoiceId(opts.voiceId) }, [opts.voiceId])

  useEffect(() => {
    if (!opts.active) {
      // Off (or the flight ended): forget what was shown, so turning it on speaks what is current.
      prevKeysRef.current = new Set()
      stopSpeaking()
      return
    }
    const now = Date.now()
    const current = itemsRef.current
    for (const it of itemsToSpeak(current, prevKeysRef.current, memoryRef.current, { advisories: opts.advisories }, now)) {
      if (it.phrase) speakPhrase(it.key, it.phrase)
    }
    prevKeysRef.current = new Set(current.map(i => i.key))
  }, [sig, opts.active, opts.advisories])
}
