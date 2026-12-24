/**
 * useClosureNotams (native) -- the NOTAMs of the aerodromes a route uses, for the
 * pre-flight closure check. One shared poller per set of aerodromes.
 * Mirrors apps/web/src/hooks/useClosureNotams.ts.
 */
import { useEffect, useState } from 'react'
import { fetchClosureNotams, type NotamsByIcao } from '@open-vfr/shared/routeClosures'
import { subscribePoll } from '@open-vfr/shared/sharedPoll'
import { API_BASE } from '../config'
import { authHeaders } from '../utils/authClient'

const POLL_INTERVAL_MS = 5 * 60 * 1000 // the server refreshes about every 3.3 min

/** Null while the first answer for these aerodromes is on its way (or when disabled); an aerodrome that failed is null inside. */
export function useClosureNotams(enabled: boolean, icaos: readonly string[], paused: boolean): NotamsByIcao | null {
  const key = [...new Set(icaos)].sort().join(',')
  const [got, setGot] = useState<{ key: string; byIcao: NotamsByIcao } | null>(null)

  useEffect(() => {
    if (!enabled || !key || paused) return
    return subscribePoll(
      `native-closures:${key}`,
      async () => fetchClosureNotams(key.split(','), API_BASE, await authHeaders()),
      POLL_INTERVAL_MS,
      (byIcao) => setGot({ key, byIcao }),
      // Not loaded is not "open": keep an earlier answer, else mark every aerodrome as not checked.
      () => setGot((prev) => (prev?.key === key ? prev : { key, byIcao: Object.fromEntries(key.split(',').map((i) => [i, null])) })),
    )
  }, [enabled, key, paused])

  // An answer for another set of aerodromes is not an answer for this one.
  return enabled && got?.key === key ? got.byIcao : null
}
