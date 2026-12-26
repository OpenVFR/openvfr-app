/** Obstacles, landmarks and other aircraft as 3D shapes at their real height. */
import { useEffect } from 'react'
import type { DataDrivenPropertyValueSpecification } from 'maplibre-gl'
import { obstacleColor } from '@open-vfr/shared/featureColors'
import { effectiveHeight } from '@open-vfr/shared/obstacleHeights'
import { opacityWithoutKinds } from '@open-vfr/shared/pointSymbolStyle'
import { baseLayerId } from '../utils/pointTiles'
import type { Scene3dLayer } from './glLayer'
import { FT_TO_M } from '@open-vfr/shared/scene3d/limits3d'
import { aircraftSymbol, dropLines, landmarkModels, masts, MODELLED_LANDMARKS, type Landmark3d, type Mast3d } from '@open-vfr/shared/scene3d/pathMesh'
import { distanceToPathM } from '@open-vfr/shared/scene3d/pathAirspace'
import { TRAFFIC_3D_COLOR } from '@open-vfr/shared/featureColors'
import { type TrafficLike } from '@open-vfr/shared/scene3d/sceneTags'
import { nearestSpots, type Spot } from '@open-vfr/shared/scene3d/spots'
import type { PlannedRoute } from './plannedRoute'
import { concat, layerIdsStarting, metresPerPx, originAt, terrainHeightM, type FollowView, type MLMap } from './sceneMap'

/** Drawn at most (nearest the view centre first). */
const MAX_MASTS = 600
const MAX_LANDMARKS = 1200
/** Clean view: obstacles and landmarks within this of the planned route, or of the view centre, are drawn. */
const CLEAN_ROUTE_M = 9_260
const CLEAN_CENTRE_M = 8_000
/** In flight the view centre lies ahead of the aircraft: keep obstacles well past it. */
const CLEAN_CENTRE_FLYING_M = 20_000
const TRAFFIC_SPAN_M = 72

const LANDMARK_SYMBOLS = 'landmarks-icon', OBSTACLE_SYMBOLS = 'obstacles-circle'
/** The flat layers of the landmarks and what makes each of them invisible. */
const LANDMARK_OPACITY = {
  'landmarks-icon': ['icon-opacity'],
  'landmarks-badge': ['circle-opacity', 'circle-stroke-opacity'],
  'landmarks-badge-count': ['text-opacity'],
} as const
type OpacityProp = (typeof LANDMARK_OPACITY)[keyof typeof LANDMARK_OPACITY][number]
type OpacityValue = DataDrivenPropertyValueSpecification<number> | undefined
const modelled: ReadonlySet<string> = new Set(MODELLED_LANDMARKS)

const heightOf = (s: Spot) => effectiveHeight(s.kind, s.props.height_m as number | null, s.props.height_est_m as number | null).heightM

