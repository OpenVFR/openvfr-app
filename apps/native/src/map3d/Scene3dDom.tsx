'use dom'
/**
 * The native app's 3D view: a DOM component (Expo DOM components, rendered in
 * the app's own WebView by @expo/dom-webview) running MapLibre GL JS with the
 * same 3D scene as the web map: terrain from the DEM archives, airspace
 * volumes, the route at its levels, obstacles and landmarks, buildings and
 * peaks, live traffic, the own aircraft and a follow camera. Geometry and
 * MapLibre glue come from @open-vfr/shared/scene3d, shared with web.
 *
 * Why a WebView: MapLibre Native has no 3D terrain in a release and the React
 * Native wrapper has no custom layers. The WebView exists only while the 3D
 * screen is open (no cost behind the 2D map) and draws only when something
 * changes.
 *
 * Everything comes in as props (plain JSON): tile URLs (versioned, with the
 * tile key; built natively with tileFileUrl), the route, the tracked aircraft
 * (once per position update), alerts, QNH and options. Tiles are read
 * straight from the tile host (online only for now).
 */
import { useEffect, useRef, useState } from 'react'
import * as maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { Protocol, PMTiles, type Source, type RangeResponse } from 'pmtiles'
import { basemapStack, basemapSourceId, interleaveStacks } from '@open-vfr/shared/basemapStack'
import { Scene3dLayer } from '@open-vfr/shared/scene3d/glLayer'
import { SceneLabels, type SceneLabel } from '@open-vfr/shared/scene3d/glLabels'
import { ensureBasemap3d } from '@open-vfr/shared/scene3d/glBasemap'
import { createSceneDem } from '@open-vfr/shared/scene3d/glDem'
import { planAirspaceMesh, buildAirspaceMesh, type VolumeMeta } from '@open-vfr/shared/scene3d/airspaceMesh'
import {
  routePath3d, pathRibbon, dropLines, pathCurtain, densifyPath, aircraftSymbol, masts, landmarkModels,
  MODELLED_LANDMARKS, type Mast3d, type Landmark3d,
} from '@open-vfr/shared/scene3d/pathMesh'
import { cameraPose, cameraTrack, type CameraView3d } from '@open-vfr/shared/scene3d/camera3d'
import { mercX, mercY, localDistanceM } from '@open-vfr/shared/scene3d/mercator'
import { FT_TO_M } from '@open-vfr/shared/scene3d/limits3d'
import { airspaceVolumeColor } from '@open-vfr/shared/airspaceColors'
import { OBSTACLE_COLORS } from '@open-vfr/shared/featureColors'
import { effectiveHeight } from '@open-vfr/shared/obstacleHeights'
import { airspaceEnded } from '@open-vfr/shared/airspaceInForce'
import { PLAN_COLOR, SKY_TOP, SKY_BOTTOM } from '@open-vfr/shared/radarStyle'
import type { RouteWaypoint } from '@open-vfr/shared/routeCalc'
import type { LegOverride } from '@open-vfr/shared/types'

/**
 * MapLibre's web worker, pinned to the bundled maplibre-gl version and checked by hash before it runs (the DOM
 * bundle cannot ship it as a separate file). Update both together when upgrading maplibre-gl in apps/native.
 */
const WORKER_URL = 'https://cdn.jsdelivr.net/npm/maplibre-gl@6.22.0/dist/maplibre-gl-worker.mjs'
const WORKER_SHA256 = '14531afed0d916ee11ae33d6be255a0ed815e705f4215cf7bf742c871290f850'

export interface Scene3dFiles {
  /** Per country (lower-case code): versioned, keyed URLs of the archives and files the scene reads. */
  basemap: Record<string, string>
  hillshade: Record<string, string>
  airspace: Record<string, string>
  aerodromes: Record<string, string>
  obstacles: Record<string, string>
  landmarks: Record<string, string>
}

export interface Tracked3d { lng: number; lat: number; altFt: number; trackDeg: number; speedKts: number }
export interface Traffic3d { id: string; label: string; lng: number; lat: number; altFt: number; trackDeg: number }
export interface Alert3d { name: string; lower: string; upper: string; inside: boolean }

