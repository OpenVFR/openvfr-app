/**
 * useSettings — reads/writes app settings via AsyncStorage (same key/value
 * structure as the web project's RxDB settings collection).
 */

import { useEffect, useRef, useState, useCallback } from 'react'
import { settings as db } from '../db'
import type { Units } from '../utils/units'
import { DEFAULT_UNITS } from '../utils/units'
import type { ThemeName } from '../styles/theme'
import type { MapOrientation } from '@open-vfr/shared/gpsTypes'
import { AUTO_FLY_DEFAULT, type AutoFlyMode } from '@open-vfr/shared/autoFlyDetect'
import { PARK_TIMEOUT_DEFAULT, type ParkTimeoutOption } from '@open-vfr/shared/parkTimeout'
import { DEFAULT_MSA_MARGINS, type MsaMargins } from '@open-vfr/shared/msaMargins'
import type { VoiceLevel } from '@open-vfr/shared/voiceAlerts'
import type { StoredAttitudeMount } from '@open-vfr/shared/attitude'
import type { InstrumentPlaces } from '../utils/instrumentPlacement'

/** Hide traffic more than N ft above/below own altitude (flying mode only); 0 = show all. Same options as web. */
export const TRAFFIC_VERT_FILTER_OPTIONS: readonly number[] = [
  ...Array.from({ length: 19 }, (_, i) => 1000 + i * 500),
  0,
]
export type TrafficVertFilter = number

