/**
 * useRegionalNotams (native) — polls GET /api/notam/regional for FIR-wide
 * NOTAMs (restricted/danger areas, navaid outages, AIRAC amendments,
 * military notices) that aren't tied to any single airport ICAO.
 *
 * Mirrors apps/web/src/hooks/useRegionalNotams.ts, but uses native's bearer
 * token auth (authHeaders()) instead of the browser's cookie-based
 * credentials:'include' -- see apps/native/src/utils/authClient.ts.
 *
 * `regions` scopes the request to the countries the user is working in
 * (default region + route + position, see @open-vfr/shared/
 * notamRegionScope's notamRegionsFor()). A change in the set triggers an
 * immediate re-fetch; a list kept for the new set shows at once, otherwise the
 * list is empty until the new one arrives (never another set's list).
 * The poller is shared per region set (sharedPoll), so the map and the plan
 * screen do not poll twice.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { fetchRegionalNotams, type NotamItem, type NotamWindow } from '@open-vfr/shared/fetchNotam'
import { notamsValidDuring, type PlannedPeriod } from '@open-vfr/shared/notamView'
import { useNotamView } from './useNotamView'
import { subscribePoll, pollNow } from '@open-vfr/shared/sharedPoll'
import { periodKey, periodWindow } from '@open-vfr/shared/notamPeriod'
import type { NotamAvailability } from '@open-vfr/shared/notamAvailability'
import { API_BASE } from '../config'
import { authHeaders } from '../utils/authClient'

const POLL_INTERVAL_MS = 5 * 60 * 1000 // 5 min -- server refreshes ~every 3.3 min
const NO_NOTAMS: NotamItem[] = []

export function useRegionalNotams(enabled: boolean, regions: string[]): NotamItem[] {
  return useRegionalNotamsState(enabled, regions).notams
}

export interface RegionalNotamsState extends NotamAvailability {
  notams: NotamItem[]
  /** No list has arrived yet and the request failed (nothing was checked). A list that arrived earlier stays in use,
   *  so a later failed refresh is not `failed`, but it is `unavailable` (the list shown is the last good one). */
  failed: boolean
  /** Asks again at once ("try again"). */
  retry: () => void
}

/** Like useRegionalNotams, plus whether the list could be loaded, its age and a retry. `period`: NOTAMs for a planned time, or
 *  (planned null) from now to 3 h ahead; without it only those in force now. */
export function useRegionalNotamsState(enabled: boolean, regions: string[], period?: { planned: NotamWindow | null }): RegionalNotamsState {
  // Stable key: a new array with the same codes must not restart polling.
  const regionsKey = [...new Set(regions)].sort().join(',')
  const [notams, setNotams] = useState<NotamItem[]>(NO_NOTAMS)
  const [failed, setFailed] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [fetchedAt, setFetchedAt] = useState<number | null>(null)
  const pollKey = `native-notam:${regionsKey}${period ? `|${periodKey(period.planned)}` : ''}`

  useEffect(() => {
    setFailed(false); setUnavailable(false)
    if (!enabled) { setNotams((prev) => (prev.length ? NO_NOTAMS : prev)); setFetchedAt(null); return }
    let got = false
    // One poller per region set, shared by every screen that asks for it (map, plan).
    const unsubscribe = subscribePoll(
      pollKey,
      async () => {
        const headers = await authHeaders()
        return (await fetchRegionalNotams(API_BASE, undefined, headers, regionsKey ? regionsKey.split(',') : undefined, period && periodWindow(period.planned))).notams
      },
      POLL_INTERVAL_MS,
      (d, at) => { got = true; setNotams(d); setFetchedAt(at); setFailed(false); setUnavailable(false) },
      // Not loaded is not empty: the last list stays, marked unavailable with its age.
      () => { if (!got) setFailed(true); setUnavailable(true) },
    )
    // A new region set with no kept list of its own: drop the previous set's list, or a failed first request would
    // show it as "the list from N min ago" for regions it does not cover. (subscribePoll replays kept data
    // synchronously, so `got` is already set when there was any.)
    if (!got) { setNotams(NO_NOTAMS); setFetchedAt(null) }
    return unsubscribe
  // `pollKey` covers the period.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, regionsKey, pollKey])

  const retry = useCallback(() => { void pollNow(pollKey) }, [pollKey])
  return useMemo(() => ({ notams, failed, unavailable, fetchedAt, retry }), [notams, failed, unavailable, fetchedAt, retry])
}

const SOON = { planned: null }

/**
 * The regional NOTAMs to show (map, lists, print): now, or the planned flight's when that is what the NOTAM views are
 * set to. `now` is always kept: alerts use it, and it must be there when a flight starts without a connection.
 */
export function useShownRegionalNotams(enabled: boolean, regions: string[]): { now: RegionalNotamsState; shown: RegionalNotamsState; period: PlannedPeriod | null } {
  const { shown: period } = useNotamView()
  const now = useRegionalNotamsState(enabled, regions)
  const planned = useRegionalNotamsState(enabled && !!period, regions, period ? { planned: period.fetch } : SOON)
  const shown = useMemo(
    () => (period ? { ...planned, notams: notamsValidDuring(planned.notams, period.window) } : now),
    [period, planned, now],
  )
  return { now, shown, period }
}