export interface Scene3dDomProps {
  files: Scene3dFiles
  glyphs: string
  sprite: string
  start: { lng: number; lat: number; zoom: number }
  waypoints: RouteWaypoint[]
  legOverrides: LegOverride[]
  defaultAltFt: number
  tracked: Tracked3d | null
  traffic: Traffic3d[]
  alerts: Alert3d[]
  qnhHpa: number | null
  ceilingFt: number
  view: CameraView3d
  exaggeration: number
  /** Reports what the note shows: volumes built, approximate heights, errors. */
  onStatus?: (s: { volumes: number; approx: boolean; building: boolean; error?: string }) => void
  /** A hand gesture paused following (native shows a Follow button). */
  onGesture?: () => void
  /** Bumped by the native Follow button: follow again. */
  followNonce: number
  /**
   * Reads go through the app, not the WebView's own fetch: the tile host serves the app by its key, and a WebView
   * request carries a page Origin the host does not answer for. `readRange` returns base64 of exactly that byte
   * range (HTTP Range, a 200 with the whole file is refused natively); `readText` a small text file.
   */
  readRange: (url: string, offset: number, length: number) => Promise<string>
  readText: (url: string) => Promise<string>
  dom?: import('expo/dom').DOMProps
}

const SOURCE_DEM = 'scene3d-dem'
const RELIEF = 'scene3d-relief'
const VOLUME_RADIUS_M = 110_000
const REFOCUS_M = 30_000
const MAX_TAGS = 7
const TAG_RANGE_M = 40_000
const AIRCRAFT_SPAN_M = 90
const TRAFFIC_COLOR = '#22d3ee'
/** Activity areas off by default on the 2D map: not drawn as volumes either. */
const HIDDEN_CLASSES = new Set(['MODEL', 'GLDR', 'NRA', 'LFA'])

const LABEL_CSS = `
.s3-labels{position:absolute;inset:0;z-index:4;overflow:hidden;pointer-events:none}
.s3-tag{position:absolute;left:0;top:0;padding:3px 7px 4px;margin-top:-6px;background:rgba(15,20,30,.82);color:#f1f5f9;
border-left:3px solid var(--tag-color,#3b82f6);border-radius:6px;font:12px/1.2 system-ui,sans-serif;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,.35)}
.s3-title{font-weight:700}.s3-sub{color:#cbd5e1;font-size:11px;font-variant-numeric:tabular-nums}.s3-hot{outline:2px solid #ef4444}
html,body,#root{margin:0;height:100%;width:100%;overflow:hidden;background:#dfe7ef}
`

async function workerBlobUrl(): Promise<string> {
  const text = await (await fetch(WORKER_URL)).text()
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
  if (hex !== WORKER_SHA256) throw new Error('map worker failed its integrity check')
  return URL.createObjectURL(new Blob([text], { type: 'text/javascript' }))
}

let protocolsReady = false
let pmProtocol: Protocol | null = null

function fromBase64(b64: string): ArrayBuffer {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out.buffer
}

/** A PMTiles source read through the app (props.readRange). */
class BridgeSource implements Source {
  constructor(private url: string, private read: () => Scene3dDomProps['readRange']) {}
  getKey() { return this.url }
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    return { data: fromBase64(await this.read()(this.url, offset, length)) }
  }
}

function metresPerPx(map: maplibregl.Map): number {
  const c = map.getCenter()
  return (40075016.686 * Math.cos((c.lat * Math.PI) / 180)) / (512 * Math.pow(2, map.getZoom()))
}

function tagRank(v: VolumeMeta): number {
  const d = v.cls === 'D' && v.type === 'D' ? 'R' : v.cls
  if (d === 'R' || d === 'P' || d === 'TRA') return 0
  if (v.type === 'CTR') return 1
  if ('ABCD'.includes(d) && d.length === 1) return 2
  return 3
}

