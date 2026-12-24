/**
 * usePlanningSettings — persisted route-planning globals shared with the web
 * project's `src/db/useSettings.ts` (same key names: 'takeoff_time',
 * 'alternate', 'global_wind') so the values round-trip once cloud sync for
 * these settings ships. Stored via the generic `settings` key/value table
 * (native/src/db/index.ts), same AsyncStorage-backed store used for
 * `app_settings`.
 */

import { useEffect, useState, useCallback } from 'react'
import { createSettingBroadcast } from '@open-vfr/shared/settingBroadcast'
import { settings as db } from '../db'

// ---------------------------------------------------------------------------
// useTakeoffTime — planned departure, persisted as ISO string (or null)
// ---------------------------------------------------------------------------
const TAKEOFF_TIME_KEY = 'takeoff_time'

const takeoffSetting = createSettingBroadcast<Date>()

/** The value lives on in memory when storing it fails: say so in the log, nothing else to do. */
const notStored = (err: unknown) => console.warn('[planning settings] not stored:', err)

export function useTakeoffTime(): [Date | null, (d: Date | null) => void] {
  const [time, setTimeState] = useState<Date | null>(null)

  useEffect(() => takeoffSetting.attach(setTimeState, async () => {
    const iso = await db.get<string>(TAKEOFF_TIME_KEY)
    const d = iso ? new Date(iso) : null
    return d && !isNaN(d.getTime()) ? d : null
  }), [])

  const setTime = useCallback((d: Date | null) => {
    const stored = d ? db.set(TAKEOFF_TIME_KEY, d.toISOString()) : db.remove(TAKEOFF_TIME_KEY)
    takeoffSetting.emit(d, stored)
    stored.catch(notStored)
  }, [])

  return [time, setTime]
}

// ---------------------------------------------------------------------------
// useAlternate — alternate destination aerodrome
// ---------------------------------------------------------------------------
export type AlternateAirfield = { icao: string; name: string; lng: number; lat: number }
const ALTERNATE_KEY = 'alternate'

const alternateSetting = createSettingBroadcast<AlternateAirfield>()

export function useAlternate(): [AlternateAirfield | null, (a: AlternateAirfield | null) => void] {
  const [alt, setAltState] = useState<AlternateAirfield | null>(null)

  useEffect(() => alternateSetting.attach(setAltState, () => db.get<AlternateAirfield>(ALTERNATE_KEY)), [])

  const setAlt = useCallback((a: AlternateAirfield | null) => {
    const stored = a ? db.set(ALTERNATE_KEY, a) : db.remove(ALTERNATE_KEY)
    alternateSetting.emit(a, stored)
    stored.catch(notStored)
  }, [])

  return [alt, setAlt]
}

// ---------------------------------------------------------------------------
// useGlobalWind — wind applied to all planning legs unless leg-overridden
// ---------------------------------------------------------------------------
export interface GlobalWind {
  dirDeg:   number
  speedKts: number
}
const GLOBAL_WIND_KEY = 'global_wind'

const globalWindSetting = createSettingBroadcast<GlobalWind>()

export function useGlobalWind(): [GlobalWind | null, (w: GlobalWind | null) => void] {
  const [wind, setWindState] = useState<GlobalWind | null>(null)

  useEffect(() => globalWindSetting.attach(setWindState, () => db.get<GlobalWind>(GLOBAL_WIND_KEY)), [])

  const setWind = useCallback((w: GlobalWind | null) => {
    const stored = w ? db.set(GLOBAL_WIND_KEY, w) : db.remove(GLOBAL_WIND_KEY)
    globalWindSetting.emit(w, stored)
    stored.catch(notStored)
  }, [])

  return [wind, setWind]
}
