import { PARK_TIMEOUT_OPTIONS, PARK_TIMEOUT_DEFAULT, parseParkTimeout, type ParkTimeoutOption } from '@open-vfr/shared/parkTimeout'
import { useState, useEffect, useCallback, useRef, useSyncExternalStore } from 'react'
import { DEFAULT_MSA_MARGINS, resolveMsaMargins, type MsaMargins } from '@open-vfr/shared/msaMargins'
import { resolveAirspaceLevels, DEFAULT_AIRSPACE_LEVELS, type AirspaceAlertLevels } from '@open-vfr/shared/airspaceAlertLevel'
import { getDb } from './index'
import type { MapOrientation } from '@open-vfr/shared/gpsTypes'
import { CRUISE_SCALE_DEFAULT, CRUISE_SCALE_MIN, CRUISE_SCALE_MAX } from '@open-vfr/shared/followZoom'
import { type Units, DEFAULT_UNITS } from '../utils/units'
import { AUTO_FLY_MODES, AUTO_FLY_DEFAULT, type AutoFlyMode } from '@open-vfr/shared/autoFlyDetect'
import { VIEW3D_DEFAULTS, parseView3dSettings, type View3dSettings } from '@open-vfr/shared/scene3d/view3dSettings'

const HOME_KEY  = 'home_airfield'
const UNITS_KEY = 'units'

export type HomeAirfield = {
  icao: string
  name: string
  lng: number
  lat: number
}

/**
 * Persists the home airfield to RxDB settings collection.
 * Returns [homeAirfield, setHomeAirfield].
 */
export function useHomeAirfield(): [HomeAirfield | null, (h: HomeAirfield | null) => void] {
  const [home, setHomeState] = useState<HomeAirfield | null>(null)

  useEffect(() => {
    getDb().then(async (db) => {
      const doc = await db.settings.findOne(HOME_KEY).exec()
      if (doc) {
        try {
          setHomeState(JSON.parse(doc.value) as HomeAirfield)
        } catch { /* ignore malformed */ }
      }
    }).catch(console.error)
  }, [])

  const setHome = useCallback((h: HomeAirfield | null) => {
    setHomeState(h)
    getDb().then(async (db) => {
      if (h === null) {
        const doc = await db.settings.findOne(HOME_KEY).exec()
        if (doc) await doc.remove()
      } else {
        await db.settings.upsert({ id: HOME_KEY, value: JSON.stringify(h) })
      }
    }).catch(console.error)
  }, [])

  return [home, setHome]
}

// ---------------------------------------------------------------------------
// useUnits — persists { distance: 'nm'|'km', speed: 'kts'|'kmh' } to settings
// ---------------------------------------------------------------------------
// Every mounted useUnits() (map, popups, notification centre) hears a change made in
// Settings at once; each used to keep the units it read on mount until a reload.
const unitsListeners = new Set<(u: Units) => void>()

export function useUnits(): [Units, (u: Units) => void] {
  const [units, setUnitsState] = useState<Units>(DEFAULT_UNITS)

  useEffect(() => {
    unitsListeners.add(setUnitsState)
    return () => { unitsListeners.delete(setUnitsState) }
  }, [])

  useEffect(() => {
    getDb().then(async (db) => {
      const doc = await db.settings.findOne(UNITS_KEY).exec()
      if (doc) {
        try {
          setUnitsState({ ...DEFAULT_UNITS, ...(JSON.parse(doc.value) as Partial<Units>) })
        } catch { /* ignore */ }
      }
    }).catch(console.error)
  }, [])

  const setUnits = useCallback((u: Units) => {
    for (const l of unitsListeners) l(u)
    setUnitsState(u)
    getDb().then(async (db) => {
      await db.settings.upsert({ id: UNITS_KEY, value: JSON.stringify(u) })
    }).catch(console.error)
  }, [])

  return [units, setUnits]
}

// ---------------------------------------------------------------------------
// useTakeoffTime — persists planned departure as ISO string (or null)
// ---------------------------------------------------------------------------
const TAKEOFF_TIME_KEY = 'takeoff_time'

export function useTakeoffTime(): [Date | null, (d: Date | null) => void] {
  const [time, setTimeState] = useState<Date | null>(null)

  useEffect(() => {
    getDb().then(async (db) => {
      const doc = await db.settings.findOne(TAKEOFF_TIME_KEY).exec()
      if (doc) {
        const d = new Date(doc.value)
        if (!isNaN(d.getTime())) setTimeState(d)
      }
    }).catch(() => {})
  }, [])

  const setTime = useCallback((d: Date | null) => {
    setTimeState(d)
    getDb().then(async (db) => {
      if (d === null) {
        const doc = await db.settings.findOne(TAKEOFF_TIME_KEY).exec()
        if (doc) await doc.remove()
      } else {
        await db.settings.upsert({ id: TAKEOFF_TIME_KEY, value: d.toISOString() })
      }
    }).catch(() => {})
  }, [])

  return [time, setTime]
}

