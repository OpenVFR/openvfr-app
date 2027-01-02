/**
 * Cities, towns and larger villages for the search, from the small file the data pipeline makes per country (OpenStreetMap):
 *
 *   <cc>-towns.json = { v: 1, items: [[kind, name, other, lng, lat], ...] }
 *
 * kind: c | t | v (city, town, village); other: more names it is found by, separated by | (Luik for Liège); biggest first within
 * a kind. Optional: a deployment or country without the file just has no towns in the search.
 */
import { getCachedTileManifest } from './tileManifest'
import { foldForSearch } from './searchFold'
import { distNm } from './followZoom'

export const townsFile = (country: string): string => `${country}-towns.json`

/** The countries whose towns file the deployment publishes. */
export function countriesWithTowns(countries: readonly string[]): string[] {
  const files = getCachedTileManifest()?.files
  return countries.filter((cc) => !!files?.[townsFile(cc)])
}

export type TownKind = 'c' | 't' | 'v'
export interface Town {
  kind: TownKind
  name: string
  lng: number
  lat: number
  /** Search keys (foldForSearch) of the name and the other names. */
  keys: string[]
}

const KIND_LABEL: Record<TownKind, string> = { c: 'City', t: 'Town', v: 'Village' }

/** The towns of one file; rows that do not fit are skipped, anything else than a v1 file is empty. */
export function parseTowns(raw: unknown): Town[] {
  const doc = raw as { v?: unknown; items?: unknown } | null
  if (!doc || doc.v !== 1 || !Array.isArray(doc.items)) return []
  const out: Town[] = []
  for (const row of doc.items) {
    if (!Array.isArray(row)) continue
    const [kind, name, other, lng, lat] = row as unknown[]
    if ((kind !== 'c' && kind !== 't' && kind !== 'v') || typeof name !== 'string' || !name) continue
    if (typeof lng !== 'number' || typeof lat !== 'number' || !Number.isFinite(lng) || !Number.isFinite(lat)) continue
    const others = typeof other === 'string' && other ? other.split('|') : []
    out.push({ kind, name, lng, lat, keys: [name, ...others].map(foldForSearch) })
  }
  return out
}

/** Shorter queries match half the list. */
export const TOWN_MIN_QUERY = 2
/** The same town in two countries' files (a border town) is this close to its twin. */
const SAME_TOWN_NM = 2

export interface TownResult { town: Town; label: string }

/**
 * Towns whose name, or a word of it, starts with the query: whole name first, then start of the name, then a later word; within each
 * the bigger kind, then the order of the files. `label` tells places of one name apart: "Town near Trier".
 */
export function searchTowns(query: string, towns: readonly Town[], max = 5): TownResult[] {
  const q = foldForSearch(query.trim())
  if (q.length < TOWN_MIN_QUERY) return []
  const hits: { town: Town; score: number }[] = []
  for (const town of towns) {
    let rank = 3
    for (const key of town.keys) {
      if (key === q) { rank = 0; break }
      if (key.startsWith(q)) rank = Math.min(rank, 1)
      else if (rank > 2 && (key.includes(` ${q}`) || key.includes(`-${q}`))) rank = 2
    }
    if (rank < 3) hits.push({ town, score: rank * 3 + 'ctv'.indexOf(town.kind) })
  }
  hits.sort((a, b) => a.score - b.score)   // stable: the files' order (by population) stays
  const out: TownResult[] = []
  for (const { town } of hits) {
    if (out.length >= max) break
    if (out.some((o) => o.town.keys[0] === town.keys[0] && distNm(o.town, town) < SAME_TOWN_NM)) continue
    out.push({ town, label: townLabel(town, towns) })
  }
  return out
}

function townLabel(town: Town, towns: readonly Town[]): string {
  if (town.kind === 'c') return KIND_LABEL.c
  let city: Town | null = null, best = Infinity
  for (const t of towns) {
    if (t.kind !== 'c') continue
    const d = distNm(t, town)
    if (d < best) { best = d; city = t }
  }
  return city ? `${KIND_LABEL[town.kind]} near ${city.name}` : KIND_LABEL[town.kind]
}

/**
 * Loads and keeps the towns of several countries. `readFile` gives one country's parsed file (stored copy or network). A country that
 * fails is left out and asked for again at the next call; the others are kept.
 */
export function townLoader(readFile: (country: string) => Promise<unknown>): (countries: readonly string[]) => Promise<Town[]> {
  const loaded = new Map<string, Promise<Town[]>>()
  let last: { key: string; towns: Town[] } | null = null
  return async (countries) => {
    const parts = await Promise.all(countries.map((cc) => {
      let p = loaded.get(cc)
      if (!p) {
        p = readFile(cc).then(parseTowns)
        const mine = p
        mine.catch(() => { if (loaded.get(cc) === mine) loaded.delete(cc) })
        loaded.set(cc, mine)
      }
      return p.catch((): null => null)
    }))
    const key = countries.filter((_, i) => parts[i]).join(',')
    // the same array while nothing changed, so the screens do not search again
    if (last?.key !== key) last = { key, towns: parts.flatMap((p) => p ?? []) }
    return last.towns
  }
}
