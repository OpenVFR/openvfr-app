/**
 * What "home country" means, in one wording for the Settings dialogs of both apps (web + native), so the explanation
 * cannot drift. The map and the aviation data of every served country are shown anyway; home only decides where the
 * map opens and (native) which country is always kept on the device.
 */
export const HOME_COUNTRY_TITLE = 'Home country'

/** One line: what the setting does (web). */
export const HOME_COUNTRY_HELP = 'Where the map opens. The map and aviation data of every country we cover are shown anyway.'

/** The same plus what the native app does with it. */
export const HOME_COUNTRY_HELP_NATIVE =
  `${HOME_COUNTRY_HELP} Its aviation data is also always kept on this device, for flying without a connection.`

/** Shown under the setting while the pilot has not chosen: the value is the device region's country if served, else the default. */
export const HOME_COUNTRY_AUTO_NOTE = 'Not chosen yet: tap it to pick the country you fly in.'
