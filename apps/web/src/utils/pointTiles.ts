/**
 * Obstacles, landmarks and taxiways of the countries in view that are not in the safety set (route, own position, home)
 * from their display tiles (`<cc>-obstacles|landmarks|aeroways.pmtiles`, source layer = kind), instead of their whole
 * GeoJSON files: a view touching Germany pulled 24 MB of these in (the native app froze on it; a phone browser pays the
 * same parse and memory). The safety countries keep the GeoJSON (the alerts and the profile read it).
 *
 * Each GeoJSON layer of the dataset is cloned per country (`<id>@cc`, just below the original, with its current layout,
 * paint and filter), so the style, the layer switches (LAYER_GROUPS go through layersWithBaseId) and the click handling
 * (baseLayerId, withTileClones) treat it as the same layer. A country that joins the safety set loses its clones (its
 * GeoJSON draws it), one that leaves the view keeps them (a source out of view loads nothing).
 */
import type * as maplibregl from 'maplibre-gl'
import { countryFileUrl, countryDisplayTilesFile, type CountryPointTiles } from '@open-vfr/shared/countryData'
import { getCachedTileManifest } from '@open-vfr/shared/tileManifest'

/** The GeoJSON source each dataset is drawn from in map-style.ts. */
export const POINT_TILE_SOURCES: Readonly<Record<CountryPointTiles, string>> = {
  obstacles: 'openaip-obstacles',
  landmarks: 'osm-landmarks',
  aeroways: 'osm-aeroways',
}
const KINDS = Object.keys(POINT_TILE_SOURCES) as CountryPointTiles[]

const tileSourceId = (kind: CountryPointTiles, cc: string) => `${kind}-tiles@${cc}`
const TILE_SOURCE_RE = /^(obstacles|landmarks|aeroways)-tiles@([a-z]{2})$/

/** Clone layer ids added to each map (per map instance: a remounted map starts without any). */
const _clones = new WeakMap<maplibregl.Map, Set<string>>()
function clonesOf(map: maplibregl.Map): Set<string> {
  let c = _clones.get(map)
  if (!c) { c = new Set(); _clones.set(map, c) }
  return c
}

/** `obstacles-circle@de` -> `obstacles-circle` (ids of other layers are returned as they are). */
export function baseLayerId(id: string): string {
  return id.replace(/@[a-z]{2}$/, '')
}

/** The ids plus the tile clones of those among them that are in the map now (for queryRenderedFeatures layer lists: an
 *  id not in the style makes MapLibre report an error and return nothing). */
export function withTileClones(map: maplibregl.Map, ids: readonly string[]): string[] {
  const clones = clonesOf(map)
  if (clones.size === 0) return [...ids]
  const base = new Set(ids)
  return [...ids, ...[...clones].filter(c => base.has(baseLayerId(c)) && map.getLayer(c))]
}

/** The countries whose dataset is published as tiles (per the manifest). */
export function publishedPointTiles(cc: string, kind: CountryPointTiles): boolean {
  return !!getCachedTileManifest()?.files?.[countryDisplayTilesFile(cc, kind)]
}

/**
 * Makes the map's tile sources match `countries` (active minus safety): adds a source + layer clones per published
 * dataset of a country not there yet, removes those of countries that joined the safety set (`safety`). Safe to call on
 * every set change; does nothing before the style has the GeoJSON layers.
 */
export function syncPointTiles(map: maplibregl.Map, countries: readonly string[], safety: readonly string[]): void {
  const clones = clonesOf(map)
  const style = map.getStyle()
  if (!style?.layers) return
  // remove: sources of countries now in the safety set
  for (const id of Object.keys(style.sources ?? {})) {
    const m = TILE_SOURCE_RE.exec(id)
    if (!m || !safety.includes(m[2]!)) continue
    for (const l of style.layers) {
      if ((l as { source?: string }).source === id && map.getLayer(l.id)) { map.removeLayer(l.id); clones.delete(l.id) }
    }
    if (map.getSource(id)) map.removeSource(id)
  }
  // add: published datasets of the wanted countries without a source yet
  for (const cc of countries) {
    if (safety.includes(cc)) continue
    for (const kind of KINDS) {
      const srcId = tileSourceId(kind, cc)
      if (map.getSource(srcId) || !publishedPointTiles(cc, kind)) continue
      const originals = (map.getStyle()?.layers ?? []).filter(l => (l as { source?: string }).source === POINT_TILE_SOURCES[kind])
      if (originals.length === 0) continue
      map.addSource(srcId, {
        type: 'vector',
        url: `pmtiles://${countryFileUrl(countryDisplayTilesFile(cc, kind))}`,
        attribution: kind === 'obstacles' ? undefined : '© <a href="https://openstreetmap.org">OpenStreetMap</a> contributors (ODbL)',
      })
      for (const l of originals) {
        const id = `${l.id}@${cc}`
        if (map.getLayer(id)) continue
        map.addLayer({ ...(l as maplibregl.LayerSpecification), id, source: srcId, 'source-layer': kind } as maplibregl.LayerSpecification, l.id)
        clones.add(id)
      }
    }
  }
}

/** Every layer id of a base id in the style: the original and its tile clones (for setLayoutProperty / setFilter). */
export function idsWithClones(map: maplibregl.Map, baseId: string): string[] {
  return [baseId, ...[...clonesOf(map)].filter(c => baseLayerId(c) === baseId && map.getLayer(c))].filter(id => map.getLayer(id))
}