// ---------------------------------------------------------------------------
// useAlternate — persists alternate destination aerodrome
// ---------------------------------------------------------------------------
const ALTERNATE_KEY = 'alternate'

export type AlternateAirfield = { icao: string; name: string; lng: number; lat: number }

// Every mounted useAlternate() hears changes made through any other one (the
// route pane and the map both use it), not only after a reload.
const alternateListeners = new Set<(a: AlternateAirfield | null) => void>()

export function useAlternate(): [AlternateAirfield | null, (a: AlternateAirfield | null) => void] {
  const [alt, setAltState] = useState<AlternateAirfield | null>(null)

  useEffect(() => {
    alternateListeners.add(setAltState)
    return () => { alternateListeners.delete(setAltState) }
  }, [])

  useEffect(() => {
    getDb().then(async (db) => {
      const doc = await db.settings.findOne(ALTERNATE_KEY).exec()
      if (doc) {
        try { setAltState(JSON.parse(doc.value) as AlternateAirfield) } catch { /* ignore */ }
      }
    }).catch(() => {})
  }, [])

  const setAlt = useCallback((a: AlternateAirfield | null) => {
    for (const l of alternateListeners) l(a)
    getDb().then(async (db) => {
      if (a === null) {
        const doc = await db.settings.findOne(ALTERNATE_KEY).exec()
        if (doc) await doc.remove()
      } else {
        await db.settings.upsert({ id: ALTERNATE_KEY, value: JSON.stringify(a) })
      }
    }).catch(() => {})
  }, [])

  return [alt, setAlt]
}

// ---------------------------------------------------------------------------
// useTheme — persists 'dark' | 'light' | 'high-contrast' and applies
//            data-theme attribute to :root so CSS tokens switch automatically
// ---------------------------------------------------------------------------
export type Theme = 'dark' | 'light' | 'high-contrast'
const THEME_KEY = 'theme'

function applyTheme(t: Theme) {
  if (t === 'dark') {
    delete document.documentElement.dataset.theme
  } else {
    document.documentElement.dataset.theme = t
  }
}

export function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setThemeState] = useState<Theme>('dark')

  useEffect(() => {
    getDb().then(async (db) => {
      const doc = await db.settings.findOne(THEME_KEY).exec()
      if (doc) {
        const t = doc.value as Theme
        setThemeState(t)
        applyTheme(t)
      }
    }).catch(console.error)
  }, [])

  const setTheme = useCallback((t: Theme) => {
    setThemeState(t)
    applyTheme(t)
    getDb().then(async (db) => {
      await db.settings.upsert({ id: THEME_KEY, value: t })
    }).catch(console.error)
  }, [])

  return [theme, setTheme]
}

// ---------------------------------------------------------------------------
// useGlobalWind — wind (WD °T, WS kts) applied to all planning legs unless a
// per-leg override is present. Persisted to RxDB.
// ---------------------------------------------------------------------------
export interface GlobalWind {
  dirDeg:   number   // FROM direction, degrees true
  speedKts: number
}

const GLOBAL_WIND_KEY = 'global_wind'

export function useGlobalWind(): [GlobalWind | null, (w: GlobalWind | null) => void] {
  const [wind, setWindState] = useState<GlobalWind | null>(null)

  useEffect(() => {
    getDb().then(async (db) => {
      const doc = await db.settings.findOne(GLOBAL_WIND_KEY).exec()
      if (doc) {
        try { setWindState(JSON.parse(doc.value) as GlobalWind) } catch { /* ignore */ }
      }
    }).catch(() => {})
  }, [])

  const setWind = useCallback((w: GlobalWind | null) => {
    setWindState(w)
    getDb().then(async (db) => {
      if (w === null) {
        const doc = await db.settings.findOne(GLOBAL_WIND_KEY).exec()
        if (doc) await doc.remove()
      } else {
        await db.settings.upsert({ id: GLOBAL_WIND_KEY, value: JSON.stringify(w) })
      }
    }).catch(() => {})
  }, [])

  return [wind, setWind]
}

// ---------------------------------------------------------------------------
// useAutoZoom — whether auto-zoom fires on takeoff/cruise transitions.
// Persisted to RxDB; defaults true.
// ---------------------------------------------------------------------------
const AUTO_ZOOM_KEY = 'auto_zoom'

