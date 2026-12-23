import { useEffect, useState } from 'react'

/** Value that follows `value` only after it has been still for `ms` (the first one at once). */
export function useSettled<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}
