import { useEffect, useRef, useState } from 'react'
import { onServedCountriesChange } from '@open-vfr/shared/countryData'

/** Counts up when it is worth asking for a route's terrain again after it `failed`: the countries with terrain became known
 *  (on a first visit the profile asks before that, and found none along the route), or the connection is back. One that came
 *  while the request was still running counts too, once that has failed. */
export function useTerrainRetryTick(failed: boolean): number {
  const [tick, setTick] = useState(0)
  const failedNow = useRef(failed)
  const news = useRef(false)
  failedNow.current = failed
  useEffect(() => {
    const onNews = () => {
      news.current = !failedNow.current
      if (failedNow.current) setTick((t) => t + 1)
    }
    const off = onServedCountriesChange(onNews)
    window.addEventListener('online', onNews)
    return () => { off(); window.removeEventListener('online', onNews) }
  }, [])
  useEffect(() => {
    if (!failed || !news.current) return
    news.current = false
    setTick((t) => t + 1)
  }, [failed])
  return tick
}
