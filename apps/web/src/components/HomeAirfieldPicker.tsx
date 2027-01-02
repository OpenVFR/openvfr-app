/**
 * HomeAirfieldPicker -- Settings: the home airfield as a button showing its ICAO code; opened it is a search of the
 * published aerodrome index (ICAO or name). Choosing one also makes its country the home country (done by the caller);
 * Clear removes the airfield only. Inline in the panel (no dialog): nothing here changes the map's data by itself.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { IconChevronDown } from '@tabler/icons-react'
import { countryFileUrlReady, getServedCountries, loadCountryGeojson } from '@open-vfr/shared/countryData'
import { SEARCH_INDEX_FILE, loadSearchIndex, searchIndexPublished, type SearchEntry } from '@open-vfr/shared/searchIndex'
import { nameForQuery } from '@open-vfr/shared/airfieldAliases'
import { aerodromeEntriesOfFile, HOME_AIRFIELD_NONE, HOME_AIRFIELD_SEARCH_PLACEHOLDER, HOME_AIRFIELD_TITLE, searchAerodromes } from '@open-vfr/shared/homeAirfield'
import css from './HomeAirfieldPicker.module.css'

interface Props {
  /** ICAO of the home airfield, null when none. */
  icao: string | null
  onChoose: (entry: SearchEntry) => void
  onClear: () => void
  disabled?: boolean
}

/** The published search index, else the aerodromes files of the served countries (a deployment without the index). */
async function loadAerodromeEntries(): Promise<SearchEntry[] | null> {
  const url = await countryFileUrlReady(SEARCH_INDEX_FILE)
  if (searchIndexPublished()) {
    const entries = await loadSearchIndex(url)
    if (entries) return entries
  }
  const lists = await Promise.all(getServedCountries().map(cc =>
    loadCountryGeojson('aerodromes', [cc]).then(fc => aerodromeEntriesOfFile(cc, fc as never)).catch(() => [] as SearchEntry[])))
  const all = lists.flat()
  return all.length > 0 ? all : null
}

export default function HomeAirfieldPicker({ icao, onChoose, onClear, disabled }: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState<SearchEntry[] | null>(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => { if (open && disabled) setOpen(false) }, [open, disabled])
  const requested = useRef(false)
  useEffect(() => {
    if (!open || requested.current) return
    requested.current = true
    setLoading(true)
    loadAerodromeEntries()
      .then(entries => { setIndex(entries); if (!entries) requested.current = false })
      .catch(() => { requested.current = false })
      .finally(() => setLoading(false))
  }, [open])

  const results = useMemo(() => (index ? searchAerodromes(index, query) : []), [index, query])

  return (
    <>
      <button
        type="button"
        className={css.select}
        aria-expanded={open}
        aria-label={`${HOME_AIRFIELD_TITLE}: ${icao ?? HOME_AIRFIELD_NONE}`}
        title={disabled ? 'Not available during flight' : 'Choose home airfield'}
        disabled={disabled}
        onClick={() => { setQuery(''); setOpen(o => !o) }}
      >
        <span className={css.value}>{icao ?? HOME_AIRFIELD_NONE}</span>
        <IconChevronDown size={14} aria-hidden="true" />
      </button>
      {open && (
        <div className={css.panel}>
          <input
            className={css.input}
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={HOME_AIRFIELD_SEARCH_PLACEHOLDER}
            aria-label="Search aerodromes"
            autoFocus
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
          />
          {loading && <span className={css.note}>Loading the airfield list…</span>}
          {!loading && !index && <span className={css.note}>The airfield list is not available now.</span>}
          {results.map(e => (
            <button key={`${e.cc}-${e.id}`} type="button" className={css.result} onClick={() => { setOpen(false); onChoose(e) }}>
              <strong>{e.id}</strong> {nameForQuery(e.id, e.name, query)} <span className={css.cc}>{e.cc.toUpperCase()}</span>
            </button>
          ))}
          {!!query && index && results.length === 0 && <span className={css.note}>No aerodrome matches.</span>}
          {icao && <button type="button" className={css.clear} onClick={() => { setOpen(false); onClear() }}>Clear home airfield</button>}
        </div>
      )}
    </>
  )
}
