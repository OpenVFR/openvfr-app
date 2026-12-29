/**
 * Independent airspace lookup at a lat/lng point — always queries the FULL
 * se-airspace.geojson dataset, bypassing MapLibre's rendered-feature query.
 *
 * Why this exists: the altitude-ceiling slider and per-class layer toggles
 * (LayerPanel) only control what's *visually drawn* on the map — they set
 * `filter`/`layout.visibility` on the airspace layers. `queryRenderedFeatures`
 * (web) and press-event features (native) only return features that are
 * actually rendered, so a filtered-out or toggled-off airspace class would
 * silently vanish from tap results too. Airspace awareness (both the
 * proximity warnings and the tap-to-inspect popup) must stay complete
 * regardless of what's currently shown, so both read from this instead.
 *
 * Shared between web and native. Pass the merged airspace source for the
 * active countries (./countryData's countryDatasetSource('airspace')), or a
 * plain GeoJSON URL.
 */

import type { Polygon, MultiPolygon, Feature, FeatureCollection } from 'geojson'
import { pointInPolygon } from './airspaceGeometry'
import { airspaceDisplayClass } from './airspaceColors'
import { airspaceEnded } from './airspaceInForce'
import { supScheduleLine, supValidityLine } from './supSchedule'
import { missingCountriesOf, type DatasetSource } from './countryData'
import type { AirspaceFrequency } from './radioFrequencies'
import { dailyUsePlanLines, loadDailyUsePlans, type DailyUsePlan } from './dailyUsePlan'

export interface AirspaceQueryFeature {
  class: string
  type: string
  name: string
  upper: string
  lower: string
  upper_ft: number
  lower_ft: number
  remarks?: string
  frequencies?: AirspaceFrequency[]
  coords?: number[][]   // full exterior ring — no tile-clipping involved
}

/** The features of one source (key): each load resolves to its own list, so a slow load of a previous country set can
 *  never overwrite the list of the current one (the set changes while panning). null = the load failed. */
let _loaded: { key: string; promise: Promise<Loaded | null> } | null = null
/** `partial`: some country's file failed. Used for this tap, not kept. */
interface Loaded { features: Feature[]; partial: boolean }

async function load(source: string | DatasetSource): Promise<Loaded | null> {
  try {
    const data = typeof source === 'string'
      ? await (await fetch(source)).json() as FeatureCollection
      : await source.load()
    return Array.isArray(data?.features) ? { features: data.features, partial: missingCountriesOf(data).length > 0 } : null
  } catch {
    return null
  }
}

function parseFrequencies(v: unknown): AirspaceFrequency[] | undefined {
  if (!v) return undefined
  return typeof v === 'string' ? JSON.parse(v) : v as AirspaceFrequency[]
}

/** The area's remarks; for an AIP supplement area led by its validity ("Not yet in force: ...") and, with a regular schedule, "Now: in / outside its scheduled hours". */
function withSupLine(p: Record<string, unknown>, plans: readonly DailyUsePlan[] = []): string | undefined {
  const remarks = p.remarks ? String(p.remarks) : ''
  const out = [supValidityLine(p), supScheduleLine(p), dailyUsePlanLines(String(p.name ?? ''), plans), remarks].filter(Boolean).join('\n')
  return out || undefined
}

/** All airspace polygons (full, untruncated geometry) containing [lng, lat]. */
export async function queryAirspaceAtPoint(
  lng: number,
  lat: number,
  source: string | DatasetSource,
): Promise<AirspaceQueryFeature[]> {
  const key = typeof source === 'string' ? source : source.key
  if (!_loaded || _loaded.key !== key) _loaded = { key, promise: load(source) }
  const entry = _loaded
  const loaded = await entry.promise
  // Nothing this tap; the next tap loads again. A failed load used to stay as an empty
  // list for the whole session (one tap without network, and no airspace was ever found again).
  if ((loaded === null || loaded.partial) && _loaded === entry) _loaded = null
  const plans = await loadDailyUsePlans()

  const out: AirspaceQueryFeature[] = []
  for (const f of loaded?.features ?? []) {
    const geom = f.geometry as (Polygon | MultiPolygon | null)
    if (!geom || (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon')) continue
    const p    = (f.properties ?? {}) as Record<string, unknown>
    if (airspaceEnded(p)) continue
    if (!pointInPolygon(lat, lng, geom)) continue

    const ring = geom.type === 'Polygon' ? geom.coordinates[0] : geom.coordinates[0][0]
    out.push({
      class:       airspaceDisplayClass(String(p.class ?? ''), String(p.type ?? '')),
      type:        String(p.type     ?? ''),
      name:        String(p.name     ?? ''),
      upper:       String(p.upper    ?? ''),
      lower:       String(p.lower    ?? ''),
      upper_ft:    Number(p.upper_ft ?? 0),
      lower_ft:    Number(p.lower_ft ?? 0),
      remarks:     withSupLine(p, plans),
      frequencies: parseFrequencies(p.frequencies),
      coords:      ring,
    })
  }
  return out.sort((a, b) => a.lower_ft - b.lower_ft)
}
