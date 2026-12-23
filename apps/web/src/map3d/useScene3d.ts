/**
 * useScene3d — the map's 3D view: terrain, sky, airspace volumes, the route at
 * its altitudes, the own aircraft, and (while flying) a camera that follows
 * the aircraft.
 *
 * Everything goes through MapLibre's runtime API (addSource / addLayer /
 * setTerrain / setSky): the style is never reloaded (AGENTS.md). Turning 3D
 * off removes all of it and returns the map to flat north-up 2D.
 *
 * Cost rules (AGENTS.md "Performance and Battery"):
 * - nothing runs while idle: the custom layer draws only when MapLibre renders;
 * - the camera moves once per GPS fix (or, with smooth motion on, a few
 *   in-between frames per second), never in a free-running animation loop;
 * - meshes are rebuilt only when their inputs change (airspace around a focus
 *   point that moves in steps, the route after it has settled);
 * - in flight the map renders at a lower pixel ratio.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import * as maplibregl from 'maplibre-gl'
import { planAirspaceMesh, buildAirspaceMesh, type VolumeMeta } from '@open-vfr/shared/scene3d/airspaceMesh'
import { routePath3d, pathRibbon, dropLines, aircraftSymbol, masts, pathCurtain, densifyPath, landmarkModels, MODELLED_LANDMARKS, flownPath3d, type Mast3d, type Landmark3d, type Flown3dPoint } from '@open-vfr/shared/scene3d/pathMesh'
import { airspaceVolumes, distanceToPathM, volumeTitle, type AirspaceVolume } from '@open-vfr/shared/scene3d/pathAirspace'
import { effectiveHeight } from '@open-vfr/shared/obstacleHeights'
import { AERODROME_COLORS, OBSTACLE_COLORS } from '@open-vfr/shared/featureColors'
import { airspaceVolumeColor } from '@open-vfr/shared/airspaceColors'
import { onServedCountriesChange } from '@open-vfr/shared/countryData'
import { SceneLabels, type SceneLabel } from '@open-vfr/shared/scene3d/glLabels'
import labelCss from './Scene3dControls.module.css'
import { ensureBasemap3d, removeBasemap3d } from '@open-vfr/shared/scene3d/glBasemap'
import { cameraPose, cameraTrack, lerpPose, metresPerPxAtAircraft, poseCentre, type CameraPose } from '@open-vfr/shared/scene3d/camera3d'
import { mercX, mercY, localDistanceM } from '@open-vfr/shared/scene3d/mercator'
import { levelBandM, type View3dSettings } from '@open-vfr/shared/scene3d/view3dSettings'
import { FT_TO_M } from '@open-vfr/shared/scene3d/limits3d'
import { loadCountryGeojson, onActiveCountriesChange } from '@open-vfr/shared/countryData'
import { onTileManifestChanged } from '@open-vfr/shared/tileManifest'
import { PLAN_COLOR, FLOWN_COLOR, SKY_TOP, SKY_BOTTOM } from '@open-vfr/shared/radarStyle'
import { formatNumber } from '@open-vfr/shared/formatNumber'
import type { GpsPosition } from '@open-vfr/shared/gpsTypes'
import type { RouteWaypoint } from '@open-vfr/shared/routeCalc'
import type { LegOverride } from '@open-vfr/shared/types'
import { Scene3dLayer } from '@open-vfr/shared/scene3d/glLayer'
import { registerDemProtocol, demSourceSpec, groundElevationsM, releaseDemArchives, DEM_SOURCE_ID } from './terrainDem3d'
import { airspaceInclude3d } from './airspaceFilter3d'
import { useQnhNear, type QnhNear } from './useQnhNear'

const LAYER_ID = 'scene3d'
const RELIEF_ID = 'scene3d-relief'
/** Airspace is built for this radius around the focus point (map centre, or the aircraft in flight). */
const VOLUME_RADIUS_M = 120_000
const VOLUME_RADIUS_FLYING_M = 90_000
/** The focus moves in steps: rebuild only after it has moved this far. */
const REFOCUS_M = 30_000
/** Wait for edits to settle before rebuilding the route (ms). */
const ROUTE_SETTLE_MS = 500
/** A pan / tilt / zoom by hand pauses following for this long. */
export const FOLLOW_PAUSE_MS = 20_000
/** In-between camera frames per second with smooth motion on. */
const SMOOTH_FPS = 4
/** Own-aircraft symbol span (m): big enough to see from the chase camera. */
const AIRCRAFT_SPAN_M = 110
/** Route ribbon [width, height] (m) while following: narrower than the wings, wider from the high camera. */
const FOLLOW_RIBBON_M: Record<View3dSettings['view'], [number, number]> = { chase: [26, 14], pilot: [26, 14], overview: [110, 60] }
/** In flight, render at most at this device-pixel ratio (fewer pixels: less GPU work and heat). */
const FLIGHT_PIXEL_RATIO = 1.5
export const PILOT_PITCH = 84
/** Obstacles drawn in 3D at most (nearest the view centre first). */
const MAX_MASTS = 600
/** Landmark models drawn at most (nearest the view centre first). */
const MAX_LANDMARKS = 1200
const MAX_VOLUME_TAGS = 10
/** The first few tags show limits; the rest, and those farther than TAG_FULL_M, the name only. */
const FULL_VOLUME_TAGS = 4
const TAG_FULL_M = 25_000
const MAX_AERODROME_TAGS = 6
/** Clean view: obstacles and landmarks within this of the planned route, or of the view centre, are drawn. */
const CLEAN_ROUTE_M = 9_260
const CLEAN_CENTRE_M = 8_000
/** In flight the view centre lies ahead of the aircraft: keep obstacles well past it. */
const CLEAN_CENTRE_FLYING_M = 20_000
/** Flat 2D symbols that only clutter a tilted view (their 3D counterpart or tag stands in, or they are planning detail).
 *  Made transparent, not hidden: a tap still finds them. Mandatory reporting points and NOTAM marks stay. */
