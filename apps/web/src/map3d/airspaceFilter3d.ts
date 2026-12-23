/**
 * Which airspace polygons the 3D view draws as volumes: exactly the ones the
 * 2D map draws. The same layer-group switches (by evaluating the 2D layers'
 * own filters, AIRSPACE_BASE_FILTERS, so the two can never disagree), the
 * same altitude ceiling, and no ended AIP-supplement areas.
 */
import { featureFilter, type FilterSpecification } from '@maplibre/maplibre-gl-style-spec'
import { airspaceEnded } from '@open-vfr/shared/airspaceInForce'
import { AIRSPACE_BASE_FILTERS, LAYER_GROUPS } from '../styles/map-style'

export function airspaceInclude3d(
  visibility: Readonly<Record<string, boolean>>,
  ceilingFt: number,
  nowMs = Date.now(),
): (props: Record<string, unknown>) => boolean {
  const filters: ReturnType<typeof featureFilter>[] = []
  for (const g of LAYER_GROUPS) {
    if (!(visibility[g.id] ?? g.defaultOn)) continue
    const fillId = g.layerIds.find((id) => id.startsWith('airspace-fill-') && AIRSPACE_BASE_FILTERS[id])
    if (!fillId) continue
    filters.push(featureFilter(AIRSPACE_BASE_FILTERS[fillId] as FilterSpecification, 'filter'))
  }
  const globals = { zoom: 10 } as Parameters<ReturnType<typeof featureFilter>['filter']>[0]
  return (props) => {
    const lower = typeof props.lower_ft === 'number' ? props.lower_ft : 0
    if (lower > ceilingFt) return false
    if (airspaceEnded(props, nowMs)) return false
    const f = { type: 3 as const, properties: props } as Parameters<ReturnType<typeof featureFilter>['filter']>[1]
    return filters.some((ff) => ff.filter(globals, f))
  }
}
