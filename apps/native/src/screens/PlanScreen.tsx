/**
 * PlanScreen — flight planning with fuel plan, ETE/ETA, wind, and GPX export.
 *
 * Displays:
 *   - Waypoint list with per-leg dist / magnetic heading / ETE / ETA
 *   - Global wind input (dir/speed) — affects ETE via wind correction
 *   - Takeoff time → ETAs per leg
 *   - Aircraft profile selector (if profiles exist) → full fuel plan
 *   - Fuel summary (taxi / enroute / contingency / total)
 *   - GPX export
 *
 * Waypoints are added from MapScreen (long-press or tap on feature).
 */

import { groundSpeedKts } from '@open-vfr/shared/routeCalc'
import { parseDecimal, parseDegrees } from '@open-vfr/shared/parseDecimal'
import React, { useMemo, useState, useEffect } from 'react'
import {
  View, Text, FlatList, TouchableOpacity, StyleSheet,
  ScrollView, TextInput, Share, RefreshControl, Alert, Platform,
} from 'react-native'
import { useSyncRejected } from '../sync/cloudSync'
import { SyncRefusedNote } from '../components/SyncRefusedNote'
import { LogEventsList } from '../components/LogEventsList'
import { PreflightCheckCard } from '../components/PreflightCheckCard'
import { usePreflightCheck } from '../hooks/usePreflightCheck'
import { coordinateAlongRouteNm } from '@open-vfr/shared/virtualRadarCalc'
import { mergeCandidates, mergeLogs } from '@open-vfr/shared/flightLogRoute'
import { logEndAerodromes, normalizeLogPlace, LOG_PLACE_MAX_CHARS } from '@open-vfr/shared/flightLogAerodromes'
import { getAerodromes } from '../hooks/useNearbyFrequencies'
import { useContentInsets } from '../hooks/useContentInsets'
import { useNavigation } from '@react-navigation/native'
import { AppIcon, type AppIconName } from '../components/AppIcon'
import { ClearableTextInput } from '../components/ClearableTextInput'
import * as Crypto from 'expo-crypto'

import { useRouteContext } from '../context/RouteContext'
import { useMapFocus } from '../context/MapFocusContext'
import { groupPlaces } from '../utils/places'
import { useKeyboardHeight } from '../components/NativeSheet'
import { useWeatherAlongRoute } from '../hooks/useWeatherAlongRoute'
import { tafChangeIcaos } from '@open-vfr/shared/parseTaf'
import { useRouteSync }       from '../hooks/useRouteSync'
import { useSettingsContext }  from '../context/SettingsContext'
import { useUserWaypointContext } from '../context/UserWaypointContext'
import { RouteLibrarySheet }  from '../components/RouteLibrarySheet'
import { AircraftEditSheet }  from '../components/AircraftEditSheet'
import { NativeSheet }        from '../components/NativeSheet'
import { useAircraftSync }    from '../hooks/useAircraftSync'
import type { AircraftProfileDocType } from '../types/db'
import { useFlightLogSync } from '../hooks/useFlightLogSync'
import { flightLogs as flightLogsDb, routes as routeDb } from '../db'
import { FlightPlanSheet } from '../components/FlightPlanSheet'
import { useAuthContext } from '../context/AuthContext'
import { isRouteDirty } from '@open-vfr/shared/routeDirty'
import { useAssistantMcpUrl } from '../hooks/useAssistantMcpUrl'
import { AssistantHelpModal } from '../components/AssistantHelpModal'
import { useFlightLogViewContext } from '../context/FlightLogViewContext'
import { effectiveLegWind } from '@open-vfr/shared/legWind'
import { shiftTakeoffDay, utcDayStart } from '@open-vfr/shared/notamPeriod'
import { fmtUtcDay } from '@open-vfr/shared/notamValidity'
import { legWindQueries } from '@open-vfr/shared/routeEtas'
import { useTakeoffTime, useAlternate, useGlobalWind } from '../hooks/usePlanningSettings'
import { getAerodromeLookup } from '../utils/aerodromeLookup'
import type { UserWaypointDocType } from '../types/db'
import type { LegOverride } from '../types/db'
import { distanceNm, magneticBearingDeg, bearingDeg } from '../utils/routeCalc'
import {
  computeLogStats, logSearchText, matchesLogSearch, formatLogDuration, logTotals, logPeriodStart, LOG_PERIODS, LOG_PERIOD_LABEL,
  type LogStats, type LogPeriod,
} from '@open-vfr/shared/flightLogStats'
import { LIST_PAGE_SIZE, showMoreLabel } from '@open-vfr/shared/listPaging'
import { nmToDisplay, distLabel, ktsToDisplay, displayToKts, speedLabel } from '../utils/units'
import { computeTripFuelPlans } from '../utils/fuelCalc'
import { setFuelStop } from '@open-vfr/shared/fuelStops'
import { assistantReviewLabel, type AssistantReview } from '@open-vfr/shared/types'
import { ownSurfaceConditions } from '@open-vfr/shared/crosswindCheck'
import { FuelStopSuggest } from '../components/FuelStopSuggest'
import { theme, useScaledTheme, useThemedStyles, type ScaledTheme } from '../styles/theme'

type Segment = 'route' | 'aircraft' | 'waypoints' | 'logs'
const SEGMENTS: { key: Segment; label: string; icon: AppIconName }[] = [
  { key: 'route',     label: 'Route',     icon: 'navigate' },
  { key: 'aircraft',  label: 'Aircraft',  icon: 'plane' },
  { key: 'waypoints', label: 'Places', icon: 'pin' },
  { key: 'logs',      label: 'Logs',      icon: 'list' },
]

// ── Wind correction angle (WCA) ───────────────────────────────────────────
function wcaDeg(trackDeg: number, windDir: number, windSpd: number, tas: number): number {
  if (windSpd <= 0 || tas <= 0) return 0
  const wAngle = (windDir - trackDeg + 180) % 360 - 180  // cross-wind component angle
  return Math.asin(Math.min(1, (windSpd * Math.sin(wAngle * Math.PI / 180)) / tas)) * 180 / Math.PI
}

// ── GPX export ───────────────────────────────────────────────────────────
import type { RouteWaypoint } from '../utils/routeCalc'
import { routeToGpx, gpxToRoute, waypointsToGpx, gpxToWaypoints, flightLogToGpx, gpxToFlightLog } from '@open-vfr/shared/gpx'
import { iasToTas } from '@open-vfr/shared/airspeed'
import { legBelowMsa, legMsaApplies } from '@open-vfr/shared/legLevelDrag'
import { useLegMsa } from '../hooks/useLegMsa'
import { useLegForecastWind } from '../hooks/useLegForecastWind'
import * as FileSystem from 'expo-file-system'
import * as Sharing from 'expo-sharing'
import * as DocumentPicker from 'expo-document-picker'
import { formatNumber } from '@open-vfr/shared/formatNumber'
import { foldForSearch } from '@open-vfr/shared/searchFold'
import { formatEtaZ, parseClockMins } from '../utils/timeFormat'
import { formatDurationHm } from '@open-vfr/shared/durationFormat'
import { autoLegWinds } from '../utils/legWinds'


// ── Component ─────────────────────────────────────────────────────────────
const LOG_STATS_THR = { takeoffKts: 30, landedKts: 20 }
const logSearchCache = new Map<string, { updatedAt: number; text: string }>()
/** Search text of a log (cached per log revision: the date formatting is slow). */
function logSearchTextOf(log: { id: string; updatedAt: number; departureIcao: string; arrivalIcao: string; registration: string; startedAt: number }): string {
  const hit = logSearchCache.get(log.id)
  if (hit && hit.updatedAt === log.updatedAt) return hit.text
  const text = logSearchText(log)
  logSearchCache.set(log.id, { updatedAt: log.updatedAt, text })
  return text
}
const logInfoCache = new Map<string, { stats: LogStats | null; summary: string }>()

type LogLike = { id: string; updatedAt: number; trackJson: string; endedAt: number; startedAt: number; maxAltFt: number }

/** Stats + "42m · 3 landings (2 T&G) · max 3,500 ft" line, derived from the stored track (cached per log revision). */
function logInfo(log: LogLike): { stats: LogStats | null; summary: string } {
  const key = `${log.id}:${log.updatedAt}`
  const hit = logInfoCache.get(key)
  if (hit) return hit
  let out: { stats: LogStats | null; summary: string } = { stats: null, summary: '' }
  try {
    const st = computeLogStats(JSON.parse(log.trackJson || '[]'), LOG_STATS_THR)
    const parts = [formatLogDuration(st.airborneMs > 0 ? st.airborneMs : log.endedAt - log.startedAt)]
    if (st.landings > 0) parts.push(`${st.landings} landing${st.landings === 1 ? '' : 's'}${st.touchAndGos > 0 ? ` (${st.touchAndGos} T&G)` : ''}`)
    if (log.maxAltFt > 0) parts.push(`max ${formatNumber(Math.round(log.maxAltFt))} ft`)
    if (st.gapCount > 0) parts.push('⚠ gaps')
    out = { stats: st, summary: parts.join(' · ') }
  } catch { /* corrupt track: no summary */ }
  logInfoCache.set(key, out)
  return out
}

