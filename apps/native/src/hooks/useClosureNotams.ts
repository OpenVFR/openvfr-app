/**
 * useClosureNotams (native) -- the NOTAMs of the aerodromes a route uses, for the
 * pre-flight closure check. One shared poller per set of aerodromes.
 * Mirrors apps/web/src/hooks/useClosureNotams.ts.
 */
import { useEffect, useState } from 'react'
import { closureNotamsAfterError, fetchClosureNotams, type NotamsByIcao } from '@open-vfr/shared/routeClosures'
import { timeKey, type NotamTime } from '@open-vfr/shared/notamPeriod'
import { subscribePoll } from '@open-vfr/shared/sharedPoll'
import { API_BASE } from '../config'
import { authHeaders } from '../utils/authClient'

const POLL_INTERVAL_MS = 5 * 60 * 1000 // the server refreshes about every 3.3 min

/** Null while the first answer for these aerodromes and this time is on its way (or when disabled). A failed request keeps
 *  the last lists, each marked unavailable with its age. */
export function useClosureNotams(enabled: boolean, icaos: readonly string[], time: NotamTime, paused: boolean): NotamsByIcao | null {
  const codes = [...new Set(icaos)].sort().join(',')
  const key = codes && `${codes}|${timeKey(time)}`
  const [got, setGot] = useState<{ key: string; byIcao: NotamsByIcao } | null>(null)

  useEffect(() => {
    if (!enabled || !key || paused) return
    return subscribePoll(
      `native-closures:${key}`,
      async () => fetchClosureNotams(codes.split(','), time, API_BASE, await authHeaders()),
      POLL_INTERVAL_MS,
      (byIcao) => setGot({ key, byIcao }),
      (err) => setGot((prev) => ({ key, byIcao: closureNotamsAfterError(err, codes.split(','), prev?.key === key ? prev.byIcao : null) })),
    )
  // `key` covers codes and time.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key, paused])

  // An answer for other aerodromes or another time is not an answer for this one.
  return enabled && got?.key === key ? got.byIcao : null
}
