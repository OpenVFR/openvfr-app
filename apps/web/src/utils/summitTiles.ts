/**
 * Summits and passes on the web map: one source and its layers (@open-vfr/shared/summitLayers, ids `<id>@<cc>`) per country
 * in view whose archive is published, added at runtime below the airspace. A source out of view loads nothing, so none is
 * removed again.
 */
import type * as maplibregl from 'maplibre-gl'
import { countryDisplayTilesFile, countryFileUrl } from '@open-vfr/shared/countryData'
import { SUMMIT_LAYER_IDS, SUMMITS_SOURCE_LAYER, summitLayers, summitText } from '@open-vfr/shared/summitLayers'
import { getCachedTileManifest } from '@open-vfr/shared/tileManifest'
import type { Units } from '@open-vfr/shared/units'

const sourceId = (cc: string) => `summits-tiles@${cc}`

export function syncSummits(map: maplibregl.Map, countries: readonly string[], units: Units, visible: boolean): void {
  const files = getCachedTileManifest()?.files
  for (const cc of countries) {
    const file = countryDisplayTilesFile(cc, 'summits')
    if (!files?.[file] || map.getSource(sourceId(cc))) continue
    const before = map.getLayersOrder().find((id) => id.startsWith('airspace-'))
    if (!before) return // the style is not there yet
    map.addSource(sourceId(cc), {
      type: 'vector', url: `pmtiles://${countryFileUrl(file)}`,
      attribution: '© <a href="https://openstreetmap.org">OpenStreetMap</a> contributors (ODbL)',
    })
    for (const l of summitLayers(units, visible)) {
      map.addLayer({ ...l, id: `${l.id}@${cc}`, source: sourceId(cc), 'source-layer': SUMMITS_SOURCE_LAYER } as unknown as maplibregl.LayerSpecification, before)
    }
  }
}

export function setSummitUnits(map: maplibregl.Map, units: Units): void {
  for (const id of map.getLayersOrder()) if (id.startsWith(`${SUMMIT_LAYER_IDS[2]}@`)) map.setLayoutProperty(id, 'text-field', summitText(units) as never)
}
