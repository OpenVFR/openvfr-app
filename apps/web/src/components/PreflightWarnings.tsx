/**
 * Pre-flight planning warnings panel.
 *
 * Renders the warnings from `computeWarnings` (shared with native).
 */

import { useMsaMargins, useAlertBanners, useAlternate } from '../db/useSettings'
import { resolveMsaMargins } from '@open-vfr/shared/msaMargins'
import { computeWarnings, type PreflightUnavailable, type PreflightWarning } from '@open-vfr/shared/preflightWarnings'
import { computePrompts } from '@open-vfr/shared/preflightPrompts'
import { ROUTE_SETTLE_MS } from '@open-vfr/shared/routeSettle'
import { notamRegionsFor } from '@open-vfr/shared/notamRegionScope'
import { isIfrOnly } from '@open-vfr/shared/notamRelevance'
import { useCountries } from '../hooks/useCountries'
import { fmtListAge } from '@open-vfr/shared/notamAvailability'
import { useRegionalNotamsState } from '../hooks/useRegionalNotams'
import { useClosureNotams } from '../hooks/useClosureNotams'
import { closureChecks, closurePoints } from '@open-vfr/shared/routeClosures'
import { routeEtasMs } from '@open-vfr/shared/routeEtas'
import { isPlannedAhead, notamPeriodText } from '@open-vfr/shared/notamPeriod'
import { plannedPeriod } from '@open-vfr/shared/notamView'
import { obstacleTipsForMsa } from '@open-vfr/shared/obstacleHeights'
import { fetchTerrainProfileShared } from '@open-vfr/shared/terrainCache'
import { useMefGrids } from '../hooks/useMefGrids'
import { useState, useEffect, useMemo } from 'react'
import {
  buildVirtualRadarProfile,
  computeMsaProfile,
  terrainForMsa,
  applyTerrainToBands,
  resolveTerrainGaps,
  terrainAt,
  coordinateAlongRouteNm,
  type VirtualRadarProfile,
  type MsaPoint,
  type TerrainPoint,
} from '@open-vfr/shared/virtualRadarCalc'
import { getRemoteDem } from '../utils/terrainDem'
import { API_BASE_URL } from '../utils/env'
import type { RouteWaypoint } from '../utils/routeCalc'
import type { RouteWeatherStation } from '../hooks/useWeatherAlongRoute'
import { ownSurfaceConditions } from '@open-vfr/shared/crosswindCheck'
import type { LegOverride, AircraftProfileDocType } from '../db/index'
import css from './PreflightWarnings.module.css'
import type { CountryDataset } from '@open-vfr/shared/countryData'
import { useSafetyCountryData } from '../hooks/useSafetyCountryData'
import { notamCheckTime } from '@open-vfr/shared/preflightNotams'
import { useMinuteTick } from '../hooks/useMinuteTick'
import { IconCheck } from '@tabler/icons-react'
import type { AssistantReview } from '@open-vfr/shared/types'

const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] }

/**
 * A dataset for the check, of the countries the route touches NOW (useSafetyCountryData follows the set, and retries).
 * Null while it loads: a check must wait, not judge by the countries of an earlier route. A file that failed is
 * reported (the check that needs it did not run), not treated as empty.
 */
