/**
 * usePreflightCheck (native) — the pre-flight warnings and prompts for the
 * planned route. Gathers the remaining inputs (airspace, aerodromes, regional
 * NOTAMs, the user's airspace levels) and hands them, with the terrain and
 * MSA that useLegMsa already computed, to the shared pure functions, as the
 * web panel does (see apps/web/src/components/PreflightWarnings.tsx).
 *
 * Heavy work waits until the route has been still, and nothing re-runs while
 * the plan screen is not in front; the last result stays, so coming back to an
 * unchanged route is free.
 */
import type { AssistantReview } from '@open-vfr/shared/types'
import type { ParsedWind } from '@open-vfr/shared/fetchWx'
import { useTileDataTick } from '../utils/tileDerived'
import { useEffect, useMemo, useState } from 'react'
import { useIsFocused } from '@react-navigation/native'
import { buildVirtualRadarProfile, applyTerrainToBands, terrainForLimits, type VirtualRadarProfile } from '@open-vfr/shared/virtualRadarCalc'
import { computeWarnings, type PreflightUnavailable, type PreflightWarning } from '@open-vfr/shared/preflightWarnings'
import { computePrompts, type PreflightPrompt } from '@open-vfr/shared/preflightPrompts'
import { resolveMsaMargins } from '@open-vfr/shared/msaMargins'
import { resolveAirspaceLevels } from '@open-vfr/shared/airspaceAlertLevel'
import { notamRegionsFor } from '@open-vfr/shared/notamRegionScope'
import { isIfrOnly } from '@open-vfr/shared/notamRelevance'
import { loadSafetyGeoJson } from '../utils/geoJsonCache'
import { useMefGrids } from './useMefGrids'
import { useAppActive } from './useAppActive'
import { useCountries, useServedCountries } from './useCountries'
import { countriesInScope } from '@open-vfr/shared/countryScope'
import { expiredOnDevice, routeNotOnDevice } from '@open-vfr/shared/deviceAviationData'
import { deviceAviation } from '../utils/offlineCache'
import { useOfflineGaps } from './useOfflineGaps'
import { missingCountriesOf } from '@open-vfr/shared/countryData'
import { useRegionalNotamsState } from './useRegionalNotams'
import { useClosureNotams } from './useClosureNotams'
import { useAlternate } from './usePlanningSettings'
import { closureChecks, closureGaps, closurePoints } from '@open-vfr/shared/routeClosures'
import { listTime } from '@open-vfr/shared/notamPeriod'
import { notamsOnlyForNow } from '@open-vfr/shared/fetchNotam'
import { notamCheckStatus, plannedTimes } from '@open-vfr/shared/preflightNotamCheck'
import { usePlannedAhead } from './usePlannedAhead'
import { useSettled, ROUTE_SETTLE_MS } from './useSettled'
import type { LegMsa } from './useLegMsa'
import { useSettingsContext } from '../context/SettingsContext'
import { useAuthContext } from '../context/AuthContext'
import type { RouteWaypoint, LegOverride, AircraftProfileDocType } from '../types/db'

const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] }

const CLOCK_STEP_MS = 5 * 60_000

export interface PreflightCheck {
  warnings: PreflightWarning[]
  prompts:  PreflightPrompt[]
  /** Terrain and the data files are still loading. */
  loading:  boolean
  /** Which time the NOTAMs were checked for; null when they were not (all) checked. */
  notamPeriod: string | null
  /** The route the warnings were computed for (places in them are along this route). */
  waypoints: RouteWaypoint[]
}