const CLEAN_HIDDEN = ['airspace-label-', 'landmarks-label', 'obstacles-', 'navaids-', 'waypoints-rp-', 'waypoints-hold-', 'ad-holding-',
  'ad-reporting-point-', 'aerodromes-label', 'taxiway-label', 'windsock', 'model-field-osm', 'power-', 'aerialway']
const MAX_TRAFFIC_TAGS = 6
const TRAFFIC_COLOR = '#22d3ee'
/** Own aircraft: white like the 2D own-ship symbol. */
const OWN_COLOR = '#ffffff'
/** Curtain under the route: one ground sample every this many metres. */
const CURTAIN_STEP_M = 600
/** Route ribbon width in screen pixels (at the map centre). */
const ROUTE_PX = 7
/** Volumes farther than this from the view centre get no tag (unless being entered). */
const TAG_RANGE_M = 40_000

/** Tag order: what restricts a VFR flight first (restricted, CTR, controlled), activity areas last. */
function tagRank(v: VolumeMeta): number {
  const d = v.cls === 'D' && v.type === 'D' ? 'R' : v.cls
  if (d === 'R' || d === 'P' || d === 'TRA') return 0
  if (v.type === 'CTR') return 1
  if ('ABCD'.includes(d) && d.length === 1) return 2
  if (d === 'E' || ['RMZ', 'TMZ', 'ATZ'].includes(v.type)) return 3
  return 4
}

/** Tag height: on the ceiling, but no higher than 2,500 m over the floor (an UNL top would put it out of sight). */
function tagAltM(v: VolumeMeta): number {
  const floor = Number.isFinite(v.bottomM) ? v.bottomM : 800
  return Math.min(Number.isFinite(v.topM) ? v.topM : floor + 2500, floor + 2500)
}

interface AerodromeTag { id: string; lng: number; lat: number; elevM: number; title: string; sub: string; rank: number }

/** Aerodromes worth a tag (no heliports), the ones with a tower first. */
function aerodromeTags(fc: GeoJSON.FeatureCollection): AerodromeTag[] {
  const out: AerodromeTag[] = []
  for (const f of fc.features) {
    const p = f.properties as Record<string, unknown> | null
    if (!p || f.geometry?.type !== 'Point' || p.type === 'HP') continue
    const [lng, lat] = f.geometry.coordinates as [number, number]
    const icao = String(p.icao ?? ''), name = String(p.name ?? ''), ft = Number(p.elevation_ft)
    if (!icao && !name) continue
    const elev = p.elevation_ft != null && Number.isFinite(ft) ? `${formatNumber(Math.round(ft))} ft` : ''
    out.push({
      id: `${icao}|${lng}|${lat}`, lng, lat, elevM: elev ? ft * FT_TO_M : 0, title: icao || name,
      sub: [icao ? name : '', elev].filter(Boolean).join(' · '), rank: p.towered === true ? 0 : 1,
    })
  }
  return out
}

export interface AlertLike {
  name: string; lower: string; upper: string; inside: boolean
}

export interface TrafficLike {
  icao24: string; callsign: string | null; lat: number; lon: number; altFt: number; trackDeg: number; onGround: boolean
}

export interface Scene3dInput {
  map: maplibregl.Map | null
  enabled: boolean
  settings: View3dSettings
  visibility: Readonly<Record<string, boolean>>
  ceilingFt: number
  waypoints: readonly RouteWaypoint[]
  legOverrides: readonly LegOverride[]
  defaultAltFt: number
  /** A flight mode (GPS or simulator) is on: lower pixel ratio, alerts drive the highlights. */
  flying: boolean
  /** The aircraft to draw and follow: the own position in flight, or the route preview's virtual aircraft. */
  tracked: GpsPosition | null
  alerts: readonly AlertLike[]
  satellite: boolean
  /** Live traffic (drawn at its altitude); empty when the traffic layer is off. */
  traffic: readonly TrafficLike[]
  /** A flight log's recorded track, drawn at its recorded altitudes; null when none is shown. */
  flown: readonly Flown3dPoint[] | null
}

export interface Scene3dState {
  /** The airspace drawn. */
  volumes: readonly AirspaceVolume[]
  /** Some volume heights are approximate (no QNH for flight levels, missing terrain for AGL limits). */
  approx: boolean
  qnh: QnhNear | null
  building: boolean
  /** The camera follows the aircraft (flying, not paused by a gesture). */
  following: boolean
  followPausedUntil: number | null
  resumeFollow: () => void
  /** Tilt / turn helpers for the on-screen controls. */
  tilt: (deltaDeg: number) => void
  resetView: () => void
}

type Map = maplibregl.Map

/** Metres per CSS pixel, for sizing symbols: at the map centre, or at the aircraft while the camera follows one. */
function metresPerPx(map: Map, follow: View3dSettings['view'] | null = null): number {
  if (follow) return metresPerPxAtAircraft(follow, map.getCanvas().clientHeight)
  const c = map.getCenter()
  return (40075016.686 * Math.cos((c.lat * Math.PI) / 180)) / (512 * Math.pow(2, map.getZoom()))
}

function originAround(lng: number, lat: number): [number, number] {
  return [mercX(lng), mercY(lat)]
}

function firstLayerIdStarting(map: Map, prefixes: string[]): string | undefined {
  const layers = map.getStyle()?.layers ?? []
  for (const p of prefixes) {
    const l = layers.find((x) => x.id.startsWith(p))
    if (l) return l.id
  }
  return undefined
}

type MousePitchHandler = { enable(): void; disable(): void }
const mousePitch = (map: Map): MousePitchHandler | undefined =>
  (map.dragRotate as unknown as { _mousePitch?: MousePitchHandler })._mousePitch