function useGeo(kind: CountryDataset): { fc: GeoJSON.FeatureCollection | null; failed: boolean; missingCountries: string[] } {
  const d = useSafetyCountryData(kind)
  return { fc: d.current ? d.fc : null, failed: d.failed, missingCountries: d.missingCountries }
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

interface Props {
  waypoints:    RouteWaypoint[]
  legOverrides: LegOverride[]
  aircraft?:    AircraftProfileDocType
  /** aircraft_profile id stored on the current route, if any — used only to
   *  detect the orphaned-reference case (id set, but `aircraft` undefined). */
  aircraftId?:  string
  /** Effective wind per leg (override > global > forecast), for the fuel check. */
  legWinds?:    ({ dirDeg: number; speedKts: number } | null)[]
  /** Wind forecast still loading: the missing-wind prompt waits. */
  windsLoading?: boolean
  /** Planned takeoff: the NOTAMs are checked for that flight while it is ahead. */
  takeoffTime?: Date | null
  /** Signed in: the NOTAM check needs the account (the endpoint answers 401 otherwise). */
  signedIn?:    boolean
  /** Applies a warning's one-tap fix (raise a leg to its MSA). */
  onSetLegOverride?: (idx: number, override: LegOverride) => void
  /** Centres the map on a point (a warning's place on the route). */
  onShowOnMap?: (lng: number, lat: number) => void
  /** Selects a leg in the route table (also highlights it on the map). */
  onSelectLeg?: (leg: number | null) => void
  /** METAR/TAF stations along the route: their own reported wind feeds the crosswind check. */
  weatherStations?: RouteWeatherStation[]
  /** Planned take-off: the NOTAM check is for that time. */
  takeoffTime?: Date | null
  /** The linked saved route was written by an AI assistant and not yet saved by the pilot. */
  routeReview?: AssistantReview | null
}

/** Value that follows `value` only after it has been still for `ms`. */
function useSettled<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

export default function PreflightWarnings(props: Props) {
  const { aircraft, aircraftId, onSetLegOverride, onShowOnMap, onSelectLeg } = props
  // Dragging a point or undo/redo changes the route many times a second; the check waits until it is still.
  const waypoints = useSettled(props.waypoints, ROUTE_SETTLE_MS)
  const legOverrides = useSettled(props.legOverrides, ROUTE_SETTLE_MS)
  const legWinds = useSettled(props.legWinds, ROUTE_SETTLE_MS)
  const windsLoading = useSettled(props.windsLoading, ROUTE_SETTLE_MS)
  const takeoffMs = props.takeoffTime?.getTime() ?? null
  const airspace = useGeo('airspace')
  const obstacles = useGeo('obstacles')
  const landmarks = useGeo('landmarks')
  const aerodromes = useGeo('aerodromes')
  // Large lakes for the glide-to-land check (the sea comes from the terrain grid); a country without the file is checked over the sea only.
  const lakes = useGeo('lakes').fc
  const airspaceGeo = airspace.fc ?? (airspace.failed ? EMPTY_FC : null)
  const obstacleGeo = obstacles.fc ?? (obstacles.failed ? EMPTY_FC : null)
  const landmarkGeo = landmarks.fc ?? (landmarks.failed ? EMPTY_FC : null)
  const aerodromeGeo = aerodromes.fc
  const [terrainPts,  setTerrainPts]  = useState<TerrainPoint[]>([])
  const [terrainDone, setTerrainDone] = useState(false)
  const [terrainFailed, setTerrainFailed] = useState(false)

  // Fetch terrain + MSA whenever the route changes
  const routeKey = waypoints
    .map((w) => `${w.lat.toFixed(4)},${w.lng.toFixed(4)}`)
    .join('|')

  useEffect(() => {
    if (waypoints.length < 2) {
      setTerrainPts([])
      setTerrainDone(false)
      setTerrainFailed(false)
      return
    }
    setTerrainDone(false)
    setTerrainFailed(false)
    const ctrl = new AbortController()
    fetchTerrainProfileShared(waypoints, API_BASE_URL, ctrl.signal, getRemoteDem())
      .then((pts) => {
        setTerrainPts(pts)
        setTerrainDone(true)
      })
      .catch((err: unknown) => {
        if ((err as { name?: string }).name !== 'AbortError') {
          setTerrainPts([])   // not the previous route's ground
          setTerrainFailed(true)
          setTerrainDone(true)  // show warnings without MSA rather than hang
        }
      })
    return () => ctrl.abort()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey])

  const [msaMargins] = useMsaMargins()
  const [alertBanners] = useAlertBanners()
  const airspaceLevels = alertBanners.airspaceLevels
  const abeamNm = resolveMsaMargins(msaMargins).abeamNm
  const rawProfile = useMemo<VirtualRadarProfile | null>(() => {
    if (waypoints.length < 2 || !airspaceGeo || !obstacleGeo) return null
    return buildVirtualRadarProfile(waypoints, legOverrides, airspaceGeo, obstacleGeo, landmarkGeo ?? undefined, Infinity, aircraft?.cruiseAltFt || undefined, { obstacleNm: abeamNm, landmarkNm: abeamNm })
  }, [waypoints, legOverrides, airspaceGeo, obstacleGeo, landmarkGeo, aircraft?.cruiseAltFt, abeamNm])
  const mefGrids = useMefGrids()
  // Terrain gaps settled by the grid (sea level over open sea, the cell maximum over land), as the chart draws them.
  const resolvedTerrain = useMemo(() => resolveTerrainGaps(waypoints, terrainPts, mefGrids), [waypoints, terrainPts, mefGrids])
  // AGL limits lifted onto the terrain so the penetration check compares altitudes.
  const profile = useMemo(
    () => rawProfile && { ...rawProfile, airspaceBands: applyTerrainToBands(rawProfile.airspaceBands, resolvedTerrain) },
    [rawProfile, resolvedTerrain],
  )

  // The time the NOTAM checks look at: the planned flight while its takeoff is ahead, else from now on.
  const plannedAhead = isPlannedAhead(takeoffMs, Date.now())
  const etaMs = useMemo(
    () => (plannedAhead && waypoints.length >= 2 ? routeEtasMs({ waypoints, legOverrides, aircraft, legWinds, depMs: takeoffMs! }) : null),
    [plannedAhead, takeoffMs, waypoints, legOverrides, aircraft, legWinds],
  )
  const period = useMemo(() => plannedPeriod(etaMs), [etaMs])
  const planned = period && period.fetch

  // Regional NOTAMs for the countries the route touches (restricted areas a NOTAM creates).
  const { selected: selectedRegions, available: availableCountries } = useCountries()
  // Served countries (null until the list is known: the no-aviation-data prompt then waits rather than guessing).
  const servedKey = availableCountries ? [...selectedRegions, ...availableCountries.map(c => c.code)].join(',') : ''
  const served = useMemo(() => (servedKey ? servedKey.split(',') : undefined), [servedKey])
  const notamRegions = useMemo(
    () => notamRegionsFor({ selected: selectedRegions, route: waypoints }),
    [selectedRegions, waypoints],
  )
  const regional = useRegionalNotamsState(waypoints.length >= 2 && !!props.signedIn, notamRegions, { planned })
  const regionalNotams = regional.notams
  const vfrNotams = useMemo(() => regionalNotams.filter((n) => !isIfrOnly(n)), [regionalNotams])

  // NOTAMs of the aerodromes the route uses, for the closure check.
  const [alternate] = useAlternate()
  const closureAds = useMemo(() => closurePoints(waypoints, alternate), [waypoints, alternate])
  const closureNotams = useClosureNotams(!!props.signedIn, closureAds.map((a) => a.icao), planned)
  const closures = useMemo(
    () => (closureNotams ? closureChecks(waypoints, alternate, closureNotams, etaMs) : undefined),
    [waypoints, alternate, closureNotams, etaMs],
  )

  // Fetched terrain, or (once the fetch failed) route samples from the terrain grid.
  const msaTerrain = useMemo(
    () => terrainForMsa(waypoints, terrainPts, mefGrids, msaMargins, terrainFailed),
    [waypoints, terrainPts, mefGrids, msaMargins, terrainFailed],
  )
  const msaPts = useMemo<MsaPoint[]>(
    () => computeMsaProfile(msaTerrain.pts, msaMargins, profile ? obstacleTipsForMsa(profile.obstacles, profile.landmarks, (d) => terrainAt(msaTerrain.pts, d)) : undefined, msaTerrain.corridorFt),
    [msaTerrain, msaMargins, profile],
  )

  const unavailable = useMemo(() => {
    const u: PreflightUnavailable = {}
    if (airspace.failed) u.airspace = true
    if (obstacles.failed || landmarks.failed) u.obstacles = true
    if (aerodromes.failed) u.aerodromes = true
    if (!props.signedIn) u.notams = 'Sign in to check restricted areas and aerodrome closures by NOTAM.'
    else if (regional.failed) u.notams = 'The NOTAM service could not be reached, so restricted areas created by NOTAM were not checked.'
    else if (regional.fetchedAt == null) u.notams = 'The NOTAMs are still loading.'
    else if (regional.unavailable) u.notams = `The NOTAM service cannot be reached: areas were checked against the list from ${fmtListAge(regional.fetchedAt)}.`
    return u
  }, [airspace, obstacles, landmarks, aerodromes, regional, props.signedIn])

  // Wind each aerodrome reports itself (not a neighbour's METAR), for the crosswind check.
  const { surfaceWinds, surfaceTempsC } = useMemo(() => ownSurfaceConditions(props.weatherStations ?? []), [props.weatherStations])

  const minute = Math.floor(useMinuteTick() / 5) * 5   // the NOTAM check moves on with the clock, in steps of 5 min
  const warnings = useMemo<PreflightWarning[]>(() => {
    if (!profile) return []
    return computeWarnings(profile, msaPts, aircraft, waypoints, legOverrides, aircraftId, terrainFailed, legWinds, resolveMsaMargins(msaMargins), { terrainPts: msaTerrain.fromGridOnly ? terrainPts : msaTerrain.pts, airspaceLevels, aerodromes: aerodromeGeo, notams: vfrNotams, etaMs, notamWindow: period?.window, airspace: airspaceGeo, closures, unavailable, surfaceWinds, surfaceTempsC, routeReview: props.routeReview, mefGrids, lakes })
  }, [profile, msaPts, aircraft, waypoints, legOverrides, aircraftId, terrainFailed, legWinds, msaMargins, terrainPts, msaTerrain, airspaceLevels, aerodromeGeo, vfrNotams, airspaceGeo, etaMs, period, closures, unavailable, surfaceWinds, surfaceTempsC, props.routeReview, mefGrids, lakes])

  const prompts = useMemo(
    () => computePrompts({ waypoints, legWinds, windsLoading, served, aerodromes: aerodromeGeo }),
    [waypoints, legWinds, windsLoading, served, aerodromeGeo],
  )

  const closuresPending = !!props.signedIn && closureAds.length > 0 && !closures
  const notamsPending = !!props.signedIn && regional.fetchedAt === null && !regional.failed
  // Said only when everything it covers was loaded; a part that failed has its own notice.
  const notamPeriod = !!props.signedIn && regional.fetchedAt !== null && !closuresPending && !closures?.some((c) => c.notams === null)
    ? notamPeriodText(period && period.window, takeoffMs) : null
  const loading = (!terrainDone || closuresPending || notamsPending) && waypoints.length >= 2

  if (waypoints.length < 2) return null

  return (
    <div className={css.panel}>
      {loading && (
        <p className={css.loading}>Checking route…</p>
      )}

      {!loading && !warnings.some((w) => w.level !== 'info') && (
        <div className={css.ok}>
          <span className={css.okIcon}><IconCheck size={14} aria-hidden="true" /></span>
          {warnings.some((w) => w.code === 'notams-unavailable') ? 'No issues found in what was checked (not NOTAMs)' : 'No issues found'}
        </div>
      )}

      {notamPeriod && <p className={css.loading}>{notamPeriod}</p>}

      {warnings.map((w, i) => {
        const fix = w.fix
        return (
        <div
          key={`${w.code}-${i}`}
          className={`${css.card} ${w.level === 'danger' ? css.danger : w.level === 'info' ? css.info : css.warn}`}
        >
          <div className={css.cardTitle}>
            <span className={css.cardIcon}>{w.level === 'danger' ? '✕' : w.level === 'info' ? 'i' : '!'}</span>
            {w.title}
          </div>
          <div className={css.cardDetail}>{w.detail}</div>
          {w.focusNm != null && onShowOnMap && (
            <button
              type="button"
              className={css.fixBtn}
              onClick={() => {
                if (w.legIndex != null) onSelectLeg?.(w.legIndex)
                const pt = coordinateAlongRouteNm(waypoints, w.focusNm ?? 0)
                onShowOnMap(pt.lng, pt.lat)
              }}
            >
              Show on map
            </button>
          )}
          {fix?.kind === 'raise-leg' && onSetLegOverride && (
            <button
              type="button"
              className={css.fixBtn}
              onClick={() => onSetLegOverride(fix.legIndex, { ...(props.legOverrides[fix.legIndex] ?? {}), altFt: fix.altFt })}
            >
              Raise to {fix.altFt.toLocaleString('en-US')} ft
            </button>
          )}
        </div>
        )
      })}

      {prompts.map((p) => (
        <div key={p.code} className={`${css.card} ${css.info}`}>
          <div className={css.cardTitle}>
            <span className={css.cardIcon}>i</span>
            {p.title}
          </div>
          <div className={css.cardDetail}>{p.detail}</div>
        </div>
      ))}
    </div>
  )
}
