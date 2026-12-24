/**
 * Turning the map's 3D mode on and off, and the options that apply to the map as a whole. Everything goes through
 * MapLibre's runtime API: the style is never reloaded (AGENTS.md).
 */
import { useEffect, useRef, useState } from 'react'
import { onServedCountriesChange } from '@open-vfr/shared/countryData'
import { SKY_TOP, SKY_BOTTOM } from '@open-vfr/shared/radarStyle'
import { ensureBasemap3d, removeBasemap3d } from '@open-vfr/shared/scene3d/glBasemap'
import type { Scene3dLayer } from '@open-vfr/shared/scene3d/glLayer'
import type { View3dSettings } from '@open-vfr/shared/scene3d/view3dSettings'
import { registerDemProtocol, demSourceSpec, releaseDemArchives, DEM_SOURCE_ID } from './terrainDem3d'
import { layerIdsStarting, type MLMap } from './sceneMap'

const RELIEF_ID = 'scene3d-relief'
export const MAX_PITCH = 85
/** Tilt on entering. */
const START_PITCH = 60
/** In flight, render at most at this device-pixel ratio (fewer pixels: less GPU work and heat). */
const FLIGHT_PIXEL_RATIO = 1.5
/** Flat 2D symbols that only clutter a tilted view (their 3D counterpart or tag stands in, or they are planning detail).
 *  Made transparent, not hidden: a tap still finds them. Mandatory reporting points and NOTAM marks stay. */
const CLEAN_HIDDEN = ['airspace-label-', 'landmarks-label', 'obstacles-', 'navaids-', 'waypoints-rp-', 'waypoints-hold-', 'ad-holding-',
  'ad-reporting-point-', 'aerodromes-label', 'taxiway-label', 'windsock', 'model-field-osm', 'power-', 'aerialway']

type MousePitchHandler = { enable(): void; disable(): void }
const mousePitch = (map: MLMap): MousePitchHandler | undefined =>
  (map.dragRotate as unknown as { _mousePitch?: MousePitchHandler })._mousePitch

const reliefStrength = (satellite: boolean) => (satellite ? 0.15 : 0.4)