export function useAutoZoom(): [boolean, (v: boolean) => void] {
  const [autoZoom, setAutoZoomState] = useState<boolean>(true)

  useEffect(() => {
    getDb().then(async (db) => {
      const doc = await db.settings.findOne(AUTO_ZOOM_KEY).exec()
      if (doc) setAutoZoomState(doc.value === 'true')
    }).catch(() => {})
  }, [])

  const setAutoZoom = useCallback((v: boolean) => {
    setAutoZoomState(v)
    getDb().then(async (db) => {
      await db.settings.upsert({ id: AUTO_ZOOM_KEY, value: String(v) })
    }).catch(() => {})
  }, [])

  return [autoZoom, setAutoZoom]
}

// ---------------------------------------------------------------------------
// useMapOrientation — north / track / course up in flying mode, kept between
// sessions. Persisted to RxDB; defaults north.
// ---------------------------------------------------------------------------
const MAP_ORIENTATION_KEY = 'map_orientation'

export function useMapOrientation(): [MapOrientation, (v: MapOrientation) => void] {
  const [orientation, setOrientationState] = useState<MapOrientation>('north')

  useEffect(() => {
    getDb().then(async (db) => {
      const doc = await db.settings.findOne(MAP_ORIENTATION_KEY).exec()
      if (doc && (doc.value === 'north' || doc.value === 'track' || doc.value === 'course')) setOrientationState(doc.value)
    }).catch(() => {})
  }, [])

  const setOrientation = useCallback((v: MapOrientation) => {
    setOrientationState(v)
    getDb().then(async (db) => {
      await db.settings.upsert({ id: MAP_ORIENTATION_KEY, value: v })
    }).catch(() => {})
  }, [])

  return [orientation, setOrientation]
}

// ---------------------------------------------------------------------------
// useFlownTrail — draw the flown track (active flight log) behind the
// aircraft in flying mode. Persisted to RxDB; defaults true. One value shared
// by every component using the hook (Settings toggle and the map), without
// threading it through the drawer's props.
// ---------------------------------------------------------------------------
const FLOWN_TRAIL_KEY = 'flown_trail'
let flownTrail = true
let flownTrailLoaded = false
const flownTrailListeners = new Set<(v: boolean) => void>()

export function useFlownTrail(): [boolean, (v: boolean) => void] {
  const [on, setOn] = useState<boolean>(flownTrail)

  useEffect(() => {
    flownTrailListeners.add(setOn)
    setOn(flownTrail)
    if (!flownTrailLoaded) {
      flownTrailLoaded = true
      getDb().then(async (db) => {
        const doc = await db.settings.findOne(FLOWN_TRAIL_KEY).exec()
        if (doc) { flownTrail = doc.value !== 'false'; flownTrailListeners.forEach(fn => fn(flownTrail)) }
      }).catch(() => {})
    }
    return () => { flownTrailListeners.delete(setOn) }
  }, [])

  const set = useCallback((v: boolean) => {
    flownTrail = v
    flownTrailListeners.forEach(fn => fn(v))
    getDb().then(async (db) => {
      await db.settings.upsert({ id: FLOWN_TRAIL_KEY, value: String(v) })
    }).catch(() => {})
  }, [])

  return [on, set]
}

// ---------------------------------------------------------------------------
// useCruiseMapScale — cruise map scale 1:N, auto-zoom's widest view in flight
// (the pilot's preferred map scale). Persisted to RxDB. One value shared by
// the Settings panel and the map, like useFlownTrail.
// ---------------------------------------------------------------------------
const CRUISE_SCALE_KEY = 'cruise_map_scale'
let cruiseScale = CRUISE_SCALE_DEFAULT
let cruiseScaleLoaded = false
const cruiseScaleListeners = new Set<(v: number) => void>()

export function useCruiseMapScale(): [number, (v: number) => void] {
  const [val, setVal] = useState<number>(cruiseScale)

  useEffect(() => {
    cruiseScaleListeners.add(setVal)
    setVal(cruiseScale)
    if (!cruiseScaleLoaded) {
      cruiseScaleLoaded = true
      getDb().then(async (db) => {
        const doc = await db.settings.findOne(CRUISE_SCALE_KEY).exec()
        const n = doc ? Number(doc.value) : NaN
        if (n >= CRUISE_SCALE_MIN && n <= CRUISE_SCALE_MAX) { cruiseScale = n; cruiseScaleListeners.forEach(fn => fn(n)) }
      }).catch(() => {})
    }
    return () => { cruiseScaleListeners.delete(setVal) }
  }, [])

  const set = useCallback((v: number) => {
    cruiseScale = v
    cruiseScaleListeners.forEach(fn => fn(v))
    getDb().then(async (db) => {
      await db.settings.upsert({ id: CRUISE_SCALE_KEY, value: String(v) })
    }).catch(() => {})
  }, [])

  return [val, set]
}

