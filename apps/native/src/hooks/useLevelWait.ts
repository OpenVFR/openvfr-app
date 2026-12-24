/** useLevelWait -- createLevelWait for an instrument's sheet: always the newest `attempt`, dropped when the sheet closes. */
import { useEffect, useRef, useState } from 'react'
import type { LevelRefusal } from '@open-vfr/shared/attitude'
import { createLevelWait, type LevelWaitEvent } from '../utils/levelWait'

/** Returns the stable "set level" press handler. */
export function useLevelWait(open: boolean, attempt: () => LevelRefusal | null, onEvent: (e: LevelWaitEvent) => void): () => void {
  const latest = useRef({ attempt, onEvent })
  latest.current = { attempt, onEvent }
  const [wait] = useState(() => createLevelWait(() => latest.current.attempt(), (e) => latest.current.onEvent(e)))
  useEffect(() => { if (!open) wait.cancel() }, [open, wait])
  useEffect(() => wait.cancel, [wait])
  return wait.start
}
