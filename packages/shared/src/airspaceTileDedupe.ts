/**
 * Airspace display tiles per country (`<cc>-airspace.pmtiles`, pipeline airspace_tiles.py): each archive holds all of its
 * country's own airspace, so a country alone on a device (offline) draws everything its file has -- Sweden's file has
 * Bornholm's airspace. An airspace several countries publish is therefore in several archives, flagged `also_<cc>: 1` for
 * every OTHER country publishing it. With several archives shown, it must be drawn once: from the first of them in
 * the order stored-on-the-device first, then alphabetical; every later archive hides the features flagged with an
 * earlier one.
 */

export interface ShownAirspaceArchive {
  cc: string
  /** The archive is the stored copy on the device (else remote: pass it only while online). */
  local: boolean
}

/** Per shown country, the filter its airspace layers also need (none for the first): hide what an earlier one draws. */
export function airspaceDedupeFilters(shown: readonly ShownAirspaceArchive[]): Record<string, unknown[]> {
  const order = [...shown].sort((a, b) => (a.local === b.local ? a.cc.localeCompare(b.cc) : a.local ? -1 : 1)).map(s => s.cc)
  const out: Record<string, unknown[]> = {}
  order.forEach((cc, i) => {
    const earlier = order.slice(0, i)
    if (earlier.length > 0) out[cc] = ['!', ['any', ...earlier.map(d => ['==', ['get', `also_${d}`], 1])]]
  })
  return out
}
