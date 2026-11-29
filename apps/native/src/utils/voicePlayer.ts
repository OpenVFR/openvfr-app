/**
 * voicePlayer — the one queue of spoken alerts for the whole app, played one
 * item at a time through the native module (modules/openvfr-voice).
 *
 * Order and staleness come from @open-vfr/shared/voiceAlerts. The loop runs
 * on the native module's promises only (no JS timers), so it keeps going
 * while the app is in the background, where Android does not run JS timers.
 *
 * Also holds the in-flight mute (map button): an expiry time, read on use,
 * so no timer is needed for it to run out.
 */
import { OpenVfrVoice, type VoiceInfo } from '../../modules/openvfr-voice'
import { createValueStore } from './valueStore'
import {
  enqueuePhrase, gpsLostPhrase, takeNextPhrase, toneFor, type QueuedPhrase, type VoicePhrase,
} from '@open-vfr/shared/voiceAlerts'

/** False on a build made before the module existed: voice alerts are then not offered. */
export const voiceAvailable = OpenVfrVoice != null

/** How long the map's mute button silences voice alerts. */
export const VOICE_MUTE_MS = 10 * 60_000
/** Queue key of the Settings sample: plays even with "Tones" selected, so the pilot hears the voice. */
const SAMPLE_KEY = 'sample'
/** JS-side backstop: the native watchdog ends every item within 15 s; this only guards a native side that never answers (fires late in the background, where Android delays JS timers). */
const SPEAK_TIMEOUT_MS = 20_000

let queue: QueuedPhrase[] = []
let running = false
let playingKey: string | null = null
let voiceId: string | null = null
let tonesOnly = false

/** Epoch ms until which voice alerts are muted (0 = not muted). */
export const voiceMutedUntil = createValueStore(0)

export function isVoiceMuted(nowMs: number = Date.now()): boolean {
  return voiceMutedUntil.get() > nowMs
}

/** Mute for VOICE_MUTE_MS (or unmute when `on` is false); muting also stops what is playing. */
export function setVoiceMuted(on: boolean): void {
  voiceMutedUntil.set(on ? Date.now() + VOICE_MUTE_MS : 0)
  if (on) { stopSpeaking(); disarmGpsLost() }
}

/** The pilot's voice choice ('' or null = the best English voice on the device). */
export function setVoiceId(id: string | null): void {
  voiceId = id || null
}

/** Tone only, no words (Settings → Voice alerts → Speak: Tones only). */
export function setTonesOnly(on: boolean): void {
  tonesOnly = on
}

/** Queue a phrase for alert `key` (a newer phrase for the same key replaces a waiting one). */
export function speakPhrase(key: string, phrase: VoicePhrase): void {
  if (!OpenVfrVoice) return
  queue = enqueuePhrase(queue, key, phrase, Date.now())
  if (!running) void run()
}

/** The pilot dismissed alert `key`: drop it from the queue, and cut it off if it is playing. */
export function cancelVoice(key: string): void {
  queue = queue.filter(q => q.key !== key)
  if (playingKey === key) OpenVfrVoice?.stop()
}

/** Drop everything waiting and stop what is playing (voice alerts turned off, flight ended, muted). */
export function stopSpeaking(): void {
  queue = []
  OpenVfrVoice?.stop()
}

/** Play a sample at once, ahead of the queue (Settings "Test voice"); ignores the mute. */
export function speakSample(text: string): void {
  stopSpeaking()
  speakPhrase(SAMPLE_KEY, { text, severity: 'yellow', cls: 'alert' })
}

/**
 * GPS-lost voice: (re)start the native countdown, `afterMs` without another
 * call speaks "GPS signal lost" once. Called at the start of a flight and on
 * every fix; a native timer because JS timers stop in the background, where
 * a lost signal also means no event to wake JS. Not armed while muted.
 */
export function armGpsLost(afterMs: number): void {
  if (!OpenVfrVoice) return
  if (isVoiceMuted()) { OpenVfrVoice.disarmGpsLost(); return }
  const p = gpsLostPhrase()
  OpenVfrVoice.armGpsLost(afterMs, tonesOnly ? '' : p.text, toneFor(p), voiceId)
}

export function disarmGpsLost(): void {
  OpenVfrVoice?.disarmGpsLost()
}

/** Offline English voices on the device, best first ([] without the module or an engine). */
export function listVoices(): Promise<VoiceInfo[]> {
  return OpenVfrVoice ? OpenVfrVoice.voices().catch(() => []) : Promise.resolve([])
}

/** Resolves when `p` does, or after `ms` (a native call that never answers must not stall the queue). */
function withTimeout(p: Promise<void>, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const id = setTimeout(() => { console.warn('[voice] speak did not finish, skipping'); resolve() }, ms)
    p.then(() => { clearTimeout(id); resolve() }, (e) => {
      clearTimeout(id)
      console.warn('[voice] speak failed:', e instanceof Error ? e.message : e)
      resolve()
    })
  })
}

async function run(): Promise<void> {
  if (!OpenVfrVoice) return
  running = true
  try {
    for (;;) {
      const { next, rest } = takeNextPhrase(queue, Date.now())
      queue = rest
      if (!next) break
      const text = tonesOnly && next.key !== SAMPLE_KEY ? '' : next.text
      // Deliberate dev trace: what is spoken, and when (the device test reads it from the Metro log).
      if (__DEV__) console.log(`[voice] ${toneFor(next)}: ${text || '(tone only)'}`)
      playingKey = next.key
      try {
        await withTimeout(OpenVfrVoice.speak(text, toneFor(next), next.severity === 'red' && next.cls === 'alert', voiceId), SPEAK_TIMEOUT_MS)
      } finally {
        playingKey = null
      }
    }
  } finally {
    running = false
  }
}
