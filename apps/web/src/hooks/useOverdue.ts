import { useEffect, useState } from 'react'

/** True once `waiting` has been true without a break for `ms`: data that should have come by now. */
export function useOverdue(waiting: boolean, ms: number): boolean {
  const [overdue, setOverdue] = useState(false)
  useEffect(() => {
    if (!waiting) { setOverdue(false); return }
    const t = setTimeout(() => setOverdue(true), ms)
    return () => clearTimeout(t)
  }, [waiting, ms])
  return waiting && overdue
}
