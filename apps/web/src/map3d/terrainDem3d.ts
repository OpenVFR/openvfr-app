/**
 * The web map's 3D terrain: the shared seamless-DEM service (@open-vfr/shared/scene3d/glDem) over every served
 * country that publishes a DEM, with the same versioned URLs as the 2D map.
 */
import * as maplibregl from 'maplibre-gl'
import { versionedTileUrl, getCachedTileManifest } from '@open-vfr/shared/tileManifest'
import { countryArchiveFile, getServedCountries } from '@open-vfr/shared/countryData'
import { createSceneDem } from '@open-vfr/shared/scene3d/glDem'
import { TILES_BASE_URL } from '../utils/env'

export const DEM_SOURCE_ID = 'scene3d-dem'

/** Countries that publish a DEM (per the tile manifest; all served ones before it has loaded). */
export function demCountries(): string[] {
  const files = getCachedTileManifest()?.files
  return getServedCountries().filter((cc) => !files || !!files[countryArchiveFile(cc, 'hillshade')])
}

const dem = createSceneDem('ovfr-dem', () =>
  demCountries().map((cc) => ({ cc, url: versionedTileUrl(TILES_BASE_URL, countryArchiveFile(cc, 'hillshade')) })))

export const registerDemProtocol = (): void => dem.register(maplibregl.addProtocol as never)
export const demSourceSpec = () => dem.sourceSpec() as maplibregl.RasterDEMSourceSpecification
export const groundElevationsM = dem.groundElevationsM
export const releaseDemArchives = dem.release