/** What the 2D obstacle and landmark layers show in view, as masts and models. */
export function useSceneObstacles(map: MLMap | null, layer: Scene3dLayer, active: boolean, opts: {
  route: PlannedRoute; clean: boolean; flying: boolean; exaggeration: number; follow: FollowView; zoomStep: number
  /** The layer switches: with one changed the shapes are worked out again, also when the view has not moved. */
  obstaclesOn: boolean; landmarksOn: boolean
}): void {
  const { route, clean, flying, exaggeration, follow, zoomStep, obstaclesOn, landmarksOn } = opts
  useEffect(() => {
    if (!map || !active) return
    let lastSpot = '', lastKey = ''
    /** Every feature in the loaded tiles, not the drawn symbols: on the flat map one symbol stands for a whole crowd. */
    const inView = (baseId: string, fromZoom: number) => layerIdsStarting(map, baseId)
      .filter((id) => baseLayerId(id) === baseId && map.getLayoutProperty(id, 'visibility') !== 'none')
      .flatMap((id) => {
        const l = map.getLayer(id) as { source?: string; sourceLayer?: string } | undefined
        return l?.source && map.getZoom() >= fromZoom ? map.querySourceFeatures(l.source, { sourceLayer: l.sourceLayer }) : []
      })
    /** `settled`: the map is idle, so the terrain in view has loaded and a height of 0 is sea level. */
    const update = (settled: boolean) => {
      // Once settled, rebuilt only when the view has moved about a kilometre or changed zoom: in flight the map settles
      // after every position update, and re-querying then would redraw every second for nothing.
      const c = map.getCenter()
      const spot = `${c.lng.toFixed(2)},${c.lat.toFixed(2)},${Math.round(map.getZoom() * 2)},${Math.round(map.getBearing() / 30)}`
      if (spot === lastSpot) return
      if (settled) lastSpot = spot
      const centreM = flying ? CLEAN_CENTRE_FLYING_M : CLEAN_CENTRE_M
      const wanted = (s: Spot, d: number) => !clean || d <= centreM || distanceToPathM(s.lng, s.lat, route.waypoints) <= CLEAN_ROUTE_M
      const base = (s: Spot) => terrainHeightM(map, s.lng, s.lat, exaggeration, settled) ?? (Number(s.props.elevation_m) || 0)

      const obstacles = nearestSpots(obstaclesOn ? inView(OBSTACLE_SYMBOLS, 8) : [], c, MAX_MASTS, wanted)
      const taken = new Set(obstacles.map((s) => s.key))
      const landmarks = nearestSpots(landmarksOn ? inView(LANDMARK_SYMBOLS, 10) : [], c, MAX_LANDMARKS, (s, d) => modelled.has(s.kind) && !taken.has(s.key) && wanted(s, d))
      const mastItems = obstacles.map((s): Mast3d => { const b = base(s); return { lng: s.lng, lat: s.lat, baseM: b, topM: b + heightOf(s), color: obstacleColor(s.kind), rotor: s.kind === 'wind_turbine' } })
      const landmarkItems = landmarks.map((s): Landmark3d => ({ kind: s.kind, lng: s.lng, lat: s.lat, baseM: base(s), heightM: heightOf(s) }))

      const facing = Math.round(map.getBearing() / 30) * 30 // turbine rotors turn with the view, in steps
      const key = [...mastItems, ...landmarkItems].map((m) => `${m.lng},${m.lat},${Math.round(m.baseM)}`).join('|') + (mastItems.some((m) => m.rotor) ? facing : '')
      if (key === lastKey) return
      lastKey = key
      const px = metresPerPx(map, follow)
      const origin = originAt(c.lng, c.lat)
      layer.setGeometry({
        masts: masts(mastItems, origin, Math.max(10, px * 2.5), facing),
        landmarks: landmarkModels(landmarkItems, origin, Math.min(4, Math.max(1, px / 3))),
      }, origin)
    }
    const onIdle = () => update(true)
    lastKey = '-' // the first run always draws, also when there is nothing (any more)
    update(false)
    map.on('idle', onIdle)
    return () => { map.off('idle', onIdle) }
  }, [map, layer, active, route, clean, flying, exaggeration, follow, zoomStep, obstaclesOn, landmarksOn])

  // The flat symbols of modelled landmarks are hidden meanwhile (all of them in the clean view); a tap still finds them.
  useEffect(() => {
    if (!map || !active) return
    const done = new Set<string>()
    /** The style's own values, by base layer and property. A country's layers added while 3D is on are copies of the
     *  already hidden ones (syncPointTiles), so their own value is not the original: the base layer's is. */
    const originals = new Map<string, OpacityValue>()
    const forEachOpacity = (id: string, fn: (prop: OpacityProp, key: string) => void) => {
      for (const prop of LANDMARK_OPACITY[baseLayerId(id) as keyof typeof LANDMARK_OPACITY] ?? []) fn(prop, `${baseLayerId(id)}|${prop}`)
    }
    const apply = () => {
      for (const id of layerIdsStarting(map, 'landmarks-')) {
        if (done.has(id)) continue
        done.add(id)
        forEachOpacity(id, (prop, key) => {
          if (!originals.has(key)) originals.set(key, map.getPaintProperty(id, prop) as OpacityValue)
          map.setPaintProperty(id, prop, clean ? 0 : opacityWithoutKinds(originals.get(key), MODELLED_LANDMARKS) as OpacityValue)
        })
      }
    }
    apply()
    map.on('styledata', apply) // another country's layers, added later
    return () => {
      map.off('styledata', apply)
      for (const id of done) {
        if (map.getLayer(id)) forEachOpacity(id, (prop, key) => map.setPaintProperty(id, prop, originals.get(key)))
      }
    }
  }, [map, active, clean])
}

/** Live traffic at its altitude, with a line down to the ground. */
export function useTrafficGeometry(
  map: MLMap | null, layer: Scene3dLayer, active: boolean, traffic: readonly TrafficLike[], exaggeration: number, follow: FollowView, zoomStep: number,
): void {
  useEffect(() => {
    if (!map || !active) return
    const c = map.getCenter()
    const origin = originAt(c.lng, c.lat)
    const air = traffic.filter((t) => !t.onGround && Number.isFinite(t.altFt))
    const ground = air.map((t) => terrainHeightM(map, t.lon, t.lat, exaggeration) ?? NaN)
    layer.setGeometry({
      traffic: concat([
        ...air.map((t) => aircraftSymbol(t.lon, t.lat, t.altFt * FT_TO_M, t.trackDeg, origin, TRAFFIC_3D_COLOR, TRAFFIC_SPAN_M, null)),
        dropLines(air.map((t) => ({ lng: t.lon, lat: t.lat, altM: t.altFt * FT_TO_M })), ground, origin, TRAFFIC_3D_COLOR, Math.max(6, metresPerPx(map, follow) * 1.5)),
      ]),
    }, origin)
  }, [map, layer, active, traffic, exaggeration, follow, zoomStep])
}