export type AppSettings = {
  units:        Units
  homeAirfield: string
  selectedAircraftId: string
  airspaceCeilingFt: number
  trafficVertFilterFt: TrafficVertFilter
  autoZoom:     boolean
  /** Map orientation in flying mode (compass button): kept between app starts. */
  mapOrientation: MapOrientation
  /** Cruise map scale 1:N: auto-zoom's widest view in flight (the pilot's preferred map scale). */
  cruiseMapScale: number
  /** Takeoff / landing detection starts / stops flight mode: off, ask (prompt) or auto. */
  autoFlyMode:  AutoFlyMode
  /** Seconds on the ground after landing before the flight log closes; 0 = one log per leg. */
  parkTimeoutSec: ParkTimeoutOption
  /** Also log flights flown in Simulate mode or from an external simulator
   *  (for testing). Off: simulated positions never create a log. Such logs
   *  are tagged SIM, stay on this device and are left out of totals. */
  recordSimulatedFlights: boolean
  trajectoryNm: number
  /** Horizontal lookahead in minutes for airspace penetration warnings */
  airspaceWarnLookaheadMin: number
  /** Vertical buffer in feet — warn when within this distance of a floor/ceiling */
  airspaceWarnVerticalFt: number
  /** Show the "obstacles ahead" alert */
  alertObstacles: boolean
  /** Show the "aerodrome nearby" advisory (unplanned aerodrome within 1 NM) */
  alertAerodromes: boolean
  /** Show entered / left notices for airspaces */
  alertAirspaceEvents: boolean
  /** While flying the planned route, hide yellow/blue airspace warnings (red ones always show) */
  alertSuppressOnCourse: boolean
  /** Speak alerts while flying (tone + short phrase), also with the screen off or another app in front. Opt-in. */
  voiceAlerts: boolean
  /** Also speak advisories: aerodrome nearby, airspace entered / left, waypoint notes. */
  voiceAdvisories: boolean
  /** Speech voice id ('' = the best English voice on the device). */
  voiceId: string
  /** What is spoken: red only, red and yellow, or tones only (no words). */
  voiceLevel: VoiceLevel
  /** Look-ahead warning level per airspace category (alert / info / ignore), see shared airspaceAlertLevel */
  alertAirspaceLevels: Partial<Record<string, string>>
  /** Abeam corridor + terrain/obstacle clearance for the MSA line, below-MSA warnings and auto cruise level */
  msaMargins: MsaMargins
  /** Trajectory mode: project N minutes ahead (time) or fixed NM (nm) */
  trajectoryMode: 'time' | 'nm'
  /** In flying mode, draw the flown track (the active log) behind the aircraft. */
  showFlownTrail: boolean
  /** GaugesBar GPS gauge: show GPS HGT (above ground) instead of GPS ALT (above sea level) (tap to toggle) */
  showAltitudeAgl: boolean
  /** GaugesBar ALT gauge: show current QNH (hPa) instead of the altitude in ft (tap to toggle) */
  showQnhOnPaltGauge: boolean
  /** GaugesBar clock gauge: show local device time instead of UTC/Zulu (tap to toggle) */
  showLocalTime: boolean
  /** QNH in hPa. Manual value used when qnhAuto is false, or as the fallback
   *  display value when qnhAuto is true but no nearby METAR is available yet. */
  qnhHpa: number
  /** true = follow nearest-METAR QNH automatically (default); false = use qnhHpa as a fixed manual value. */
  qnhAuto: boolean
  /** Explicit pilot opt-in for using the phone's internal barometric sensor
   *  (tier 1 altitude source) — default OFF, gated behind a safety warning
   *  in Settings (see docs/native-ble-vario.md). Phone barometers
   *  measure pocket/cabin pressure, not true static pressure, and can be
   *  meaningfully inaccurate depending on how the device is carried. */
  useInternalBarometer: boolean
  /** First-run barometer offer (components/BaroPromptModal.tsx) already answered. */
  baroPromptSeen: boolean
  /** Last-connected BlueFly Vario BLE device ID, empty = none/manual reconnect. */
  varioAutoConnectId: string
  /** Manual UI scale multiplier (1.0 = default) applied on top of the automatic
   *  device-size factor — see hooks/useUiScale.ts. For kneeboard/dashboard
   *  mounts viewed from across the cockpit. */
  uiScale: number
  /** UI colour theme, same three options as web ('dark' | 'light' |
   *  'high-contrast'), see styles/theme.ts. */
  theme: ThemeName
  /** Reference altitude (ft MSL) for the terrain colour-relief overlay's
   *  colour bands, same concept as web's terrainColoring.refAltFt (see
   *  apps/web/src/db/useSettings.ts) -- overridden live by GPS altitude
   *  once airborne, same as web. Only used while MapDisplaySheet's
   *  'Terrain Color (EXPERIMENTAL)' toggle is on. */
  terrainColorRefAltFt: number
  /** In flight, also load map detail (basemap, land use, relief, contours) online for countries not stored on the device.
   *  Off (default): in flight the map shows only what is on the device, so a dropped connection changes nothing on
   *  screen (@open-vfr/shared/offlineReadiness). Airspace and obstacles are not affected (kept on the device). */
  onlineMapInFlight: boolean
  /** The flight instrument (GPS turn indicator / experimental attitude indicator) is turned on: its tile appears in
   *  the flying tools menu. Turned on only in Settings, on the ground, after the explanation: never a dialog in
   *  flight, where the pilot reaching for it may be entering cloud. */
  instrumentEnabled: boolean
  /** The instrument is shown over the map in flying mode (the tools tile and the instrument's Hide toggle it).
   *  Hidden lasts for one flight: useFlightInstrument sets it again when not flying. */
  instrumentShown: boolean
  /** The pilot has read what the instrument is and is not (Settings, once). */
  instrumentAcknowledged: boolean
  /** Where the device sat when it was last leveled (the mount), plus the aircraft-symbol trim; null = never leveled.
   *  Device-specific and never synced: another phone or cradle needs its own level. */
  attitudeMount: StoredAttitudeMount | null
  /** Which instrument the slot shows: the GPS turn indicator (default: no sensors, works on a knee or lap) or the
   *  experimental attitude indicator (device fixed to the aircraft, or a simulator). A device without a gyroscope
   *  always gets the turn indicator unless a simulator sends attitude. */
  instrumentKind: 'attitude' | 'turn'
  /** The GPS turn indicator shows the slip ball: the device is in a mount and leveled there (`attitudeMount`). Off
   *  again when it leaves the mount or the pilot says it is on a knee. */
  turnBall: boolean
  /** Where the pilot put the instrument on the map, per orientation; absent = bottom left. */
  instrumentPlaces: InstrumentPlaces
}

