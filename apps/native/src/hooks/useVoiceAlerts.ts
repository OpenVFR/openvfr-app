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
import { itemsToSpeak, voiceIds, type SpeakableItem, type VoiceLevel, type VoiceMemory } from '@open-vfr/shared/voiceAlerts'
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
  // What decides speech: the member ids and severity of each spoken item (not its text, which changes with every fix).
  const sig = items.filter(i => i.phrase).map(i => `${voiceIds(i).join('+')}:${i.phrase?.severity}`).join('|')

  useEffect(() => { setVoiceId(opts.voiceId) }, [opts.voiceId])
  useEffect(() => { setTonesOnly(opts.level === 'tones') }, [opts.level])

  // Off (or the flight ended), once on the change: stop, end a mute, and forget what was shown and spoken, so turning it on (or
  // the next flight) speaks what is current. Only on the transition: re-running it while inactive would cut off the Settings sample.
  const wasActiveRef = useRef(false)
  useEffect(() => {
    if (opts.active || !wasActiveRef.current) { wasActiveRef.current = opts.active; return }
    wasActiveRef.current = false
    prevKeysRef.current = new Set()
    memoryRef.current = new Map()
    stopSpeaking()
    setVoiceMuted(false)
  }, [opts.active])

  useEffect(() => {
    if (!opts.active) return
    const now = Date.now()
    const current = itemsRef.current
    if (!isVoiceMuted(now)) {
      const filter = { advisories: opts.advisories, level: opts.level, quiet: opts.quiet }
      for (const it of itemsToSpeak(current, prevKeysRef.current, memoryRef.current, filter, now)) {
        if (it.phrase) speakPhrase(it.key, it.phrase)
      }
    }
    prevKeysRef.current = new Set(current.flatMap(i => voiceIds(i)))
  }, [sig, opts.active, opts.advisories, opts.level, opts.quiet])
}
