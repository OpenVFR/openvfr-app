/**
 * CountryCard -- the card both country dialogs show (first-run question and
 * Settings -> Country), so they look and behave the same: globe, title, one
 * line of explanation, the CountryList, a primary button, optional secondary
 * button, and the "become a tester" link. The caller supplies the backdrop.
 */
import { IconWorld } from '@tabler/icons-react'
import type { AvailableCountry } from '@open-vfr/shared/countries'
import { COUNTRY_TESTER } from '@open-vfr/shared/countryTester'
import CountryList from './CountryList'
import css from './CountryCard.module.css'

interface Props {
  titleId: string
  title: string
  body: string
  countries: AvailableCountry[]
  selected: readonly string[]
  suggested?: string | null
  onChange: (codes: string[]) => void
  primaryLabel: string
  onPrimary: () => void
  secondaryLabel?: string
  onSecondary?: () => void
  /** Extra muted line under the tester link. */
  footnote?: string
}

export default function CountryCard({
  titleId, title, body, countries, selected, suggested, onChange,
  primaryLabel, onPrimary, secondaryLabel, onSecondary, footnote,
}: Props) {
  return (
    <div className={css.card}>
      <div className={css.icon}><IconWorld size={26} aria-hidden="true" /></div>
      <h2 id={titleId} className={css.title}>{title}</h2>
      <p className={css.body}>{body}</p>
      <CountryList countries={countries} selected={selected} suggested={suggested} onChange={onChange} label={title} />
      <button type="button" className={css.primary} onClick={onPrimary} autoFocus>{primaryLabel}</button>
      {secondaryLabel && <button type="button" className={css.secondary} onClick={onSecondary}>{secondaryLabel}</button>}
      <p className={css.hint}>
        {COUNTRY_TESTER.question} <a href={COUNTRY_TESTER.mailto}>{COUNTRY_TESTER.action}</a>.
      </p>
      {footnote && <p className={css.hint}>{footnote}</p>}
    </div>
  )
}
