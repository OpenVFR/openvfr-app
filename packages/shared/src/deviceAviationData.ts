/**
 * Rules for the aviation data (airspace, aerodromes, obstacles, ...) a native device keeps per country.
 * Pure: the native offline cache passes in what is on disk and what the manifest says.
 *
 * Two ways a country's aviation files get onto the device:
 *  - `user`: the pilot downloaded the country (Offline data screen), with a basemap level and optional layers;
 *  - `auto`: the country was in the SAFETY set (own position, route, home) while online, so its aviation files
 *    (a few MB, no basemap) were saved so a dropped connection in flight cannot take airspace and obstacles away.
 *
 * Freshness: a stored copy is compared with the manifest's hash when one is known (an update is available), and,
 * which also works offline, by the AIRAC cycle it was saved with (expired once that cycle has ended).
 */
import { isAiracOutdated } from './airac'

export interface DeviceCountryAviation {
  country: string
  /** The country's aviation files are complete on the device. */
  onDevice: boolean
  /** Some stored aviation file differs from the manifest (needs a manifest; false when unknown). */
  updateAvailable: boolean
  /** AIRAC cycle of the stored airspace file, when recorded. */
  cycle: string | null
}

export interface AutoSavePlan {
  /** Countries whose aviation files are missing and should be saved now. */
  save: string[]
  /** Countries whose stored aviation files are outdated and should be replaced now. */
  update: string[]
}

/**
 * What to fetch to the device now. Online only (the caller checks). Missing safety countries are always saved, also in
 * flight (that is exactly when they matter). Stored copies (any country on the device, user or auto) are replaced with
 * a newer version only on the ground: data must not change under the pilot mid-flight, and an update then waits for
 * the landing.
 */
export function planAutoSave(input: {
  safety: readonly string[]
  device: readonly DeviceCountryAviation[]
  served: readonly string[]
  flightActive: boolean
}): AutoSavePlan {
  const served = new Set(input.served.map(c => c.toLowerCase()))
  const byCountry = new Map(input.device.map(d => [d.country, d]))
  const save = [...new Set(input.safety.map(c => c.toLowerCase()))]
    .filter(c => served.has(c) && !byCountry.get(c)?.onDevice)
    .sort()
  const update = input.flightActive ? [] : input.device
    .filter(d => d.onDevice && d.updateAvailable && served.has(d.country))
    .map(d => d.country)
    .sort()
  return { save, update }
}

/** Stored copies whose AIRAC cycle has ended (works offline: needs only the recorded cycle and the clock). */
export function expiredOnDevice(device: readonly DeviceCountryAviation[], now: number = Date.now()): { country: string; cycle: string }[] {
  return device
    .filter(d => d.onDevice && d.cycle != null && isAiracOutdated(d.cycle, now))
    .map(d => ({ country: d.country, cycle: d.cycle! }))
    .sort((a, b) => a.country.localeCompare(b.country))
}

/** How long auto-saved countries stay on the device after they last were in the safety set. */
export const AUTO_SAVED_KEEP_MS = 60 * 24 * 60 * 60_000

/**
 * Auto-saved countries to delete: not in the safety set now, not downloaded by the pilot, and last in the safety set
 * longer than `keepMs` ago. Returns the countries to delete and the updated last-seen map (safety countries stamped now).
 */
export function pruneAutoSaved(input: {
  lastSeen: Readonly<Record<string, number>>
  autoSaved: readonly string[]
  user: readonly string[]
  safety: readonly string[]
  now: number
  keepMs?: number
}): { remove: string[]; lastSeen: Record<string, number> } {
  const keepMs = input.keepMs ?? AUTO_SAVED_KEEP_MS
  const user = new Set(input.user)
  const safety = new Set(input.safety)
  const lastSeen: Record<string, number> = {}
  const remove: string[] = []
  for (const cc of input.autoSaved) {
    if (user.has(cc)) continue
    const seen = safety.has(cc) ? input.now : (input.lastSeen[cc] ?? input.now)
    if (input.now - seen > keepMs) remove.push(cc)
    else lastSeen[cc] = seen
  }
  return { remove: remove.sort(), lastSeen }
}

/** "3 h ago" / "2 d ago" / "just now" for the last manifest check. */
export function agoText(thenMs: number, now: number = Date.now()): string {
  const min = Math.max(0, Math.round((now - thenMs) / 60_000))
  if (min < 2) return 'just now'
  if (min < 120) return `${min} min ago`
  const h = Math.round(min / 60)
  if (h < 48) return `${h} h ago`
  return `${Math.round(h / 24)} d ago`
}

/**
 * The map's one AIRAC notice: data PUBLISHED from a superseded cycle, and copies STORED on the device (what is used
 * offline) whose cycle has ended, with when the server was last asked. Empty string when there is nothing to say.
 */
export function airacNoticeText(
  published: readonly { country: string; cycle: string }[],
  stored: readonly { country: string; cycle: string }[],
  currentCycle: string,
  lastCheck: number | null,
  now: number = Date.now(),
): string {
  const list = (xs: readonly { country: string; cycle: string }[]) => xs.map(o => `${o.country.toUpperCase()} AIRAC ${o.cycle}`).join(', ')
  const parts: string[] = []
  if (published.length > 0) parts.push(`Airspace data outdated — ${list(published)} (current ${currentCycle}).`)
  if (stored.length > 0) {
    parts.push(`Stored airspace expired — ${list(stored)} (current ${currentCycle}; ${lastCheck != null ? `last checked ${agoText(lastCheck, now)}` : 'never checked online'}).`)
  }
  if (parts.length === 0) return ''
  return `${parts.join(' ')} Verify against official AIP.`
}

/** Route countries whose aviation data is not complete on the device. */
export function routeNotOnDevice(routeCountries: readonly string[], device: readonly DeviceCountryAviation[]): string[] {
  const on = new Set(device.filter(d => d.onDevice).map(d => d.country))
  return routeCountries.filter(c => !on.has(c))
}
