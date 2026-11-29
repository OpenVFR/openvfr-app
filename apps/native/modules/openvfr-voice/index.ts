import { requireOptionalNativeModule } from 'expo'

/**
 * Spoken alerts (Android TextToSpeech, iOS AVSpeechSynthesizer): see android/.../OpenVfrVoiceModule.kt and ios/OpenVfrVoiceModule.swift.
 * OPTIONAL at runtime: a dev client or build made before the module existed does not have it, and voice alerts are then simply not
 * offered (src/hooks/useVoiceAlerts.ts, `voiceAvailable`). Use only through that hook.
 */
export type VoiceToneName = 'urgent' | 'caution' | 'info' | 'none'

export interface VoiceInfo {
  id: string
  name: string
  /** BCP 47 tag, e.g. "en-GB". */
  language: string
  quality: 'high' | 'normal'
  network: boolean
}

interface OpenVfrVoiceNative {
  /** Tone, then the phrase; resolves when both are done (or stopped, or when there is no speech engine: then only the tone plays). */
  speak(text: string, tone: VoiceToneName, urgent: boolean, voiceId: string | null): Promise<void>
  /** Stops what is playing; its speak() promise resolves. */
  stop(): void
  /** Offline English voices, best first. */
  voices(): Promise<VoiceInfo[]>
  /** Whether an offline English voice is available. */
  isAvailable(): Promise<boolean>
}

export const OpenVfrVoice = requireOptionalNativeModule<OpenVfrVoiceNative>('OpenVfrVoice')
