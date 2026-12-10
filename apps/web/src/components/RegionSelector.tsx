/**
 * src/components/RegionSelector.tsx
 *
 * Home-country picker for Settings: a button showing the home country that
 * opens the CountryCard dialog. Picks are
 * collected in a draft and applied on Done, so the map reloads once.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconChevronDown } from '@tabler/icons-react'
import type { AvailableCountry } from '@open-vfr/shared/countries'
import { COUNTRY_TESTER } from '@open-vfr/shared/countryTester'
import { deviceLocaleTag, suggestedCountry } from '@open-vfr/shared/countryList'
import { HOME_COUNTRY_HELP, HOME_COUNTRY_TITLE } from '@open-vfr/shared/homeCountryText'
import CountryCard from './CountryCard'
import cardCss from './CountryCard.module.css'
import { useDialogFocus } from '../hooks/useDialogFocus'
import css from './RegionSelector.module.css'

interface Props {
  /** null = list not loaded yet (first start offline). */
  countries: AvailableCountry[] | null
  selected: string[]
  onChange: (codes: string[]) => void
  disabled?: boolean
}

export default function RegionSelector({ countries, selected, onChange, disabled }: Props) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<string[]>(selected)

  // A flight started while the dialog was open: close it, Done must not swap the map's data in flight.
  useEffect(() => { if (open && disabled) setOpen(false) }, [open, disabled])

  const testerOffer = (
    <p className={css.note}>
      {COUNTRY_TESTER.question}<br />
      <a href={COUNTRY_TESTER.mailto}>{COUNTRY_TESTER.action}</a>.
    </p>
  )
  if (!countries) return <span className={css.note}>Country list not loaded yet</span>
  if (countries.length === 0) return <span className={css.note}>No countries available</span>

  const names = selected.map(code => countries.find(c => c.code === code)?.name ?? code.toUpperCase())
  const apply = (codes: string[]) => { if (!disabled && codes.length > 0) onChange(codes); setOpen(false) }

  return (
    <>
      <button
        type="button"
        id="country-select"
        className={css.select}
        aria-haspopup="dialog"
        aria-label={`${HOME_COUNTRY_TITLE}: ${names.join(', ') || 'none'}`}
        title={disabled ? 'Not available during flight' : 'Choose home country'}
        disabled={disabled}
        onClick={() => { setDraft(selected); setOpen(true) }}
      >
        <span className={css.value}>{names.join(', ') || 'Select'}</span>
        <IconChevronDown size={14} aria-hidden="true" />
      </button>
      {testerOffer}
      {/* Portal: the drawer's transform / blur would otherwise become the dialog's containing block. */}
      {open && createPortal(
        <RegionDialog onClose={() => setOpen(false)}>
            <CountryCard
              titleId="country-dialog-title"
              title={HOME_COUNTRY_TITLE}
              body={HOME_COUNTRY_HELP}
              countries={countries}
              selected={draft}
              suggested={suggestedCountry(countries, deviceLocaleTag())}
              onChange={setDraft}
              primaryLabel="Done"
              onPrimary={() => apply(draft)}
              secondaryLabel="Cancel"
              onSecondary={() => setOpen(false)}
            />
        </RegionDialog>,
        document.body,
      )}
    </>
  )
}

/** Backdrop + modal keyboard handling (Tab trapped, Escape closes, focus back on the trigger); mounted only while open. */
function RegionDialog({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const backdrop = useRef<HTMLDivElement>(null)
  useDialogFocus(backdrop, onClose)
  return (
    <div ref={backdrop} className={cardCss.backdrop} role="dialog" aria-modal="true" aria-labelledby="country-dialog-title" onClick={onClose}>
      <div onClick={e => e.stopPropagation()}>{children}</div>
    </div>
  )
}
