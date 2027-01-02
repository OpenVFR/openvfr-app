import { Fragment, useState, useEffect, useRef, useCallback } from 'react'
import { createPortal } from 'react-dom'
import css from './FindFeature.module.css'
import { loadCountryGeojson, getServedCountries, countryDataReady, countryFileUrlReady } from '@open-vfr/shared/countryData'
import { SEARCH_INDEX_FILE, entriesOfCountries, loadSearchIndex, searchIndexPublished } from '@open-vfr/shared/searchIndex'
import { parseBearingDistance, pointFromBearingDistance, describeBearingDistance } from '@open-vfr/shared/bearingDistance'
import { parseCoordinate, formatCoordinate } from '@open-vfr/shared/coordinateParse'
import { IconX } from '@tabler/icons-react'
import { foldForSearch } from '@open-vfr/shared/searchFold'
import { matchingAlias, nameForQuery } from '@open-vfr/shared/airfieldAliases'
import { countriesWithTowns, searchTowns, townLoader, townsFile, type Town } from '@open-vfr/shared/townSearch'

export type FindResult = {
  kind: 'AD' | 'VOR' | 'NDB' | 'MRP' | 'RP' | 'LL' | 'PL' | 'TN'
  id: string
  name: string
  sub: string
  lng: number
  lat: number
}

interface Props {
  /** Bump to focus the search box (e.g. from the empty route's "Search"). */
  focusNonce?: number
  onResult: (r: FindResult) => void
  onAddToRoute?: (wp: { lng: number; lat: number; name?: string }) => void
  /** Current route points + insert callback: adds an "insert at position" button. */
  routeWaypoints?: { name?: string }[]
  onInsertInRoute?: (wp: { lng: number; lat: number; name?: string }, afterIdx: number) => void
  /** Offer to save a typed coordinate as a place. */
  onSavePlace?: (lng: number, lat: number) => void
  /** Saved places, searched by name/folder and listed first. */
  places?: { id: string; name: string; folder: string; lng: number; lat: number }[]
}

// ---------------------------------------------------------------------------
// Parse a coordinate string (DD / DDM / DMS / compact NOTAM form, leading or
// trailing hemisphere letters, lon-first) -- see shared coordinateParse.ts.
// The result is echoed back in the style the user typed.
// ---------------------------------------------------------------------------
/** Route point for any search result: aerodromes, navaids and reporting
 *  points by their ident, places by name, coordinates as a free point. */
function routePoint(r: FindResult): { lng: number; lat: number; name?: string } {
  if (r.kind === 'LL') return { lng: r.lng, lat: r.lat }
  return { lng: r.lng, lat: r.lat, name: r.kind === 'PL' || r.kind === 'TN' ? r.name : (r.id || r.name) }
}

function parseLatLon(q: string): FindResult | null {
  const p = parseCoordinate(q)
  if (!p) return null
  const label = formatCoordinate(p.lat, p.lng, p.format)
  return { kind: 'LL', id: label, name: label, sub: 'Coordinates', lng: p.lng, lat: p.lat }
}

// ---------------------------------------------------------------------------
// In-memory search index — loaded once on first keystroke.
// ---------------------------------------------------------------------------
// Search covers EVERY served country (no picker; the active set only follows the map/route/position): keyed by the
// served list, a change rebuilds the index.
type IndexFc = { features: { geometry: { coordinates: [number, number] }; properties: Record<string, unknown> }[] }
let _index: { key: string; promise: Promise<FindResult[]> } | null = null

function loadIndex(): Promise<FindResult[]> {
  const key = getServedCountries().join(',')
  if (_index?.key === key) return _index.promise
  const promise = buildIndex()
  promise.catch(() => { if (_index?.promise === promise) _index = null })
  _index = { key, promise }
  return promise
}

/** The published search index (one small file for every country), else the per-country files (older deployments). */
async function buildIndex(): Promise<FindResult[]> {
  const url = await countryFileUrlReady(SEARCH_INDEX_FILE)   // waits for the manifest first (bounded)
  if (searchIndexPublished()) {
    const entries = await loadSearchIndex(url)
    if (entries) {
      return entriesOfCountries(entries, getServedCountries())
        .map(({ kind, id, name, sub, lng, lat }): FindResult => ({ kind, id, name, sub, lng, lat }))
    }
  }
  return buildIndexFromFiles()
}

