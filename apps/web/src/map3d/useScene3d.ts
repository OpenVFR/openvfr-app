/**
 * useScene3d — the map's 3D view: terrain, sky, airspace volumes, the route at its altitudes, obstacles, name tags, the
 * own aircraft, and a camera that follows it. This hook holds what the parts share (the GPU layer, the focus point, the
 * scale and data steps) and puts them together; each part is its own hook:
 *
 *   useSceneLifecycle   on / off, terrain, options, lost WebGL context, clean view
 *   useAirspaceVolumes  airspace → mesh
 *   usePathGeometry     planned route, flown track
 *   useSceneObstacles   obstacles, landmarks, traffic
 *   useSceneTags        name tags
 *   useFollowCamera     aircraft symbol and camera
 *
 * Cost rules (AGENTS.md "Performance and Battery"):
 * - nothing runs while idle: the custom layer draws only when MapLibre renders;
 * - the camera moves once per GPS fix, never in a free-running animation loop;
 * - meshes are rebuilt only when their inputs change (airspace around a focus point that moves in steps, the route after
 *   it has settled);
 * - in flight the map renders at a lower pixel ratio.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { onActiveCountriesChange, onCountryDataRetry } from '@open-vfr/shared/countryData'
import type { GpsPosition } from '@open-vfr/shared/gpsTypes'
import { Scene3dLayer } from './glLayer'
import { localDistanceM } from '@open-vfr/shared/scene3d/mercator'
import type { AirspaceVolume } from '@open-vfr/shared/scene3d/pathAirspace'
import type { Path3dPoint } from '@open-vfr/shared/scene3d/pathMesh'
import { alertVolumes, type AlertLike, type TrafficLike } from '@open-vfr/shared/scene3d/sceneTags'
import { levelBandM, type View3dSettings } from '@open-vfr/shared/scene3d/view3dSettings'
import { onTileManifestChanged } from '@open-vfr/shared/tileManifest'
import type { PlannedRoute } from './plannedRoute'
import type { FollowView, MLMap } from './sceneMap'
import { airspaceReach, NEAR_REACH, refocusM, useAirspaceVolumes, type MissingAirspace } from './useAirspaceVolumes'
import { useFollowCamera, type FollowCamera } from './useFollowCamera'
import { useFlownGeometry, useRouteGeometry } from './usePathGeometry'
import { useQnhNear, type QnhNear } from './useQnhNear'
import { useSceneLifecycle } from './useSceneLifecycle'
import { useSceneObstacles, useTrafficGeometry } from './useSceneObstacles'
import { useSceneTags } from './useSceneTags'

/** Zoom step before the map is there. */
const START_ZOOM_STEP = 12

export interface Scene3dInput {
  map: MLMap | null
  settings: View3dSettings
  visibility: Readonly<Record<string, boolean>>
  ceilingFt: number
  route: PlannedRoute
  /** A flight mode (GPS or simulator) is on: lower pixel ratio, alerts drive the highlights. */
  flying: boolean
  /** The aircraft to draw and follow: the own position in flight, or the virtual aircraft of a preview or replay. */
  tracked: GpsPosition | null
  alerts: readonly AlertLike[]
  satellite: boolean
  /** Live traffic (drawn at its altitude); empty when the traffic layer is off. */
  traffic: readonly TrafficLike[]
  /** A flight log's recorded track at its recorded altitudes, in pieces; empty when none is shown. */
  flown: readonly (readonly Path3dPoint[])[]
}

export interface Scene3dState extends FollowCamera {
  /** The 3D view could not be started; the map is back to 2D. */
  failed: boolean
  /** The airspace drawn. */
  volumes: readonly AirspaceVolume[]
  building: boolean
  missing: MissingAirspace
  qnh: QnhNear | null
}

/** The point airspace and QNH are for: the aircraft, else the map centre, in steps of `stepM`. */
function useFocus(map: MLMap | null, active: boolean, position: GpsPosition | null, stepM: number): { lng: number; lat: number } | null {
  const [focus, setFocus] = useState<{ lng: number; lat: number } | null>(null)
  const tracking = !!position
  useEffect(() => {
    if (!map || !active) return
    const update = () => {
      const p = position ?? map.getCenter()
      setFocus((f) => (f && localDistanceM(f.lng, f.lat, p.lng, p.lat) < stepM ? f : { lng: p.lng, lat: p.lat }))
    }
    update()
    if (tracking) return
    map.on('moveend', update)
    return () => { map.off('moveend', update) }
  }, [map, active, tracking, position, stepM])
  return focus
}

