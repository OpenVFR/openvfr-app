/**
 * useClosureNotams (native) -- the NOTAMs of the aerodromes a route uses, for the
 * pre-flight closure check. One shared poller per set of aerodromes.
 * Mirrors apps/web/src/hooks/useClosureNotams.ts.
 */
import { useEffect, useState } from 'react'
import { fetchClosureNotams, type NotamsByIcao } from '@open-vfr/shared/routeClosures'
import type { NotamWindow } from '@open-vfr/shared/fetchNotam'
import { periodKey } from '@open-vfr/shared/notamPeriod'
import { subscribePoll } from '@open-vfr/shared/sharedPoll'
import { API_BASE } from '../config'
import { authHeaders } from '../utils/authClient'

const POLL_INTERVAL_MS = 5 * 60 * 1000 // the server refreshes about every 3.3 min

/** Null while the first answer for these aerodromes and this time is on its way (or when disabled); an aerodrome that failed is null inside. */
export function useClosureNotams(enabled: boolean, icaos: readonly string[], planned: NotamWindow | null, paused: boolean): NotamsByIcao | null {
  const codes = [...new Set(icaos)].sort().join(',')
  const key = codes && `${codes}|${periodKey(planned)}`
  const [got, setGot] = useState<{ key: string; byIcao: NotamsByIcao } | null>(null)

  useEffect(() => {
    if (!enabled || !key || paused) return
    return subscribePoll(
      `native-closures:${key}`,
      async () => fetchClosureNotams(codes.split(','), planned, API_BASE, await authHeaders()),
      POLL_INTERVAL_MS,
      (byIcao) => setGot({ key, byIcao }),
      // Not loaded is not "open": keep an earlier answer, else mark every aerodrome as not checked.
      () => setGot((prev) => (prev?.key === key ? prev : { key, byIcao: Object.fromEntries(codes.split(',').map((i) => [i, null])) })),
    )
  // `key` covers codes and planned.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key, paused])

  // An answer for other aerodromes or another time is not an answer for this one.
  return enabled && got?.key === key ? got.byIcao : null
}