export function usePreflightCheck(opts: {
  /** Terrain, MSA and the settled route, from useLegMsa. */
  msa: LegMsa
  legOverrides: LegOverride[]
  aircraft: AircraftProfileDocType | null
  aircraftId: string | null
  legWinds: ({ dirDeg: number; speedKts: number } | null)[]
  windsLoading: boolean
  /** Planned takeoff: the NOTAMs are checked for that flight while it is ahead. */
  takeoffTime: Date | null
  enabled: boolean
  /** Reported surface wind per ICAO (own METAR), for the crosswind check. */
  surfaceWinds?: ReadonlyMap<string, ParsedWind>
  /** Reported temperature per ICAO (own METAR), °C, for the runway length check. */
  surfaceTempsC?: ReadonlyMap<string, number>
  /** TAF per ICAO (own), for the crosswind check of a planned flight; undefined while not loaded. */
  surfaceTafs?: ReadonlyMap<string, string>
  /** The linked saved route was written by an AI assistant and not yet saved by the pilot. */
  routeReview?: AssistantReview | null
}): PreflightCheck {
  const { msa, aircraft, aircraftId } = opts
  const focused = useIsFocused()
  const hold = !focused
  const waypoints = msa.waypoints
  const legOverrides = useSettled(opts.legOverrides, ROUTE_SETTLE_MS, hold)
  const legWinds = useSettled(opts.legWinds, ROUTE_SETTLE_MS, hold)
  const windsLoading = useSettled(opts.windsLoading, ROUTE_SETTLE_MS, hold)
  const { settings } = useSettingsContext()
  const { state: authState } = useAuthContext()
  const { selected: selectedCountries } = useCountries()
  const active = opts.enabled && waypoints.length >= 2
  const signedIn = authState.status === 'authenticated'

  const dataTick = useTileDataTick()

  // Data files. A file that fails to load is recorded, not treated as empty: the card says the check did not run.
  const [airspaceGeo, setAirspaceGeo] = useState<GeoJSON.FeatureCollection | null>(null)
  const [aerodromeGeo, setAerodromeGeo] = useState<GeoJSON.FeatureCollection | null>(null)
  const [airspaceFailed, setAirspaceFailed] = useState(false)
  const [aerodromesFailed, setAerodromesFailed] = useState(false)
  useEffect(() => {
    if (!active) return
    let alive = true
    setAirspaceFailed(false); setAerodromesFailed(false)
    // The safety set (route + position + home): panning the map does not redo the check.
    loadSafetyGeoJson('airspace').then((d) => alive && setAirspaceGeo(d)).catch(() => { if (alive) { setAirspaceGeo(EMPTY_FC); setAirspaceFailed(true) } })
    loadSafetyGeoJson('aerodromes').then((d) => alive && setAerodromeGeo(d)).catch(() => { if (alive) { setAerodromeGeo(null); setAerodromesFailed(true) } })
    return () => { alive = false }
  }, [active, dataTick])

  // Sea (grid) and large lakes for the glide-to-land check. The lakes file is small; the full water
  // file is far too large for fetch() on Android and is never loaded here. A country without the lakes
  // file yet is checked over the sea only.
  const mefGrids = useMefGrids()
  const [lakes, setLakes] = useState<GeoJSON.FeatureCollection | null>(null)
  useEffect(() => {
    if (!active) return
    let alive = true
    loadSafetyGeoJson('lakes').then((d) => alive && setLakes(d)).catch(() => { if (alive) setLakes(null) })
    return () => { alive = false }
  }, [active, dataTick])
  const margins = settings.msaMargins
  const airspaceLevels = useMemo(() => resolveAirspaceLevels(settings.alertAirspaceLevels), [settings.alertAirspaceLevels])

  // Airspace bands only: obstacles and MSA come from useLegMsa, so the obstacle scan is not repeated.
  const rawProfile = useMemo<VirtualRadarProfile | null>(() => {
    if (!active || !airspaceGeo) return null
    return buildVirtualRadarProfile(
      waypoints, legOverrides, airspaceGeo, EMPTY_FC, undefined, Infinity,
      aircraft?.cruiseAltFt || undefined,
    )
  }, [active, waypoints, legOverrides, airspaceGeo, aircraft?.cruiseAltFt])
  const profile = useMemo(
    () => rawProfile && { ...rawProfile, airspaceBands: applyTerrainToBands(rawProfile.airspaceBands, terrainForLimits(waypoints, msa.terrain, mefGrids)) },
    [rawProfile, waypoints, msa.terrain, mefGrids],
  )

  const takeoffMs = opts.takeoffTime?.getTime() ?? null
  // The time the NOTAM checks look at: the planned flight while its takeoff is ahead, else from now on.
  const ahead = usePlannedAhead(takeoffMs)
  // Without a planned flight the check goes by the clock, in steps of 5 minutes while the screen is in front.
  const [clockMs, setClockMs] = useState(() => Math.floor(Date.now() / CLOCK_STEP_MS) * CLOCK_STEP_MS)
  const { etaMs, period, flight, areaWindow } = useMemo(
    () => plannedTimes({ takeoffMs, ahead, nowMs: clockMs, waypoints, legOverrides, aircraft, legWinds }),
    [takeoffMs, ahead, clockMs, waypoints, legOverrides, aircraft, legWinds],
  )
  const notamTime = listTime(period)

  // Regional NOTAMs for the countries the route touches (poller shared with the map).
  const notamRegions = useMemo(
    () => notamRegionsFor({ selected: selectedCountries, route: waypoints }),
    [selectedCountries, waypoints],
  )
  const appActive = useAppActive()
  useEffect(() => {
    if (!active || !focused || !appActive) return
    const tick = () => setClockMs(Math.floor(Date.now() / CLOCK_STEP_MS) * CLOCK_STEP_MS)
    tick()
    const timer = setInterval(tick, 60_000)
    return () => clearInterval(timer)
  }, [active, focused, appActive])
  const regional = useRegionalNotamsState(active && signedIn && appActive, notamRegions, notamTime)
  const regionalNotams = regional.notams
  const vfrNotams = useMemo(() => regionalNotams.filter((n) => !isIfrOnly(n)), [regionalNotams])

  // NOTAMs of the aerodromes the route uses, for the closure check.
  const [alternate] = useAlternate()
  const closureAds = useMemo(() => closurePoints(waypoints, alternate), [waypoints, alternate])
  const closureNotams = useClosureNotams(active && signedIn, closureAds.map((a) => a.icao), notamTime, !appActive || !focused)
  const closures = useMemo(
    () => (closureNotams ? closureChecks(waypoints, alternate, closureNotams, flight) : undefined),
    [waypoints, alternate, closureNotams, flight],
  )
  const notamCheck = notamCheckStatus({
    signedIn, enabled: active && signedIn && appActive, regional, closureCount: closureAds.length, closures, noLookup: closureGaps(waypoints), period, takeoffMs, nowOnly: notamsOnlyForNow(),
  })

  const warnings = useMemo<PreflightWarning[]>(() => {
    if (!profile || !msa.ready) return []
    const unavailable: PreflightUnavailable = {}
    const airspaceGaps = airspaceGeo ? missingCountriesOf(airspaceGeo) : []
    if (airspaceFailed || airspaceGaps.length > 0) unavailable.airspace = true
    if (msa.obstaclesFailed || msa.obstacleGaps.length > 0) unavailable.obstacles = true
    if (aerodromesFailed || (aerodromeGeo && missingCountriesOf(aerodromeGeo).length > 0)) unavailable.aerodromes = true
    // Named only when the rest was checked; a file that failed altogether is missing for every country.
    if (!airspaceFailed && !msa.obstaclesFailed) unavailable.countries = [...new Set([...airspaceGaps, ...msa.obstacleGaps])].sort()
    if (notamCheck.notams) unavailable.notams = notamCheck.notams
    if (notamCheck.notamWindow) unavailable.notamWindow = true
    return computeWarnings(
      profile, msa.msaPts, aircraft ?? undefined, waypoints, legOverrides, aircraftId ?? undefined,
      msa.terrainFailed, legWinds, resolveMsaMargins(margins),
      { terrainPts: msa.terrain, airspaceLevels, aerodromes: aerodromeGeo, notams: vfrNotams, etaMs, notamWindow: areaWindow, airspace: airspaceGeo, closures, unavailable, surfaceWinds: opts.surfaceWinds, surfaceTempsC: opts.surfaceTempsC, surfaceTafs: opts.surfaceTafs, routeReview: opts.routeReview, mefGrids, lakes },
    )
  }, [profile, msa, aircraft, waypoints, legOverrides, aircraftId, legWinds, margins, airspaceLevels, aerodromeGeo, vfrNotams, airspaceGeo, etaMs, areaWindow, closures, airspaceFailed, aerodromesFailed, notamCheck.notams, notamCheck.notamWindow, opts.surfaceWinds, opts.surfaceTempsC, opts.surfaceTafs, opts.routeReview, mefGrids, lakes])

  // Route coverage: countries without OpenVFR data at all (served list), and served route countries whose aviation data
  // is not on the device or is stored from an ended cycle. Online, the automatic save fills the device within seconds
  // and these prompts go away by themselves (dataTick: stored files changed); offline they stay, which is the point.
  const served = useServedCountries()
  const device = useMemo(() => {
    if (!active) return { notOnDevice: [] as string[], expired: [] as { country: string; cycle: string }[] }
    const routeCc = countriesInScope({ served, route: waypoints })
    const stored = deviceAviation()
    const expired = expiredOnDevice(stored).filter(e => routeCc.includes(e.country))
    return { notOnDevice: routeNotOnDevice(routeCc, stored), expired }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, served, waypoints, dataTick])
  // Map and terrain: the countries the route surely reaches (land outlines), terrain checked against the stored terrain
  // (the same answer as the map's offline status).
  const mapGaps = useOfflineGaps(waypoints, null, active)
  const prompts = useMemo(
    () => computePrompts({ waypoints, legWinds, windsLoading, served, aerodromes: aerodromeGeo, notOnDevice: device.notOnDevice, expiredOnDevice: device.expired, mapNotOnDevice: mapGaps, storedMapOnlyInFlight: !settings.onlineMapInFlight }),
    [waypoints, legWinds, windsLoading, served, aerodromeGeo, device, mapGaps, settings.onlineMapInFlight],
  )

  return { warnings, prompts, loading: active && (!msa.ready || !profile || notamCheck.pending), notamPeriod: notamCheck.periodText, waypoints }
}