function buildIndexFromFiles(): Promise<FindResult[]> {
  {
    const aeroP = (loadCountryGeojson('aerodromes', getServedCountries()) as Promise<unknown> as Promise<IndexFc>)
      .then((fc: IndexFc) =>
        fc.features.map((f): FindResult => ({
          kind: 'AD',
          id:   String(f.properties.icao ?? ''),
          name: String(f.properties.name ?? f.properties.icao ?? ''),
          sub:  String(f.properties.icao ?? ''),
          lng:  f.geometry.coordinates[0],
          lat:  f.geometry.coordinates[1],
        }))
      )

    const navP = (loadCountryGeojson('navaids', getServedCountries()) as Promise<unknown> as Promise<IndexFc>)
      .then((fc: IndexFc) =>
        fc.features.map((f): FindResult => ({
          kind: (f.properties.kind === 'VOR' || String(f.properties.navaid_type ?? '').startsWith('VOR')) ? 'VOR' : 'NDB',
          id:   String(f.properties.id ?? ''),
          name: String(f.properties.name ?? f.properties.id ?? ''),
          sub:  String(f.properties.freq_str ?? ''),
          lng:  f.geometry.coordinates[0],
          lat:  f.geometry.coordinates[1],
        }))
      )

    const wpP = (loadCountryGeojson('waypoints', getServedCountries()) as Promise<unknown> as Promise<IndexFc>)
      .then((fc: IndexFc) =>
        fc.features.map((f): FindResult => ({
          kind: String(f.properties.wp_type ?? '') === 'MRP' ? 'MRP' : 'RP',
          id:   String(f.properties.id ?? ''),
          name: String(f.properties.name ?? f.properties.id ?? ''),
          sub:  String(f.properties.aerodrome ?? f.properties.wp_type ?? ''),
          lng:  f.geometry.coordinates[0],
          lat:  f.geometry.coordinates[1],
        }))
      )

    return Promise.all([aeroP, navP, wpP]).then(([ads, navs, wps]) => [...ads, ...navs, ...wps])
  }
}

function search(q: string, index: FindResult[]): FindResult[] {
  const up = foldForSearch(q.trim())
  if (!up) return []
  // Exact ICAO/id prefix first, then name substring
  const exact = index.filter(r => r.id.toUpperCase().startsWith(up))
  const names = index.filter(r =>
    !r.id.toUpperCase().startsWith(up) &&
    (foldForSearch(r.name).includes(up) || r.id.toUpperCase().includes(up))
  )
  // Airfields by the name pilots use (Sturup, Zaventem): before the many names that only contain the text
  const listed = new Set([...exact, ...names])
  const common = index
    .filter(r => r.kind === 'AD' && !listed.has(r) && matchingAlias(r.id, up))
    .map(r => ({ ...r, name: nameForQuery(r.id, r.name, q) }))
  return [...exact, ...common, ...names].slice(0, 12)
}

// "EGLL 270 10": a point 10 NM from EGLL on the 270 magnetic bearing. The
// reference is an exact id (aerodrome/navaid/fix) or saved-place name.
function bearingDistanceResult(q: string, index: FindResult[], places: Props['places']): FindResult | null {
  const bd = parseBearingDistance(q)
  if (!bd) return null
  const up = bd.ref.toUpperCase()
  const ref =
    places?.find(p => p.name.toUpperCase() === up) ??
    index.find(r => r.id.toUpperCase() === up)
  if (!ref) return null
  const pt = pointFromBearingDistance(ref, bd.bearingMag, bd.distNm)
  const label = `${bd.ref} ${String(Math.round(bd.bearingMag) % 360).padStart(3, '0')}/${bd.distNm}`
  return { kind: 'LL', id: label, name: label, sub: describeBearingDistance(bd, bd.ref), lng: pt.lng, lat: pt.lat }
}

