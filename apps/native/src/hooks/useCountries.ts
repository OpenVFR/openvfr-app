/**
 * Countries the deployment serves (GET /api/countries) and the user's
 * selection among them -- module-level store so Settings and the map stay
 * in sync, persisted via the settings db. Same semantics as web's
 * useCountries (see @open-vfr/shared/countries):
 *   available -- last list the server returned (kept for offline starts)
 *   selected  -- effective selection, never empty while anything is available
 *
 * The effective selection is also pushed into @open-vfr/shared/countryData's
 * active-country store, which config.ts / offlineCache.ts read to pick the
 * per-country data files. useHomeCountry() exposes it (plus whether the
 * stored selection has been read yet) for the map screen, which waits for
 * that and remounts when the country changes.
 */
import { useEffect, useMemo, useState } from 'react'
import { AppState } from 'react-native'
import {
  fetchAvailableCountries, resolveSelectedCountries, type AvailableCountry,
} from '@open-vfr/shared/countries'
import {
  setActiveCountries, getActiveCountries, setServedCountries, getServedCountries, onServedCountriesChange,
  getSafetyCountries, onSafetyCountriesChange,
} from '@open-vfr/shared/countryData'
import { DEFAULT_REGION_CODE } from '@open-vfr/shared/regions'
import { deviceRegionCode } from '@open-vfr/shared/countryList'
import { settings as db } from '../db'
import { API_BASE, homeCountry, setHomeCountry } from '../config'

const K_AVAILABLE = 'countries_available'
const K_SELECTED  = 'countries_selected'
const REFRESH_MS  = 30 * 60 * 1000

interface State { available: AvailableCountry[] | null; saved: string[]; loaded: boolean }

let state: State = { available: null, saved: [], loaded: false }
let started = false
const listeners = new Set<(s: State) => void>()

function set(patch: Partial<State>) {
  state = { ...state, ...patch }
  // Only once the stored selection is known -- otherwise a stored non-default
  // country would briefly activate the default one first.
  if (state.loaded) {
    // No country picker online (multi-country model): the selection is only the
    // HOME country; every served country is published (the map draws them all,
    // search covers them), and MapScreen derives the active set from the view,
    // route and position (@open-vfr/shared/countryScope) -- here only made to
    // contain the home country.
    const home = resolveSelectedCountries(state.saved, state.available, deviceRegionCode())[0] ?? DEFAULT_REGION_CODE
    setHomeCountry(home)
    setServedCountries([home, ...(state.available ?? []).map(c => c.code)])
    if (!getActiveCountries().includes(home)) setActiveCountries([home])
  }
  listeners.forEach(l => l(state))
}

async function refresh() {
  try {
    const list = await fetchAvailableCountries(API_BASE)
    if (!list) return
    set({ available: list })
    void db.set(K_AVAILABLE, list)
  } catch (err) {
    console.warn('[useCountries] refresh failed:', err)
  }
}

function start() {
  if (started) return
  started = true
  Promise.all([
    db.get<AvailableCountry[]>(K_AVAILABLE),
    db.get<string[]>(K_SELECTED),
  ]).then(([available, saved]) => {
    // A server answer that arrived first wins over the stored list.
    set({
      available: state.available ?? (Array.isArray(available) ? available : null),
      saved: Array.isArray(saved) ? saved : [],
      loaded: true,
    })
  }).catch(() => { set({ loaded: true }) }).finally(() => { void refresh() })
  // Not while the app is in the background (a flight with the screen off): the next tick in the foreground catches up.
  setInterval(() => { if (AppState.currentState === 'active') void refresh() }, REFRESH_MS)
}

export function setSelectedCountries(codes: string[]) {
  set({ saved: codes })
  void db.set(K_SELECTED, codes)
}

export function useCountries(): {
  available: AvailableCountry[] | null
  selected: string[]
  setSelected: (codes: string[]) => void
  /** Stored selection has been read. */
  loaded: boolean
  /** The pilot has picked a country (the first-run offer is for those who have not). */
  chosen: boolean
} {
  const [s, setS] = useState(state)
  useEffect(() => {
    listeners.add(setS)
    start()
    setS(state)
    return () => { listeners.delete(setS) }
  }, [])
  // Joined key keeps the array identity stable across unrelated renders.
  const selectedKey = resolveSelectedCountries(s.saved, s.available, deviceRegionCode()).join(',')
  const selected = useMemo(() => (selectedKey ? selectedKey.split(',') : []), [selectedKey])
  return {
    available: s.available, selected, setSelected: setSelectedCountries,
    loaded: s.loaded, chosen: s.saved.length > 0,
  }
}

/**
 * The HOME country (Settings) and whether the stored selection has been read. Data
 * consumers should not start loading per-country files before `ready`.
 */
export function useHomeCountry(): { country: string; ready: boolean } {
  const [loaded, setLoaded] = useState(state.loaded)
  const [country, setCountry] = useState(homeCountry)
  useEffect(() => {
    start()
    const onState = (s: State) => { setLoaded(s.loaded); setCountry(homeCountry()) }
    listeners.add(onState)
    onState(state)
    return () => { listeners.delete(onState) }
  }, [])
  return { country, ready: loaded }
}

/** The safety set (route + position + home), re-rendering on change. */
export function useSafetyCountries(): string[] {
  const [safety, setSafety] = useState(getSafetyCountries)
  useEffect(() => {
    setSafety(getSafetyCountries())
    return onSafetyCountriesChange(setSafety)
  }, [])
  return safety
}

/** Every served country (the map draws all their basemaps), re-rendering on change. */
export function useServedCountries(): string[] {
  const [served, setServed] = useState(getServedCountries)
  useEffect(() => {
    start()
    setServed(getServedCountries())
    return onServedCountriesChange(setServed)
  }, [])
  return served
}
