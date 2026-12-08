/**
 * The search index the data pipeline publishes next to the country files: every served country's aerodromes, navaids
 * and reporting points, only what a search result shows and where it is (a few hundred KB for many countries, instead
 * of every country's full aerodromes/navaids/waypoints files).
 *
 *   search-index.json = { v: 1, countries: ["at", ...], items: [[kind, id, name, sub, cc, lng, lat], ...] }
 *
 * kind: AD | VOR | NDB | MRP | RP; sub: AD the ICAO, VOR/NDB the frequency text, MRP/RP the aerodrome (else the type);
 * cc: the country file the item came from (load that file for the details). Same mapping the apps used when they built
 * the list from the files (the tile pipeline builds the file by the same rule). A deployment without the file keeps working: the
 * callers fall back to loading the per-country files.
 */

import { getCachedTileManifest } from './tileManifest'

export const SEARCH_INDEX_FILE = 'search-index.json'

/** The deployment publishes the index (the manifest lists it). Without it the callers use the per-country files. */
export function searchIndexPublished(): boolean {
  return !!getCachedTileManifest()?.files?.[SEARCH_INDEX_FILE]
}

let _loaded: { url: string; p: Promise<SearchEntry[] | null> } | null = null

/**
 * The index from its (versioned) URL, parsed once per URL; null when it cannot be had (offline without a cached copy,
 * not a v1 file) -- the caller then falls back to the per-country files. A failure is not remembered.
 */
export function loadSearchIndex(url: string, fetchJson: (u: string) => Promise<unknown> = defaultFetchJson): Promise<SearchEntry[] | null> {
  if (_loaded?.url === url) return _loaded.p
  const mine = { url, p: fetchJson(url).then(parseSearchIndex, () => null) }
  mine.p.then((v) => { if (v === null && _loaded === mine) _loaded = null })
  _loaded = mine
  return mine.p
}

async function defaultFetchJson(url: string): Promise<unknown> {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r.json()
}

export type SearchKind = 'AD' | 'VOR' | 'NDB' | 'MRP' | 'RP'

export interface SearchEntry {
  kind: SearchKind
  id: string
  name: string
  sub: string
  /** Country file the entry came from. */
  cc: string
  lng: number
  lat: number
}

const KINDS = new Set<SearchKind>(['AD', 'VOR', 'NDB', 'MRP', 'RP'])

/** Entries of a published index; rows that do not fit the format are skipped. null when it is not an index (v1). */
export function parseSearchIndex(raw: unknown): SearchEntry[] | null {
  const doc = raw as { v?: unknown; items?: unknown } | null
  if (!doc || doc.v !== 1 || !Array.isArray(doc.items)) return null
  const out: SearchEntry[] = []
  for (const row of doc.items) {
    if (!Array.isArray(row) || row.length < 7) continue
    const [kind, id, name, sub, cc, lng, lat] = row as unknown[]
    if (typeof kind !== 'string' || !KINDS.has(kind as SearchKind)) continue
    if (typeof lng !== 'number' || typeof lat !== 'number' || !Number.isFinite(lng) || !Number.isFinite(lat)) continue
    out.push({ kind: kind as SearchKind, id: String(id ?? ''), name: String(name ?? id ?? ''), sub: String(sub ?? ''), cc: String(cc ?? ''), lng, lat })
  }
  return out
}

/** The country of an aerodrome by its ICAO code (exact), from the index; null when not listed. */
export function aerodromeCountry(entries: readonly SearchEntry[], icao: string): string | null {
  const up = icao.toUpperCase()
  return entries.find(e => e.kind === 'AD' && e.id.toUpperCase() === up)?.cc ?? null
}

/** Only the entries of these countries (the index may list a country the deployment no longer serves). */
export function entriesOfCountries(entries: readonly SearchEntry[], countries: readonly string[]): SearchEntry[] {
  const set = new Set(countries.map(c => c.toLowerCase()))
  return entries.filter(e => set.has(e.cc))
}