function enter3d(map: MLMap, layer: Scene3dLayer, s: View3dSettings, satellite: boolean, reliefOn: boolean): void {
  registerDemProtocol()
  if (!map.getSource(DEM_SOURCE_ID)) map.addSource(DEM_SOURCE_ID, demSourceSpec())
  if (!map.getLayer(RELIEF_ID)) {
    map.addLayer({
      id: RELIEF_ID,
      type: 'hillshade',
      source: DEM_SOURCE_ID,
      layout: { visibility: reliefOn ? 'visible' : 'none' },
      paint: {
        'hillshade-exaggeration': reliefStrength(satellite),
        'hillshade-illumination-anchor': 'map',
        'hillshade-shadow-color': 'rgba(30, 35, 55, 0.55)',
        'hillshade-highlight-color': 'rgba(255, 255, 255, 0.22)',
        'hillshade-accent-color': 'rgba(40, 40, 50, 0.25)',
      },
    }, layerIdsStarting(map, 'hillshade-water-cover')[0] ?? layerIdsStarting(map, 'airspace-')[0])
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
  map.setMaxPitch(MAX_PITCH)
  map.touchPitch.enable()
  mousePitch(map)?.enable()
  ensureBasemap3d(map, { buildings: s.buildings, peaks: s.peaks, satellite })
  if (!map.getLayer(layer.id)) map.addLayer(layer)
}

/** Takes all of it away again. Each step on its own: one that throws must not leave the rest of 3D on the map. */
function exit3d(map: MLMap, layerId: string, bearing: number | null): void {
  const step = (what: string, run: () => void) => { try { run() } catch (err) { console.warn(`[3d] leaving 3D, ${what}:`, err) } }
  step('scene', () => { if (map.getLayer(layerId)) map.removeLayer(layerId) })
  step('basemap extras', () => removeBasemap3d(map))
  step('terrain', () => { map.setTerrain(null) })
  step('sky', () => { map.setSky({}) })
  step('relief', () => { if (map.getLayer(RELIEF_ID)) map.removeLayer(RELIEF_ID) })
  step('terrain source', () => { if (map.getSource(DEM_SOURCE_ID)) map.removeSource(DEM_SOURCE_ID) })
  step('gestures', () => { map.touchPitch.disable(); mousePitch(map)?.disable() })
  step('archives', releaseDemArchives)
  step('camera', () => {
    map.easeTo({ pitch: 0, duration: 400, ...(bearing != null ? { bearing } : {}) })
    map.once('moveend', () => { if (!map.getTerrain()) map.setMaxPitch(0) })
  })
}

export function useSceneLifecycle(
  map: MLMap | null, layer: Scene3dLayer, settings: View3dSettings,
  opts: { satellite: boolean; hillshade2dOn: boolean; flying: boolean },
): { active: boolean; failed: boolean } {
  const { satellite, flying } = opts
  const reliefOn = settings.relief && !opts.hillshade2dOn
  const [active, setActive] = useState(false)
  const [failed, setFailed] = useState(false)
  const latest = useRef({ settings, satellite, reliefOn, flying })
  latest.current = { settings, satellite, reliefOn, flying }

  // ── enter / leave: only with the map; option changes are applied by the effects below ──
  useEffect(() => {
    if (!map) return
    const at = latest.current
    // North up again after a preview or a follow camera has turned the map. Entered in flight the bearing was the track.
    const bearing = at.flying ? 0 : map.getBearing()
    // Still flying: the 2D follow sets the bearing for its own orientation.
    const leave = () => exit3d(map, layer.id, latest.current.flying ? null : bearing)
    try {
      enter3d(map, layer, at.settings, at.satellite, at.reliefOn)
    } catch (err) {
      console.error('[3d] could not start the 3D view', err)
      leave()
      setFailed(true)
      return
    }
    setActive(true)
    if (!at.flying) map.easeTo({ pitch: START_PITCH, duration: 700 })
    return () => { setActive(false); leave() }
  }, [map, layer])

  useEffect(() => {
    if (!map || !active) return
    map.setTerrain({ source: DEM_SOURCE_ID, exaggeration: settings.exaggeration })
    layer.setStyle({ exaggeration: settings.exaggeration, showCaps: settings.caps, opacity: settings.volumes ? 1 : 0 })
  }, [map, layer, active, settings.exaggeration, settings.caps, settings.volumes])

  useEffect(() => {
    if (!map || !active || !map.getLayer(RELIEF_ID)) return
    map.setLayoutProperty(RELIEF_ID, 'visibility', reliefOn ? 'visible' : 'none')
    map.setPaintProperty(RELIEF_ID, 'hillshade-exaggeration', reliefStrength(satellite))
  }, [map, active, reliefOn, satellite])

  // After a lost WebGL context MapLibre rebuilds the style, but not custom layers. The same layer object goes back: it
  // keeps its geometry and style and uploads them again, and the name tags keep their reference to it.
  useEffect(() => {
    if (!map || !active) return
    const put = () => { if (!map.getLayer(layer.id)) map.addLayer(layer) }
    const restore = () => {
      try { put() } catch { map.once('style.load', put) } // the style is still being rebuilt
    }
    map.on('webglcontextrestored', restore)
    return () => { map.off('webglcontextrestored', restore); map.off('style.load', put) }
  }, [map, layer, active])

  useEffect(() => {
    if (!map || !active || !flying) return
    if ((window.devicePixelRatio || 1) <= FLIGHT_PIXEL_RATIO) return
    map.setPixelRatio(FLIGHT_PIXEL_RATIO)
    // back to following the screen (undefined = MapLibre's default), also when the window moves to another one
    return () => { map.setPixelRatio(undefined as unknown as number) }
  }, [map, active, flying])

  // ── basemap extras (buildings, peaks) ──
  useEffect(() => {
    if (!map || !active) return
    const apply = () => {
      try { ensureBasemap3d(map, { buildings: settings.buildings, peaks: settings.peaks, satellite }) } catch (err) { console.warn('[3d] basemap extras', err) }
    }
    apply()
    let timer = 0
    const off = onServedCountriesChange(() => { clearTimeout(timer); timer = window.setTimeout(apply, 0) })
    return () => { clearTimeout(timer); off() }
  }, [map, active, settings.buildings, settings.peaks, satellite])

  // ── clean view: flat map symbols made transparent, their own values put back ──
  useEffect(() => {
    if (!map || !active || !settings.clean) return
    const undo: (() => void)[] = []
    for (const id of map.getLayersOrder()) {
      if (!CLEAN_HIDDEN.some((p) => id.startsWith(p))) continue
      const type = map.getLayer(id)?.type
      const props = type === 'symbol' ? ['text-opacity', 'icon-opacity'] : type === 'line' ? ['line-opacity'] : type === 'circle' ? ['circle-opacity', 'circle-stroke-opacity'] : []
      for (const prop of props) {
        const before = map.getPaintProperty(id, prop as never)
        map.setPaintProperty(id, prop as never, 0 as never)
        undo.push(() => { if (map.getLayer(id)) map.setPaintProperty(id, prop as never, before as never) })
      }
    }
    return () => { for (const u of undo) u() }
  }, [map, active, settings.clean])

  return { active, failed }
}
