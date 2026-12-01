import { useSyncExternalStore } from 'react'
import { isModalClaimed, subscribeModalGate } from '@open-vfr/shared/modalGate'

/** Whether another dialog holds the modal gate (ignoring `except`'s own claim). */
export function useModalClaimed(except?: string): boolean {
  return useSyncExternalStore(subscribeModalGate, () => isModalClaimed(except))
}