// ---------------------------------------------------------------------------
// useTrajectoryMode — 'time' (minutes ahead) or 'dist' (NM ahead).
// Persisted to RxDB; defaults 'time'.
// ---------------------------------------------------------------------------
export type TrajectoryMode = 'time' | 'dist'
const TRAJECTORY_MODE_KEY = 'trajectory_mode'

export function useTrajectoryMode(): [TrajectoryMode, (v: TrajectoryMode) => void] {
  const [mode, setModeState] = useState<TrajectoryMode>('time')

  useEffect(() => {
    getDb().then(async (db) => {
      const doc = await db.settings.findOne(TRAJECTORY_MODE_KEY).exec()
      if (doc) setModeState(doc.value === 'dist' ? 'dist' : 'time')
    }).catch(() => {})
  }, [])

  const setMode = useCallback((v: TrajectoryMode) => {
    setModeState(v)
    getDb().then(async (db) => {
      await db.settings.upsert({ id: TRAJECTORY_MODE_KEY, value: v })
    }).catch(() => {})
  }, [])

  return [mode, setMode]
}

// ---------------------------------------------------------------------------
// useAirspaceWarnLookahead — how many minutes ahead to warn about airspace
// penetration. Persisted to RxDB; default 5 minutes.
// Valid values: 2 | 5 | 10 | 15
// ---------------------------------------------------------------------------
export type AirspaceWarnLookahead = 2 | 5 | 10 | 15
export const AIRSPACE_WARN_LOOKAHEAD_OPTIONS: AirspaceWarnLookahead[] = [2, 5, 10, 15]
const AIRSPACE_WARN_LOOKAHEAD_KEY = 'airspace_warn_lookahead'

export function useAirspaceWarnLookahead(): [AirspaceWarnLookahead, (v: AirspaceWarnLookahead) => void] {
  const [val, setValState] = useState<AirspaceWarnLookahead>(5)

  useEffect(() => {
    getDb().then(async (db) => {
      const doc = await db.settings.findOne(AIRSPACE_WARN_LOOKAHEAD_KEY).exec()
      if (doc) {
        const raw = parseInt(doc.value, 10)
        if (([2, 5, 10, 15] as AirspaceWarnLookahead[]).includes(raw as AirspaceWarnLookahead)) {
          setValState(raw as AirspaceWarnLookahead)
        }
      }
    }).catch(() => {})
  }, [])

  const setVal = useCallback((v: AirspaceWarnLookahead) => {
    setValState(v)
    getDb().then(async (db) => {
      await db.settings.upsert({ id: AIRSPACE_WARN_LOOKAHEAD_KEY, value: String(v) })
    }).catch(() => {})
  }, [])

  return [val, setVal]
}

// ---------------------------------------------------------------------------
// useAirspaceWarnVerticalFt — static vertical buffer (ft) around an airspace
// floor/ceiling that triggers a closure warning regardless of climb/descent
// rate. 0 = off (rate-based projection only). Persisted to RxDB; default 500.
// ---------------------------------------------------------------------------
export const AIRSPACE_WARN_VERTICAL_MIN = 0
export const AIRSPACE_WARN_VERTICAL_MAX = 2000
export const AIRSPACE_WARN_VERTICAL_STEP = 100
const AIRSPACE_WARN_VERTICAL_KEY = 'airspace_warn_vertical_ft'

export function useAirspaceWarnVerticalFt(): [number, (v: number) => void] {
  const [val, setValState] = useState<number>(500)

  useEffect(() => {
    getDb().then(async (db) => {
      const doc = await db.settings.findOne(AIRSPACE_WARN_VERTICAL_KEY).exec()
      if (doc) {
        const raw = parseInt(doc.value, 10)
        if (Number.isFinite(raw) && raw >= AIRSPACE_WARN_VERTICAL_MIN && raw <= AIRSPACE_WARN_VERTICAL_MAX) setValState(raw)
      }
    }).catch(() => {})
  }, [])

  const setVal = useCallback((v: number) => {
    setValState(v)
    getDb().then(async (db) => {
      await db.settings.upsert({ id: AIRSPACE_WARN_VERTICAL_KEY, value: String(v) })
    }).catch(() => {})
  }, [])

  return [val, setVal]
}