/** The map zoom in half levels: line-like shapes are sized in screen pixels and rebuilt when it changes. Holds still while
 *  an aircraft is followed: sizes then go by the camera's distance, and the zoom drifts with every camera move. */
function useZoomStep(map: MLMap | null, active: boolean, tracking: boolean): number {
  const [step, setStep] = useState(() => (map ? Math.round(map.getZoom() * 2) / 2 : START_ZOOM_STEP))
  useEffect(() => {
    if (!map || !active || tracking) return
    const update = () => setStep(Math.round(map.getZoom() * 2) / 2)
    update()
    map.on('zoomend', update)
    return () => { map.off('zoomend', update) }
  }, [map, active, tracking])
  return step
}

/** Counts up when country data should be loaded again: other countries, a new version, or a file that failed before. */
function useDataTick(active: boolean): [tick: number, reload: () => void] {
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((t) => t + 1), [])
  useEffect(() => {
    if (!active) return
    const offs = [
      onActiveCountriesChange(reload),
      onTileManifestChanged((reason) => { if (reason === 'update') reload() }),
      onCountryDataRetry(reload),
    ]
    return () => { for (const off of offs) off() }
  }, [active, reload])
  return [tick, reload]
}

export function useScene3d(input: Scene3dInput): Scene3dState {
  const { map, settings, visibility, ceilingFt, route, flying, tracked: position, alerts, satellite, traffic } = input
  const [layer] = useState(() => new Scene3dLayer())
  // Without an altitude no camera follows it: in flight the 2D follow moves the map, and sizes go by the map's zoom.
  const followed = !!position && !position.noAlt
  const follow: FollowView = followed ? settings.view : null
  const zoomByCamera = useRef(false)

  const { active, failed } = useSceneLifecycle(map, layer, settings, {
    // With the satellite picture the 2D map hides its hillshade (MapView, section Terrain).
    satellite, hillshade2dOn: !!visibility.hillshade && !satellite, flying, zoomByCamera,
  })
  const zoomStep = useZoomStep(map, active, followed)
  const lastReach = useRef<ReturnType<typeof airspaceReach> | null>(null)
  const reach = followed ? NEAR_REACH : airspaceReach(zoomStep, lastReach.current)
  lastReach.current = reach
  const focus = useFocus(map, active, position, refocusM(reach.radiusM))
  const [dataTick, reload] = useDataTick(active)
  const { qnh, settled: qnhSettled } = useQnhNear(focus, active)

  const airspace = useAirspaceVolumes(layer, { on: active && settings.volumes, focus, reach, visibility, ceilingFt, qnh, qnhSettled, dataTick, reload })
  useRouteGeometry(map, layer, active, route, { follow, zoomStep })
  useFlownGeometry(map, layer, active, input.flown, { follow, zoomStep })
  useSceneObstacles(map, layer, active, {
    route, clean: settings.clean, flying, exaggeration: settings.exaggeration, follow, zoomStep,
    obstaclesOn: visibility.obstacles ?? true, landmarksOn: visibility.landmarks ?? true,
  })
  useTrafficGeometry(map, layer, active, traffic, settings.exaggeration, follow, zoomStep)
  useSceneTags(map, layer, active, { volumes: airspace.volumes, alerts, traffic, aerodromesOn: visibility.aerodromes ?? true, position, dataTick })
  const camera = useFollowCamera(map, layer, active, position, settings, { flying, zoomByCamera })

  // Alerts light volumes up; the level band fades the others.
  const { levelBand, levelBandFt } = settings
  const ownAltFt = position && !position.noAlt ? Math.round(position.altFt / 100) * 100 : null
  useEffect(() => {
    if (!active) return
    const { ahead, inside } = alertVolumes(airspace.volumes, alerts)
    layer.setStyle({ highlight: ahead, inside, band: levelBandM({ levelBand, levelBandFt }, ownAltFt, route.levelsFt) })
  }, [layer, active, airspace.volumes, alerts, levelBand, levelBandFt, ownAltFt, route])

  return { failed, ...airspace, qnh, ...camera }
}
