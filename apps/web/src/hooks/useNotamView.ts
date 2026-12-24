/** The time the NOTAM views are for (now or the planned flight), see @open-vfr/shared/notamView. */
import { useSyncExternalStore } from 'react'
import { getNotamView, shownPeriod, subscribeNotamView, type NotamView, type PlannedPeriod } from '@open-vfr/shared/notamView'

export function useNotamView(): NotamView & { shown: PlannedPeriod | null } {
  const v = useSyncExternalStore(subscribeNotamView, getNotamView)
  return { ...v, shown: shownPeriod(v) }
}
