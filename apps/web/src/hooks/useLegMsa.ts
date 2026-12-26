/**
 * useLegMsa (web) — minimum safe altitude of every route leg, for the leg
 * table and leg panel (not the chart, which computes its own from the same
 * inputs). Terrain along the route (elevation API, DEM fallback), the abeam
 * corridor maximum from the offline grid when available, and the obstacle
 * tips on the route, combined with the user's margins exactly like the
 * Virtual Radar MSA line.
 *
 * Returns per-leg MSA (ft, 0 = unknown), the leg spans (NM along the route)
 * and the route length, so callers can decide whether a planned level is
 * below MSA with `legBelowMsa` (same endpoint rule as the chart).
 */
import { useEffect, useMemo, useState } from 'react'
import {
  buildVirtualRadarProfile, computeMsaProfile, terrainForMsa, legCorridorMsaFt,
  getMsaLookup, terrainAt, type TerrainPoint,
} from '@open-vfr/shared/virtualRadarCalc'
import { legSpans, legMsaList, type LegSpan } from '@open-vfr/shared/legLevelDrag'
import { loadSafetyCountryGeojson } from '@open-vfr/shared/countryData'
import { getRemoteDem } from '../utils/terrainDem'
import { useSafetyCountries } from '../utils/countryData'
import { API_BASE_URL } from '../utils/env'
import { useMsaMargins } from '../db/useSettings'
import { resolveMsaMargins } from '@open-vfr/shared/msaMargins'
import { obstacleTipsForMsa } from '@open-vfr/shared/obstacleHeights'
import { fetchTerrainProfileShared } from '@open-vfr/shared/terrainCache'
import { useTerrainRetryTick } from './useTerrainRetryTick'
import { useMefGrids } from './useMefGrids'
import type { RouteWaypoint } from '../utils/routeCalc'

const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] }

export type LegMsa = { legMsa: number[]; spans: LegSpan[]; totalNm: number }
const NONE: LegMsa = { legMsa: [], spans: [], totalNm: 0 }

export function useLegMsa(waypoints: RouteWaypoint[]): LegMsa {
  const [terrain, setTerrain] = useState<TerrainPoint[]>([])
  const [failed, setFailed] = useState(false)
  const [obstacleGeo, setObstacleGeo] = useState<GeoJSON.FeatureCollection | null>(null)
  const [landmarkGeo, setLandmarkGeo] = useState<GeoJSON.FeatureCollection | null>(null)
  const [margins] = useMsaMargins()
  const grids = useMefGrids()
  // The safety set (route + position + home): panning the map does not reload them or pull in the countries in view.
  const { key: countriesKey } = useSafetyCountries()

  useEffect(() => {
    loadSafetyCountryGeojson('obstacles').then(setObstacleGeo).catch(() => setObstacleGeo(EMPTY_FC))
    loadSafetyCountryGeojson('landmarks').then(setLandmarkGeo).catch(() => setLandmarkGeo(EMPTY_FC))
  }, [countriesKey])

  const routeKey = waypoints.map((w) => `${w.lat.toFixed(4)},${w.lng.toFixed(4)}`).join('|')
  const retryTick = useTerrainRetryTick(failed)
  useEffect(() => {
    setFailed(false)
    if (waypoints.length < 2) { setTerrain([]); return }
    const ctrl = new AbortController()
    fetchTerrainProfileShared(waypoints, API_BASE_URL, ctrl.signal, getRemoteDem())
      .then(setTerrain)
      .catch(() => { if (!ctrl.signal.aborted) { setTerrain([]); setFailed(true) } })
    return () => ctrl.abort()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey, retryTick])

  // Geometry and obstacles only: the airspace set and level overrides do not
  // change spans or obstacle positions.
  const profile = useMemo(
    () => waypoints.length < 2 || !obstacleGeo
      ? null
      : buildVirtualRadarProfile(waypoints, [], EMPTY_FC, obstacleGeo, landmarkGeo ?? undefined, Infinity, undefined, { obstacleNm: resolveMsaMargins(margins).abeamNm, landmarkNm: resolveMsaMargins(margins).abeamNm }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [routeKey, obstacleGeo, landmarkGeo, margins.abeamNm],
  )

  return useMemo(() => {
    // Fetched terrain, or (once the fetch failed) route samples from the terrain grid.
    const t = terrainForMsa(waypoints, terrain, grids, margins, failed)
    if (!profile || t.pts.length === 0) return NONE
    const obstacles = obstacleTipsForMsa(profile.obstacles, profile.landmarks, (d) => terrainAt(t.pts, d))
    const msaPts = computeMsaProfile(t.pts, margins, obstacles, t.corridorFt)
    const spans = legSpans(profile.altitudeProfile)
    // Floor per leg: its whole corridor incl. the circles around its ends.
    const floors = legCorridorMsaFt(waypoints, grids, margins, obstacles)
    return { legMsa: legMsaList(spans, msaPts, getMsaLookup(msaPts), floors), spans, totalNm: profile.totalNm }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, terrain, failed, grids, margins, routeKey])
}
