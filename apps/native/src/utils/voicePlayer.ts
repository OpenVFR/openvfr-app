/**
 * voicePlayer — the one queue of spoken alerts for the whole app, played one
 * item at a time through the native module (modules/openvfr-voice).
 *
 * Order and staleness come from @open-vfr/shared/voiceAlerts. The loop runs
 * on the native module's promises only (no JS timers), so it keeps going
 * while the app is in the background, where Android does not run JS timers.
 */
import { OpenVfrVoice } from '../../modules/openvfr-voice'
import {
  enqueuePhrase, takeNextPhrase, toneFor, type QueuedPhrase, type VoicePhrase,
} from '@open-vfr/shared/voiceAlerts'

/** False on a build made before the module existed: voice alerts are then not offered. */
export const voiceAvailable = OpenVfrVoice != null

let queue: QueuedPhrase[] = []
let running = false
let voiceId: string | null = null

/** The pilot's voice choice ('' or null = the best English voice on the device). */
export function setVoiceId(id: string | null): void {
  voiceId = id || null
}

/** Queue a phrase for alert `key` (a newer phrase for the same key replaces a waiting one). */
export function speakPhrase(key: string, phrase: VoicePhrase): void {
  if (!OpenVfrVoice) return
  queue = enqueuePhrase(queue, key, phrase, Date.now())
  if (!running) void run()
}

/** Drop everything waiting and stop what is playing (voice alerts turned off, flight ended). */
export function stopSpeaking(): void {
  queue = []
  OpenVfrVoice?.stop()
}

/** Play a sample at once, ahead of the queue (Settings "Test voice"). */
export function speakSample(text: string): void {
  stopSpeaking()
  speakPhrase('sample', { text, severity: 'yellow', cls: 'alert' })
}

async function run(): Promise<void> {
  if (!OpenVfrVoice) return
  running = true
  try {
    for (;;) {
      const { next, rest } = takeNextPhrase(queue, Date.now())
      queue = rest
      if (!next) break
      if (__DEV__) console.log(`[voice] ${toneFor(next)}: ${next.text}`)
      try {
        await OpenVfrVoice.speak(next.text, toneFor(next), next.severity === 'red' && next.cls === 'alert', voiceId)
      } catch (e) {
        console.warn('[voice] speak failed:', e instanceof Error ? e.message : e)
      }
    }
  } finally {
    running = false
  }
}
