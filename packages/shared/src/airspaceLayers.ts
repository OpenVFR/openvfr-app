// Which optional airspace layer switches make sense for the SERVED countries (not the active set, which follows the view: the
// switches would appear and vanish while panning across a border), from the tile manifest's `airspace_classes`
// (written by the data pipeline's write_manifest.py): a switch for a class none of them publishes is hidden.
import {
  getCachedTileManifest, loadTileManifest, onTileManifestChanged, type TileManifest,
} from './tileManifest'
import { getServedCountries, onServedCountriesChange } from './countryData'

/** Layer switch id -> the airspace classes it draws, for the switches that only make sense where the data has them. The
 *  'restricted' switch (R, danger, TRA and TSA) and the controlled-airspace switches are never hidden, so they are not
 *  listed: a country whose only special areas are TSAs (class TSA) keeps the restricted / TRA switch. */
const OPTIONAL_AIRSPACE_LAYERS: Readonly<Record<string, readonly string[]>> = {
  glider: ['GLDR'],
  model: ['MODEL'],
  para: ['PARA'],
  nra: ['NRA'],
  lfa: ['LFA'],
}

/**
 * Whether any of these countries has airspace of the given class(es). Errs on showing: true when the manifest has no class
 * list, or when ANY selected country has no entry (not scanned yet, scan failed) -- that country may have the class, and a
 * hidden switch could not be turned off.
 */
function airspaceClassAvailable(
  manifest: TileManifest | null, countries: readonly string[], classes: readonly string[],
): boolean {
  const known = manifest?.airspace_classes
  if (!known) return true
  const lists = countries.map(c => known[c.toLowerCase()])
  if (lists.length === 0 || lists.some(l => !Array.isArray(l))) return true
  return lists.some(l => classes.some(c => l!.includes(c)))
}

/** Ids of the optional airspace layer switches no selected country has data for (hide these). */
export function unavailableAirspaceLayers(manifest: TileManifest | null, countries: readonly string[]): Set<string> {
  return new Set(Object.entries(OPTIONAL_AIRSPACE_LAYERS)
    .filter(([, cls]) => !airspaceClassAvailable(manifest, countries, cls)).map(([id]) => id))
}

const compute = () => unavailableAirspaceLayers(getCachedTileManifest(), getServedCountries())
const same = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every(x => b.has(x))

/**
 * Calls `onChange` with the current set of hidden switch ids, and again whenever it changes (the manifest loads or is
 * replaced, the served country list changes). Returns the unsubscribe function. Shared by the web and native hooks.
 */
export function watchUnavailableAirspaceLayers(
  tilesBaseUrl: string, onChange: (hidden: Set<string>) => void,
): () => void {
  let last: Set<string> | null = null
  let live = true
  const update = () => {
    if (!live) return
    const next = compute()
    if (!last || !same(last, next)) { last = next; onChange(next) }
  }
  void loadTileManifest(tilesBaseUrl).then(update)   // the first manifest of a session does not notify listeners
  const offManifest = onTileManifestChanged(update)
  const offCountries = onServedCountriesChange(update)
  update()
  return () => { live = false; offManifest(); offCountries() }
}

/** The set right now (for a hook's initial state). */
export const currentUnavailableAirspaceLayers = compute