const DEFAULTS: AppSettings = {
  units:               DEFAULT_UNITS,
  homeAirfield:        '',
  selectedAircraftId:  '',
  airspaceCeilingFt:   9_500,
  trafficVertFilterFt: 5000,
  autoZoom:            true,
  mapOrientation:      'north',
  cruiseMapScale:      350_000,
  autoFlyMode:         AUTO_FLY_DEFAULT,
  parkTimeoutSec:      PARK_TIMEOUT_DEFAULT,
  recordSimulatedFlights: false,
  trajectoryNm:        5,
  airspaceWarnLookaheadMin: 5,
  airspaceWarnVerticalFt:   500,
  alertObstacles:           true,
  alertAerodromes:          true,
  alertAirspaceEvents:      true,
  alertSuppressOnCourse:    false,
  voiceAlerts:              false,
  voiceAdvisories:          true,
  voiceId:                  '',
  voiceLevel:               'red-yellow',
  alertAirspaceLevels:      {},
  msaMargins:               DEFAULT_MSA_MARGINS,
  trajectoryMode:           'time',
  showFlownTrail:           true,
  showAltitudeAgl:          false,
  showQnhOnPaltGauge:       false,
  showLocalTime:            false,
  qnhHpa:                   1013.25,
  qnhAuto:                  true,
  useInternalBarometer:     false,
  baroPromptSeen:           false,
  varioAutoConnectId:       '',
  uiScale:                  1.0,
  theme:                    'dark',
  terrainColorRefAltFt:     2000,
  onlineMapInFlight:        false,
  instrumentEnabled:        false,
  instrumentShown:          false,
  instrumentAcknowledged:   false,
  attitudeMount:            null,
  instrumentKind:           'turn',
  turnBall:                 false,
  instrumentPlaces:         {},
}

export function useSettings() {
  const [settings, setSettingsState] = useState<AppSettings>(DEFAULTS)
  const [loaded, setLoaded]          = useState(false)
  // The newest settings, read by update() instead of the render's copy: two updates before a re-render each
  // started from the same old object, so the second wiped the first (in state and in storage).
  const latestRef  = useRef<AppSettings>(DEFAULTS)
  const loadedRef  = useRef(false)
  const queuedRef  = useRef<Partial<AppSettings>[]>([])
  const writeChain = useRef<Promise<unknown>>(Promise.resolve())

  const persist = useCallback(() => {
    // One write at a time, each writing the newest value: order is kept and a slow write cannot land last.
    writeChain.current = writeChain.current.catch(() => {}).then(() => db.set('app_settings', latestRef.current))
    return writeChain.current as Promise<unknown>
  }, [])

  // Load on mount
  useEffect(() => {
    db.get<AppSettings>('app_settings').then((stored) => {
      const base = stored ? { ...DEFAULTS, ...stored } : DEFAULTS
      // Changes made before the stored copy was read go on top of it (they used to be saved over it as defaults).
      const queued = queuedRef.current
      queuedRef.current = []
      latestRef.current = queued.reduce<AppSettings>((acc, p) => ({ ...acc, ...p }), base)
      loadedRef.current = true
      setSettingsState(latestRef.current)
      setLoaded(true)
      if (queued.length > 0) void persist()
    }).catch(() => {
      // An unreadable store must not leave the app without its settings (theme, units): run on the defaults.
      loadedRef.current = true
      setLoaded(true)
      // Changes made before this failed read are written now (they would otherwise be lost until another one).
      if (queuedRef.current.length > 0) { queuedRef.current = []; void persist() }
    })
  }, [persist])

  const update = useCallback(async (patch: Partial<AppSettings>) => {
    latestRef.current = { ...latestRef.current, ...patch }
    setSettingsState(latestRef.current)
    if (!loadedRef.current) { queuedRef.current.push(patch); return }
    await persist()
  }, [persist])

  return { settings, update, loaded }
}
