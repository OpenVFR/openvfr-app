/**
 * Lazy cache of the complete se-airspace.geojson feature geometries.
 *
 * MapLibre's queryRenderedFeatures (web) / press-event features (native)
 * return tile-clipped polygons when zoomed in — the geometry only covers
 * the visible viewport/tile area. For an airspace popup's polygon-shape
 * thumbnail we need the full, untruncated polygon.
 *
 * This module fetches the GeoJSON once on first use, then looks up
 * features by (name, lower_ft, upper_ft) to return the complete ring.
 *
 * Shared between web and native. Pass the merged airspace source for the
 * active countries (./countryData's countryDatasetSource('airspace')), or a
 * plain GeoJSON URL.
 */

import type { Polygon, MultiPolygon, Feature } from 'geojson'
import { missingCountriesOf, type DatasetSource } from './countryData'

type Key = string   // `${name}|${lower_ft}|${upper_ft}`

/** The rings of one source (key): each load resolves to its own map, so a slow load of a previous country set never
 *  overwrites the current one's. null = the load failed (tried again on the next call). */
let _loaded: { key: string; promise: Promise<Loaded | null> } | null = null
/** `partial`: some country's file failed. Used this time, not kept. */
interface Loaded { rings: Map<Key, number[][]>; partial: boolean }

function makeKey(props: Record<string, unknown>): Key {
  return `${props.name ?? ''}|${props.lower_ft ?? ''}|${props.upper_ft ?? ''}`
}

function exteriorRing(geom: Polygon | MultiPolygon): number[][] {
  if (geom.type === 'Polygon') return geom.coordinates[0]
  // MultiPolygon: return the ring of the largest polygon by vertex count
  return geom.coordinates.reduce((best, poly) =>
    poly[0].length > best.length ? poly[0] : best,
    geom.coordinates[0][0],
  )
}

async function loadCache(source: string | DatasetSource): Promise<Loaded | null> {
  try {
    const data = typeof source === 'string'
      ? await (await fetch(source)).json() as { features: Feature[] }
      : await source.load()
    const rings = new Map<Key, number[][]>()
    for (const f of data.features) {
      const p = (f.properties ?? {}) as Record<string, unknown>
      const geom = f.geometry as Polygon | MultiPolygon | null
      if (!geom || (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon')) continue
      rings.set(makeKey(p), exteriorRing(geom))
    }
    return { rings, partial: missingCountriesOf(data).length > 0 }
  } catch {
    return null   // fallback to clipped geometry this time
  }
}

/**
 * Return the complete exterior ring for an airspace feature by its
 * properties, falling back to `clippedCoords` if not found.
 */
export async function getFullRing(
  props: { name?: string; lower_ft?: number; upper_ft?: number },
  source: string | DatasetSource,
  clippedCoords?: number[][],
): Promise<number[][] | undefined> {
  const sourceKey = typeof source === 'string' ? source : source.key
  if (!_loaded || _loaded.key !== sourceKey) _loaded = { key: sourceKey, promise: loadCache(source) }
  const entry = _loaded
  const loaded = await entry.promise
  if ((loaded === null || loaded.partial) && _loaded === entry) _loaded = null

  const key   = makeKey(props as Record<string, unknown>)
  const found = loaded?.rings.get(key)
  return found ?? clippedCoords
}
