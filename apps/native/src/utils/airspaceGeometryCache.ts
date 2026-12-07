/**
 * Thin re-export wrapper around @open-vfr/shared/airspaceGeometryCache,
 * pre-binding the airspace of the active countries (geoJsonCache.tileDataSource) so existing native call sites don't
 * need to pass it. See the shared module for the full explanation.
 */

import { getFullRing as sharedGetFullRing } from '@open-vfr/shared/airspaceGeometryCache'
import { tileDataSourceReady } from './geoJsonCache'

export async function getFullRing(
  props: { name?: string; lower_ft?: number; upper_ft?: number },
  clippedCoords?: number[][],
): Promise<number[][] | undefined> {
  return sharedGetFullRing(props, await tileDataSourceReady('airspace'), clippedCoords)
}
