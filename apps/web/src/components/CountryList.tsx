/**
 * CountryList -- the list inside every country picker (first-run card and the
 * Settings dialog): alphabetical, a search field once there are more than
 * COUNTRY_SEARCH_MIN countries, the chosen row scrolled into view, and a
 * "Suggested" tag on the country that matches the device's region.
 *
 * The selection is a list, picked through toggleCountry, so it follows
 * MAX_SELECTED_COUNTRIES: radio rows that replace the selection while the
 * limit is one, checkboxes that toggle once it is raised.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { IconCircleCheckFilled, IconSearch } from '@tabler/icons-react'
import type { AvailableCountry } from '@open-vfr/shared/countries'
import { MAX_SELECTED_COUNTRIES, toggleCountry } from '@open-vfr/shared/countries'
import { COUNTRY_SEARCH_MIN, filterCountries, sortCountries } from '@open-vfr/shared/countryList'
import css from './CountryList.module.css'

interface Props {
  countries: AvailableCountry[]
  selected: readonly string[]
  suggested?: string | null
  onChange: (codes: string[]) => void
  /** Accessible name of the group. */
  label: string
}

export default function CountryList({ countries, selected, suggested, onChange, label }: Props) {
  const [query, setQuery] = useState('')
  const sorted = useMemo(() => sortCountries(countries), [countries])
  const shown = useMemo(() => filterCountries(sorted, query), [sorted, query])
  const firstOn = sorted.find(c => selected.includes(c.code))?.code
  const multiple = MAX_SELECTED_COUNTRIES > 1
  const chosenRef = useRef<HTMLButtonElement>(null)
  useEffect(() => { chosenRef.current?.scrollIntoView?.({ block: 'nearest' }) }, [])

  return (
    <>
      {countries.length > COUNTRY_SEARCH_MIN && (
        <label className={css.search}>
          <IconSearch size={16} aria-hidden="true" />
          <input
            type="search"
            className={css.searchInput}
            placeholder="Search country"
            aria-label="Search country"
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
        </label>
      )}
      <div className={css.list} role={multiple ? 'group' : 'radiogroup'} aria-label={label}>
        {shown.map(c => {
          const on = selected.includes(c.code)
          return (
            <button
              key={c.code}
              ref={c.code === firstOn ? chosenRef : undefined}
              type="button"
              role={multiple ? 'checkbox' : 'radio'}
              aria-checked={on}
              className={on ? css.itemOn : css.item}
              onClick={() => onChange(toggleCountry(selected, c.code))}
            >
              <span>{c.name}{c.code === suggested && <span className={css.tag}>Suggested</span>}</span>
              {on && <IconCircleCheckFilled size={18} aria-hidden="true" />}
            </button>
          )
        })}
        {shown.length === 0 && <p className={css.empty}>No country matches “{query.trim()}”.</p>}
      </div>
    </>
  )
}
