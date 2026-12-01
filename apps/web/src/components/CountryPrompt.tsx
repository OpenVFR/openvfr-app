/**
 * CountryPrompt -- one-time first-run question: which country do you fly in?
 * Until answered the app uses the default country. Shown only when the server
 * serves several countries and the pilot has never picked one
 * (@open-vfr/shared/countryOnboarding), and only after a quiet delay once no
 * other dialog is up (@open-vfr/shared/modalGate: the passkey offer) and no
 * flight is running. Settings -> Country stays the place to change it later.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { AvailableCountry } from '@open-vfr/shared/countries'
import { COUNTRY_OFFER_DELAY_MS, countryOfferDue, countryPick } from '@open-vfr/shared/countryOnboarding'
import { suggestedCountry, deviceLocaleTag } from '@open-vfr/shared/countryList'
import { claimModal, isModalClaimed } from '@open-vfr/shared/modalGate'
import { useModalClaimed } from '../hooks/useModalClaimed'
import { useDialogFocus } from '../hooks/useDialogFocus'
import CountryCard from './CountryCard'
import css from './CountryCard.module.css'

interface Props {
  available: AvailableCountry[] | null
  selected: string[]
  chosen: boolean
  onChoose: (codes: string[]) => void
  /** Not now: a flight is running (never interrupt it) or the pilot is not signed in yet. */
  suppressed: boolean
}

export default function CountryPrompt({ available, selected, chosen, onChoose, suppressed }: Props) {
  const claimed = useModalClaimed()
  const [open, setOpen] = useState(false)
  const [pick, setPick] = useState<string[] | null>(null)
  // "Not now" (Escape): not asked again until the next load.
  const [snoozed, setSnoozed] = useState(false)

  const ready = countryOfferDue({ loaded: true, chosen, available }) && !suppressed && !claimed && !snoozed

  useEffect(() => {
    if (!ready || open) return
    const t = setTimeout(() => { if (!isModalClaimed()) setOpen(true) }, COUNTRY_OFFER_DELAY_MS)
    return () => clearTimeout(t)
  }, [ready, open])

  // A flight started (or the pilot signed out) while the card was up: it goes away without choosing, and the
  // offer returns later. Choosing swaps the map's country sources, which must not happen in flight.
  useEffect(() => { if (open && suppressed) setOpen(false) }, [open, suppressed])

  useEffect(() => {
    if (!open) return
    return claimModal('country')
  }, [open])

  if (!open || !available) return null
  const suggested = suggestedCountry(available, deviceLocaleTag())
  const current = countryPick(pick, suggested, selected)
  const confirm = () => { if (suppressed) return; if (current.length > 0) onChoose([...current]); setOpen(false) }
  const notNow = () => { setOpen(false); setSnoozed(true) }

  return (
    <PromptDialog onEscape={notNow}>
      <CountryCard
        titleId="country-prompt-title"
        title="Where do you fly?"
        body="Choose your country. OpenVFR loads its map, airspace and aerodrome data for it."
        countries={available}
        selected={current}
        suggested={suggested}
        onChange={setPick}
        primaryLabel="Continue"
        onPrimary={confirm}
        footnote="You can change this anytime in Settings."
      />
    </PromptDialog>
  )
}

/** Backdrop + modal keyboard handling; mounted only while the card is open. */
function PromptDialog({ onEscape, children }: { onEscape: () => void; children: ReactNode }) {
  const backdrop = useRef<HTMLDivElement>(null)
  useDialogFocus(backdrop, onEscape)
  return (
    <div ref={backdrop} className={css.backdrop} role="dialog" aria-modal="true" aria-labelledby="country-prompt-title">
      {children}
    </div>
  )
}
