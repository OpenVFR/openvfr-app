/** Small helpers the 3D view's hooks share: map scale, layer ids, terrain heights. */
import type * as maplibregl from 'maplibre-gl'
import { metresPerPxAtAircraft, type CameraView3d } from '@open-vfr/shared/scene3d/camera3d'
import { mercX, mercY, metresPerMercUnit } from '@open-vfr/shared/scene3d/mercator'
import { baseLayerId } from '../utils/pointTiles'
import { DEM_SOURCE_ID } from './terrainDem3d'

export type MLMap = maplibregl.Map

/** The camera view while an aircraft is followed (own, preview or replay), null when none is. */
export type FollowView = CameraView3d | null

/** Metres per CSS pixel, for sizing symbols: at the map centre, or at the aircraft while the camera follows one. */
export function metresPerPx(map: MLMap, follow: FollowView): number {
  if (follow) return metresPerPxAtAircraft(follow, map.getCanvas().clientHeight)
  return metresPerMercUnit(map.getCenter().lat) / (512 * 2 ** map.getZoom())
}

/** Mercator origin for geometry around a point (vertices are float32 offsets from it). */
export function originAt(lng: number, lat: number): [number, number] {
  return [mercX(lng), mercY(lat)]
}

/** Ids of the layers starting with a prefix, tile clones (`id@cc`) included. Not from getStyle(), which serialises it all. */
export function layerIdsStarting(map: MLMap, prefix: string): string[] {
  return map.getLayersOrder().filter((id) => id.startsWith(prefix))
}

/**
 * Terrain height (m AMSL) as drawn, without the height scale; null when not known. MapLibre answers 0 where no terrain
 * tile has loaded yet: that is only taken as sea level once the terrain is loaded (`settled`, e.g. in an `idle` handler).
 */
export function terrainHeightM(map: MLMap, lng: number, lat: number, exaggeration: number, settled?: boolean): number | null {
  const e = map.queryTerrainElevation([lng, lat])
  if (e == null) return null
  if (e === 0 && !(settled ?? map.isSourceLoaded(DEM_SOURCE_ID))) return null
  return e / exaggeration
}

export function concat(parts: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}

export const NOTHING = new Float32Array(0)

/**
 * Overrides paint values of the layers `matches` picks, also of ones added later (another country's), and puts the style's
 * own values back when the returned function is called. `change`: per paint property of a layer, its value now from its own.
 */
export function overridePaint(
  map: MLMap, matches: (id: string) => boolean, change: (id: string, type: string) => Readonly<Record<string, (own: unknown) => unknown>>,
): () => void {
  // By the layer object, not the id alone: a country's layers can be taken away and come back under the same ids.
  const done = new Map<string, unknown>()
  /** The style's own values, by base layer and property. A country's layers added meanwhile are copies of already changed
   *  ones (syncPointTiles): what they come with is not the original, the base layer's is. */
  const originals = new Map<string, unknown>()
  const originalOf = (id: string, prop: string): unknown => {
    const key = `${baseLayerId(id)}|${prop}`
    if (!originals.has(key)) originals.set(key, map.getPaintProperty(id, prop as never))
    return originals.get(key)
  }
  const apply = () => {
    for (const id of map.getLayersOrder()) {
      if (!matches(id)) continue
      const layer = map.getLayer(id)
      if (!layer || done.get(id) === layer) continue
      done.set(id, layer) // before the changes: each of them fires styledata
      for (const [prop, to] of Object.entries(change(id, layer.type))) map.setPaintProperty(id, prop as never, to(originalOf(id, prop)) as never)
    }
  }
  apply()
  map.on('styledata', apply)
  return () => {
    map.off('styledata', apply)
    for (const [id, layer] of done) {
      if (map.getLayer(id) !== layer) continue
      for (const prop of Object.keys(change(id, (layer as { type: string }).type))) map.setPaintProperty(id, prop as never, originalOf(id, prop) as never)
    }
  }
}
