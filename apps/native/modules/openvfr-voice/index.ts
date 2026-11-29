import { requireOptionalNativeModule } from 'expo'
import type { VoiceTone } from '@open-vfr/shared/voiceAlerts'

/**
 * Spoken alerts (Android TextToSpeech, iOS AVSpeechSynthesizer): see android/.../OpenVfrVoiceModule.kt and ios/OpenVfrVoiceModule.swift.
 * OPTIONAL at runtime: a dev client or build made before the module existed does not have it, and voice alerts are then not offered
 * (`voiceAvailable`). Use only through src/utils/voicePlayer.ts, which owns the queue.
 */
export interface VoiceInfo {
  id: string
  name: string
  /** BCP 47 tag, e.g. "en-GB". */
  language: string
  quality: 'high' | 'normal'
}

interface OpenVfrVoiceNative {
  /** Tone, then the phrase; resolves when both are done, stopped or given up on (native watchdog), also without a speech engine
   *  (then only the tone plays). */
  speak(text: string, tone: VoiceTone, urgent: boolean, voiceId: string | null): Promise<void>
  /** Stops what is playing; its speak() promise resolves. */
  stop(): void
  /** GPS-lost watchdog (native timer, works in the background): restart the countdown; if `ms` passes without another call,
   *  play `tone` and speak `text` once. Called on every fix while armed. */
  armGpsLost(ms: number, text: string, tone: VoiceTone, voiceId: string | null): void
  disarmGpsLost(): void
  /** Offline English voices, best first. */
  voices(): Promise<VoiceInfo[]>
}

export const OpenVfrVoice = requireOptionalNativeModule<OpenVfrVoiceNative>('OpenVfrVoice')