function enter3d(map: Map, layer: Scene3dLayer, s: View3dSettings, satellite: boolean, hillshade2dOn: boolean): void {
  registerDemProtocol()
  if (!map.getSource(DEM_SOURCE_ID)) map.addSource(DEM_SOURCE_ID, demSourceSpec())
  if (!map.getLayer(RELIEF_ID)) {
    map.addLayer({
      id: RELIEF_ID,
      type: 'hillshade',
      source: DEM_SOURCE_ID,
      layout: { visibility: s.relief && !hillshade2dOn ? 'visible' : 'none' },
      paint: {
        'hillshade-exaggeration': satellite ? 0.15 : 0.4,
        'hillshade-illumination-anchor': 'map',
        'hillshade-shadow-color': 'rgba(30, 35, 55, 0.55)',
        'hillshade-highlight-color': 'rgba(255, 255, 255, 0.22)',
        'hillshade-accent-color': 'rgba(40, 40, 50, 0.25)',
      },
    }, firstLayerIdStarting(map, ['hillshade-water-cover', 'airspace-']))
  }
  map.setTerrain({ source: DEM_SOURCE_ID, exaggeration: s.exaggeration })
  map.setSky({
    'sky-color': SKY_TOP,
    'horizon-color': SKY_BOTTOM,
    'fog-color': '#dde6ee',
    'sky-horizon-blend': 0.6,
    'horizon-fog-blend': 0.7,
    'fog-ground-blend': 0.75,
    'atmosphere-blend': 0.5,
  })
  map.setMaxPitch(85)
  map.touchPitch.enable()
  mousePitch(map)?.enable()
  ensureBasemap3d(map, { buildings: s.buildings, peaks: s.peaks, satellite })
  if (!map.getLayer(LAYER_ID)) map.addLayer(layer)
}

function exit3d(map: Map): void {
  if (map.getLayer(LAYER_ID)) map.removeLayer(LAYER_ID)
  removeBasemap3d(map)
  map.setTerrain(null)
  map.setSky({})
  if (map.getLayer(RELIEF_ID)) map.removeLayer(RELIEF_ID)
  if (map.getSource(DEM_SOURCE_ID)) map.removeSource(DEM_SOURCE_ID)
  map.touchPitch.disable()
  mousePitch(map)?.disable()
  releaseDemArchives()
  map.easeTo({ pitch: 0, duration: 400 })
  map.once('moveend', () => { if (!map.getTerrain()) map.setMaxPitch(0) })
}

/** Alert → volume index by name and published limits (the same feature both sides). */
function alertVolumes(volumes: readonly VolumeMeta[], alerts: readonly AlertLike[]): { ahead: number[]; inside: number[] } {
  const ahead: number[] = [], inside: number[] = []
  for (const a of alerts) {
    const v = volumes.find((m) => m.name === a.name && m.lowerText === a.lower && m.upperText === a.upper)
    if (!v) continue
    ;(a.inside ? inside : ahead).push(v.index)
  }
  return { ahead, inside }
}