// Cities, towns and villages: one small file per country, loaded with the first search.
const loadTownFiles = townLoader(async (cc) => {
  // Plain fetch, no cookies: the tile host is another origin and refuses requests with credentials (fetchWithRetry sends them).
  const res = await fetch(await countryFileUrlReady(townsFile(cc)))
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${townsFile(cc)}`)
  return await res.json() as unknown
})
async function loadTowns(): Promise<Town[]> {
  await countryDataReady()
  return loadTownFiles(countriesWithTowns(getServedCountries()))
}
const NO_TOWNS: Town[] = []

function townResults(q: string, towns: readonly Town[]): FindResult[] {
  return searchTowns(q, towns).map(({ town, label }) => ({ kind: 'TN', id: '', name: town.name, sub: label, lng: town.lng, lat: town.lat }))
}

function buildResults(q: string, index: FindResult[], places: Props['places'], towns: readonly Town[]): FindResult[] {
  const bd = bearingDistanceResult(q, index, places)
  return bd ? [bd] : [...searchPlaces(q, places), ...search(q, index), ...townResults(q, towns)]
}

const BADGE_CLASS: Record<FindResult['kind'], string> = {
  AD:  css.badgeAD,
  VOR: css.badgeVOR,
  NDB: css.badgeNDB,
  MRP: css.badgeMRP,
  RP:  css.badgeRP,
  LL:  css.badgeLL,
  PL:  css.badgePL,
  TN:  css.badgeTN,
}

function searchPlaces(q: string, places: Props['places']): FindResult[] {
  const up = foldForSearch(q.trim())
  if (!up || !places) return []
  return places
    .filter(p => foldForSearch(p.name).includes(up) || foldForSearch(p.folder).includes(up))
    .slice(0, 5)
    .map(p => ({ kind: 'PL' as const, id: p.id, name: p.name, sub: p.folder || 'Saved place', lng: p.lng, lat: p.lat }))
}

export default function FindFeature({ focusNonce = 0, onResult, onAddToRoute, routeWaypoints, onInsertInRoute, places, onSavePlace }: Props) {
  const [query, setQuery]       = useState('')
  const [results, setResults]   = useState<FindResult[]>([])
  const [active, setActive]     = useState(0)
  const [index, setIndex]       = useState<FindResult[] | null>(null)
  const [towns, setTowns]       = useState<Town[]>(NO_TOWNS)
  const [dropRect, setDropRect] = useState<{ left: number; top: number; width: number } | null>(null)
  const [insertIdx, setInsertIdx] = useState<number | null>(null)
  const inputRef                = useRef<HTMLInputElement>(null)
  const wrapRef                 = useRef<HTMLDivElement>(null)

  useEffect(() => { if (focusNonce > 0) inputRef.current?.focus() }, [focusNonce])

  // Keyboard shortcut: / or Ctrl+F focuses the search bar
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === '/' && !(e.target instanceof HTMLInputElement)) {
        e.preventDefault()
        inputRef.current?.focus()
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
        e.preventDefault()
        inputRef.current?.focus()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  const handleChange = useCallback((val: string) => {
    setQuery(val)
    setActive(0)

    // Try lat/lon parse first
    const ll = parseLatLon(val)
    if (ll) { setResults([ll]); return }

    if (!val.trim()) { setResults([]); return }
    void loadTowns().then(setTowns).catch(() => {})

    if (index) {
      setResults(buildResults(val, index, places, towns))
    } else {
      // Lazy-load the index on first keystroke
      loadIndex().then(idx => {
        setIndex(idx)
        setResults(buildResults(val, idx, places, towns))
      })
    }
  }, [index, places, towns])

  // Update results reactively when index loads mid-typing. Must honour the
  // coordinate parse first, same as handleChange -- otherwise this effect
  // (which also fires on every query change once the index is loaded)
  // overwrites a parsed-coordinate result with an empty index search.
  useEffect(() => {
    if (!index || !query) return
    const ll = parseLatLon(query)
    setResults(ll ? [ll] : buildResults(query, index, places, towns))
  }, [index, query, places, towns])

  const pick = useCallback((r: FindResult) => {
    onResult(r)
    setQuery('')
    setResults([])
    setDropRect(null)
    inputRef.current?.blur()
  }, [onResult])

  // Recalculate dropdown position whenever results change.
  useEffect(() => {
    if (results.length === 0 && !(query.trim() && index)) {
      setDropRect(null)
      return
    }
    const rect = wrapRef.current?.getBoundingClientRect()
    if (rect) setDropRect({ left: rect.left, top: rect.bottom + 4, width: rect.width })
  }, [results, query, index])

  const handleKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(a => Math.min(a + 1, results.length - 1)) }
    if (e.key === 'ArrowUp')   { e.preventDefault(); setActive(a => Math.max(a - 1, 0)) }
    if (e.key === 'Enter' && results.length > 0) { e.preventDefault(); pick(results[active]) }
    if (e.key === 'Escape') { setQuery(''); setResults([]); inputRef.current?.blur() }
  }

  return (
    <div ref={wrapRef} className={css.wrap}>
      <div className={css.bar}>
        <input
          ref={inputRef}
          className={css.input}
          placeholder="Find aerodrome, navaid, waypoint, town, place…"
          value={query}
          onChange={e => handleChange(e.target.value)}
          onKeyDown={handleKey}
          autoComplete="off"
          spellCheck={false}
        />
        {query && (
          <button className={css.clear} onClick={() => { setQuery(''); setResults([]); setDropRect(null) }}><IconX size={14} aria-hidden="true" /></button>
        )}
      </div>

      {dropRect && (results.length > 0 || (query.trim() && results.length === 0 && index)) && createPortal(
        <div
          className={css.dropdown}
          style={{ left: dropRect.left, top: dropRect.top, width: dropRect.width }}
        >
          {results.map((r, i) => (
            <Fragment key={`${r.kind}:${r.id}:${i}`}>
            <div
              className={`${css.item} ${i === active ? css.active : ''}`}
              onMouseEnter={() => setActive(i)}
            >
              <div
                className={css.itemMain}
                onMouseDown={e => { e.preventDefault(); pick(r) }}
              >
                <span className={`${css.badge} ${BADGE_CLASS[r.kind]}`}>{r.kind}</span>
                <span className={css.name}>{r.kind !== 'PL' && r.id && r.id !== r.name ? `${r.id} — ${r.name}` : r.name}</span>
                {r.sub && <span className={css.sub}>{r.sub}</span>}
              </div>
              {onSavePlace && r.kind === 'LL' && (
                <button
                  className={css.addBtn}
                  title="Save as place"
                  onMouseDown={e => {
                    e.preventDefault()
                    e.stopPropagation()
                    onSavePlace(r.lng, r.lat)
                    setQuery('')
                    setResults([])
                    setDropRect(null)
                  }}
                >★</button>
              )}
              {onAddToRoute && (
                <button
                  className={css.addBtn}
                  title={routeWaypoints && routeWaypoints.length > 0 ? 'Add to the end of the route' : 'Start a route here'}
                  onMouseDown={e => {
                    e.preventDefault()
                    e.stopPropagation()
                    onAddToRoute(routePoint(r))
                    setQuery('')
                    setResults([])
                    setDropRect(null)
                  }}
                >+</button>
              )}
              {onInsertInRoute && routeWaypoints && routeWaypoints.length > 0 && (
                <button
                  className={css.addBtn}
                  title="Insert in route…"
                  onMouseDown={e => {
                    e.preventDefault()
                    e.stopPropagation()
                    setInsertIdx(insertIdx === i ? null : i)
                  }}
                >⤵</button>
              )}
            </div>
            {insertIdx === i && onInsertInRoute && routeWaypoints && (
              <div className={css.insertRow}>
                {[-1, ...routeWaypoints.map((_, k) => k)].map(afterIdx => (
                  <button
                    key={afterIdx}
                    className={css.insertChip}
                    onMouseDown={e => {
                      e.preventDefault()
                      e.stopPropagation()
                      onInsertInRoute(routePoint(r), afterIdx)
                      setInsertIdx(null)
                    }}
                  >
                    {afterIdx < 0 ? 'At start' : `After ${afterIdx + 1}${routeWaypoints[afterIdx].name ? ` · ${routeWaypoints[afterIdx].name}` : ''}`}
                  </button>
                ))}
              </div>
            )}
            </Fragment>
          ))}
          {results.length === 0 && (
            <div className={css.noResults}>No results for "{query}"</div>
          )}
        </div>,
        document.body,
      )}
    </div>
  )
}