// ── Terrain colour-relief ─────────────────────────────────────────────────────
// Overlay colour bands on the map based on a reference altitude.
// Colour bands (all relative to refAltFt):
//   Red    → < 500 ft below ref (within 500 ft)
//   Orange → < 1,000 ft below ref
//   Yellow → < 1,500 ft below ref
//   Green  → > 1,500 ft below ref (safe)

const TERRAIN_COLOR_KEY = 'ovfr:terrainColor'

export interface TerrainColoringSettings {
  enabled:  boolean
  refAltFt: number  // reference altitude in feet MSL (default 2000)
}

const TERRAIN_COLOR_DEFAULT: TerrainColoringSettings = { enabled: false, refAltFt: 2000 }

export function useTerrainColoring(): [TerrainColoringSettings, (v: TerrainColoringSettings) => void] {
  const [val, setValState] = useState<TerrainColoringSettings>(TERRAIN_COLOR_DEFAULT)

  useEffect(() => {
    getDb().then(async (db) => {
      const doc = await db.settings.findOne(TERRAIN_COLOR_KEY).exec()
      if (doc) {
        try {
          const parsed = JSON.parse(doc.value) as Partial<TerrainColoringSettings>
          setValState({
            enabled:  Boolean(parsed.enabled),
            refAltFt: typeof parsed.refAltFt === 'number' && parsed.refAltFt > 0 ? Math.round(parsed.refAltFt) : 2000,
          })
        } catch { /* ignore */ }
      }
    }).catch(() => {})
  }, [])

  const setVal = useCallback((v: TerrainColoringSettings) => {
    setValState(v)
    getDb().then(async (db) => {
      await db.settings.upsert({ id: TERRAIN_COLOR_KEY, value: JSON.stringify(v) })
    }).catch(() => {})
  }, [])

  return [val, setVal]
}

// ---------------------------------------------------------------------------
// useTrafficVertFilter — hide traffic targets more than N feet above/below
// current ownship altitude (flying mode only; all traffic is shown otherwise).
// Default 5000 ft. 0 = off (show all).
// Persisted to RxDB.
// ---------------------------------------------------------------------------
/** Vertical traffic filter steps: 1,000 to 10,000 ft in 500 ft steps, then 0 = All (no filtering). */
export const TRAFFIC_VERT_FILTER_OPTIONS: readonly number[] = [
  ...Array.from({ length: 19 }, (_, i) => 1000 + i * 500),
  0,
]
export type TrafficVertFilter = number
const TRAFFIC_VERT_FILTER_KEY = 'ovfr:trafficVertFilter'

export function useTrafficVertFilter(): [TrafficVertFilter, (v: TrafficVertFilter) => void] {
  const [val, setValState] = useState<TrafficVertFilter>(5000)

  useEffect(() => {
    getDb().then(async (db) => {
      const doc = await db.settings.findOne(TRAFFIC_VERT_FILTER_KEY).exec()
      if (doc) {
        const raw = parseInt(doc.value, 10)
        if ((TRAFFIC_VERT_FILTER_OPTIONS as readonly number[]).includes(raw)) {
          setValState(raw as TrafficVertFilter)
        }
      }
    }).catch(() => {})
  }, [])

  const setVal = useCallback((v: TrafficVertFilter) => {
    setValState(v)
    getDb().then(async (db) => {
      await db.settings.upsert({ id: TRAFFIC_VERT_FILTER_KEY, value: String(v) })
    }).catch(() => {})
  }, [])

  return [val, setVal]
}

// ---------------------------------------------------------------------------
// useLayerVisibility — which map layer groups are toggled on/off.
// Persisted to RxDB; initialises from LAYER_GROUPS defaultOn values.
// ---------------------------------------------------------------------------
import { LAYER_GROUPS } from '../styles/map-style'

const LAYER_VISIBILITY_KEY = 'ovfr:layerVisibility'

function defaultLayerVisibility(): Record<string, boolean> {
  return Object.fromEntries(LAYER_GROUPS.map((g) => [g.id, g.defaultOn]))
}