export default function Scene3dDom(props: Scene3dDomProps) {
  const el = useRef<HTMLDivElement>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  const layerRef = useRef<Scene3dLayer | null>(null)
  const labelsRef = useRef<SceneLabels | null>(null)
  const propsRef = useRef(props)
  propsRef.current = props
  const [ready, setReady] = useState(false)
  const [focus, setFocus] = useState<{ lng: number; lat: number } | null>(null)
  const [volumes, setVolumes] = useState<VolumeMeta[]>([])
  const [zoomStep, setZoomStep] = useState(0)
  const followRef = useRef(true)
  const programmatic = useRef(false)
  const demRef = useRef<ReturnType<typeof createSceneDem> | null>(null)

  // ── map ────────────────────────────────────────────────────────────────
  useEffect(() => {
    let map: maplibregl.Map | null = null
    let dead = false
    void (async () => {
      try {
        if (!protocolsReady) {
          maplibregl.setWorkerUrl(await workerBlobUrl())
          pmProtocol = new Protocol()
          maplibregl.addProtocol('pmtiles', pmProtocol.tile)
          protocolsReady = true
        }
        if (dead || !el.current) return
        const p = propsRef.current
        const ccs = Object.keys(p.files.basemap)
        const readRange = () => propsRef.current.readRange
        // every archive the style names is read through the app
        for (const u of [...Object.values(p.files.basemap), ...Object.values(p.files.obstacles), ...Object.values(p.files.landmarks)]) {
          pmProtocol!.add(new PMTiles(new BridgeSource(u, readRange)))
        }
        const style: maplibregl.StyleSpecification = {
          version: 8,
          glyphs: p.glyphs,
          sprite: p.sprite,
          sources: Object.fromEntries(ccs.map((cc) => [basemapSourceId(cc), { type: 'vector', url: `pmtiles://${p.files.basemap[cc]}` }])),
          layers: [
            { id: 'bg', type: 'background', paint: { 'background-color': '#e8ecef' } },
            ...(interleaveStacks(ccs.map((cc) => basemapStack(cc, { landuse: false, pylons: false }))) as unknown as maplibregl.LayerSpecification[]),
          ],
          transition: { duration: 0, delay: 0 },
        }
        map = new maplibregl.Map({
          container: el.current, style, center: [p.start.lng, p.start.lat], zoom: p.start.zoom, pitch: 62,
          maxPitch: 85, attributionControl: false, fadeDuration: 0,
        })
        mapRef.current = map
        await new Promise<void>((r) => (map!.isStyleLoaded() ? r() : map!.once('style.load', () => r())))
        if (dead) return
        const dem = createSceneDem('ovfr-dem', () => Object.entries(propsRef.current.files.hillshade).map(([cc, url]) => ({ cc, url })),
          (url) => new BridgeSource(url, readRange))
        demRef.current = dem
        dem.register(maplibregl.addProtocol as never)
        map.addSource(SOURCE_DEM, dem.sourceSpec() as maplibregl.RasterDEMSourceSpecification)
        map.addLayer({ id: RELIEF, type: 'hillshade', source: SOURCE_DEM, paint: { 'hillshade-exaggeration': 0.4, 'hillshade-illumination-anchor': 'map', 'hillshade-shadow-color': 'rgba(30,35,55,0.55)', 'hillshade-highlight-color': 'rgba(255,255,255,0.22)' } })
        map.setTerrain({ source: SOURCE_DEM, exaggeration: p.exaggeration })
        map.setSky({ 'sky-color': SKY_TOP, 'horizon-color': SKY_BOTTOM, 'fog-color': '#dde6ee', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.7, 'fog-ground-blend': 0.75, 'atmosphere-blend': 0.5 })
        // 2D context the 3D scene needs: aerodromes, and the obstacle and landmark points (their models are built
        // from what these show in view).
        for (const cc of ccs) {
          if (p.files.aerodromes[cc]) {
            map.addSource(`ad@${cc}`, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
            const adUrl = p.files.aerodromes[cc]
            void p.readText(adUrl).then((t) => (map?.getSource(`ad@${cc}`) as maplibregl.GeoJSONSource | undefined)?.setData(JSON.parse(t))).catch(() => {})
            map.addLayer({ id: `ad-dot@${cc}`, type: 'circle', source: `ad@${cc}`, minzoom: 7, paint: { 'circle-radius': 5, 'circle-color': '#ffffff', 'circle-stroke-color': '#7c3aed', 'circle-stroke-width': 2, 'circle-pitch-alignment': 'viewport' } })
            map.addLayer({ id: `ad-label@${cc}`, type: 'symbol', source: `ad@${cc}`, minzoom: 8, layout: { 'text-field': ['coalesce', ['get', 'icao'], ['get', 'name']], 'text-font': ['Noto Sans Medium'], 'text-size': 12, 'text-offset': [0, 1.1], 'text-anchor': 'top' }, paint: { 'text-color': '#4c1d95', 'text-halo-color': '#ffffff', 'text-halo-width': 1.4 } })
          }
          if (p.files.obstacles[cc]) {
            map.addSource(`obs@${cc}`, { type: 'vector', url: `pmtiles://${p.files.obstacles[cc]}` })
            map.addLayer({ id: `obstacles-circle@${cc}`, type: 'circle', source: `obs@${cc}`, 'source-layer': 'obstacles', minzoom: 9, paint: { 'circle-radius': 2, 'circle-color': OBSTACLE_COLORS.tower, 'circle-opacity': 0.6, 'circle-pitch-alignment': 'map' } })
          }
          if (p.files.landmarks[cc]) {
            map.addSource(`lmk@${cc}`, { type: 'vector', url: `pmtiles://${p.files.landmarks[cc]}` })
            map.addLayer({ id: `landmarks-icon@${cc}`, type: 'circle', source: `lmk@${cc}`, 'source-layer': 'landmarks', minzoom: 11, paint: { 'circle-radius': 1, 'circle-opacity': 0 } })
          }
        }
        ensureBasemap3d(map, { buildings: true, peaks: true })
        const layer = new Scene3dLayer('scene3d')
        layerRef.current = layer
        map.addLayer(layer)
        const style2 = document.createElement('style')
        style2.textContent = LABEL_CSS
        document.head.appendChild(style2)
        labelsRef.current = new SceneLabels(map, layer, { labels: 's3-labels', tag: 's3-tag', tagTitle: 's3-title', tagSub: 's3-sub', tagHot: 's3-hot' })
        const onZoom = () => setZoomStep(Math.round(map!.getZoom() * 2) / 2)
        map.on('zoomend', onZoom)
        onZoom()
        const onMoveEnd = () => {
          const t = propsRef.current.tracked
          const c = t ? { lng: t.lng, lat: t.lat } : map!.getCenter()
          setFocus((f) => (f && localDistanceM(f.lng, f.lat, c.lng, c.lat) < REFOCUS_M ? f : { lng: c.lng, lat: c.lat }))
        }
        map.on('moveend', onMoveEnd)
        onMoveEnd()
        const onGestureStart = (e: { originalEvent?: unknown }) => {
          if (!e.originalEvent || programmatic.current || !propsRef.current.tracked) return
          followRef.current = false
          propsRef.current.onGesture?.()
        }
        map.on('movestart', onGestureStart)
        map.on('pitchstart', onGestureStart)
        map.on('rotatestart', onGestureStart)
        setReady(true)
      } catch (err) {
        propsRef.current.onStatus?.({ volumes: 0, approx: false, building: false, error: String((err as Error)?.message ?? err) })
      }
    })()
    return () => {
      dead = true
      labelsRef.current?.remove()
      demRef.current?.release()
      map?.remove()
      mapRef.current = null
    }
  }, [])

  // ── options ────────────────────────────────────────────────────────────
  useEffect(() => {
    const map = mapRef.current
    if (!ready || !map) return
    map.setTerrain({ source: SOURCE_DEM, exaggeration: props.exaggeration })
    layerRef.current?.setStyle({ exaggeration: props.exaggeration })
  }, [ready, props.exaggeration])

  useEffect(() => { followRef.current = true }, [props.followNonce])

  // ── airspace volumes ───────────────────────────────────────────────────
  useEffect(() => {
    const map = mapRef.current, layer = layerRef.current, dem = demRef.current
    if (!ready || !map || !layer || !dem || !focus) return
    const ac = new AbortController()
    const p = propsRef.current
    p.onStatus?.({ volumes: volumes.length, approx: false, building: true })
    void (async () => {
      try {
        const urls = Object.values(p.files.airspace)
        const fcs = await Promise.all(urls.map((u) => p.readText(u).then((t) => JSON.parse(t)).catch(() => null)))
        if (ac.signal.aborted) return
        const feats = fcs.flatMap((fc) => (fc?.features ?? []) as GeoJSON.Feature[]).filter((f) => {
          if (!f.geometry || (f.geometry.type !== 'Polygon' && f.geometry.type !== 'MultiPolygon')) return false
          const ring = (f.geometry.type === 'Polygon' ? f.geometry.coordinates[0] : f.geometry.coordinates[0]?.[0]) ?? []
          return ring.some(([x, y]) => localDistanceM(focus.lng, focus.lat, x!, y!) < VOLUME_RADIUS_M)
        })
        const plan = planAirspaceMesh(feats as never, {
          qnhHpa: p.qnhHpa,
          include: (pr) => !HIDDEN_CLASSES.has(String(pr.class)) && (typeof pr.lower_ft !== 'number' || pr.lower_ft <= p.ceilingFt) && !airspaceEnded(pr),
        })
        const ground = plan.groundPoints.length ? await dem.groundElevationsM(plan.groundPoints, ac.signal) : null
        if (ac.signal.aborted) return
        const origin: [number, number] = [mercX(focus.lng), mercY(focus.lat)]
        const mesh = buildAirspaceMesh(plan, ground, origin)
        layer.setGeometry({ airspaceTriangles: mesh.triangles, wallVertexCount: mesh.wallVertexCount, airspaceLines: mesh.lines }, origin)
        setVolumes(mesh.volumes)
        p.onStatus?.({ volumes: mesh.volumes.length, approx: mesh.volumes.some((v) => v.approx), building: false })
      } catch (err) {
        if (!ac.signal.aborted) p.onStatus?.({ volumes: 0, approx: false, building: false, error: String(err) })
      }
    })()
    return () => ac.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, focus, props.qnhHpa, props.ceilingFt])

  // ── route ──────────────────────────────────────────────────────────────
  const routeKey = JSON.stringify([props.waypoints.map((w) => [w.lng, w.lat, w.elevationFt ?? null]), props.legOverrides.map((o) => o?.altFt ?? null), props.defaultAltFt])
  useEffect(() => {
    const map = mapRef.current, layer = layerRef.current, dem = demRef.current
    if (!ready || !map || !layer || !dem || !focus) return
    const ac = new AbortController()
    const origin: [number, number] = [mercX(focus.lng), mercY(focus.lat)]
    const p = propsRef.current
    void (async () => {
      if (p.waypoints.length < 2) { layer.setGeometry({ route: new Float32Array(0), drops: new Float32Array(0), curtain: new Float32Array(0) }, origin); return }
      const pts = routePath3d(p.waypoints, p.legOverrides, p.defaultAltFt)
      const px = metresPerPx(map)
      const turn = p.waypoints.map((w) => ({ lng: w.lng, lat: w.lat, altM: 0 }))
      for (const t of turn) for (const q of pts) if (Math.abs(q.lng - t.lng) < 1e-9 && Math.abs(q.lat - t.lat) < 1e-9) t.altM = Math.max(t.altM, q.altM)
      const dense = densifyPath(pts, 600)
      const flat: number[] = []
      for (const t of turn) flat.push(t.lng, t.lat)
      for (const q of dense) flat.push(q.lng, q.lat)
      const g = await dem.groundElevationsM(flat, ac.signal)
      if (ac.signal.aborted) return
      layer.setGeometry({
        route: pathRibbon(pts, origin, PLAN_COLOR, { widthM: Math.max(60, px * 7), heightM: Math.max(30, px * 5) }),
        drops: dropLines(turn, g.subarray(0, turn.length), origin, PLAN_COLOR, Math.max(12, px * 2)),
        curtain: pathCurtain(dense, g.subarray(turn.length), origin, PLAN_COLOR, 0.22),
      }, origin)
    })()
    return () => ac.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, focus, routeKey, zoomStep])

  // ── obstacles and landmarks in view (built when the map has settled) ──
  useEffect(() => {
    const map = mapRef.current, layer = layerRef.current
    if (!ready || !map || !layer || !focus) return
    const origin: [number, number] = [mercX(focus.lng), mercY(focus.lat)]
    let lastKey = ''
    let lastSpot = ''
    const update = () => {
      // Rebuilt only when the view has moved about a kilometre or changed zoom: in flight the map settles after
      // every position update, and re-querying then would redraw every second for nothing.
      const cc0 = map.getCenter()
      const spot = `${cc0.lng.toFixed(2)},${cc0.lat.toFixed(2)},${Math.round(map.getZoom() * 2)},${Math.round(map.getBearing() / 30)}`
      if (spot === lastSpot) return
      lastSpot = spot
      const ex = propsRef.current.exaggeration
      const ids = (prefix: string) => (map.getStyle()?.layers ?? []).filter((l) => l.id.startsWith(prefix)).map((l) => l.id)
      const c = map.getCenter()
      const base = (lng: number, lat: number) => { const t = map.queryTerrainElevation([lng, lat]); return t != null ? t / ex : 0 }
      const ob: (Mast3d & { d: number })[] = []
      const seen = new Set<string>()
      for (const f of map.queryRenderedFeatures(undefined, { layers: ids('obstacles-circle') })) {
        if (f.geometry.type !== 'Point') continue
        const [lng, lat] = f.geometry.coordinates as [number, number]
        const k = `${lng.toFixed(5)},${lat.toFixed(5)}`
        if (seen.has(k)) continue
        seen.add(k)
        const pr = f.properties as Record<string, unknown>
        const kind = String(pr.kind ?? '')
        const b = base(lng, lat)
        const color = kind === 'wind_turbine' ? OBSTACLE_COLORS.windTurbine : kind === 'chimney' ? OBSTACLE_COLORS.chimney : OBSTACLE_COLORS.tower
        ob.push({ lng, lat, baseM: b, topM: b + effectiveHeight(kind, pr.height_m as number | null, pr.height_est_m as number | null).heightM, color, d: localDistanceM(c.lng, c.lat, lng, lat) })
      }
      const lm: (Landmark3d & { d: number })[] = []
      for (const f of map.queryRenderedFeatures(undefined, { layers: ids('landmarks-icon') })) {
        if (f.geometry.type !== 'Point') continue
        const [lng, lat] = f.geometry.coordinates as [number, number]
        const kind = String((f.properties as Record<string, unknown>).kind ?? '')
        const k = `${lng.toFixed(5)},${lat.toFixed(5)}`
        if (seen.has(k) || !(MODELLED_LANDMARKS as readonly string[]).includes(kind)) continue
        seen.add(k)
        lm.push({ kind, lng, lat, baseM: base(lng, lat), heightM: effectiveHeight(kind, (f.properties as Record<string, unknown>).height_m as number | null).heightM, d: localDistanceM(c.lng, c.lat, lng, lat) })
      }
      ob.sort((a, b) => a.d - b.d); lm.sort((a, b) => a.d - b.d)
      const o2 = ob.slice(0, 600), l2 = lm.slice(0, 1200)
      const key = `${o2.length}:${o2[0]?.lng}:${l2.length}:${l2[0]?.lng}:${zoomStep}`
      if (key === lastKey) return
      lastKey = key
      const px = metresPerPx(map)
      layer.setGeometry({ masts: masts(o2, origin, Math.max(10, px * 2.5)), landmarks: landmarkModels(l2, origin, Math.min(4, Math.max(1, px / 3))) }, origin)
    }
    update()
    map.on('idle', update)
    return () => { map.off('idle', update) }
  }, [ready, focus, zoomStep])

  // ── traffic ────────────────────────────────────────────────────────────
  useEffect(() => {
    const map = mapRef.current, layer = layerRef.current
    if (!ready || !map || !layer || !focus) return
    const origin: [number, number] = [mercX(focus.lng), mercY(focus.lat)]
    const ex = props.exaggeration
    const parts = props.traffic.map((t) => aircraftSymbol(t.lng, t.lat, t.altFt * FT_TO_M, t.trackDeg, origin, TRAFFIC_COLOR, Math.max(70, metresPerPx(map) * 20), null))
    const g = new Float32Array(props.traffic.length).fill(NaN)
    props.traffic.forEach((t, i) => { const e = map.queryTerrainElevation([t.lng, t.lat]); if (e != null) g[i] = e / ex })
    parts.push(dropLines(props.traffic.map((t) => ({ lng: t.lng, lat: t.lat, altM: t.altFt * FT_TO_M })), g, origin, TRAFFIC_COLOR, Math.max(6, metresPerPx(map) * 1.5)))
    const all = new Float32Array(parts.reduce((n, a) => n + a.length, 0))
    let o = 0
    for (const a of parts) { all.set(a, o); o += a.length }
    layer.setGeometry({ traffic: all }, origin)
  }, [ready, focus, props.traffic, props.exaggeration, zoomStep])

  // ── highlights and tags ────────────────────────────────────────────────
  useEffect(() => {
    const map = mapRef.current, layer = layerRef.current, labels = labelsRef.current
    if (!ready || !map || !layer || !labels) return
    const hot = new Set<number>(), inside: number[] = []
    for (const a of props.alerts) {
      const v = volumes.find((m) => m.name === a.name && m.lowerText === a.lower && m.upperText === a.upper)
      if (v) (a.inside ? inside.push(v.index) : hot.add(v.index))
    }
    layer.setStyle({ highlight: [...hot], inside })
    const fmt = (t: string) => t.replace(/\s*ft\s*/i, ' ft ').replace(/\s+/g, ' ').trim()
    const update = () => {
      const t = propsRef.current.tracked
      const c = t ? { lng: t.lng, lat: t.lat } : map.getCenter()
      const out: SceneLabel[] = []
      const names = new Set<string>()
      const vs = volumes.map((v) => ({ v, d: localDistanceM(c.lng, c.lat, v.labelLng, v.labelLat) }))
        .sort((a, b) => (hot.has(b.v.index) ? 1 : 0) - (hot.has(a.v.index) ? 1 : 0) || tagRank(a.v) - tagRank(b.v) || a.d - b.d)
      for (const { v, d } of vs) {
        if (out.length >= MAX_TAGS) break
        if (d > TAG_RANGE_M && !hot.has(v.index)) continue
        const key = `${v.name}|${v.lowerText}|${v.upperText}`
        if (!v.name || names.has(key)) continue
        names.add(key)
        const floor = Number.isFinite(v.bottomM) ? v.bottomM : 800
        out.push({ key: `v${v.index}`, lng: v.labelLng, lat: v.labelLat, altM: Math.min(Number.isFinite(v.topM) ? v.topM : floor + 2500, floor + 2500), title: v.name, sub: `${fmt(v.lowerText)} – ${fmt(v.upperText)}${v.approx ? ' ≈' : ''}`, color: airspaceVolumeColor(v.cls, v.type), hot: hot.has(v.index) })
      }
      for (const tr of propsRef.current.traffic.slice(0, 6)) out.push({ key: `t${tr.id}`, lng: tr.lng, lat: tr.lat, altM: tr.altFt * FT_TO_M + 60, title: tr.label, sub: `${Math.round(tr.altFt / 100) * 100} ft`, color: TRAFFIC_COLOR })
      labels.set(out)
    }
    update()
    map.on('moveend', update)
    return () => { map.off('moveend', update) }
  }, [ready, volumes, props.alerts, props.traffic])

  // ── own aircraft + follow camera (once per update of `tracked`) ────────
  const lastTrack = useRef<number | null>(null)
  useEffect(() => {
    const map = mapRef.current, layer = layerRef.current
    if (!ready || !map || !layer) return
    const t = props.tracked
    const origin: [number, number] = focus ? [mercX(focus.lng), mercY(focus.lat)] : [0, 0]
    if (!t) { layer.setGeometry({ aircraft: new Float32Array(0) }, origin); return }
    const ex = props.exaggeration
    const g = map.queryTerrainElevation([t.lng, t.lat])
    const gM = g == null ? null : g / ex
    const altM = Math.max(t.altFt * FT_TO_M, gM != null ? gM + 10 : -Infinity)
    const track = cameraTrack(t.speedKts, t.trackDeg, lastTrack.current)
    lastTrack.current = track
    layer.setGeometry({ aircraft: props.view === 'pilot' ? new Float32Array(0) : aircraftSymbol(t.lng, t.lat, altM, track, origin, '#ffffff', Math.max(AIRCRAFT_SPAN_M, metresPerPx(map) * 26), gM) }, origin)
    if (!followRef.current) return
    const probe = cameraPose(props.view, { lng: t.lng, lat: t.lat, altM, trackDeg: track })
    const gc = map.queryTerrainElevation([probe.lng, probe.lat])
    const pose = cameraPose(props.view, { lng: t.lng, lat: t.lat, altM, trackDeg: track }, { groundAtCameraM: gc == null ? null : gc / ex })
    programmatic.current = true
    try { map.jumpTo(map.calculateCameraOptionsFromCameraLngLatAltRotation([pose.lng, pose.lat], pose.altM * ex, pose.bearing, pose.pitch)) } finally { programmatic.current = false }
    // the focus follows the aircraft in steps
    if (!focus || localDistanceM(focus.lng, focus.lat, t.lng, t.lat) > REFOCUS_M) setFocus({ lng: t.lng, lat: t.lat })
  }, [ready, props.tracked, props.view, props.exaggeration, props.followNonce, focus])

  return <div ref={el} style={{ position: 'absolute', inset: 0 }} />
}

