/**
 * First-run country offer (web + native): when to ask which country the pilot
 * flies in. Until then the app silently uses the default country.
 *
 * The offer is due only when the pilot has never chosen (nothing saved --
 * only the picker writes the saved selection, so existing users never see it)
 * and the server serves more than one country (with one, there is nothing to
 * pick). It is shown late on purpose: see COUNTRY_OFFER_DELAY_MS and
 * ./modalGate.
 */
import type { AvailableCountry } from './countries'

/**
 * Quiet time before the offer appears once everything else allows it. The
 * first minute already holds OS permission dialogs, the barometer offer and
 * the passkey offer; the map should be up and usable first.
 */
export const COUNTRY_OFFER_DELAY_MS = 4000

export function countryOfferDue(args: {
  /** Stored selection has been read from disk. */
  loaded: boolean
  /** The pilot has picked a country before. */
  chosen: boolean
  /** Server list, or null when never loaded (first start offline). */
  available: readonly AvailableCountry[] | null
}): boolean {
  return args.loaded && !args.chosen && !!args.available && args.available.length > 1
}

/**
 * The selection the first-run card shows: what the pilot ticked, else the
 * country matching the device region when we serve it, else what is active now.
 */
export function countryPick(
  picked: readonly string[] | null,
  suggested: string | null,
  selected: readonly string[],
): readonly string[] {
  return picked ?? (suggested ? [suggested] : selected)
}