export function useLayerVisibility(): [Record<string, boolean>, (groupId: string, on: boolean) => void] {
  const [visibility, setVisibilityState] = useState<Record<string, boolean>>(defaultLayerVisibility)

  // Guards a real race: this hook's initial load is an async RxDB round trip
  // (getDb().then(...).then(doc => ...)). If the user toggles a layer via
  // setVisibility() BEFORE that initial load resolves, the load's callback
  // would otherwise fire afterward and silently overwrite the just-clicked
  // state with the stale pre-click value read from disk -- the toggle UI
  // label stays showing the new (correct) value (same shared state, but a
  // LATER render already reverted it before the user could see it flip back)
  // while the actual MapLibre layer visibility never gets (re)applied,
  // because the visibility-sync effect in MapView.tsx re-runs off the
  // reverted value. Confirmed via a live repro: `hillshade`'s MapLibre layer
  // stuck at layout visibility 'none' after clicking the toggle to ON,
  // traced to exactly this sequence (apply() logged on=true, then on=false
  // moments later with no further user action). Once the user has made any
  // edit, the initial DB load is no longer authoritative for this session --
  // skip applying it entirely rather than trying to merge (edge case is rare
  // enough that losing an as-yet-unloaded OTHER toggle's stored value in
  // that narrow window is an acceptable, much smaller regression than
  // reliably breaking every toggle clicked quickly after page load).
  const hasUserEditedRef = useRef(false)

  useEffect(() => {
    getDb().then(async (db) => {
      const doc = await db.settings.findOne(LAYER_VISIBILITY_KEY).exec()
      if (hasUserEditedRef.current) return // user already toggled before this resolved -- don't clobber
      if (doc) {
        try {
          const stored = JSON.parse(doc.value) as Record<string, boolean>
          // 'classC' was one toggle for CTR + TMA; it is now two. Carry the old
          // choice over so nobody's layers change on upgrade.
          if ('classC' in stored) {
            stored.classCtr ??= stored.classC
            stored.classCtma ??= stored.classC
            delete stored.classC
          }
          // 'activity' was one toggle for glider + model areas; it is now two. Same carry-over.
          if ('activity' in stored) {
            stored.glider ??= stored.activity
            stored.model ??= stored.activity
            delete stored.activity
          }
          setVisibilityState({ ...defaultLayerVisibility(), ...stored })
        } catch { /* ignore */ }
      }
    }).catch(() => {})
  }, [])

  const setVisibility = useCallback((groupId: string, on: boolean) => {
    hasUserEditedRef.current = true
    setVisibilityState((prev) => {
      const next = { ...prev, [groupId]: on }
      getDb().then(async (db) => {
        await db.settings.upsert({ id: LAYER_VISIBILITY_KEY, value: JSON.stringify(next) })
      }).catch(() => {})
      return next
    })
  }, [])

  return [visibility, setVisibility]
}

// ---------------------------------------------------------------------------
// useAirspaceCeiling — altitude ceiling filter for airspace layers (feet).
// Persisted to RxDB; defaults to DEFAULT_CEILING_FT from map-style.
// ---------------------------------------------------------------------------
import { DEFAULT_CEILING_FT } from '../styles/map-style'

const AIRSPACE_CEILING_KEY = 'ovfr:airspaceCeiling'

export function useAirspaceCeiling(): [number, (ft: number) => void] {
  const [ceiling, setCeilingState] = useState<number>(DEFAULT_CEILING_FT)

  useEffect(() => {
    getDb().then(async (db) => {
      const doc = await db.settings.findOne(AIRSPACE_CEILING_KEY).exec()
      if (doc) {
        const raw = parseInt(doc.value, 10)
        if (isFinite(raw) && raw > 0) setCeilingState(raw)
      }
    }).catch(() => {})
  }, [])

  const setCeiling = useCallback((ft: number) => {
    setCeilingState(ft)
    getDb().then(async (db) => {
      await db.settings.upsert({ id: AIRSPACE_CEILING_KEY, value: String(ft) })
    }).catch(() => {})
  }, [])

  return [ceiling, setCeiling]
}

// ---------------------------------------------------------------------------
// useParkTimeout — seconds to wait after landing before closing the flight log.
// 0 = split every touch-and-go into a separate log (legacy behaviour).
// Persisted to RxDB; default 300 s (5 min).
// ---------------------------------------------------------------------------
export { PARK_TIMEOUT_OPTIONS, type ParkTimeoutOption }
const PARK_TIMEOUT_KEY = 'ovfr:parkTimeout'

export function useParkTimeout(): [ParkTimeoutOption, (v: ParkTimeoutOption) => void] {
  const [val, setValState] = useState<ParkTimeoutOption>(PARK_TIMEOUT_DEFAULT)

  useEffect(() => {
    getDb().then(async (db) => {
      const doc = await db.settings.findOne(PARK_TIMEOUT_KEY).exec()
      if (doc) {
        setValState(parseParkTimeout(doc.value))
      }
    }).catch(() => {})
  }, [])

  const setVal = useCallback((v: ParkTimeoutOption) => {
    setValState(v)
    getDb().then(async (db) => {
      await db.settings.upsert({ id: PARK_TIMEOUT_KEY, value: String(v) })
    }).catch(() => {})
  }, [])

  return [val, setVal]
}