export function useScene3d(input: Scene3dInput): Scene3dState {
  const { map, enabled, settings, flying } = input
  const position = input.tracked
  const tracking = !!position
  const layerRef = useRef<Scene3dLayer | null>(null)
  const [active, setActive] = useState(false)
  const [volumes, setVolumes] = useState<AirspaceVolume[]>([])
  const [building, setBuilding] = useState(false)
  const [followPausedUntil, setFollowPausedUntil] = useState<number | null>(null)
  const followPausedRef = useRef<number | null>(null)
  followPausedRef.current = followPausedUntil
  const programmaticRef = useRef(false)

  // Focus point for airspace and QNH: the aircraft in flight, else the map centre (stepped, see REFOCUS_M).
  const [focus, setFocus] = useState<{ lng: number; lat: number } | null>(null)
  const qnh = useQnhNear(focus, active)

  // ── enter / leave 3D ──────────────────────────────────────────────────
  const hillshade2dOn = !!input.visibility.hillshade
  useEffect(() => {
    if (!map || !enabled) return
    const layer = layerRef.current ?? (layerRef.current = new Scene3dLayer(LAYER_ID))
    try {
      enter3d(map, layer, settings, input.satellite, hillshade2dOn)
    } catch (err) {
      console.error('[3d] could not start the 3D view', err)
      return
    }
    setActive(true)
    if (!flying) map.easeTo({ pitch: 60, duration: 700 })
    return () => {
      setActive(false)
      setVolumes([])
      try { exit3d(map) } catch (err) { console.warn('[3d] leaving 3D', err) }
    }
    // enter/leave only on these; option changes are applied by the effects below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, enabled])

  // ── option changes while in 3D ────────────────────────────────────────
  useEffect(() => {
    if (!map || !active) return
    map.setTerrain({ source: DEM_SOURCE_ID, exaggeration: settings.exaggeration })
    if (map.getLayer(RELIEF_ID)) {
      map.setLayoutProperty(RELIEF_ID, 'visibility', settings.relief && !hillshade2dOn ? 'visible' : 'none')
      map.setPaintProperty(RELIEF_ID, 'hillshade-exaggeration', input.satellite ? 0.15 : 0.4)
    }
    layerRef.current?.setStyle({ exaggeration: settings.exaggeration, showCaps: settings.caps, opacity: settings.volumes ? 1 : 0 })
  }, [map, active, settings.exaggeration, settings.relief, settings.caps, settings.volumes, input.satellite, hillshade2dOn])

  // A lost WebGL context drops the custom layer's GPU buffers: put the layer back.
  useEffect(() => {
    if (!map || !active) return
    const restore = () => {
      const l = layerRef.current
      if (!l) return
      if (map.getLayer(LAYER_ID)) map.removeLayer(LAYER_ID)
      layerRef.current = new Scene3dLayer(LAYER_ID)
      map.addLayer(layerRef.current)
      setRebuildTick((t) => t + 1)
    }
    map.on('webglcontextrestored', restore)
    return () => { map.off('webglcontextrestored', restore) }
  }, [map, active])
  const [rebuildTick, setRebuildTick] = useState(0)

  // ── pixel ratio in flight ─────────────────────────────────────────────
  useEffect(() => {
    if (!map || !active || !flying) return
    const full = window.devicePixelRatio || 1
    if (full <= FLIGHT_PIXEL_RATIO) return
    map.setPixelRatio(FLIGHT_PIXEL_RATIO)
    return () => { map.setPixelRatio(window.devicePixelRatio || 1) }
  }, [map, active, flying])

  // ── focus point (stepped) ─────────────────────────────────────────────
  useEffect(() => {
    if (!map || !active) return
    const update = () => {
      const p = position ? { lng: position.lng, lat: position.lat } : map.getCenter()
      setFocus((f) => (f && localDistanceM(f.lng, f.lat, p.lng, p.lat) < REFOCUS_M ? f : { lng: p.lng, lat: p.lat }))
    }
    update()
    if (tracking) return
    map.on('moveend', update)
    return () => { map.off('moveend', update) }
  }, [map, active, tracking, position])

  // Line-like geometry (route ribbon, masts, drop lines) is sized in screen pixels at the current zoom, so it reads
  // the same close in and far out; rebuilt when the zoom has changed by half a level.
  const [zoomStep, setZoomStep] = useState(0)
  useEffect(() => {
    if (!map || !active) return
    const upd = () => setZoomStep(Math.round(map.getZoom() * 2) / 2)
    upd()
    map.on('zoomend', upd)
    return () => { map.off('zoomend', upd) }
  }, [map, active])

  // Country data or manifest changed: rebuild.
  const [dataTick, setDataTick] = useState(0)
  useEffect(() => {
    if (!active) return
    const bump = () => setDataTick((t) => t + 1)
    const a = onActiveCountriesChange(bump)
    const b = onTileManifestChanged((reason) => { if (reason === 'update') bump() })
    return () => { a(); b() }
  }, [active])

  // ── airspace volumes ──────────────────────────────────────────────────
  const volumesOn = settings.volumes
  const qnhHpa = qnh?.qnhHpa ?? null
  const { visibility, ceilingFt } = input
  useEffect(() => {
    if (!active || !volumesOn || !focus) return
    const layer = layerRef.current
    if (!layer) return
    const ac = new AbortController()
    const t0 = performance.now()
    setBuilding(true)
    void (async () => {
      try {
        const fc = await loadCountryGeojson('airspace')
        if (ac.signal.aborted) return
        const include = airspaceInclude3d(visibility, ceilingFt)
        const radius = tracking ? VOLUME_RADIUS_FLYING_M : VOLUME_RADIUS_M
        const near = (bbox: number[] | undefined, coords: unknown) => {
          // cheap bbox test against the focus circle (feature bbox from its first ring)
          let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
          const walk = (c: unknown): void => {
            if (typeof (c as number[])[0] === 'number') {
              const [x, y] = c as number[]
              if (x! < minX) minX = x!; if (x! > maxX) maxX = x!; if (y! < minY) minY = y!; if (y! > maxY) maxY = y!
            } else for (const k of c as unknown[]) walk(k)
          }
          if (bbox) [minX, minY, maxX, maxY] = bbox as [number, number, number, number]
          else walk(coords)
          const cx = Math.max(minX, Math.min(focus.lng, maxX)), cy = Math.max(minY, Math.min(focus.lat, maxY))
          return localDistanceM(focus.lng, focus.lat, cx, cy) <= radius
        }
        const feats = fc.features.filter((f) => f.geometry && near(f.bbox as number[] | undefined, (f.geometry as GeoJSON.Polygon).coordinates))
        const plan = planAirspaceMesh(feats as never, { qnhHpa, include: (p) => include(p) })
        const ground = plan.groundPoints.length ? await groundElevationsM(plan.groundPoints, ac.signal) : null
        if (ac.signal.aborted) return
        const origin = originAround(focus.lng, focus.lat)
        const mesh = buildAirspaceMesh(plan, ground, origin)
        layer.setGeometry({ airspaceTriangles: mesh.triangles, wallVertexCount: mesh.wallVertexCount, airspaceLines: mesh.lines }, origin)
        setVolumes(airspaceVolumes(mesh.volumes, feats as never))
        if (import.meta.env.DEV) console.debug(`[3d] ${mesh.volumes.length} volumes, ${plan.groundPoints.length / 2} terrain samples, ${Math.round(performance.now() - t0)} ms`)
      } catch (err) {
        if (!ac.signal.aborted) console.warn('[3d] airspace volumes failed', err)
      } finally {
        if (!ac.signal.aborted) setBuilding(false)
      }
    })()
    return () => ac.abort()
  }, [active, volumesOn, focus, qnhHpa, visibility, ceilingFt, tracking, dataTick, rebuildTick])

  useEffect(() => {
    if (!volumesOn && layerRef.current && active) {
      layerRef.current.setGeometry({ airspaceTriangles: new Float32Array(0), wallVertexCount: 0, airspaceLines: new Float32Array(0) }, [0, 0])
      setVolumes([])
    }
  }, [volumesOn, active])

  // ── route at its altitudes ────────────────────────────────────────────
  const { waypoints, legOverrides, defaultAltFt } = input
  const routeKey = JSON.stringify([waypoints.map((w) => [w.lng, w.lat, w.elevationFt ?? null]), legOverrides.map((o) => o?.altFt ?? null), defaultAltFt])
  useEffect(() => {
    if (!active) return
    const layer = layerRef.current
    if (!layer) return
    const ac = new AbortController()
    const timer = window.setTimeout(() => {
      void (async () => {
        const origin = layer ? (focus ? originAround(focus.lng, focus.lat) : [0, 0] as [number, number]) : [0, 0] as [number, number]
        if (waypoints.length < 2) { layer.setGeometry({ route: new Float32Array(0), drops: new Float32Array(0), curtain: new Float32Array(0) }, origin); return }
        const pts = routePath3d(waypoints, legOverrides, defaultAltFt)
        const px = map ? metresPerPx(map, tracking ? settings.view : null) : 30
        const turn = waypoints.map((w) => ({ lng: w.lng, lat: w.lat, altM: 0 }))
        // drop lines at the turning points, from the planned height (the highest path point there)
        for (const t of turn) for (const p of pts) if (Math.abs(p.lng - t.lng) < 1e-9 && Math.abs(p.lat - t.lat) < 1e-9) t.altM = Math.max(t.altM, p.altM)
        const flat: number[] = []
        for (const t of turn) flat.push(t.lng, t.lat)
        const dense = densifyPath(pts, CURTAIN_STEP_M)
        for (const p of dense) flat.push(p.lng, p.lat)
        const g = await groundElevationsM(flat, ac.signal)
        if (ac.signal.aborted) return
        const gTurn = g.subarray(0, turn.length), gDense = g.subarray(turn.length)
        layer.setGeometry({
          route: pathRibbon(pts, origin, PLAN_COLOR, tracking
            ? { widthM: FOLLOW_RIBBON_M[settings.view][0], heightM: FOLLOW_RIBBON_M[settings.view][1] }
            : { widthM: Math.max(60, px * ROUTE_PX), heightM: Math.max(30, px * ROUTE_PX * 0.7) }),
          drops: dropLines(turn, gTurn, origin, PLAN_COLOR, Math.max(12, px * 2)),
          curtain: pathCurtain(dense, gDense, origin, PLAN_COLOR, 0.2),
        }, origin)
      })().catch((err) => { if (!ac.signal.aborted) console.warn('[3d] route failed', err) })
    }, ROUTE_SETTLE_MS)
    return () => { clearTimeout(timer); ac.abort() }
    // the origin follows the airspace focus, so the route is rebuilt with it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, routeKey, focus, rebuildTick, zoomStep, tracking, settings.view])

  // ── a flight log's track at its recorded altitudes ────────────────────
  const { flown } = input
  const flownFramed = useRef<readonly Flown3dPoint[] | null>(null)
  useEffect(() => {
    const layer = layerRef.current
    if (!map || !active || !layer) return
    const origin = focus ? originAround(focus.lng, focus.lat) : [0, 0] as [number, number]
    if (!flown || flown.length < 2) { layer.setGeometry({ flown: new Float32Array(0), flownCurtain: new Float32Array(0) }, origin); flownFramed.current = null; return }
    // A newly shown log: frame the whole track once, tilted.
    if (flownFramed.current !== flown && !position) {
      flownFramed.current = flown
      let w = Infinity, s2 = Infinity, e = -Infinity, n = -Infinity
      for (const p of flown) { w = Math.min(w, p.lng); e = Math.max(e, p.lng); s2 = Math.min(s2, p.lat); n = Math.max(n, p.lat) }
      map.fitBounds([[w, s2], [e, n]], { padding: 80, pitch: 55, duration: 0, maxZoom: 13 })
      return // the focus follows the move; the track is built for the new origin
    }
    const ac = new AbortController()
    const pieces = flownPath3d(flown, 2500)
    const px = metresPerPx(map, tracking ? settings.view : null)
    const ribbons: Float32Array[] = [], curtains: Float32Array[] = []
    void (async () => {
      for (const piece of pieces) {
        const flat: number[] = []
        for (const q of piece) flat.push(q.lng, q.lat)
        const g = await groundElevationsM(flat, ac.signal)
        if (ac.signal.aborted) return
        ribbons.push(pathRibbon(piece, origin, FLOWN_COLOR, tracking
          ? { widthM: FOLLOW_RIBBON_M[settings.view][0], heightM: FOLLOW_RIBBON_M[settings.view][1] }
          : { widthM: Math.max(50, px * 6), heightM: Math.max(25, px * 4) }))
        curtains.push(pathCurtain(piece, g, origin, FLOWN_COLOR, 0.18))
      }
      const cat = (a: Float32Array[]) => { const o = new Float32Array(a.reduce((n2, x) => n2 + x.length, 0)); let k = 0; for (const x of a) { o.set(x, k); k += x.length } return o }
      layer.setGeometry({ flown: cat(ribbons), flownCurtain: cat(curtains) }, origin)
    })().catch((err) => { if (!ac.signal.aborted) console.warn('[3d] flown track failed', err) })
    return () => ac.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, active, flown, focus, zoomStep, tracking, settings.view])

  // ── highlight, level band ─────────────────────────────────────────────
  const { alerts } = input
  useEffect(() => {
    const layer = layerRef.current
    if (!layer || !active) return
    const { ahead, inside } = alertVolumes(volumes, alerts)
    const planned = waypoints.length >= 2 ? waypoints.slice(1).map((_, i) => legOverrides[i]?.altFt ?? defaultAltFt) : []
    const band = levelBandM(settings, position && !position.noAlt ? position.altFt : null, planned)
    layer.setStyle({ highlight: ahead, inside, band })
  }, [active, volumes, alerts, settings.levelBand, settings.levelBandFt, position && !position.noAlt ? Math.round(position.altFt / 100) : null, waypoints, legOverrides, defaultAltFt])

  // ── basemap extras (buildings, peaks) ─────────────────────────────────
  useEffect(() => {
    if (!map || !active) return
    const apply = () => { try { ensureBasemap3d(map, { buildings: settings.buildings, peaks: settings.peaks, satellite: input.satellite }) } catch (err) { console.warn('[3d] basemap extras', err) } }
    apply()
    return onServedCountriesChange(() => setTimeout(apply, 0))
  }, [map, active, settings.buildings, settings.peaks, input.satellite])

  // ── clean view: flat map symbols made transparent ─────────────────────
  useEffect(() => {
    if (!map || !active || !settings.clean) return
    const undo: (() => void)[] = []
    for (const l of map.getStyle()?.layers ?? []) {
      if (!CLEAN_HIDDEN.some((p) => l.id.startsWith(p))) continue
      const props = l.type === 'symbol' ? ['text-opacity', 'icon-opacity'] : l.type === 'line' ? ['line-opacity'] : l.type === 'circle' ? ['circle-opacity', 'circle-stroke-opacity'] : []
      for (const prop of props) {
        const before = map.getPaintProperty(l.id, prop as never)
        map.setPaintProperty(l.id, prop as never, 0 as never)
        undo.push(() => { if (map.getLayer(l.id)) map.setPaintProperty(l.id, prop as never, before as never) })
      }
    }
    return () => { for (const u of undo) u() }
  }, [map, active, settings.clean])

  // ── obstacles as masts at their real height (what the 2D obstacle layer shows in view) ──
  useEffect(() => {
    if (!map || !active || !focus) return
    const layer = layerRef.current
    if (!layer) return
    const origin = originAround(focus.lng, focus.lat)
    let lastKey = ''
    let lastSpot = ''
    const update = () => {
      // Rebuilt only when the view has moved about a kilometre or changed zoom: in flight the map settles after
      // every position update, and re-querying then would redraw every second for nothing.
      const c0 = map.getCenter()
      const spot = `${c0.lng.toFixed(2)},${c0.lat.toFixed(2)},${Math.round(map.getZoom() * 2)},${Math.round(map.getBearing() / 30)}`
      if (spot === lastSpot) return
      lastSpot = spot
      const ids = (map.getStyle()?.layers ?? []).filter((l) => l.id.startsWith('obstacles-circle')).map((l) => l.id)
      const feats = ids.length ? map.queryRenderedFeatures(undefined, { layers: ids }) : []
      const c = map.getCenter()
      const centreM = flying ? CLEAN_CENTRE_FLYING_M : CLEAN_CENTRE_M
      const wanted = (lng: number, lat: number) => !settings.clean
        || localDistanceM(c.lng, c.lat, lng, lat) <= centreM || distanceToPathM(lng, lat, waypoints) <= CLEAN_ROUTE_M
      const seen = new Set<string>()
      const items: (Mast3d & { d: number })[] = []
      for (const f of feats) {
        if (f.geometry.type !== 'Point') continue
        const [lng, lat] = f.geometry.coordinates as [number, number]
        const k = `${lng.toFixed(5)},${lat.toFixed(5)}`
        if (seen.has(k) || !wanted(lng, lat)) continue
        seen.add(k)
        const p = f.properties as Record<string, unknown>
        const kind = String(p.kind ?? '')
        const h = effectiveHeight(kind, p.height_m as number | null, p.height_est_m as number | null).heightM
        const t = map.queryTerrainElevation([lng, lat])
        const base = t != null ? t / settings.exaggeration : Number(p.elevation_m) || 0
        const color = kind === 'wind_turbine' ? OBSTACLE_COLORS.windTurbine : kind === 'tower' ? OBSTACLE_COLORS.tower
          : kind === 'chimney' ? OBSTACLE_COLORS.chimney : kind === 'building' ? OBSTACLE_COLORS.building
            : kind === 'water_tower' ? OBSTACLE_COLORS.waterTower : OBSTACLE_COLORS.default
        items.push({ lng, lat, baseM: base, topM: base + h, color, d: localDistanceM(c.lng, c.lat, lng, lat) })
      }
      items.sort((a, b) => a.d - b.d)
      const keep = items.slice(0, MAX_MASTS)
      // Landmarks (churches, chimneys, water towers, ...) as models; their flat map icons are hidden meanwhile.
      const lids = (map.getStyle()?.layers ?? []).filter((l) => l.id.startsWith('landmarks-icon')).map((l) => l.id)
      const lfeats = lids.length ? map.queryRenderedFeatures(undefined, { layers: lids }) : []
      const lms: (Landmark3d & { d: number })[] = []
      const lseen = new Set<string>()
      for (const f of lfeats) {
        if (f.geometry.type !== 'Point') continue
        const [lng, lat] = f.geometry.coordinates as [number, number]
        const kind = String((f.properties as Record<string, unknown>).kind ?? '')
        const k = `${lng.toFixed(5)},${lat.toFixed(5)}`
        if (lseen.has(k) || seen.has(k) || !(MODELLED_LANDMARKS as readonly string[]).includes(kind) || !wanted(lng, lat)) continue
        lseen.add(k)
        const p = f.properties as Record<string, unknown>
        const t = map.queryTerrainElevation([lng, lat])
        lms.push({ kind, lng, lat, baseM: t != null ? t / settings.exaggeration : 0, heightM: effectiveHeight(kind, p.height_m as number | null, p.height_est_m as number | null).heightM, d: localDistanceM(c.lng, c.lat, lng, lat) })
      }
      lms.sort((a, b) => a.d - b.d)
      const lkeep = lms.slice(0, MAX_LANDMARKS)
      const key = keep.map((m) => `${m.lng},${m.lat},${Math.round(m.baseM)}`).join('|') + '#' + lkeep.map((m) => `${m.lng},${m.lat}`).join('|') + '#' + zoomStep
      if (key === lastKey) return
      lastKey = key
      const px = metresPerPx(map, tracking ? settings.view : null)
      layer.setGeometry({
        masts: masts(keep, origin, Math.max(10, px * 2.5)),
        landmarks: landmarkModels(lkeep, origin, Math.min(4, Math.max(1, px / 3))),
      }, origin)
    }
    const iconIds = (map.getStyle()?.layers ?? []).filter((l) => l.id.startsWith('landmarks-icon')).map((l) => l.id)
    const hide = settings.clean ? 0 : ['case', ['in', ['get', 'kind'], ['literal', [...MODELLED_LANDMARKS]]], 0, 1]
    for (const id of iconIds) map.setPaintProperty(id, 'icon-opacity', hide as never)
    update()
    map.on('idle', update)
    return () => {
      map.off('idle', update)
      layer.setGeometry({ masts: new Float32Array(0), landmarks: new Float32Array(0) }, origin)
      for (const id of iconIds) if (map.getLayer(id)) map.setPaintProperty(id, 'icon-opacity', undefined)
    }
    // the route by content (routeKey), as above
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, active, focus, settings.exaggeration, settings.clean, flying, routeKey, zoomStep, tracking, settings.view])

  // ── aerodromes for the name tags ──────────────────────────────────────
  const aerodromesOn = input.visibility.aerodromes ?? true
  const [aerodromes, setAerodromes] = useState<AerodromeTag[]>([])
  useEffect(() => {
    if (!active || !aerodromesOn) { setAerodromes([]); return }
    let alive = true
    loadCountryGeojson('aerodromes').then((fc) => { if (alive) setAerodromes(aerodromeTags(fc)) })
      .catch((err) => console.warn('[3d] aerodrome tags failed', err))
    return () => { alive = false }
  }, [active, aerodromesOn, dataTick])

  // ── live traffic at its altitude ──────────────────────────────────────
  const { traffic } = input
  useEffect(() => {
    if (!map || !active || !focus) return
    const layer = layerRef.current
    if (!layer) return
    const origin = originAround(focus.lng, focus.lat)
    const air = traffic.filter((t) => !t.onGround && Number.isFinite(t.altFt))
    const parts: Float32Array[] = []
    for (const t of air) parts.push(aircraftSymbol(t.lon, t.lat, t.altFt * FT_TO_M, t.trackDeg, origin, TRAFFIC_COLOR, AIRCRAFT_SPAN_M * 0.8, null))
    const ground = new Float32Array(air.length).fill(NaN)
    air.forEach((t, i) => { const e = map.queryTerrainElevation([t.lon, t.lat]); if (e != null) ground[i] = e / settings.exaggeration })
    parts.push(dropLines(air.map((t) => ({ lng: t.lon, lat: t.lat, altM: t.altFt * FT_TO_M })), ground, origin, TRAFFIC_COLOR, Math.max(6, metresPerPx(map, tracking ? settings.view : null) * 1.5)))
    const n = parts.reduce((a, p) => a + p.length, 0)
    const all = new Float32Array(n)
    let o = 0
    for (const p of parts) { all.set(p, o); o += p.length }
    layer.setGeometry({ traffic: all }, origin)
  }, [map, active, focus, traffic, settings.exaggeration, zoomStep, tracking, settings.view])

  // ── name tags: nearest volumes and traffic ────────────────────────────
  const labelsRef = useRef<SceneLabels | null>(null)
  useEffect(() => {
    if (!map || !active || !layerRef.current) return
    const l = new SceneLabels(map, layerRef.current, { labels: labelCss.labels!, tag: labelCss.tag!, tagTitle: labelCss.tagTitle!, tagSub: labelCss.tagSub!, tagHot: labelCss.tagHot!, tagSmall: labelCss.tagSmall! })
    labelsRef.current = l
    return () => { l.remove(); labelsRef.current = null }
  }, [map, active])
  useEffect(() => {
    if (!map || !active) return
    const hot = new Set(alertVolumes(volumes, alerts).ahead)
    const fmt = (t: string) => t.replace(/\s*ft\s*/i, ' ft ').replace(/\s+/g, ' ').trim()
    const update = () => {
      const labels = labelsRef.current
      if (!labels) return
      const c = position ? { lng: position.lng, lat: position.lat } : map.getCenter()
      const out: SceneLabel[] = []
      const vs = volumes
        .map((v) => ({ v, d: localDistanceM(c.lng, c.lat, v.labelLng, v.labelLat), r: tagRank(v) }))
        .sort((a, b) => (hot.has(b.v.index) ? 1 : 0) - (hot.has(a.v.index) ? 1 : 0) || a.r - b.r || a.d - b.d)
      const names = new Set<string>()
      for (const { v, d } of vs) {
        if (out.length >= MAX_VOLUME_TAGS) break
        if (d > TAG_RANGE_M && !hot.has(v.index)) continue
        const key = `${v.name}|${v.lowerText}|${v.upperText}`
        if (names.has(key) || !v.name) continue
        names.add(key)
        out.push({
          key: `v${v.index}`, lng: v.labelLng, lat: v.labelLat, altM: tagAltM(v),
          title: volumeTitle(v).title, sub: `${fmt(v.lowerText)} – ${fmt(v.upperText)}${v.approx ? ' ≈' : ''}`,
          color: airspaceVolumeColor(v.cls, v.type), hot: hot.has(v.index),
          small: out.length >= FULL_VOLUME_TAGS || d > TAG_FULL_M,
        })
      }
      // Tags earlier in the list win where they overlap: what is being entered, the nearest aerodromes with a tower, the
      // nearest airspace, other aerodromes, then the rest.
      const ads = aerodromes
        .map((a) => ({ a, d: localDistanceM(c.lng, c.lat, a.lng, a.lat) }))
        .filter((x) => x.d <= TAG_RANGE_M)
        .sort((x, y) => x.a.rank - y.a.rank || x.d - y.d)
        .slice(0, MAX_AERODROME_TAGS)
        .map(({ a, d }) => ({ main: a.rank === 0, label: { key: `a${a.id}`, lng: a.lng, lat: a.lat, altM: a.elevM + 40, title: a.title, sub: a.sub, color: AERODROME_COLORS.default, small: d > TAG_FULL_M } as SceneLabel }))
      const main = ads.filter((a) => a.main && !a.label.small).map((a) => a.label)
      out.splice(Math.min(out.length, FULL_VOLUME_TAGS), 0, ...ads.map((a) => a.label).filter((l) => !main.includes(l)))
      out.splice(out.filter((l) => l.hot).length, 0, ...main)
      const near = traffic.filter((t) => !t.onGround).map((t) => ({ t, d: localDistanceM(c.lng, c.lat, t.lon, t.lat) }))
        .sort((a, b) => a.d - b.d).slice(0, MAX_TRAFFIC_TAGS)
      for (const { t } of near) {
        out.push({ key: `t${t.icao24}`, lng: t.lon, lat: t.lat, altM: t.altFt * FT_TO_M + 60, title: t.callsign?.trim() || t.icao24.toUpperCase(), sub: `${Math.round(t.altFt / 100) * 100} ft`, color: TRAFFIC_COLOR })
      }
      labels.set(out)
    }
    update()
    map.on('moveend', update)
    return () => { map.off('moveend', update) }
  }, [map, active, volumes, alerts, traffic, aerodromes, position ? Math.round(position.lat * 50) : null, position ? Math.round(position.lng * 50) : null])

  // ── own aircraft + follow camera ──────────────────────────────────────
  const lastTrackRef = useRef<number | null>(null)
  const lastPoseRef = useRef<CameraPose | null>(null)
  const lastPoseKeyRef = useRef('')
  const smoothTimerRef = useRef(0)
  const following = active && tracking && followPausedUntil == null

  // MapLibre keeps the view centre on the ground and corrects its height as terrain tiles arrive, which moves the camera
  // away from the pose set below (the aircraft slid out of the picture over mountains). Off while a camera is set by pose.
  useEffect(() => {
    if (!map || !active || !tracking) return
    map.setCenterClampedToGround(false)
    return () => { map.setCenterClampedToGround(true) }
  }, [map, active, tracking])

  useEffect(() => {
    if (!map || !active) return
    const layer = layerRef.current
    if (!layer) return
    if (!position || position.noAlt) {
      layer.setGeometry({ aircraft: new Float32Array(0) }, focus ? originAround(focus.lng, focus.lat) : [0, 0])
      lastPoseRef.current = null
      lastPoseKeyRef.current = ''
      return
    }
    const ex = settings.exaggeration
    // A position that did not change (the simulator stopped, a parked aircraft) draws nothing new: idle stays idle.
    const poseKey = `${position.lat.toFixed(6)},${position.lng.toFixed(6)},${Math.round(position.altFt)},${Math.round(position.trackDeg * 2)},${following},${settings.view},${ex},${focus?.lng},${focus?.lat}`
    if (poseKey === lastPoseKeyRef.current) return
    lastPoseKeyRef.current = poseKey
    const track = cameraTrack(position.noSpeed ? 0 : position.speedKts, position.trackDeg, lastTrackRef.current)
    lastTrackRef.current = track
    const origin = focus ? originAround(focus.lng, focus.lat) : originAround(position.lng, position.lat)
    const groundUnder = (lng: number, lat: number) => { const e = map.queryTerrainElevation([lng, lat]); return e == null ? null : e / ex }
    // Never drawn inside the terrain model: on the ground, or where the generalised terrain is higher than the real
    // ground, the aircraft sits on the model's surface (the altitude shown elsewhere is unchanged).
    const gHere = groundUnder(position.lng, position.lat)
    const altM = Math.max(position.altFt * FT_TO_M, gHere != null ? gHere + AIRCRAFT_SPAN_M * 0.12 : -Infinity)
    // pilot view: the camera is the aircraft, so no symbol in front of the lens
    layer.setGeometry({
      aircraft: settings.view === 'pilot' ? new Float32Array(0) : aircraftSymbol(position.lng, position.lat, altM, track, origin, OWN_COLOR, Math.max(AIRCRAFT_SPAN_M, metresPerPx(map, settings.view) * 26), gHere),
    }, origin)

    if (!following) return
    const groundAt = (lng: number, lat: number) => {
      const e = map.queryTerrainElevation([lng, lat])
      return e == null ? null : e / ex
    }
    const target = cameraPose(settings.view, { lng: position.lng, lat: position.lat, altM, trackDeg: track })
    const tg = groundAt(target.lng, target.lat)
    const pose = cameraPose(settings.view, { lng: position.lng, lat: position.lat, altM, trackDeg: track }, { groundAtCameraM: tg })
    const apply = (p: CameraPose) => {
      programmaticRef.current = true
      try {
        const from = { ...p, altM: p.altM * ex }, to = poseCentre(settings.view, from)
        map.jumpTo(map.calculateCameraOptionsFromTo(new maplibregl.LngLat(from.lng, from.lat), from.altM, new maplibregl.LngLat(to.lng, to.lat), to.altM))
      } finally {
        programmaticRef.current = false
      }
    }
    clearInterval(smoothTimerRef.current)
    const prev = lastPoseRef.current
    lastPoseRef.current = pose
    if (settings.smooth && prev && localDistanceM(prev.lng, prev.lat, pose.lng, pose.lat) < 2000) {
      // a few in-between frames over the next second, then stop (no free-running loop)
      let k = 1
      const steps = SMOOTH_FPS
      apply(lerpPose(prev, pose, k / steps))
      smoothTimerRef.current = window.setInterval(() => {
        k++
        apply(lerpPose(prev, pose, k / steps))
        if (k >= steps) clearInterval(smoothTimerRef.current)
      }, 1000 / steps)
    } else {
      apply(pose)
    }
    return () => clearInterval(smoothTimerRef.current)
  }, [map, active, position, following, settings.view, settings.exaggeration, settings.smooth, focus])

  // A gesture by hand pauses following; it resumes after FOLLOW_PAUSE_MS or on Resume.
  useEffect(() => {
    if (!map || !active || !tracking) return
    const onStart = (e: { originalEvent?: unknown }) => {
      if (!e.originalEvent || programmaticRef.current) return
      setFollowPausedUntil(Date.now() + FOLLOW_PAUSE_MS)
    }
    map.on('movestart', onStart)
    map.on('pitchstart', onStart)
    map.on('rotatestart', onStart)
    return () => { map.off('movestart', onStart); map.off('pitchstart', onStart); map.off('rotatestart', onStart) }
  }, [map, active, tracking])
  useEffect(() => {
    if (followPausedUntil == null) return
    const t = window.setTimeout(() => setFollowPausedUntil(null), Math.max(0, followPausedUntil - Date.now()))
    return () => clearTimeout(t)
  }, [followPausedUntil])
  useEffect(() => { if (!tracking) setFollowPausedUntil(null) }, [tracking])

  const resumeFollow = useCallback(() => { lastPoseRef.current = null; lastPoseKeyRef.current = ''; setFollowPausedUntil(null) }, [])
  const tilt = useCallback((d: number) => {
    if (!map) return
    if (tracking) setFollowPausedUntil(Date.now() + FOLLOW_PAUSE_MS)
    map.easeTo({ pitch: Math.max(0, Math.min(85, map.getPitch() + d)), duration: 250 })
  }, [map, tracking])
  const resetView = useCallback(() => {
    if (!map) return
    if (tracking) { resumeFollow(); return }
    map.easeTo({ pitch: 60, bearing: 0, duration: 500 })
  }, [map, tracking, resumeFollow])

  return {
    volumes,
    approx: volumes.some((v) => v.approx),
    qnh,
    building,
    following,
    followPausedUntil,
    resumeFollow,
    tilt,
    resetView,
  }
}
