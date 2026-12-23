/**
 * terrainDem (web) — ground-elevation lookup from the served countries'
 * hosted `<cc>-hillshade.pmtiles` via HTTP Range requests, as the fallback
 * when the elevation API is down. Every point is asked of the archive of the
 * country it lies in (CompositeDem): past its own border an archive holds
 * made-up heights. An archive is opened on its first lookup, so listing all
 * of them costs nothing. pmtiles' FetchSource refuses a 200 response whose
 * Content-Length exceeds the requested range, so a host that ignores Range
 * can never stream the whole archive into memory (see AGENTS.md).
 */

import { FetchSource } from 'pmtiles'
import { CompositeDem, PmtilesDem, demRealAbroad, type ElevationLookup } from '@open-vfr/shared/terrainDem'
import { getCachedTileManifest, versionedTileUrl } from '@open-vfr/shared/tileManifest'
import { countryArchiveFile, getServedCountries } from '@open-vfr/shared/countryData'
import { TILES_BASE_URL } from './env'

/** Countries that publish a DEM (per the tile manifest; all served ones before it has loaded). */
export function demCountries(): string[] {
  const files = getCachedTileManifest()?.files
  return getServedCountries().filter((cc) => !files || !!files[countryArchiveFile(cc, 'hillshade')])
}

let _perUrl = new Map<string, PmtilesDem>()
let _dem: { key: string; dem: ElevationLookup } | null = null

export function getRemoteDem(): ElevationLookup {
  const refs = demCountries().map((cc) => ({ cc, url: versionedTileUrl(TILES_BASE_URL, countryArchiveFile(cc, 'hillshade')) }))
  const key = refs.map((r) => r.url).join(',')
  if (_dem?.key !== key) {
    _perUrl = new Map(refs.map(({ cc, url }) => [url, _perUrl.get(url) ?? new PmtilesDem(new FetchSource(url), { country: cc, realAbroad: demRealAbroad(url) })]))
    _dem = { key, dem: new CompositeDem([..._perUrl.values()]) }
  }
  return _dem.dem
}