// ---------------------------------------------------------------------------
// useRecordSimulatedFlights — also log flights flown with the keyboard
// simulator (for testing). Off (default): simulated positions never
// create a log. Such logs are tagged SIM, stay in this browser (never
// synced) and are left out of totals. Persisted to RxDB.
// ---------------------------------------------------------------------------
const RECORD_SIM_KEY = 'ovfr:recordSimulatedFlights'

export function useRecordSimulatedFlights(): [boolean, (v: boolean) => void] {
  const [val, setValState] = useState(false)

  useEffect(() => {
    getDb().then(async (db) => {
      const doc = await db.settings.findOne(RECORD_SIM_KEY).exec()
      if (doc) setValState(doc.value === 'true')
    }).catch(() => {})
  }, [])

  const setVal = useCallback((v: boolean) => {
    setValState(v)
    getDb().then(async (db) => {
      await db.settings.upsert({ id: RECORD_SIM_KEY, value: String(v) })
    }).catch(() => {})
  }, [])

  return [val, setVal]
}

// ---------------------------------------------------------------------------
// useAutoFlyMode — 'off' | 'ask' | 'auto': whether takeoff / landing detected
// from position fixes starts / stops flying mode (ask = show a prompt).
// Persisted to RxDB; default 'auto'.
// ---------------------------------------------------------------------------
const AUTO_FLY_KEY = 'ovfr:autoFlyMode'

export function useAutoFlyMode(): [AutoFlyMode, (v: AutoFlyMode) => void] {
  const [val, setValState] = useState<AutoFlyMode>(AUTO_FLY_DEFAULT)

  useEffect(() => {
    getDb().then(async (db) => {
      const doc = await db.settings.findOne(AUTO_FLY_KEY).exec()
      if (doc && (AUTO_FLY_MODES as readonly string[]).includes(doc.value)) setValState(doc.value as AutoFlyMode)
    }).catch(() => {})
  }, [])

  const setVal = useCallback((v: AutoFlyMode) => {
    setValState(v)
    getDb().then(async (db) => {
      await db.settings.upsert({ id: AUTO_FLY_KEY, value: v })
    }).catch(() => {})
  }, [])

  return [val, setVal]
}

// ---------------------------------------------------------------------------
// useSelectedAircraftId — ID of the active aircraft profile.
// Persisted to RxDB; null = no aircraft selected.
// ---------------------------------------------------------------------------
const SELECTED_AIRCRAFT_KEY = 'ovfr:selectedAircraft'

export function useSelectedAircraftId(): [string | null, (id: string | null) => void] {
  const [id, setIdState] = useState<string | null>(null)

  useEffect(() => {
    getDb().then(async (db) => {
      const doc = await db.settings.findOne(SELECTED_AIRCRAFT_KEY).exec()
      if (doc) setIdState(doc.value || null)
    }).catch(() => {})
  }, [])

  const setId = useCallback((v: string | null) => {
    setIdState(v)
    getDb().then(async (db) => {
      if (v === null) {
        const doc = await db.settings.findOne(SELECTED_AIRCRAFT_KEY).exec()
        if (doc) await doc.remove()
      } else {
        await db.settings.upsert({ id: SELECTED_AIRCRAFT_KEY, value: v })
      }
    }).catch(() => {})
  }, [])

  return [id, setId]
}

// ---------------------------------------------------------------------------
// useMsaMargins — abeam corridor + terrain/obstacle clearance used by the
// Virtual Radar MSA line, pre-flight below-MSA warnings and the automatic
// cruise level. One shared store (not per-component state) so changing it in
// Settings updates the chart and warnings at once. Persisted to RxDB as JSON.
// ---------------------------------------------------------------------------
const MSA_MARGINS_KEY = 'msa_margins'
let msaMargins: MsaMargins = DEFAULT_MSA_MARGINS
let msaMarginsLoaded = false
const msaMarginsListeners = new Set<() => void>()

function setMsaMarginsStore(next: MsaMargins) {
  msaMargins = next
  msaMarginsListeners.forEach((l) => l())
}

function loadMsaMargins() {
  if (msaMarginsLoaded) return
  msaMarginsLoaded = true
  getDb().then(async (db) => {
    const doc = await db.settings.findOne(MSA_MARGINS_KEY).exec()
    if (!doc) return
    try { setMsaMarginsStore(resolveMsaMargins(JSON.parse(doc.value))) } catch { /* keep defaults */ }
  }).catch(() => { msaMarginsLoaded = false })
}

