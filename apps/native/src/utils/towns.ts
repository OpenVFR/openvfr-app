/** Cities, towns and villages for the search (@open-vfr/shared/townSearch): the copy on the device when it is current, else the tile
 *  host, else an older copy. */
import { countriesWithTowns, townLoader, townsFile, type Town } from '@open-vfr/shared/townSearch'
import { getServedCountries } from '@open-vfr/shared/countryData'
import { fetchWithRetry } from '@open-vfr/shared/fetchWithRetry'
import { waitForTileManifest } from '@open-vfr/shared/tileManifest'
import { TILE_BASE, tileFileUrl } from '../config'
import { currentLocalUri, isStored, readLocalJson } from './offlineCache'

const load = townLoader(async (cc) => {
  const file = townsFile(cc)
  const stored = currentLocalUri(file) ? await readLocalJson(file) : null
  if (stored) return stored
  try {
    const res = await fetchWithRetry(tileFileUrl(file), { credentials: 'include' })
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${file}`)
    return await res.json() as unknown
  } catch (err) {
    const older = await readLocalJson(file)
    if (older) return older
    throw err
  }
})

/** The towns of every served country that has them. */
export async function loadTowns(): Promise<Town[]> {
  await waitForTileManifest(TILE_BASE)
  const served = getServedCountries()
  const published = countriesWithTowns(served)
  return load(served.filter((cc) => published.includes(cc) || isStored(townsFile(cc))))
}