export function PlanScreen() {
  const scaledTheme = useScaledTheme()
  const styles = useThemedStyles(makeStyles)
  const insets = useContentInsets()
  const { waypoints, legOverrides, addWaypoint, insertWaypoint, removeWaypoint, clearRoute, setWaypoints, replaceRoute, moveWaypoint, reverseRoute, setLegOverride, activeRouteId, setActiveRouteId } = useRouteContext()
  const { settings, update } = useSettingsContext()
  const routeWx = useWeatherAlongRoute(waypoints)
  const tafWarnIcaos = useMemo(() => tafChangeIcaos(routeWx), [routeWx])
  const { syncState, pull: pullRoutes, notifyRouteChanged, deleteRoute } = useRouteSync()
  const units = settings.units
  const [segment, setSegment] = useState<Segment>('route')
  // Overflow menu -- consolidates Open (Route Library) / GPX Import / GPX
  // Export / Undo, previously four separate always-visible header buttons
  // crowding the row alongside Active/Inactive, Rev, and Clear.
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  // The ⋯ menu of the Places and Logs tabs (the Route tab has its own above).
  const [sectionMenuOpen, setSectionMenuOpen] = useState(false)
  const [fplOpen, setFplOpen] = useState(false)
  const { state: authState } = useAuthContext()

  // Aircraft profiles — synced with cloud (user_aircraft_profiles) when authenticated
  const { profiles, pull: pullAircraft, pushAircraft, deleteAircraft } = useAircraftSync()
  const refusedAircraft = useSyncRejected('user_aircraft_profiles')
  const [aircraftRefreshing, setAircraftRefreshing] = useState(false)
  const handleAircraftRefresh = async () => { setAircraftRefreshing(true); try { await pullAircraft() } finally { setAircraftRefreshing(false) } }
  const selectedId = settings.selectedAircraftId || null
  const setSelectedId = (id: string | null) => void update({ selectedAircraftId: id ?? '' })
  const profile = profiles.find(p => p.id === selectedId) ?? null
  const [aircraftEdit, setAircraftEdit] = useState<AircraftProfileDocType | null>(null)
  const [aircraftEditOpen, setAircraftEditOpen] = useState(false)
  const [aircraftDeleteId, setAircraftDeleteId] = useState<string | null>(null)
  const openNewAircraft  = () => { setAircraftEdit(null); setAircraftEditOpen(true) }
  const openEditAircraft = (p: AircraftProfileDocType) => { setAircraftEdit(p); setAircraftEditOpen(true) }
  const handleSaveAircraft = (doc: AircraftProfileDocType) => { void pushAircraft(doc) }
  const handleDeleteAircraft = (id: string) => {
    void deleteAircraft(id)
    if (selectedId === id) setSelectedId(null)
    setAircraftDeleteId(null)
  }
  const handleDuplicateAircraft = (p: AircraftProfileDocType) => {
    void pushAircraft({ ...p, id: Crypto.randomUUID(), name: `${p.name} (copy)`, updatedAt: Date.now() })
  }

  // User waypoints — synced with cloud (user_waypoints) when authenticated;
  // saving-by-map-tap now happens directly on MapScreen's long-press menu
  // (shared UserWaypointContext instance), this screen just lists/manages them
  // plus a manual-entry fallback for exact coordinates.
  const {
    syncState: waypointSyncState, waypoints: userWaypoints, pull: pullWaypoints, saveWaypoint, deleteWaypoint,
  } = useUserWaypointContext()
  const [waypointsRefreshing, setWaypointsRefreshing] = useState(false)
  const handleWaypointsRefresh = async () => { setWaypointsRefreshing(true); try { await pullWaypoints() } finally { setWaypointsRefreshing(false) } }
  const [savingWp, setSavingWp] = useState(false)
  const [wpName,   setWpName]   = useState('')
  const [wpFolder, setWpFolder] = useState('')
  const [wpLat,    setWpLat]    = useState('')
  const [wpLng,    setWpLng]    = useState('')
  // Saved-place list: search, expanded row, inline edit, delete confirm.
  const { focusMap } = useMapFocus()
  // Android is edge-to-edge (window doesn't resize), so lift the Places list by the keyboard height.
  const kbHeight = useKeyboardHeight()
  const [placeQuery,   setPlaceQuery]   = useState('')
  const [openPlaceId,  setOpenPlaceId]  = useState<string | null>(null)
  const [editPlaceId,  setEditPlaceId]  = useState<string | null>(null)
  const [editName,     setEditName]     = useState('')
  const [editFolder,   setEditFolder]   = useState('')
  const [delPlaceId,   setDelPlaceId]   = useState<string | null>(null)
  const [insertPlaceId, setInsertPlaceId] = useState<string | null>(null)
  const placeFolders = useMemo(
    () => [...new Set(userWaypoints.map(w => (w.folder ?? '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [userWaypoints],
  )
  const placeGroups = useMemo(() => {
    const q = foldForSearch(placeQuery.trim())
    const list = q
      ? userWaypoints.filter(w => foldForSearch(w.name).includes(q) || foldForSearch(w.folder ?? '').includes(q))
      : userWaypoints
    return groupPlaces(list)
  }, [userWaypoints, placeQuery])
  const placeToRoutePoint = (w: UserWaypointDocType) => ({ lat: w.lat, lng: w.lng, name: w.name })
  const startRouteAt = (w: UserWaypointDocType) => { setWaypoints([placeToRoutePoint(w)], [{}]); setSegment('route') }
  const appendToRoute = (w: UserWaypointDocType) => { addWaypoint(placeToRoutePoint(w)); setSegment('route') }
  const insertIntoRoute = (w: UserWaypointDocType, afterIdx: number) => { insertWaypoint(afterIdx, placeToRoutePoint(w)); setInsertPlaceId(null); setSegment('route') }
  const showPlaceOnMap = (w: UserWaypointDocType) => { focusMap(w.lat, w.lng, 13); navigation.navigate('Map' as never) }
  const beginEditPlace = (w: UserWaypointDocType) => { setEditPlaceId(w.id); setEditName(w.name); setEditFolder((w.folder ?? '').trim()); setDelPlaceId(null) }
  const commitEditPlace = (w: UserWaypointDocType) => {
    const name = editName.trim()
    if (!name) return
    saveWaypoint({ ...w, name, folder: editFolder.trim(), updatedAt: Date.now() })
    setEditPlaceId(null)
  }

  // Flight logs — auto-recorded on the map (GPS takeoff/landing detection),
  // synced to cloud (upload-only + cross-device pull) when authenticated.
  const { logs, pull: pullLogs, deleteLog, pushLog, refresh: refreshLogs } = useFlightLogSync()
  const refusedLogs = useSyncRejected('user_flight_logs')
  const { selectedLog, viewLog, clearView } = useFlightLogViewContext()
  const navigation = useNavigation()
  const [logDeleteId, setLogDeleteId] = useState<string | null>(null)
  const [logPeriod, setLogPeriod] = useState<LogPeriod>('30d')
  const [logReg, setLogReg] = useState('')  // '' = all aircraft
  const logRegistrations = useMemo(
    () => [...new Set(logs.map(l => l.registration).filter(Boolean))].sort(),
    [logs],
  )
  const [logQuery, setLogQuery] = useState('')
  // Rows drawn: a long logbook shows a page at a time (the screen itself scrolls).
  const [logLimit, setLogLimit] = useState(LIST_PAGE_SIZE)
  useEffect(() => setLogLimit(LIST_PAGE_SIZE), [logPeriod, logReg, logQuery])
  const shownLogs = useMemo(() => {
    // A search looks through every flight, whatever the period says.
    const from = logQuery.trim() ? 0 : logPeriodStart(logPeriod)
    return [...logs]
      .filter(l => l.startedAt >= from && (!logReg || l.registration === logReg) && matchesLogSearch(logSearchTextOf(l), logQuery))
      .sort((a, b) => b.startedAt - a.startedAt)
  }, [logs, logPeriod, logReg, logQuery])
  const logSearching = logQuery.trim() !== ''
  const visibleLogs = useMemo(() => shownLogs.slice(0, logLimit), [shownLogs, logLimit])
  const logSummaryTotals = useMemo(
    () => logTotals(shownLogs.filter(l => l.endedAt > 0).map(l => ({ ...l, stats: logInfo(l).stats }))),
    [shownLogs],
  )
  // A picked GPX file waiting for its aircraft (our own export names its registration, which picks the match), chosen in a row of chips.
  const [pendingImport, setPendingImport] = useState<{ doc: ReturnType<typeof gpxToFlightLog>; aircraftId: string } | null>(null)
  const handleImportLog = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({ type: ['application/gpx+xml', '*/*'], copyToCacheDirectory: true })
      if (res.canceled || !res.assets?.[0]) return
      const doc = gpxToFlightLog(await new FileSystem.File(res.assets[0].uri).text(), Crypto.randomUUID())
      // Same start and end as an existing log = the same flight imported twice.
      if (logs.some(l => l.startedAt === doc.startedAt && l.endedAt === doc.endedAt)) {
        Alert.alert('Already imported', 'This flight is already in your logs.')
        return
      }
      // A log's aircraft is set once, here. The file's registration (our own export) picks the matching aircraft,
      // else the selected one is preselected.
      const reg = doc.registration.trim().toUpperCase()
      const match = reg ? profiles.find(p => p.registration.trim().toUpperCase() === reg) : undefined
      setPendingImport({ doc, aircraftId: match?.id ?? profile?.id ?? '' })
    } catch (e) {
      Alert.alert('Import failed', e instanceof Error ? e.message : 'Could not read this GPX file.')
    }
  }
  const confirmImportLog = async () => {
    if (!pendingImport) return
    const ac = profiles.find(p => p.id === pendingImport.aircraftId)
    const doc = { ...pendingImport.doc, aircraftId: ac?.id ?? '', registration: ac?.registration || pendingImport.doc.registration, updatedAt: Date.now() }
    setPendingImport(null)
    // The new flight must not land outside what the list shows: widen the filters that would hide it.
    if (doc.startedAt < logPeriodStart(logPeriod)) setLogPeriod('all')
    if (logReg && doc.registration !== logReg) setLogReg('')
    setLogQuery('')
    try {
      await flightLogsDb.upsert(doc)
      await refreshLogs()
      void pushLog(doc)
    } catch (e) {
      Alert.alert('Import failed', e instanceof Error ? e.message : 'Could not save this flight.')
    }
  }

  const handleExportLog = async (log: (typeof logs)[number]) => {
    try {
      const { filename, xml } = flightLogToGpx(log)
      const file = new FileSystem.File(FileSystem.Paths.cache, filename)
      if (file.exists) file.delete()
      file.create()
      file.writeSync(xml)
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(file.uri, { mimeType: 'application/gpx+xml', dialogTitle: 'Export flight as GPX' })
      }
    } catch (e) {
      Alert.alert('Export failed', e instanceof Error ? e.message : String(e))
    }
  }

  const handleViewLog = (log: (typeof logs)[number]) => {
    if (selectedLog?.id === log.id) { clearView(); return }
    viewLog(log)
    navigation.navigate('Map' as never)
  }
  // An event picked under a log: open the log on the map at that moment.
  const handleViewLogAt = (log: (typeof logs)[number], ts: number) => {
    viewLog(log, ts)
    navigation.navigate('Map' as never)
  }
  // The flight a log can be joined with (recording broken off by a GPS loss), by log id.
  const mergeNext = useMemo(() => mergeCandidates(logs), [logs])
  // The log whose aircraft chips are open.
  const [logAircraftOpen, setLogAircraftOpen] = useState<string | null>(null)
  /** Set or correct the aircraft a log was flown with (syncs as an edit of the log). Re-reads the
   *  stored log and patches only these fields, so a newer version a sync round applied meanwhile
   *  is not written back stale. */
  const handleSetLogAircraft = async (logId: string, aircraftId: string) => {
    const ac = profiles.find(p => p.id === aircraftId)
    setLogAircraftOpen(null)
    try {
      const current = await flightLogsDb.get(logId)
      if (!current) return
      const patch = { aircraftId: ac?.id ?? '', registration: ac?.registration ?? '', updatedAt: Math.max(Date.now(), current.updatedAt + 1) }
      await flightLogsDb.patch(logId, patch)
      await pushLog({ ...current, ...patch })
    } catch (e) {
      Alert.alert('Could not change the aircraft', e instanceof Error ? e.message : String(e))
    }
  }
  // Departure / arrival being edited (one log at a time), with the aerodromes
  // at the track's ends as one-tap suggestions.
  const [logPlaceEdit, setLogPlaceEdit] = useState<{ id: string; dep: string; arr: string; sugDep: string; sugArr: string } | null>(null)
  const openLogPlaceEdit = (log: (typeof logs)[number]) => {
    setLogPlaceEdit({ id: log.id, dep: log.departureIcao, arr: log.arrivalIcao, sugDep: '', sugArr: '' })
    void (async () => {
      const aerodromes = await getAerodromes(10_000)
      if (!aerodromes) return
      let track: { lat: number; lng: number; spdKts: number }[] = []
      try { track = JSON.parse(log.trackJson || '[]') } catch { return }
      const s = logEndAerodromes(track, aerodromes)
      setLogPlaceEdit(p => p && p.id === log.id ? { ...p, sugDep: s.departure, sugArr: s.arrival } : p)
    })()
  }
  /** Save a corrected departure / arrival (syncs as an edit of the log, like the aircraft). */
  const handleSaveLogPlaces = async () => {
    const edit = logPlaceEdit
    if (!edit) return
    setLogPlaceEdit(null)
    try {
      const current = await flightLogsDb.get(edit.id)
      if (!current) return
      const departureIcao = normalizeLogPlace(edit.dep)
      const arrivalIcao = normalizeLogPlace(edit.arr)
      if (departureIcao === current.departureIcao && arrivalIcao === current.arrivalIcao) return
      const patch = { departureIcao, arrivalIcao, updatedAt: Math.max(Date.now(), current.updatedAt + 1) }
      await flightLogsDb.patch(edit.id, patch)
      await pushLog({ ...current, ...patch })
    } catch (e) {
      Alert.alert('Could not rename the flight', e instanceof Error ? e.message : String(e))
    }
  }
  /**
   * Join a log with the one that continues it. Both are re-read from storage (not the rendered
   * copies). The combined log is saved first (as a new log), then both parts are deleted: a
   * failure in between leaves an extra log, never a lost one, and says so.
   */
  const handleMergeLog = (log: (typeof logs)[number]) => {
    const nextId = mergeNext.get(log.id)
    const nextShown = logs.find(l => l.id === nextId)
    if (!nextId || !nextShown) return
    const gapMin = Math.max(1, Math.round((nextShown.startedAt - log.endedAt) / 60_000))
    Alert.alert('Join flights?', `Join this flight with the one that continues it ${gapMin} min later? They become one log; the gap stays marked as lost GPS.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Join', onPress: () => { void (async () => {
        let merged: (typeof logs)[number]
        try {
          const [first, next] = await Promise.all([flightLogsDb.get(log.id), flightLogsDb.get(nextId)])
          if (!first || !next) return
          // Throws (nothing written yet) when the combined track would exceed the server's cap.
          merged = mergeLogs(first, next, Crypto.randomUUID())
          await flightLogsDb.upsert(merged)
        } catch (e) {
          Alert.alert('Join failed', e instanceof Error ? e.message : String(e))
          return
        }
        try {
          if (selectedLog?.id === log.id || selectedLog?.id === nextId) clearView()
          await deleteLog(log.id)
          await deleteLog(nextId)
        } catch (e) {
          Alert.alert('Join incomplete', `The flights were joined, but a part could not be deleted (${e instanceof Error ? e.message : String(e)}). Delete the leftover part from the list.`)
        }
        await pushLog(merged).catch(() => {})
      })() } },
    ])
  }
  /** The aircraft a log names: its profile here, else the stored registration, else unknown / none. */
  const logAircraftLabel = (log: (typeof logs)[number]) => {
    const ac = profiles.find(p => p.id === log.aircraftId)
    return ac?.registration || ac?.name || log.registration || (log.aircraftId ? 'Unknown aircraft' : 'No aircraft')
  }
  // Aircraft choices for a log (and for an imported flight): None, then every profile.
  const aircraftChoices = useMemo(
    () => [{ id: '', label: 'None' }, ...profiles.map(p => ({ id: p.id, label: p.registration || p.name }))],
    [profiles],
  )
  // Logs whose events are open in the list (worked out on opening).
  const [eventsOpen, setEventsOpen] = useState<Set<string>>(new Set())
  const toggleEvents = (id: string) => setEventsOpen((prev) => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  const [logsRefreshing, setLogsRefreshing] = useState(false)
  const handleLogsRefresh = async () => { setLogsRefreshing(true); try { await pullLogs() } finally { setLogsRefreshing(false) } }

  // Global wind, takeoff time, alternate — persisted (same DB keys as web)
  const [wind, setGlobalWind] = useGlobalWind()
  const [windDir, setWindDir] = useState(wind ? String(wind.dirDeg) : '')
  const [windSpd, setWindSpd] = useState(wind ? String(Math.round(ktsToDisplay(wind.speedKts, units.speed))) : '')
  // The stored wind arrives after the first render (useGlobalWind reads it asynchronously): show it once it is
  // there. The fields used to stay empty while the stored wind was applied to every leg and hid the forecast.
  useEffect(() => {
    setWindDir(wind ? String(wind.dirDeg) : '')
    setWindSpd(wind ? String(Math.round(ktsToDisplay(wind.speedKts, units.speed))) : '')
  }, [wind?.dirDeg, wind?.speedKts, units.speed]) // eslint-disable-line react-hooks/exhaustive-deps
  function commitWind() {
    const d = parseDecimal(windDir); const s = parseDecimal(windSpd)
    if (!isNaN(d) && !isNaN(s) && s >= 0) setGlobalWind({ dirDeg: ((Math.round(d) % 360) + 360) % 360, speedKts: displayToKts(s, units.speed) })
    else if (windDir.trim() === '' && windSpd.trim() === '') setGlobalWind(null)
  }

  const [takeoffTime, setTakeoffTime] = useTakeoffTime()
  const [takeoffStr, setTakeoffStr] = useState('')
  useEffect(() => {
    if (takeoffTime) {
      const h = String(takeoffTime.getUTCHours()).padStart(2, '0')
      const m = String(takeoffTime.getUTCMinutes()).padStart(2, '0')
      setTakeoffStr(`${h}:${m}`)
    }
  }, [takeoffTime])
  // Not a time of day ("25:70"): no takeoff time, rather than one silently rolled over into the next day.
  const takeoffMins = useMemo(() => parseClockMins(takeoffStr), [takeoffStr])
  const [takeoffBad, setTakeoffBad] = useState(false)   // said once the field is left, not while typing
  function commitTakeoff() {
    setTakeoffBad(takeoffMins == null && takeoffStr.trim() !== '')
    if (takeoffMins == null) { setTakeoffTime(null); return }
    // The day chosen before stays, unless it has passed: then today.
    const todayMs = utcDayStart(Date.now())
    const d = takeoffTime && takeoffTime.getTime() >= todayMs ? new Date(takeoffTime) : new Date()
    d.setUTCHours(Math.floor(takeoffMins / 60), takeoffMins % 60, 0, 0)
    // A time more than an hour ago is tomorrow's: planned in the evening, 08:00 stored as today gave this morning's wind.
    if (d.getTime() < Date.now() - 3_600_000) d.setUTCDate(d.getUTCDate() + 1)
    setTakeoffTime(d)
    setTakeoffStr(`${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`)   // also when the time is unchanged
  }
  const moveTakeoffDay = (days: number) => { if (takeoffTime) setTakeoffTime(new Date(shiftTakeoffDay(takeoffTime.getTime(), days))) }

  // Alternate destination
  const [alternate, setAlternate] = useAlternate()
  const [altInput, setAltInput] = useState('')
  const [altError, setAltError] = useState('')
  const [altLoading, setAltLoading] = useState(false)
  async function handleAltSubmit() {
    const token = altInput.trim().toUpperCase()
    if (!token) return
    setAltLoading(true); setAltError('')
    try {
      const lookup = await getAerodromeLookup()
      const match = lookup.get(token)
      if (match) { setAlternate({ icao: token, name: match.name, lng: match.lng, lat: match.lat }); setAltInput('') }
      else setAltError(`Unknown: ${token}`)
    } finally { setAltLoading(false) }
  }

  // Per-leg properties editor (altitude / speed / wind override)
  const [activeLeg, setActiveLeg] = useState<number | null>(null)
  const [ovrAlt, setOvrAlt]   = useState('')
  const [ovrSpd, setOvrSpd]   = useState('')
  const [ovrWDir, setOvrWDir] = useState('')
  const [ovrWSpd, setOvrWSpd] = useState('')
  // 'auto' = no leg wind override (global wind, else forecast); 'manual' = saved leg override.
  const [ovrWindMode, setOvrWindMode] = useState<'auto' | 'manual'>('auto')
  function openLegProps(i: number) {
    const o = legOverrides[i] ?? {}
    setOvrAlt(o.altFt != null ? String(o.altFt) : '')
    setOvrSpd(o.speedKts != null ? String(Math.round(ktsToDisplay(o.speedKts, units.speed))) : '')
    setOvrWDir(o.windDir != null ? String(o.windDir) : '')
    setOvrWSpd(o.windSpd != null ? String(Math.round(ktsToDisplay(o.windSpd, units.speed))) : '')
    setOvrWindMode(o.windDir != null || o.windSpd != null ? 'manual' : 'auto')
    setActiveLeg(i !== activeLeg ? i : null)
  }
  function saveLegProps(i: number) {
    const next: LegOverride = {}
    const alt = parseDecimal(ovrAlt); if (!isNaN(alt)) next.altFt = alt
    const spd = parseDecimal(ovrSpd); if (!isNaN(spd)) next.speedKts = displayToKts(spd, units.speed)
    // Auto wind (forecast/global) is never frozen into the leg — only a manual entry is saved.
    const wd  = ovrWindMode === 'manual' ? parseDecimal(ovrWDir) : NaN; if (!isNaN(wd)) next.windDir = ((Math.round(wd) % 360) + 360) % 360
    const ws  = ovrWindMode === 'manual' ? parseDecimal(ovrWSpd) : NaN; if (!isNaN(ws)) next.windSpd = displayToKts(ws, units.speed)
    setLegOverride(i, next)
    setActiveLeg(null)
  }

  // Cruise IAS — from profile or fallback to 90 kts. Converted to TAS at each leg's altitude below.
  const cruiseIas = profile?.cruiseIas ?? 90
  const cruiseAltFt = profile?.cruiseAltFt || 3500
  const legMsaData = useLegMsa(waypoints, settings.msaMargins)
  const { legMsa, spans: msaSpans, totalNm: msaTotalNm } = legMsaData
  const legPlannedAlt = (i: number) => legOverrides[i]?.altFt ?? cruiseAltFt
  const legIsBelowMsa = (i: number) =>
    msaSpans[i] != null && legBelowMsa(msaSpans[i], msaTotalNm, legPlannedAlt(i), legMsa[i] ?? 0)

  // Forecast wind per leg: leg midpoint, altitude and expected time
  // (takeoff time, or now when unset, plus still-air time flown so far). Per-leg manual
  // wind and the global wind take precedence over it.
  const windQueries = useMemo(
    () => legWindQueries(waypoints, legOverrides, profile, (takeoffTime ?? new Date()).getTime()),
    [waypoints, legOverrides, profile, takeoffTime],
  )
  const { winds: forecastWinds, loading: forecastLoading, error: forecastError, refresh: refreshForecast } =
    useLegForecastWind(windQueries, !wind)

  // Keep the wind fields on the auto wind (global / forecast) until the pilot types an override.
  const activeAutoWind = activeLeg != null ? (wind ? { dirDeg: wind.dirDeg, speedKts: wind.speedKts } : forecastWinds[activeLeg] ?? null) : null
  useEffect(() => {
    if (activeLeg == null || ovrWindMode !== 'auto') return
    setOvrWDir(activeAutoWind ? String(Math.round(activeAutoWind.dirDeg)) : '')
    setOvrWSpd(activeAutoWind ? String(Math.round(ktsToDisplay(activeAutoWind.speedKts, units.speed))) : '')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeLeg, ovrWindMode, activeAutoWind?.dirDeg, activeAutoWind?.speedKts, units.speed])

  // Per-leg summaries — per-leg override (altitude/speed/wind) takes precedence
  // over global wind/cruise TAS, mirroring web's RoutePlan legResults calc.
  const legs = useMemo(() => {
    return waypoints.slice(0, -1).map((from, i) => {
      const to      = waypoints[i + 1]
      const ovr     = legOverrides[i]
      const distNm  = distanceNm(from, to)
      const trueHdg = bearingDeg(from, to)
      const magHdg  = magneticBearingDeg(from, to)
      const tas     = iasToTas(ovr?.speedKts ?? cruiseIas, ovr?.altFt ?? cruiseAltFt)
      const effWind = effectiveLegWind(ovr, wind, forecastWinds[i])
      const effDir  = effWind?.dirDeg
      const effSpd  = effWind?.speedKts
      const hasWind = effDir != null && effSpd != null && effSpd > 0
      const wca     = hasWind ? wcaDeg(trueHdg, effDir!, effSpd!, tas) : 0
      const gs      = hasWind ? groundSpeedKts(tas, trueHdg, { dirDeg: effDir!, speedKts: effSpd! }) : tas
      const eteMins = gs > 0 ? (distNm / gs) * 60 : null
      return { from, to, distNm, magHdg, wca, gs, tas, eteMins, index: i, altFt: ovr?.altFt }
    })
  }, [waypoints, wind, forecastWinds, cruiseIas, cruiseAltFt, legOverrides])

  const totalNm   = legs.reduce((s, l) => s + l.distNm, 0)
  const totalMins = legs.reduce((s, l) => s + (l.eteMins ?? 0), 0)

  // Cumulative ETA per waypoint
  const etas = useMemo(() => {
    if (takeoffMins === null) return null
    const cumMins: number[] = [0]
    for (const leg of legs) {
      cumMins.push(cumMins[cumMins.length - 1] + (leg.eteMins ?? 0))
    }
    return cumMins.map(offset => formatEtaZ(takeoffMins, offset))
  }, [takeoffMins, legs])

  // Fuel plan: one hop per take-off (the route splits at points marked as fuel stops).
  const fuelLegWinds = useMemo(
    // Legs without a manual wind use the global wind, else the forecast (same as the leg table above).
    () => autoLegWinds(waypoints.length - 1, wind, forecastWinds),
    [waypoints.length, wind, forecastWinds],
  )
  const fuelHops = useMemo(() => {
    if (!profile || waypoints.length < 2) return null
    return computeTripFuelPlans(waypoints, legOverrides, profile, fuelLegWinds)
  }, [profile, waypoints, legOverrides, fuelLegWinds])
  const fuelShort = !!fuelHops?.some(h => h.plan.availableFuelL > 0 && h.plan.totalMinFuelL > h.plan.availableFuelL)

  // Wind each aerodrome on the route reports itself (own METAR), for the pre-flight crosswind check.
  const { surfaceWinds, surfaceTempsC, surfaceTafs } = useMemo(() => ownSurfaceConditions(routeWx), [routeWx])

  // Pre-flight check: effective wind per leg (leg override > global > forecast), like the route table.
  // One entry per leg, whatever the forecast has loaded (it is empty while a global wind is set).
  const effectiveLegWinds = useMemo(() => waypoints.slice(0, -1).map((_, i) => effectiveLegWind(legOverrides[i], wind, forecastWinds[i])), [waypoints, forecastWinds, legOverrides, wind])
  // The linked saved route's "check before use" mark (written by an AI assistant): re-read when
  // the route tab opens, which is also after the library sheet saved it.
  const [routeReview, setRouteReview] = useState<AssistantReview | null>(null)
  useEffect(() => {
    let live = true
    if (!activeRouteId) { setRouteReview(null); return }
    void routeDb.get(activeRouteId).then(r => { if (live) setRouteReview(r?.assistantReview ?? null) })
    return () => { live = false }
  }, [activeRouteId, segment, waypoints])
  const preflight = usePreflightCheck({
    msa: legMsaData, legOverrides, aircraft: profile, aircraftId: selectedId,
    legWinds: effectiveLegWinds, windsLoading: forecastLoading, takeoffTime, enabled: segment === 'route',
    surfaceWinds,
    surfaceTempsC,
    surfaceTafs,
    routeReview,
  })
  // Projected onto the route the warnings were computed for, not the live one.
  const showWarningOnMap = (w: { focusNm?: number }) => {
    if (w.focusNm == null) return
    const pt = coordinateAlongRouteNm(preflight.waypoints, w.focusNm)
    focusMap(pt.lat, pt.lng, 12)
    navigation.navigate('Map' as never)
  }

  // ── Actions ──────────────────────────────────────────────────────────────
  const handleRemove = (index: number) => removeWaypoint(index)

  // Close the working route (the saved copy stays in the library). Asks
  // first when it differs from its saved copy (or was never saved), like
  // loading another route does: the unsaved edits would be lost.
  const handleClear = async () => {
    if (waypoints.length === 0) return
    const saved = activeRouteId ? (await routeDb.getAll()).find(r => r.id === activeRouteId) : undefined
    const dirty = isRouteDirty(
      { waypoints, legOverrides, aircraftId: selectedId ?? '' },
      saved ? { waypoints: saved.waypoints, legOverrides: saved.legOverrides ?? [], aircraftId: saved.aircraftId ?? '' } : undefined,
    )
    if (!dirty) { clearRoute(); return }
    Alert.alert(
      'Close route?',
      saved ? `Unsaved changes to "${saved.name}" will be lost.` : 'This route has not been saved and will be lost.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Close without saving', style: 'destructive', onPress: () => clearRoute() },
      ],
    )
  }

  const handleExportGpx = async () => {
    if (waypoints.length < 2) return
    try {
      await Share.share({ title: 'route.gpx', message: routeToGpx(waypoints, 'Route') })
    } catch { /* user cancelled */ }
  }

  const handleImportRouteGpx = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({ type: ['application/gpx+xml', '*/*'], copyToCacheDirectory: true })
      if (res.canceled || !res.assets?.[0]) return
      const text = await new FileSystem.File(res.assets[0].uri).text()
      const { waypoints: wps } = gpxToRoute(text)
      if (wps.length === 0) throw new Error('No waypoints found in GPX file')
      setWaypoints(wps, wps.map(() => ({})))
    } catch { /* invalid GPX — ignore silently */ }
  }

  const handleExportWaypointsGpx = async () => {
    if (userWaypoints.length === 0) return
    try {
      await Share.share({ title: 'user-waypoints.gpx', message: waypointsToGpx(userWaypoints) })
    } catch { /* user cancelled */ }
  }

  const handleImportWaypointsGpx = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({ type: ['application/gpx+xml', '*/*'], copyToCacheDirectory: true })
      if (res.canceled || !res.assets?.[0]) return
      const text = await new FileSystem.File(res.assets[0].uri).text()
      const imported = gpxToWaypoints(text)
      for (const wp of imported) {
        saveWaypoint({ id: Crypto.randomUUID(), name: wp.name, lat: wp.lat, lng: wp.lng, folder: wp.folder ?? '', updatedAt: Date.now() })
      }
    } catch { /* invalid GPX — ignore silently */ }
  }

  const handleSaveWaypoint = () => {
    const lat = parseDegrees(wpLat, 90), lng = parseDegrees(wpLng, 180)
    if (lat == null || lng == null) { Alert.alert('Position not understood', 'Latitude and longitude in decimal degrees, e.g. 59.3544 and 17.9417.'); return }
    if (!wpName.trim()) return
    saveWaypoint({
      id:        Crypto.randomUUID(),
      name:      wpName.trim(),
      lat, lng,
      folder:    wpFolder.trim(),
      updatedAt: Date.now(),
    })
    setWpName(''); setWpFolder(''); setWpLat(''); setWpLng(''); setSavingWp(false)
  }

  // The native app is sign-in only; the server decides whether this account is offered the assistant.
  const assistantUrl = useAssistantMcpUrl(true)
  const [assistantHelpOpen, setAssistantHelpOpen] = useState(false)
  // Standard native header: back button + title come from the navigator; the
  // route actions live in its right slot.
  React.useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: segment === 'waypoints' || segment === 'logs' ? () => (
        <View style={styles.headerActions}>
          {segment === 'waypoints' && assistantUrl && (
            <TouchableOpacity onPress={() => setAssistantHelpOpen(true)} testID="places-assistant-help" accessibilityLabel="Use your AI assistant" style={styles.moreBtn} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <AppIcon name="sparkles" size={Platform.OS === 'ios' ? 22 : 14} color={Platform.OS === 'ios' ? theme.textPrimary : theme.accentBlue} />
            </TouchableOpacity>
          )}
          <TouchableOpacity onPress={() => setSectionMenuOpen(true)} testID="section-more-open" accessibilityLabel={segment === 'logs' ? 'Flight log actions' : 'Places actions'} style={styles.moreBtn} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <AppIcon name="more" size={Platform.OS === 'ios' ? 22 : 14} color={Platform.OS === 'ios' ? theme.textPrimary : theme.accentBlue} />
          </TouchableOpacity>
        </View>
      ) : segment === 'route' ? () => (
        <View style={styles.headerActions}>
            {assistantUrl && (
              <TouchableOpacity onPress={() => setAssistantHelpOpen(true)} testID="plan-assistant-help" accessibilityLabel="Use your AI assistant" style={styles.moreBtn} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                <AppIcon name="sparkles" size={Platform.OS === 'ios' ? 22 : 14} color={Platform.OS === 'ios' ? theme.textPrimary : theme.accentBlue} />
              </TouchableOpacity>
            )}
            {/* Overflow menu -- Route Library / Export / Import / Reverse /
                Close route. There is no Active/Inactive switch: the route
                on screen is the one working route; one not wanted is closed. */}
            <TouchableOpacity onPress={() => setMoreMenuOpen(true)} testID="plan-more-open" style={styles.moreBtn} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <AppIcon name="more" size={Platform.OS === 'ios' ? 22 : 14} color={Platform.OS === 'ios' ? theme.textPrimary : theme.accentBlue} />
            </TouchableOpacity>
        </View>
      ) : undefined,
    })
  })

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <View style={[styles.container, { paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]}>
      {assistantUrl && <AssistantHelpModal visible={assistantHelpOpen} topic={segment === 'waypoints' ? 'places' : 'route'} mcpUrl={assistantUrl} onClose={() => setAssistantHelpOpen(false)} />}
      {segment === 'route' && (
        <RouteLibrarySheet
          waypoints={waypoints}
          legOverrides={legOverrides}
          aircraftId={selectedId ?? ''}
          aircraftProfiles={profiles}
          activeRouteId={activeRouteId}
          onActiveRouteIdChange={setActiveRouteId}
          syncState={syncState}
          onLoad={(route) => {
            setWaypoints(route.waypoints, route.legOverrides)
            // Only switch the active aircraft when the loaded route actually
            // has one stored — an empty aircraftId means "not recorded", not
            // "explicitly none", so keep whatever's currently selected
            // (mirrors web's MapView.tsx onLoadRoute behaviour).
            if (route.aircraftId) setSelectedId(route.aircraftId)
          }}
          onPush={notifyRouteChanged}
          onDelete={deleteRoute}
          onRefreshCloud={pullRoutes}
          open={libraryOpen}
          onOpenChange={setLibraryOpen}
          hideTrigger
        />
      )}

      <NativeSheet
        isPresented={moreMenuOpen}
        onDismiss={() => setMoreMenuOpen(false)}
        title="Route actions"
        testID="plan-more-sheet"
      >
        <TouchableOpacity
          style={styles.moreMenuItem}
          onPress={() => { setMoreMenuOpen(false); setLibraryOpen(true) }}
          testID="plan-open-library"
        >
          <AppIcon name="folder" size={16} color={theme.textSecondary} />
          <Text style={styles.moreMenuItemTxt}>Route Library…</Text>
        </TouchableOpacity>
        {waypoints.length >= 2 && (
          <TouchableOpacity
            style={[styles.moreMenuItem, !profile && { opacity: 0.5 }]}
            disabled={!profile}
            onPress={() => { setMoreMenuOpen(false); setFplOpen(true) }}
            testID="plan-open-fpl"
          >
            <AppIcon name="route" size={16} color={theme.textSecondary} />
            <Text style={styles.moreMenuItemTxt}>Export ICAO flight plan…{profile ? '' : ' (select an aircraft)'}</Text>
          </TouchableOpacity>
        )}
        {waypoints.length >= 2 && (
          <TouchableOpacity
            style={styles.moreMenuItem}
            onPress={() => { setMoreMenuOpen(false); handleExportGpx() }}
          >
            <AppIcon name="download" size={16} color={theme.textSecondary} />
            <Text style={styles.moreMenuItemTxt}>Export GPX</Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity
          style={styles.moreMenuItem}
          onPress={() => { setMoreMenuOpen(false); handleImportRouteGpx() }}
        >
          <AppIcon name="cloudUpload" size={16} color={theme.textSecondary} />
          <Text style={styles.moreMenuItemTxt}>Import GPX</Text>
        </TouchableOpacity>
        {waypoints.length >= 2 && (
          <TouchableOpacity
            style={styles.moreMenuItem}
            onPress={() => { setMoreMenuOpen(false); reverseRoute() }}
          >
            <AppIcon name="swapVertical" size={16} color={theme.textSecondary} />
            <Text style={styles.moreMenuItemTxt}>Reverse Route</Text>
          </TouchableOpacity>
        )}
        {waypoints.length > 0 && (
          <TouchableOpacity
            style={styles.moreMenuItem}
            onPress={() => { setMoreMenuOpen(false); void handleClear() }}
          >
            <AppIcon name="closeCircle" size={16} color={theme.textSecondary} />
            <Text style={styles.moreMenuItemTxt}>Close route</Text>
          </TouchableOpacity>
        )}
      </NativeSheet>

      <NativeSheet
        isPresented={sectionMenuOpen && (segment === 'waypoints' || segment === 'logs')}
        onDismiss={() => setSectionMenuOpen(false)}
        title={segment === 'logs' ? 'Flight log actions' : 'Places actions'}
        testID="section-more-sheet"
      >
        <TouchableOpacity
          style={styles.moreMenuItem}
          onPress={() => { setSectionMenuOpen(false); if (segment === 'logs') void handleImportLog(); else handleImportWaypointsGpx() }}
          testID="section-import-gpx"
        >
          <AppIcon name="cloudUpload" size={16} color={theme.textSecondary} />
          <Text style={styles.moreMenuItemTxt}>Import GPX</Text>
        </TouchableOpacity>
        {segment === 'waypoints' && userWaypoints.length > 0 && (
          <TouchableOpacity
            style={styles.moreMenuItem}
            onPress={() => { setSectionMenuOpen(false); handleExportWaypointsGpx() }}
            testID="section-export-gpx"
          >
            <AppIcon name="download" size={16} color={theme.textSecondary} />
            <Text style={styles.moreMenuItemTxt}>Export GPX</Text>
          </TouchableOpacity>
        )}
      </NativeSheet>

      {/* Segmented sub-nav */}
      <View style={[styles.segmentRow, { paddingRight: insets.railRight }]}>
        {SEGMENTS.map(s => (
          <TouchableOpacity
            key={s.key}
            style={[styles.segmentBtn, segment === s.key && styles.segmentBtnActive]}
            onPress={() => setSegment(s.key)}
          >
            {s.key === 'route' ? (
              <AppIcon name="route" size={18} color={segment === s.key ? theme.accentBlue : theme.textMuted} />
            ) : (
              <AppIcon name={s.icon} size={18} color={segment === s.key ? theme.accentBlue : theme.textMuted} />
            )}
            <Text style={[styles.segmentTxt, segment === s.key && styles.segmentTxtActive]}>{s.label}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {segment === 'route' && (
      <ScrollView showsVerticalScrollIndicator={false}>

        {/* ── Planning inputs ─────────────────────────────────────── */}
        {waypoints.length >= 2 && (
          <View style={styles.inputsCard}>
            {/* Wind */}
            <View style={styles.inputRow}>
              <Text style={styles.inputLabel}>Wind</Text>
              <View style={styles.windInputs}>
                <TextInput
                  style={styles.numberInput}
                  value={windDir}
                  onChangeText={setWindDir}
                  onBlur={commitWind}
                  placeholder="Dir°"
                  placeholderTextColor={theme.textFaint}
                  keyboardType="numeric"
                  maxLength={3}
                />
                <Text style={styles.inputSep}>/</Text>
                <TextInput
                  style={styles.numberInput}
                  value={windSpd}
                  onChangeText={setWindSpd}
                  onBlur={commitWind}
                  placeholder={speedLabel(units.speed)}
                  placeholderTextColor={theme.textFaint}
                  keyboardType="numeric"
                  maxLength={3}
                />
                {!wind && (
                  <TouchableOpacity onPress={refreshForecast}>
                    <Text style={styles.clearBtn}>{forecastLoading ? 'FCST …' : forecastError ? 'no FCST ↻' : 'FCST ↻'}</Text>
                  </TouchableOpacity>
                )}
              </View>
            </View>

            {/* Takeoff time */}
            <View style={styles.inputRow}>
              <Text style={styles.inputLabel}>Takeoff (UTC)</Text>
              <TextInput
                style={styles.numberInput}
                value={takeoffStr}
                onChangeText={(t) => { setTakeoffStr(t); setTakeoffBad(false) }}
                onBlur={commitTakeoff}
                accessibilityLabel="Takeoff time in UTC, hours and minutes"
                placeholder="HHMM"
                placeholderTextColor={theme.textFaint}
                keyboardType="numeric"
                maxLength={5}
              />
              {takeoffBad && <Text style={styles.takeoffBad} accessibilityRole="alert">Not a time: type e.g. 1830</Text>}
            </View>
            {/* The day on a line of its own: beside the time its "later" arrow was off the screen on phones. */}
            {takeoffTime && takeoffMins !== null && (
              <View style={styles.inputRow}>
                <Text style={styles.inputLabel}>Takeoff day</Text>
                <TouchableOpacity onPress={() => moveTakeoffDay(-1)} hitSlop={10} style={styles.dayBtn} accessibilityRole="button" accessibilityLabel="Takeoff one day earlier">
                  <Text style={styles.dayBtnTxt}>◀</Text>
                </TouchableOpacity>
                <Text style={styles.dayTxt} testID="takeoff-day">{fmtUtcDay(takeoffTime.getTime())}{takeoffTime.getTime() < Date.now() ? ' (past)' : ''}</Text>
                <TouchableOpacity onPress={() => moveTakeoffDay(1)} hitSlop={10} style={styles.dayBtn} accessibilityRole="button" accessibilityLabel="Takeoff one day later">
                  <Text style={styles.dayBtnTxt}>▶</Text>
                </TouchableOpacity>
              </View>
            )}

            {/* Alternate destination */}
            <View style={styles.inputRow}>
              <Text style={styles.inputLabel}>Alternate</Text>
              {alternate ? (
                <View style={styles.windInputs}>
                  <Text style={styles.altSetTxt}>{alternate.icao}</Text>
                  <TouchableOpacity onPress={() => setAlternate(null)}>
                    <Text style={styles.clearBtn}>✕</Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <View style={styles.windInputs}>
                  <TextInput
                    style={styles.numberInput}
                    value={altInput}
                    onChangeText={(t) => { setAltInput(t.toUpperCase()); setAltError('') }}
                    placeholder="ICAO"
                    placeholderTextColor={theme.textFaint}
                    autoCapitalize="characters"
                    maxLength={6}
                  />
                  <TouchableOpacity onPress={handleAltSubmit} style={styles.headerBtn} disabled={altLoading || !altInput.trim()}>
                    <Text style={styles.headerBtnTxt}>{altLoading ? '…' : 'Set'}</Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
            {altError !== '' && <Text style={styles.legWca}>{altError}</Text>}
          </View>
        )}

        {/* ── Empty state ─────────────────────────────────────────── */}
        {waypoints.length === 0 && (
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>No route points</Text>
            <Text style={styles.emptyBody}>
              Long-press the map or tap aerodromes, navaids, and waypoints on the map to build a route.
            </Text>
          </View>
        )}

        {/* ── Waypoint / leg list ─────────────────────────────────── */}
        {waypoints.map((wp, index) => {
          const leg = index < legs.length ? legs[index] : null
          const eta = etas?.[index] ?? null
          const hasOverride = !!(legOverrides[index]?.altFt || legOverrides[index]?.speedKts || legOverrides[index]?.windDir || legOverrides[index]?.windSpd)
          return (
            <View key={index}>
              <View style={styles.wpRow}>
                <View style={styles.reorderCol}>
                  <TouchableOpacity disabled={index === 0} onPress={() => moveWaypoint(index, index - 1)}>
                    <AppIcon name="chevronUp" size={14} color={index === 0 ? theme.textFaint : theme.textMuted} />
                  </TouchableOpacity>
                  <TouchableOpacity disabled={index === waypoints.length - 1} onPress={() => moveWaypoint(index, index + 1)}>
                    <AppIcon name="chevronDown" size={14} color={index === waypoints.length - 1 ? theme.textFaint : theme.textMuted} />
                  </TouchableOpacity>
                </View>
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{index + 1}</Text>
                </View>
                <View style={styles.wpInfo}>
                  <Text style={styles.wpName}>
                    {wp.name ?? `${wp.lat.toFixed(3)}°N`}
                    {wp.name && tafWarnIcaos.includes(wp.name) ? <Text style={styles.wpTafWarn}>{' \u26a0'}</Text> : null}
                  </Text>
                  {eta && <Text style={styles.wpEta}>{eta}</Text>}
                  {wp.note ? <Text style={styles.wpNote} numberOfLines={1}>📌 {wp.note}</Text> : null}
                  {wp.fuelStop && index > 0 && index < waypoints.length - 1 ? (
                    <Text style={styles.wpFuelStop}>FUEL STOP · land and refuel</Text>
                  ) : null}
                </View>
                <TouchableOpacity style={styles.removeBtn} onPress={() => handleRemove(index)}>
                  <Text style={styles.removeBtnText}>✕</Text>
                </TouchableOpacity>
              </View>
              {leg && (
                <TouchableOpacity
                  style={[styles.legCol, hasOverride && styles.legColSet]}
                  onPress={() => openLegProps(index)}
                  accessibilityLabel={`Edit leg ${index + 1} properties`}
                >
                  <AppIcon name="arrowDown" size={14} color={hasOverride ? theme.accentBlue : theme.textFaint} />
                  <View style={styles.legStats}>
                    <Text style={styles.legDist}>
                      {nmToDisplay(leg.distNm, units.distance).toFixed(1)} {distLabel(units.distance)}
                    </Text>
                    <Text style={[styles.legHdg, hasOverride && styles.legHdgSet]}>{Math.round(leg.magHdg).toString().padStart(3, '0')}°M</Text>
                    {leg.eteMins != null && <Text style={styles.legEte}>{formatDurationHm(leg.eteMins)}</Text>}
                    {leg.altFt != null && <Text style={[styles.legWca, legIsBelowMsa(index) && styles.legMsaWarn]}>{Math.round(leg.altFt)} ft</Text>}
                    {(legMsa[index] ?? 0) > 0 && (
                      <Text style={[styles.legWca, legIsBelowMsa(index) && styles.legMsaWarn]}>MSA {legMsa[index].toLocaleString('en-US')}</Text>
                    )}
                    <Text style={styles.legWca}>TAS {Math.round(ktsToDisplay(leg.tas, units.speed))}</Text>
                    {Math.abs(leg.wca) >= 1 && (
                      <Text style={styles.legWca}>WCA {leg.wca > 0 ? '+' : ''}{Math.round(leg.wca)}°</Text>
                    )}
                  </View>
                  <AppIcon name="edit" size={14} color={hasOverride ? theme.accentBlue : theme.textFaint} />
                </TouchableOpacity>
              )}
              {activeLeg === index && leg && (
                <View style={styles.legPropsPanel}>
                  <Text style={styles.cardTitle}>Leg {index + 1}: override</Text>
                  <View style={styles.windInputs}>
                    <TextInput style={styles.numberInput} value={ovrAlt} onChangeText={setOvrAlt} placeholder="Alt ft" placeholderTextColor={theme.textFaint} keyboardType="numeric" />
                    <TextInput style={styles.numberInput} value={ovrSpd} onChangeText={setOvrSpd} placeholder={`IAS ${speedLabel(units.speed)}`} placeholderTextColor={theme.textFaint} keyboardType="numeric" />
                  </View>
                  <View style={styles.windInputs}>
                    <TextInput style={styles.numberInput} value={ovrWDir} onChangeText={(t) => { setOvrWindMode('manual'); setOvrWDir(t) }} placeholder="Wind Dir°" placeholderTextColor={theme.textFaint} keyboardType="numeric" />
                    <TextInput style={styles.numberInput} value={ovrWSpd} onChangeText={(t) => { setOvrWindMode('manual'); setOvrWSpd(t) }} placeholder={`Wind ${speedLabel(units.speed)}`} placeholderTextColor={theme.textFaint} keyboardType="numeric" />
                  </View>
                  {(legMsa[index] ?? 0) > 0 && (() => {
                    const planned = parseDecimal(ovrAlt)
                    const alt = isNaN(planned) ? cruiseAltFt : planned
                    const below = msaSpans[index] != null && legMsaApplies(msaSpans[index], msaTotalNm) && alt < legMsa[index]
                    return (
                      <View style={styles.saveRowActions}>
                        <Text style={[styles.inputLabel, below && styles.legMsaWarn]}>
                          MSA {legMsa[index].toLocaleString('en-US')} ft{below ? ' — planned level is below it' : ''}
                        </Text>
                        {below && (
                          <TouchableOpacity onPress={() => setOvrAlt(String(legMsa[index]))}>
                            <Text style={styles.clearBtn}>Raise to MSA</Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    )
                  })()}
                  <View style={styles.saveRowActions}>
                    <Text style={styles.inputLabel}>
                      {ovrWindMode === 'manual' ? 'Wind: manual' : wind ? 'Wind: global' : forecastWinds[index] ? 'Wind: forecast' : forecastLoading ? 'Wind: loading…' : 'Wind: no forecast'}
                    </Text>
                    {ovrWindMode === 'manual' && (
                      <TouchableOpacity onPress={() => setOvrWindMode('auto')}>
                        <Text style={styles.clearBtn}>Reset to {wind ? 'global' : 'forecast'}</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                  {index + 1 < waypoints.length - 1 && (
                    <TouchableOpacity
                      style={styles.fuelStopToggle}
                      onPress={() => replaceRoute(setFuelStop(waypoints, index + 1, !waypoints[index + 1]?.fuelStop), legOverrides)}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: !!waypoints[index + 1]?.fuelStop }}
                    >
                      <Text style={styles.inputLabel}>
                        {waypoints[index + 1]?.fuelStop ? '☑' : '☐'} Land and refuel at {waypoints[index + 1]?.name ?? `point ${index + 2}`}
                      </Text>
                    </TouchableOpacity>
                  )}
                  <View style={styles.saveRowActions}>
                    <TouchableOpacity style={styles.saveConfirm} onPress={() => saveLegProps(index)}>
                      <Text style={styles.saveConfirmTxt}>Save</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => setActiveLeg(null)}>
                      <Text style={styles.clearBtn}>Cancel</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              )}
              {index < waypoints.length - 1 && <View style={styles.separator} />}
            </View>
          )
        })}

        {/* ── Totals ──────────────────────────────────────────────── */}
        {waypoints.length >= 2 && (
          <View style={styles.totalsCard}>
            <Row label="Distance" value={`${nmToDisplay(totalNm, units.distance).toFixed(1)} ${distLabel(units.distance)}`} />
            {totalMins > 0 && <Row label="Total ETE" value={formatDurationHm(totalMins)} />}
            {etas && takeoffMins !== null && (
              <Row label="ETA dest" value={formatEtaZ(takeoffMins, totalMins)} accent />
            )}
          </View>
        )}

        {/* ── Pre-flight check ────────────────────────────────────── */}
        {waypoints.length >= 2 && (
          <PreflightCheckCard
            warnings={preflight.warnings}
            prompts={preflight.prompts}
            loading={preflight.loading}
            notamPeriod={preflight.notamPeriod}
            onShowOnMap={showWarningOnMap}
            onRaiseLeg={(i, altFt) => setLegOverride(i, { ...(legOverrides[i] ?? {}), altFt })}
            onOpenOfflineData={(countries) => (navigation as unknown as { navigate: (n: string, p: object) => void }).navigate('OfflineData', { add: countries })}
          />
        )}

        {/* ── Fuel plan ───────────────────────────────────────────── */}
        {fuelHops && profile && (
          <View style={styles.fuelCard}>
            <Text style={styles.cardTitle}>Fuel Plan</Text>
            {fuelHops.map((h, k) => {
              const fp = h.plan
              return (
                <View key={`${h.fromIdx}-${h.toIdx}`}>
                  {fuelHops.length > 1 && (
                    <Text style={styles.fuelHopTitle}>
                      Hop {k + 1}: {waypoints[h.fromIdx]?.name ?? `WP${h.fromIdx + 1}`} → {waypoints[h.toIdx]?.name ?? `WP${h.toIdx + 1}`}{h.toIdx < waypoints.length - 1 ? ' · refuel' : ''}
                    </Text>
                  )}
                  {(fp.legsWithoutSpeed ?? 0) > 0 && (
                    <Text style={styles.fuelEstimate}>
                      Estimate: {fp.legsWithoutSpeed} leg{fp.legsWithoutSpeed === 1 ? ' has' : 's have'} no speed and {fp.legsWithoutSpeed === 1 ? 'is' : 'are'} counted at the average of the other legs. Set a cruise speed in the aircraft profile or for each leg.
                    </Text>
                  )}
                  <Row label="Taxi"         value={`${fp.taxiFuelL.toFixed(1)} L`} />
                  <Row label="Enroute"      value={`${fp.enrouteFuelL.toFixed(1)} L`} />
                  <Row label="Contingency"  value={`${fp.contingencyFuelL.toFixed(1)} L  (${fp.contingencyPct}%)`} />
                  <Row label="Reserve"      value={`${(fp.holdingFuelL + fp.diversionFuelL + fp.landingFuelL).toFixed(1)} L`} />
                  {fp.finalReserveMin > 0 && (
                    <Row label={`Final reserve (${fp.finalReserveMin} min)`} value={`${fp.finalReserveFuelL.toFixed(1)} L`} />
                  )}
                  <View style={styles.fuelDivider} />
                  <Row label="Total required" value={`${fp.totalMinFuelL.toFixed(1)} L`} accent bold />
                  {fp.availableFuelL > 0 && (
                    <Row
                      label="Available"
                      value={`${fp.availableFuelL.toFixed(1)} L`}
                      accent={fp.availableFuelL >= fp.totalMinFuelL}
                      warn={fp.availableFuelL < fp.totalMinFuelL}
                    />
                  )}
                  {fp.unusableFuelL > 0 && <Row label="Unusable (not in available)" value={`${fp.unusableFuelL.toFixed(1)} L`} />}
                </View>
              )
            })}
            {fuelShort && (
              <FuelStopSuggest
                waypoints={waypoints}
                legOverrides={legOverrides}
                aircraft={profile}
                legWinds={fuelLegWinds}
                onApply={(wps, ovr) => replaceRoute(wps, ovr)}
              />
            )}
          </View>
        )}

        <View style={{ height: 32 }} />
      </ScrollView>
      )}

      {segment === 'aircraft' && (
        <ScrollView
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ padding: scaledTheme.space3 }}
          refreshControl={<RefreshControl refreshing={aircraftRefreshing} onRefresh={handleAircraftRefresh} tintColor={theme.accentBlue} />}
        >
          <TouchableOpacity style={styles.saveBtn} onPress={openNewAircraft}>
            <AppIcon name="addCircle" size={14} color={theme.accentBlue} />
            <Text style={styles.saveBtnTxt}>Add Aircraft…</Text>
          </TouchableOpacity>
          <View style={{ height: scaledTheme.space2 }} />
          {profiles.length === 0 ? (
            <View style={styles.empty}>
              <Text style={styles.emptyTitle}>No aircraft profiles</Text>
              <Text style={styles.emptyBody}>
                Add an aircraft above, or sign in to sync profiles created on the web app.
              </Text>
            </View>
          ) : (
            profiles.map(p => {
              const active = p.id === selectedId
              return (
                <View key={p.id} style={[styles.aircraftRow, active && styles.aircraftRowActive]}>
                  <TouchableOpacity style={styles.aircraftInfo} onPress={() => setSelectedId(active ? null : p.id)}>
                    <Text style={styles.aircraftName}>
                      {p.registration || p.name} <Text style={styles.categoryBadge}>{p.category ?? 'SEP'}</Text>
                    </Text>
                    <Text style={styles.aircraftMeta}>
                      {p.icaoType} · {p.cruiseIas} kt{p.category !== 'GLIDER' ? ` · ${p.fuelBurnLhr.toFixed(1)} L/hr` : ''}
                    </Text>
                    {p.assistantReview && (
                      <Text style={styles.aircraftReview}>Check before use · {assistantReviewLabel(p.assistantReview)}</Text>
                    )}
                    <SyncRefusedNote row={refusedAircraft.get(p.id)} />
                  </TouchableOpacity>
                  <View style={styles.aircraftActions}>
                    {active && <AppIcon name="checkCircleFilled" size={16} color={theme.accentBlue} style={{ marginRight: 4 }} />}
                    {aircraftDeleteId === p.id ? (
                      <>
                        <TouchableOpacity style={styles.removeBtn} onPress={() => handleDeleteAircraft(p.id)}>
                          <AppIcon name="check" size={16} color={theme.statusDanger} />
                        </TouchableOpacity>
                        <TouchableOpacity style={styles.removeBtn} onPress={() => setAircraftDeleteId(null)}>
                          <AppIcon name="close" size={16} color={theme.textMuted} />
                        </TouchableOpacity>
                      </>
                    ) : (
                      <>
                        <TouchableOpacity style={styles.removeBtn} onPress={() => openEditAircraft(p)}>
                          <AppIcon name="edit" size={14} color={theme.textMuted} />
                        </TouchableOpacity>
                        <TouchableOpacity style={styles.removeBtn} onPress={() => handleDuplicateAircraft(p)}>
                          <AppIcon name="copy" size={14} color={theme.textMuted} />
                        </TouchableOpacity>
                        <TouchableOpacity style={styles.removeBtn} onPress={() => setAircraftDeleteId(p.id)}>
                          <AppIcon name="trash" size={14} color={theme.statusDanger} />
                        </TouchableOpacity>
                      </>
                    )}
                  </View>
                </View>
              )
            })
          )}
        </ScrollView>
      )}

      {profile && fplOpen && (
        <FlightPlanSheet
          visible={fplOpen}
          onClose={() => setFplOpen(false)}
          waypoints={waypoints}
          legOverrides={legOverrides}
          aircraft={profile}
          legWinds={effectiveLegWinds}
          takeoffTime={takeoffTime}
          alternateIcao={alternate?.icao}
          accountName={authState.status === 'authenticated' ? authState.user.name ?? undefined : undefined}
          onSaveAircraft={pushAircraft}
        />
      )}

      <AircraftEditSheet
        profile={aircraftEdit}
        visible={aircraftEditOpen}
        onClose={() => setAircraftEditOpen(false)}
        onSave={handleSaveAircraft}
      />

      {segment === 'waypoints' && (
        <ScrollView
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: scaledTheme.space3, paddingBottom: scaledTheme.space3 + kbHeight }}
          refreshControl={<RefreshControl refreshing={waypointsRefreshing} onRefresh={handleWaypointsRefresh} tintColor={theme.accentBlue} />}
        >
          <View style={styles.saveSection}>
            {!savingWp ? (
              <View style={{ gap: scaledTheme.space2 }}>
                <Text style={styles.emptyBody}>
                  Tip: long-press anywhere on the map to save that point as a place.
                </Text>
                <TouchableOpacity style={styles.saveBtn} onPress={() => setSavingWp(true)}>
                  <AppIcon name="addCircle" size={14} color={theme.accentBlue} />
                  <Text style={styles.saveBtnTxt}>Enter coordinates manually…</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <View style={{ gap: scaledTheme.space2 }}>
                <TextInput
                  style={styles.numberInput}
                  value={wpName}
                  onChangeText={setWpName}
                  placeholder="Name"
                  placeholderTextColor={theme.textFaint}
                  autoFocus
                />
                <View style={styles.windInputs}>
                  <TextInput
                    style={styles.numberInput}
                    value={wpLat}
                    onChangeText={setWpLat}
                    placeholder="Lat"
                    placeholderTextColor={theme.textFaint}
                    keyboardType="numbers-and-punctuation"
                  />
                  <TextInput
                    style={styles.numberInput}
                    value={wpLng}
                    onChangeText={setWpLng}
                    placeholder="Lng"
                    placeholderTextColor={theme.textFaint}
                    keyboardType="numbers-and-punctuation"
                  />
                </View>
                <TextInput
                  style={styles.numberInput}
                  value={wpFolder}
                  onChangeText={setWpFolder}
                  placeholder="Folder (optional)"
                  placeholderTextColor={theme.textFaint}
                />
                <Text style={styles.inputHint}>
                  Tip: long-press a point on the map to read its coordinates and save it.
                </Text>
                <View style={styles.saveRowActions}>
                  <TouchableOpacity style={styles.saveConfirm} onPress={handleSaveWaypoint}>
                    <Text style={styles.saveConfirmTxt}>Save</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => setSavingWp(false)}>
                    <Text style={styles.clearBtn}>Cancel</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </View>

          {userWaypoints.length > 0 && (
            <ClearableTextInput
              style={[styles.numberInput, { marginBottom: scaledTheme.space2 }]}
              value={placeQuery}
              onChangeText={setPlaceQuery}
              placeholder="Search places or folders"
              placeholderTextColor={theme.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
            />
          )}
          {userWaypoints.length === 0 ? (
            <View style={styles.empty}>
              <Text style={styles.emptyTitle}>No saved places</Text>
              <Text style={styles.emptyBody}>Save places to reuse across routes and devices.</Text>
            </View>
          ) : placeGroups.length === 0 ? (
            <View style={styles.empty}>
              <Text style={styles.emptyBody}>No places match “{placeQuery}”.</Text>
            </View>
          ) : (
            placeGroups.map(g => (
              <View key={g.folder || '__none'}>
                {(placeGroups.length > 1 || g.folder) && (
                  <View style={styles.placeFolderHdr}>
                    <AppIcon name="folder" size={13} color={theme.textMuted} />
                    <Text style={styles.placeFolderTxt}>{g.folder || 'Unfiled'}</Text>
                    <Text style={styles.placeFolderCount}>{g.items.length}</Text>
                  </View>
                )}
                {g.items.map((wp: UserWaypointDocType) => {
                  const open = openPlaceId === wp.id
                  const editing = editPlaceId === wp.id
                  return (
                    <View key={wp.id} style={[styles.placeCard, open && styles.aircraftRowActive]}>
                      <TouchableOpacity
                        style={styles.placeHead}
                        onPress={() => { setOpenPlaceId(open ? null : wp.id); setEditPlaceId(null); setDelPlaceId(null); setInsertPlaceId(null) }}
                      >
                        <AppIcon name="bookmarkFilled" size={16} color={theme.accentYellow} />
                        <View style={styles.aircraftInfo}>
                          <Text style={styles.aircraftName}>{wp.name}</Text>
                          <Text style={styles.aircraftMeta}>{wp.lat.toFixed(4)}, {wp.lng.toFixed(4)}</Text>
                        </View>
                        <AppIcon name={open ? 'chevronUp' : 'chevronDown'} size={14} color={theme.textMuted} />
                      </TouchableOpacity>
                      {open && !editing && (
                        <View style={styles.placeActions}>
                          <TouchableOpacity style={styles.placeAction} onPress={() => appendToRoute(wp)}>
                            <AppIcon name="addCircle" size={15} color={theme.accentBlue} />
                            <Text style={styles.placeActionTxt}>Add to route</Text>
                          </TouchableOpacity>
                          {waypoints.length > 0 && (
                            <TouchableOpacity style={styles.placeAction} onPress={() => setInsertPlaceId(insertPlaceId === wp.id ? null : wp.id)}>
                              <AppIcon name="turnRight" size={15} color={theme.accentBlue} />
                              <Text style={styles.placeActionTxt}>Insert into route…</Text>
                            </TouchableOpacity>
                          )}
                          {insertPlaceId === wp.id && (
                            <View style={[styles.placeChips, { paddingHorizontal: scaledTheme.space3, paddingBottom: scaledTheme.space2 }]}>
                              <TouchableOpacity style={styles.placeChip} onPress={() => insertIntoRoute(wp, -1)}>
                                <Text style={styles.placeChipTxt}>At start</Text>
                              </TouchableOpacity>
                              {waypoints.map((r, i) => (
                                <TouchableOpacity key={i} style={styles.placeChip} onPress={() => insertIntoRoute(wp, i)}>
                                  <Text style={styles.placeChipTxt}>After {i + 1}{r.name ? ` · ${r.name}` : ''}</Text>
                                </TouchableOpacity>
                              ))}
                            </View>
                          )}
                          <TouchableOpacity style={styles.placeAction} onPress={() => startRouteAt(wp)}>
                            <AppIcon name="route" size={15} color={theme.accentBlue} />
                            <Text style={styles.placeActionTxt}>New route from here</Text>
                          </TouchableOpacity>
                          <TouchableOpacity style={styles.placeAction} onPress={() => showPlaceOnMap(wp)}>
                            <AppIcon name="map" size={15} color={theme.accentBlue} />
                            <Text style={styles.placeActionTxt}>Show on map</Text>
                          </TouchableOpacity>
                          <TouchableOpacity style={styles.placeAction} onPress={() => beginEditPlace(wp)}>
                            <AppIcon name="edit" size={15} color={theme.accentBlue} />
                            <Text style={styles.placeActionTxt}>Edit</Text>
                          </TouchableOpacity>
                          {delPlaceId === wp.id ? (
                            <TouchableOpacity
                              style={styles.placeAction}
                              onPress={() => { deleteWaypoint(wp.id); setDelPlaceId(null); setOpenPlaceId(null) }}
                            >
                              <AppIcon name="trash" size={15} color={theme.statusDanger} />
                              <Text style={[styles.placeActionTxt, { color: theme.statusDanger }]}>Tap again to delete</Text>
                            </TouchableOpacity>
                          ) : (
                            <TouchableOpacity style={styles.placeAction} onPress={() => setDelPlaceId(wp.id)}>
                              <AppIcon name="trash" size={15} color={theme.statusDanger} />
                              <Text style={[styles.placeActionTxt, { color: theme.statusDanger }]}>Delete</Text>
                            </TouchableOpacity>
                          )}
                        </View>
                      )}
                      {open && editing && (
                        <View style={styles.placeEdit}>
                          <TextInput
                            style={styles.numberInput}
                            value={editName}
                            onChangeText={setEditName}
                            placeholder="Name"
                            placeholderTextColor={theme.textFaint}
                            autoFocus
                          />
                          <TextInput
                            style={styles.numberInput}
                            value={editFolder}
                            onChangeText={setEditFolder}
                            placeholder="Folder (optional)"
                            placeholderTextColor={theme.textFaint}
                          />
                          {placeFolders.length > 0 && (
                            <View style={styles.placeChips}>
                              {placeFolders.map(f => (
                                <TouchableOpacity
                                  key={f}
                                  style={[styles.placeChip, editFolder.trim() === f && styles.placeChipOn]}
                                  onPress={() => setEditFolder(editFolder.trim() === f ? '' : f)}
                                >
                                  <Text style={[styles.placeChipTxt, editFolder.trim() === f && { color: theme.accentBlue }]}>{f}</Text>
                                </TouchableOpacity>
                              ))}
                            </View>
                          )}
                          <View style={styles.saveRowActions}>
                            <TouchableOpacity style={styles.saveConfirm} onPress={() => commitEditPlace(wp)}>
                              <Text style={styles.saveConfirmTxt}>Save</Text>
                            </TouchableOpacity>
                            <TouchableOpacity onPress={() => setEditPlaceId(null)}>
                              <Text style={styles.clearBtn}>Cancel</Text>
                            </TouchableOpacity>
                          </View>
                        </View>
                      )}
                    </View>
                  )
                })}
              </View>
            ))
          )}
        </ScrollView>
      )}

      {segment === 'logs' && (
        <ScrollView
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: scaledTheme.space3 }}
          refreshControl={<RefreshControl refreshing={logsRefreshing} onRefresh={handleLogsRefresh} tintColor={theme.accentBlue} />}
        >
          {pendingImport && (
            <View style={styles.importBox}>
              <Text style={styles.aircraftMeta}>
                {new Date(pendingImport.doc.startedAt).toLocaleDateString()} · {pendingImport.doc.distanceNm.toFixed(1)} NM. Which aircraft?
              </Text>
              <View style={styles.placeChips}>
                {aircraftChoices.map(o => (
                  <TouchableOpacity
                    key={o.id || 'none'}
                    style={[styles.placeChip, pendingImport.aircraftId === o.id && styles.placeChipOn]}
                    onPress={() => setPendingImport({ ...pendingImport, aircraftId: o.id })}
                  >
                    <Text style={styles.placeChipTxt}>{o.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <View style={styles.placeChips}>
                <TouchableOpacity style={[styles.placeChip, styles.placeChipOn]} onPress={() => void confirmImportLog()}>
                  <Text style={styles.placeChipTxt}>Import</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.placeChip} onPress={() => setPendingImport(null)}>
                  <Text style={styles.placeChipTxt}>Cancel</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
          {logs.length > 0 && (<>
            <View style={styles.logFilterRow}>
              {LOG_PERIODS.map(p => (
                <TouchableOpacity key={p} disabled={logSearching} style={[styles.placeChip, logPeriod === p && styles.placeChipOn, logSearching && { opacity: 0.4 }]} onPress={() => setLogPeriod(p)}>
                  <Text style={[styles.placeChipTxt, logPeriod === p && { color: theme.accentBlue }]}>{LOG_PERIOD_LABEL[p]}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <View style={styles.logFilterRow}>
              <TextInput
                style={styles.logSearchInput}
                value={logQuery}
                onChangeText={setLogQuery}
                placeholder="Search airport, aircraft, date"
                placeholderTextColor={theme.textFaint}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="search"
                accessibilityLabel="Search flights"
              />
            </View>
            {logRegistrations.length > 1 && (
              <View style={styles.logFilterRow}>
                {['', ...logRegistrations].map(r => (
                  <TouchableOpacity key={r || 'all'} style={[styles.placeChip, logReg === r && styles.placeChipOn]} onPress={() => setLogReg(r)}>
                    <Text style={[styles.placeChipTxt, logReg === r && { color: theme.accentBlue }]}>{r || 'All aircraft'}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}
            <Text style={styles.aircraftMeta}>
              {logSearching ? 'Searching all time · ' : logPeriod !== 'all' ? `${LOG_PERIOD_LABEL[logPeriod]}: ` : ''}{logSummaryTotals.logs} flight{logSummaryTotals.logs === 1 ? '' : 's'} · {formatLogDuration(logSummaryTotals.airborneMs)} · {logSummaryTotals.landings} landing{logSummaryTotals.landings === 1 ? '' : 's'} · {Math.round(logSummaryTotals.distanceNm)} NM
            </Text>
          </>)}
          {logs.length === 0 ? (
            <View style={styles.empty}>
              <Text style={styles.emptyTitle}>No flight logs</Text>
              <Text style={styles.emptyBody}>
                Logs are recorded automatically on the map (GPS-detected takeoff/landing) and
                synced to the cloud once completed.
              </Text>
            </View>
          ) : (<>
            {shownLogs.length === 0 && (
              <View style={styles.logFilterRow}>
                <Text style={styles.aircraftMeta}>
                  {logSearching ? `No flights match "${logQuery.trim()}".` : logReg ? `No flights of ${logReg} in this period.` : `No flights in this period (${LOG_PERIOD_LABEL[logPeriod]}).`}
                </Text>
                <TouchableOpacity style={styles.placeChip} onPress={() => { setLogQuery(''); setLogReg(''); setLogPeriod('all') }} accessibilityRole="button">
                  <Text style={styles.placeChipTxt}>Show all flights</Text>
                </TouchableOpacity>
              </View>
            )}
            {visibleLogs.map(log => {
              const isActive = selectedLog?.id === log.id
              const isCompleted = log.endedAt > 0
              return (
                <View key={log.id} style={[styles.aircraftRow, isActive && styles.aircraftRowActive]}>
                  <View style={styles.aircraftInfo}>
                    <Text style={styles.aircraftName}>
                      {log.simulated && <Text style={styles.simBadge}>SIM </Text>}
                      {log.departureIcao || '?'} → {log.arrivalIcao || (isCompleted ? '?' : '— in progress')}
                    </Text>
                    <Text style={styles.aircraftMeta}>
                      {new Date(log.startedAt).toLocaleString()} · {log.distanceNm.toFixed(0)} NM · {log.registration}
                      {isCompleted ? ` · ${logInfo(log).summary}` : ''}
                    </Text>
                    <SyncRefusedNote row={refusedLogs.get(log.id)} />
                    {isCompleted && (
                      <View style={styles.logTools}>
                        <Text style={styles.logEventsToggle} onPress={() => toggleEvents(log.id)} accessibilityRole="button">
                          {eventsOpen.has(log.id) ? '\u25be' : '\u25b8'} Events
                        </Text>
                        {!log.simulated && (
                          <Text style={styles.logEventsToggle} onPress={() => setLogAircraftOpen(logAircraftOpen === log.id ? null : log.id)} accessibilityRole="button"
                            accessibilityLabel="Aircraft flown">
                            {'\u2708'} {logAircraftLabel(log)} {logAircraftOpen === log.id ? '\u25be' : '\u25b8'}
                          </Text>
                        )}
                        <Text style={styles.logEventsToggle} onPress={() => logPlaceEdit?.id === log.id ? setLogPlaceEdit(null) : openLogPlaceEdit(log)}
                          accessibilityRole="button" accessibilityLabel="Rename: departure and arrival">
                          {'\u270e'} Rename
                        </Text>
                        {mergeNext.has(log.id) && (
                          <Text style={styles.logEventsToggle} onPress={() => handleMergeLog(log)} accessibilityRole="button">Join with next part</Text>
                        )}
                      </View>
                    )}
                    {isCompleted && logPlaceEdit?.id === log.id && (
                      <View style={styles.logPlaceEdit} testID="log-place-edit">
                        {(['dep', 'arr'] as const).map(k => {
                          const sug = k === 'dep' ? logPlaceEdit.sugDep : logPlaceEdit.sugArr
                          return (
                            <View key={k} style={styles.logPlaceRow}>
                              <Text style={styles.logPlaceLabel}>{k === 'dep' ? 'From' : 'To'}</Text>
                              <TextInput
                                style={styles.logPlaceInput}
                                value={logPlaceEdit[k]}
                                onChangeText={v => setLogPlaceEdit(p => p && { ...p, [k]: v })}
                                placeholder="ICAO or name"
                                placeholderTextColor={theme.textFaint}
                                autoCapitalize="characters"
                                autoCorrect={false}
                                maxLength={LOG_PLACE_MAX_CHARS}
                                returnKeyType="done"
                                onSubmitEditing={() => void handleSaveLogPlaces()}
                                accessibilityLabel={k === 'dep' ? 'Departure' : 'Arrival'}
                              />
                              {!!sug && sug !== normalizeLogPlace(logPlaceEdit[k]) && (
                                <TouchableOpacity style={styles.placeChip} onPress={() => setLogPlaceEdit(p => p && { ...p, [k]: sug })}
                                  accessibilityLabel={`Use ${sug}`}>
                                  <Text style={styles.placeChipTxt}>{sug}</Text>
                                </TouchableOpacity>
                              )}
                            </View>
                          )
                        })}
                        <View style={styles.logPlaceRow}>
                          <TouchableOpacity style={[styles.placeChip, styles.placeChipOn]} onPress={() => void handleSaveLogPlaces()}>
                            <Text style={styles.placeChipTxt}>Save</Text>
                          </TouchableOpacity>
                          <TouchableOpacity style={styles.placeChip} onPress={() => setLogPlaceEdit(null)}>
                            <Text style={styles.placeChipTxt}>Cancel</Text>
                          </TouchableOpacity>
                        </View>
                      </View>
                    )}
                    {isCompleted && logAircraftOpen === log.id && (
                      <View style={styles.placeChips}>
                        {aircraftChoices.map(o => (
                          <TouchableOpacity key={o.id || 'none'} style={[styles.placeChip, log.aircraftId === o.id && styles.placeChipOn]}
                            onPress={() => void handleSetLogAircraft(log.id, o.id)}>
                            <Text style={styles.placeChipTxt}>{o.label}</Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                    )}
                    {isCompleted && eventsOpen.has(log.id) && (
                      <LogEventsList log={log} aircraft={profiles.find(p => p.id === log.aircraftId)} onPick={(ts) => handleViewLogAt(log, ts)} />
                    )}
                  </View>
                  <View style={styles.aircraftActions}>
                    {!isCompleted ? (
                      <Text style={styles.aircraftMeta}>Recording…</Text>
                    ) : logDeleteId === log.id ? (
                      <>
                        <TouchableOpacity style={styles.removeBtn} onPress={() => { void deleteLog(log.id); if (isActive) clearView(); setLogDeleteId(null) }}>
                          <AppIcon name="check" size={16} color={theme.statusDanger} />
                        </TouchableOpacity>
                        <TouchableOpacity style={styles.removeBtn} onPress={() => setLogDeleteId(null)}>
                          <AppIcon name="close" size={16} color={theme.textMuted} />
                        </TouchableOpacity>
                      </>
                    ) : (
                      <>
                        <TouchableOpacity style={styles.removeBtn} onPress={() => handleViewLog(log)}>
                          <AppIcon name={isActive ? 'eyeOff' : 'eye'} size={16} color={isActive ? theme.accentBlue : theme.textMuted} />
                        </TouchableOpacity>
                        <TouchableOpacity style={styles.removeBtn} onPress={() => void handleExportLog(log)} accessibilityLabel="Export flight as GPX">
                          <AppIcon name="share" size={16} color={theme.textMuted} />
                        </TouchableOpacity>
                        <TouchableOpacity style={styles.removeBtn} onPress={() => setLogDeleteId(log.id)}>
                          <AppIcon name="trash" size={14} color={theme.statusDanger} />
                        </TouchableOpacity>
                      </>
                    )}
                  </View>
                </View>
              )
            })}
            {shownLogs.length > visibleLogs.length && (
              <TouchableOpacity style={[styles.placeChip, { alignSelf: 'center' }]} onPress={() => setLogLimit(n => n + LIST_PAGE_SIZE)}
                accessibilityRole="button">
                <Text style={styles.placeChipTxt}>
                  {showMoreLabel(shownLogs.length, visibleLogs.length)}
                </Text>
              </TouchableOpacity>
            )}
          </>)}
        </ScrollView>
      )}
    </View>
  )
}

// ── Sub-components ─────────────────────────────────────────────────────────
function Row({ label, value, accent, warn, bold }: {
  label: string; value: string; accent?: boolean; warn?: boolean; bold?: boolean
}) {
  const rowStyles = useThemedStyles(makeRowStyles)
  return (
    <View style={rowStyles.row}>
      <Text style={rowStyles.label}>{label}</Text>
      <Text style={[
        rowStyles.value,
        accent && rowStyles.valueAccent,
        warn   && rowStyles.valueWarn,
        bold   && rowStyles.valueBold,
      ]}>{value}</Text>
    </View>
  )
}

function makeRowStyles(theme: ScaledTheme) {
 return {
  row:         { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4 },
  label:       { color: theme.textMuted, fontSize: theme.textSm },
  value:       { color: theme.textPrimary, fontSize: theme.textSm, fontWeight: '500' },
  valueAccent: { color: theme.accentBlue },
  valueWarn:   { color: theme.statusDanger },
  valueBold:   { fontWeight: '700' },
} as const
}

// ── Styles ──────────────────────────────────────────────────────────────────
function makeStyles(theme: ScaledTheme) {
 return {
  container:   { flex: 1, backgroundColor: theme.surfaceBase },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: theme.space4, paddingVertical: theme.space3,
    borderBottomWidth: 1, borderBottomColor: theme.borderSubtle,
  },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: theme.space3 },
  headerTitle: { color: theme.textPrimary, fontSize: theme.textLg, fontWeight: '600' },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: theme.space3 },
  headerBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    height: theme.scale(26), paddingHorizontal: theme.space2,
    borderRadius: theme.radiusSm, borderWidth: 1, borderColor: theme.accentBlue,
  },
  moreBtn: {
    width: theme.scale(26), height: theme.scale(26),
    alignItems: 'center', justifyContent: 'center',
    // iOS 26 already wraps header buttons in a glass circle: no extra box.
    ...(Platform.OS === 'ios'
      ? { width: theme.scale(32), height: theme.scale(32) }
      : { borderRadius: theme.radiusSm, borderWidth: 1, borderColor: theme.accentBlue }),
  },
  headerBtnTxt: { color: theme.accentBlue, fontSize: theme.textXs, fontWeight: '700' },
  clearBtn:    { color: theme.accentRed, fontSize: theme.textSm },

  // Overflow ("...") menu -- Open Route Library / Undo / Export / Import
  moreMenuBackdrop: { flex: 1 },
  moreMenu: {
    position: 'absolute', right: theme.space4, minWidth: theme.scale(180),
    backgroundColor: theme.surfaceSheet, borderRadius: theme.radiusMd,
    borderWidth: 1, borderColor: theme.borderDefault, paddingVertical: theme.space1,
  },
  moreMenuItem: {
    flexDirection: 'row', alignItems: 'center', gap: theme.space2,
    paddingHorizontal: theme.space3, paddingVertical: theme.space2,
  },
  moreMenuItemTxt: { color: theme.textPrimary, fontSize: theme.textSm },

  inputsCard: {
    margin: theme.space3, padding: theme.space3,
    backgroundColor: theme.surfacePanel, borderRadius: theme.radiusMd,
    borderWidth: 1, borderColor: theme.borderSubtle, gap: theme.space2,
  },
  inputRow:    { flexDirection: 'row', alignItems: 'center', gap: theme.space2 },
  inputLabel:  { color: theme.textMuted, fontSize: theme.textXs, width: theme.scale(96) },
  takeoffBad:  { color: theme.accentRed, fontSize: theme.textXs, flexShrink: 1 },
  dayBtn:      { paddingHorizontal: theme.space2, paddingVertical: 4, borderRadius: theme.radiusSm, borderWidth: 1, borderColor: theme.borderDefault },
  dayBtnTxt:   { color: theme.accentBlue, fontSize: theme.textSm },
  dayTxt:      { color: theme.textPrimary, fontSize: theme.textSm, flexShrink: 1 },
  inputHint:   { color: theme.textFaint, fontSize: theme.textXs, fontStyle: 'italic' },
  windInputs:  { flexDirection: 'row', alignItems: 'center', gap: 4 },
  inputSep:    { color: theme.textFaint, fontSize: theme.textSm },
  numberInput: {
    backgroundColor: theme.surfaceOverlay, borderWidth: 1, borderColor: theme.borderDefault,
    borderRadius: theme.radiusSm, paddingHorizontal: theme.space2, paddingVertical: 4,
    color: theme.textPrimary, fontSize: theme.textSm, minWidth: 52, textAlign: 'center',
  },
  profileScroll: { flexGrow: 0 },
  profileChip: {
    paddingHorizontal: theme.space2, paddingVertical: 3, marginRight: 6,
    borderRadius: theme.radiusSm, borderWidth: 1, borderColor: theme.borderDefault,
    backgroundColor: theme.surfaceOverlay,
  },
  profileChipActive: { borderColor: theme.accentBlue, backgroundColor: 'rgba(59,130,246,0.12)' },
  profileChipTxt:    { color: theme.textMuted, fontSize: theme.textXs },

  segmentRow: {
    flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: theme.borderSubtle,
  },
  segmentBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    paddingVertical: theme.space3, borderBottomWidth: 2, borderBottomColor: 'transparent',
  },
  segmentBtnActive: { borderBottomColor: theme.accentBlue },
  segmentTxt:       { color: theme.textMuted, fontSize: theme.textSm, fontWeight: '600' },
  segmentTxtActive: { color: theme.accentBlue },

  aircraftRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    padding: theme.space3, marginBottom: theme.space2,
    backgroundColor: theme.surfacePanel, borderRadius: theme.radiusMd,
    borderWidth: 1, borderColor: theme.borderSubtle,
  },
  aircraftRowActive: { borderColor: theme.accentBlue },
  aircraftInfo: { flex: 1 },
  aircraftActions: { flexDirection: 'row', alignItems: 'center' },
  aircraftName: { color: theme.textPrimary, fontSize: theme.textSm, fontWeight: '600' },
  aircraftMeta: { color: theme.textFaint, fontSize: theme.textXs, marginTop: 2 },
  categoryBadge: { color: theme.textFaint, fontSize: 9, fontWeight: '700' },
  /** Simulated flight (not synced, not in totals). */
  simBadge: { color: theme.statusWarn, fontSize: theme.textXs, fontWeight: '700' },

  placeFolderHdr: { flexDirection: 'row', alignItems: 'center', gap: theme.space1, paddingVertical: theme.space1, marginTop: theme.space1 },
  placeFolderTxt: { color: theme.textMuted, fontSize: theme.textXs, fontWeight: '700', textTransform: 'uppercase', flex: 1 },
  placeFolderCount: { color: theme.textFaint, fontSize: theme.textXs },
  placeCard: {
    marginBottom: theme.space2, backgroundColor: theme.surfacePanel, borderRadius: theme.radiusMd,
    borderWidth: 1, borderColor: theme.borderSubtle, overflow: 'hidden',
  },
  placeHead: { flexDirection: 'row', alignItems: 'center', gap: theme.space2, padding: theme.space3 },
  placeActions: { borderTopWidth: 1, borderTopColor: theme.borderSubtle, paddingVertical: theme.space1 },
  placeAction: { flexDirection: 'row', alignItems: 'center', gap: theme.space2, paddingHorizontal: theme.space3, paddingVertical: theme.space2 },
  placeActionTxt: { color: theme.textPrimary, fontSize: theme.textSm },
  placeEdit: { borderTopWidth: 1, borderTopColor: theme.borderSubtle, padding: theme.space3, gap: theme.space2 },
  placeChips: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space1 },
  placeChip: { paddingHorizontal: theme.space2, paddingVertical: theme.space1, borderRadius: theme.radiusSm, borderWidth: 1, borderColor: theme.borderDefault },
  placeChipOn: { borderColor: theme.accentBlue },
  logFilterRow: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space1, marginBottom: theme.space2 },
  logSearchInput: {
    flex: 1, color: theme.textPrimary, fontSize: theme.textSm,
    borderWidth: 1, borderColor: theme.borderDefault, borderRadius: theme.radiusSm,
    paddingHorizontal: theme.space2, paddingVertical: theme.space1,
  },
  logEventsToggle: { color: theme.textSecondary, fontSize: theme.textXs, marginTop: theme.space1 },
  logTools: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space3 },
  logPlaceEdit: { gap: theme.space1, marginTop: theme.space1 },
  logPlaceRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space2 },
  logPlaceLabel: { color: theme.textSecondary, fontSize: theme.textXs, width: theme.scale(32) },
  logPlaceInput: {
    flex: 1, maxWidth: theme.scale(180), color: theme.textPrimary, fontSize: theme.textSm,
    borderWidth: 1, borderColor: theme.borderDefault, borderRadius: theme.radiusSm,
    paddingHorizontal: theme.space2, paddingVertical: theme.space1,
  },
  importBox: { gap: theme.space1, padding: theme.space2, marginBottom: theme.space2, borderRadius: theme.radiusSm, borderWidth: 1, borderColor: theme.borderDefault },
  placeChipTxt: { color: theme.textMuted, fontSize: theme.textXs },

  saveSection: {
    padding: theme.space3, marginBottom: theme.space2,
    backgroundColor: theme.surfacePanel, borderRadius: theme.radiusMd,
    borderWidth: 1, borderColor: theme.borderSubtle,
  },
  saveBtn:    { flexDirection: 'row', alignItems: 'center', gap: theme.space1 },
  saveBtnTxt: { color: theme.accentBlue, fontSize: theme.textSm },
  saveRowActions: { flexDirection: 'row', alignItems: 'center', gap: theme.space3, marginTop: theme.space1 },
  saveConfirm: {
    backgroundColor: theme.accentBlue, borderRadius: theme.radiusSm,
    paddingHorizontal: theme.space3, paddingVertical: 5,
  },
  saveConfirmTxt: { color: '#fff', fontSize: theme.textSm, fontWeight: '600' },
  profileChipTxtActive: { color: theme.accentBlue, fontWeight: '600' },

  empty: {
    padding: theme.space5, alignItems: 'center', gap: theme.space2,
  },
  emptyTitle: { color: theme.textSecondary, fontSize: theme.textMd, fontWeight: '500' },
  emptyBody:  { color: theme.textMuted, fontSize: theme.textSm, textAlign: 'center', lineHeight: 18 },

  wpRow: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: theme.space3, paddingVertical: theme.space2, gap: theme.space2,
  },
  reorderCol:  { justifyContent: 'center', gap: 0 },
  badge: {
    width: 28, height: 28, borderRadius: 14, backgroundColor: theme.surfaceOverlay,
    justifyContent: 'center', alignItems: 'center',
    borderWidth: 1, borderColor: theme.accentMagenta,
  },
  badgeText:   { color: theme.accentMagenta, fontSize: theme.textXs, fontWeight: '700' },
  wpInfo:      { flex: 1 },
  wpName:      { color: theme.textPrimary, fontSize: theme.textSm, fontWeight: '500' },
  wpTafWarn:   { color: '#f59e0b' },
  wpEta:       { color: theme.accentBlue, fontSize: theme.textXs, marginTop: 1 },
  wpNote:      { color: theme.textMuted, fontSize: theme.textXs, marginTop: 1, fontStyle: 'italic' },
  // Bordered chip "button" affordance so the leg-properties tap target reads
  // as an action, not inert stats text - mirrors web's RoutePlan.module.css
  // .arrow chip fix (same discoverability bug, ported here for parity).
  legCol: {
    flexDirection: 'row', alignItems: 'center', gap: theme.space2,
    marginLeft: 56, marginRight: theme.space3, marginBottom: theme.space2,
    paddingHorizontal: theme.space2, paddingVertical: theme.space2,
    borderRadius: theme.radiusSm, borderWidth: 1, borderColor: theme.borderDefault,
    backgroundColor: theme.surfaceOverlay,
  },
  legColSet: {
    borderColor: theme.accentBlue, backgroundColor: theme.surfaceHover,
  },
  legStats:    { flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: theme.space3, rowGap: 2 },
  legDist:     { color: theme.textPrimary, fontSize: theme.textSm, fontWeight: '600' },
  legHdg:      { color: theme.accentBlue, fontSize: theme.textSm },
  legHdgSet:   { color: theme.accentYellow, fontWeight: '700' },
  legEte:      { color: theme.textSecondary, fontSize: theme.textSm },
  legWca:      { color: theme.textMuted, fontSize: theme.textXs },
  legMsaWarn:  { color: theme.accentRed, fontWeight: '600' },
  legPropsPanel: {
    marginHorizontal: theme.space3, marginBottom: theme.space2, padding: theme.space3,
    backgroundColor: theme.surfacePanel, borderRadius: theme.radiusMd,
    borderWidth: 1, borderColor: theme.accentBlue, gap: theme.space2,
  },
  altSetTxt:   { color: theme.textPrimary, fontSize: theme.textSm, fontWeight: '600' },
  removeBtn:   { padding: theme.space2 },
  removeBtnText: { color: theme.textFaint, fontSize: theme.textSm },
  separator:   { height: 1, backgroundColor: theme.borderSubtle, marginHorizontal: theme.space3 },

  totalsCard: {
    margin: theme.space3, padding: theme.space3,
    backgroundColor: theme.surfacePanel, borderRadius: theme.radiusMd,
    borderWidth: 1, borderColor: theme.borderSubtle,
  },
  fuelCard: {
    margin: theme.space3, marginTop: 0, padding: theme.space3,
    backgroundColor: theme.surfacePanel, borderRadius: theme.radiusMd,
    borderWidth: 1, borderColor: theme.borderSubtle,
  },
  cardTitle: {
    color: theme.textFaint, fontSize: theme.textXs, fontWeight: '700',
    letterSpacing: 0.8, marginBottom: theme.space2,
  },
  fuelDivider: { height: 1, backgroundColor: theme.borderSubtle, marginVertical: theme.space1 },
  fuelHopTitle: { color: theme.textPrimary, fontSize: theme.textSm, fontWeight: '600', marginTop: theme.space2, marginBottom: 2 },
  fuelEstimate: { color: theme.statusWarn, fontSize: theme.textXs, marginBottom: theme.space2 },
  wpFuelStop: { color: theme.accentBlue, fontSize: theme.textXs, fontWeight: '700' },
  aircraftReview: { color: theme.statusWarn, fontSize: theme.textXs, fontWeight: '600', marginTop: 2 },
  fuelStopToggle: { paddingVertical: theme.space2 },
} as const
}