export function setMsaMargins(v: Partial<MsaMargins>) {
  const next = resolveMsaMargins({ ...msaMargins, ...v })
  setMsaMarginsStore(next)
  getDb().then(async (db) => {
    await db.settings.upsert({ id: MSA_MARGINS_KEY, value: JSON.stringify(next) })
  }).catch(() => {})
}

export function getMsaMargins(): MsaMargins { return msaMargins }

export function useMsaMargins(): [MsaMargins, (v: Partial<MsaMargins>) => void] {
  const val = useSyncExternalStore(
    (cb) => { loadMsaMargins(); msaMarginsListeners.add(cb); return () => { msaMarginsListeners.delete(cb) } },
    () => msaMargins,
  )
  return [val, setMsaMargins]
}

// ---------------------------------------------------------------------------
// useAlertBanners — which optional in-flight banners are shown (obstacles
// ahead, aerodrome nearby, airspace entered/left). One shared store so the
// Settings toggles update the alert stack at once. Persisted to RxDB as JSON;
// everything defaults to on except suppressOnCourse (off; mute yellow/blue airspace
// warnings while flying the planned route).
// ---------------------------------------------------------------------------
export type AlertBanners = { obstacles: boolean; aerodromes: boolean; airspaceEvents: boolean; suppressOnCourse: boolean; airspaceLevels: AirspaceAlertLevels }
const DEFAULT_ALERT_BANNERS: AlertBanners = { obstacles: true, aerodromes: true, airspaceEvents: true, suppressOnCourse: false, airspaceLevels: DEFAULT_AIRSPACE_LEVELS }
const ALERT_BANNERS_KEY = 'alert_banners'
let alertBanners: AlertBanners = DEFAULT_ALERT_BANNERS
let alertBannersLoaded = false
const alertBannersListeners = new Set<() => void>()

function setAlertBannersStore(next: AlertBanners) {
  alertBanners = next
  alertBannersListeners.forEach((l) => l())
}

function loadAlertBanners() {
  if (alertBannersLoaded) return
  alertBannersLoaded = true
  getDb().then(async (db) => {
    const doc = await db.settings.findOne(ALERT_BANNERS_KEY).exec()
    if (!doc) return
    try {
      const raw = JSON.parse(doc.value) as Partial<AlertBanners>
      setAlertBannersStore({
        obstacles:      raw.obstacles !== false,
        aerodromes:     raw.aerodromes !== false,
        airspaceEvents: raw.airspaceEvents !== false,
        suppressOnCourse: raw.suppressOnCourse === true,
        airspaceLevels:   resolveAirspaceLevels(raw.airspaceLevels),
      })
    } catch { /* keep defaults */ }
  }).catch(() => { alertBannersLoaded = false })
}

export function setAlertBanners(v: Partial<AlertBanners>) {
  const next = { ...alertBanners, ...v }
  setAlertBannersStore(next)
  getDb().then(async (db) => {
    await db.settings.upsert({ id: ALERT_BANNERS_KEY, value: JSON.stringify(next) })
  }).catch(() => {})
}

export function useAlertBanners(): [AlertBanners, (v: Partial<AlertBanners>) => void] {
  const val = useSyncExternalStore(
    (cb) => { loadAlertBanners(); alertBannersListeners.add(cb); return () => { alertBannersListeners.delete(cb) } },
    () => alertBanners,
  )
  return [val, setAlertBanners]
}

// ── 3D view options (one JSON setting; parsing in @open-vfr/shared/scene3d/view3dSettings) ──
const VIEW3D_KEY = 'ovfr:view3d'
let view3d: View3dSettings = VIEW3D_DEFAULTS
let view3dLoaded = false
const view3dListeners = new Set<(v: View3dSettings) => void>()

export function useView3dSettings(): [View3dSettings, (patch: Partial<View3dSettings>) => void] {
  const [val, setValState] = useState<View3dSettings>(view3d)
  useEffect(() => {
    view3dListeners.add(setValState)
    setValState(view3d)
    if (!view3dLoaded) {
      view3dLoaded = true
      getDb().then(async (db) => {
        const doc = await db.settings.findOne(VIEW3D_KEY).exec()
        if (doc) { view3d = parseView3dSettings(doc.value); view3dListeners.forEach(fn => fn(view3d)) }
      }).catch(() => {})
    }
    return () => { view3dListeners.delete(setValState) }
  }, [])
  const set = useCallback((patch: Partial<View3dSettings>) => {
    view3d = parseView3dSettings({ ...view3d, ...patch })
    view3dListeners.forEach(fn => fn(view3d))
    const value = JSON.stringify(view3d)
    getDb().then(async (db) => { await db.settings.upsert({ id: VIEW3D_KEY, value }) }).catch(() => {})
  }, [])
  return [val, set]
}
