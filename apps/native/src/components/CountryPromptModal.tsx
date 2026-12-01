/**
 * CountryPromptModal -- one-time first-run question: which country do you fly
 * in? Until answered the app uses the default country. Shown only when the
 * server serves several countries and the pilot has never picked one
 * (@open-vfr/shared/countryOnboarding), and only once the start-up dialogs
 * are out of the way: the barometer offer and the passkey offer (via
 * @open-vfr/shared/modalGate), no flight running, then a quiet delay after
 * the map is up. Settings -> Country stays the place to change it later.
 */
import React, { useEffect, useState } from 'react'
import { Modal, View } from 'react-native'
import { COUNTRY_OFFER_DELAY_MS, countryOfferDue, countryPick } from '@open-vfr/shared/countryOnboarding'
import { claimModal, isModalClaimed } from '@open-vfr/shared/modalGate'
import { suggestedCountry, deviceLocaleTag } from '@open-vfr/shared/countryList'
import { CountryCard } from './CountryCard'
import { baroOfferVisible } from './BaroPromptModal'
import { useCountries } from '../hooks/useCountries'
import { useModalClaimed } from '../hooks/useModalClaimed'
import { useInternalBarometer } from '../hooks/useInternalBarometer'
import { useSettingsContext } from '../context/SettingsContext'
import { useFlightActive } from '../utils/flightActive'
import { useThemedStyles, type ScaledTheme } from '../styles/theme'

export function CountryPromptModal() {
  const { available, selected, setSelected, loaded, chosen } = useCountries()
  const { settings, loaded: settingsLoaded } = useSettingsContext()
  const baro = useInternalBarometer(false)
  const inFlight = useFlightActive()
  const claimed = useModalClaimed()
  const styles = useThemedStyles(makeStyles)
  const [open, setOpen] = useState(false)
  const [pick, setPick] = useState<string[] | null>(null)
  // "Not now" (Android back): not asked again until the next launch.
  const [snoozed, setSnoozed] = useState(false)

  const baroPending = !settingsLoaded || baro.availability === 'checking' || baroOfferVisible(settings, settingsLoaded, baro.availability)
  const ready = countryOfferDue({ loaded, chosen, available }) && !baroPending && !inFlight && !claimed && !snoozed

  // Quiet delay, restarted whenever something else takes the screen.
  useEffect(() => {
    if (!ready || open) return
    const t = setTimeout(() => { if (!isModalClaimed()) setOpen(true) }, COUNTRY_OFFER_DELAY_MS)
    return () => clearTimeout(t)
  }, [ready, open])

  // A flight started while the card was up (auto-fly): it goes away without choosing, and the offer returns after landing.
  // Choosing reloads the country-keyed map screen, which must never happen in flight.
  useEffect(() => { if (open && inFlight) setOpen(false) }, [open, inFlight])

  useEffect(() => {
    if (!open) return
    return claimModal('country')
  }, [open])

  if (!open || !available) return null
  // The pilot's own country when we serve it, else what is active now.
  const suggested = suggestedCountry(available, deviceLocaleTag())
  const current = countryPick(pick, suggested, selected)
  const confirm = () => { if (inFlight) return; if (current.length > 0) setSelected([...current]); setOpen(false) }
  const notNow = () => { setOpen(false); setSnoozed(true) }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={notNow}>
      <View style={styles.backdrop}>
        <CountryCard
          testID="country-prompt"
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
      </View>
    </Modal>
  )
}

function makeStyles(theme: ScaledTheme) {
  return {
    backdrop: { flex: 1, justifyContent: 'center' as const, alignItems: 'center' as const, padding: theme.space4, backgroundColor: 'rgba(0,0,0,0.6)' },
  } as const
}
