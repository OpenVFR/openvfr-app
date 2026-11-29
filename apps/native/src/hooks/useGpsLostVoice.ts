/**
 * useGpsLostVoice — speaks "GPS signal lost" when no GPS fix has arrived for
 * GPS_LOST_AFTER_MS during a flight (the same rule as the on-screen banner
 * from useGps), also with the app in the background.
 *
 * The countdown is a native timer in the voice module, re-armed on every fix
 * straight from the location events: JS timers are paused while the app is
 * in the background, and a lost signal brings no event that could wake JS.
 * It speaks once per loss; the next fix re-arms it.
 */
import { useEffect } from 'react'
import { GPS_LOST_AFTER_MS } from '@open-vfr/shared/gpsPolicy'
import { addLocationListener } from '../tasks/locationTask'
import { armGpsLost, disarmGpsLost, voiceMutedUntil } from '../utils/voicePlayer'

/** `enabled`: a real GPS flight (not a simulator) with voice alerts on. */
export function useGpsLostVoice(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return
    armGpsLost(GPS_LOST_AFTER_MS)
    const unsubFix = addLocationListener(() => armGpsLost(GPS_LOST_AFTER_MS))
    // Unmuting re-arms at once (muting disarms, see setVoiceMuted).
    const unsubMute = voiceMutedUntil.subscribe(() => armGpsLost(GPS_LOST_AFTER_MS))
    return () => { unsubFix(); unsubMute(); disarmGpsLost() }
  }, [enabled])
}
