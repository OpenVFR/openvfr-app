/**
 * The web map's 3D terrain: the shared seamless-DEM service (@open-vfr/shared/scene3d/glDem) over every served
 * country that publishes a DEM, with the same versioned URLs and the same retries as the 2D map's archives.
 */
import * as maplibregl from 'maplibre-gl'
import { EtagMismatch, type RangeResponse, type Source } from 'pmtiles'
import { versionedTileUrl } from '@open-vfr/shared/tileManifest'
import { countryTerrainFile } from '@open-vfr/shared/countryData'
import { createSceneDem } from '@open-vfr/shared/scene3d/glDem'
import { TILES_BASE_URL } from '../utils/env'
import { retryPmtiles } from '../utils/pmtilesRetry'
import { RangeSource } from '../utils/rangeSource'
import { demCountries } from '../utils/terrainDem'

export const DEM_SOURCE_ID = 'scene3d-dem'

/** Range reads tried again after a failure. A changed archive is no failure: pmtiles handles that itself, at once. */
function retryingSource(url: string): Source {
  const src = new RangeSource(url)
  return {
    getKey: () => src.getKey(),
    async getBytes(offset, length, signal, etag): Promise<RangeResponse> {
      const res = await retryPmtiles(
        () => src.getBytes(offset, length, signal, etag).catch((err: unknown) => { if (err instanceof EtagMismatch) return err; throw err }),
        { archive: url, signal, evict: () => {} },
      )
      if (res instanceof EtagMismatch) throw res
      return res
    },
  }
}

const dem = createSceneDem('ovfr-dem', () =>
  demCountries().map((cc) => ({ cc, url: versionedTileUrl(TILES_BASE_URL, countryTerrainFile(cc)) })), retryingSource)

export const registerDemProtocol = (): void => dem.register(maplibregl.addProtocol as never)
export const demSourceSpec = () => dem.sourceSpec() as maplibregl.RasterDEMSourceSpecification
export const groundElevationsM = dem.groundElevationsM
export const releaseDemArchives = dem.release
