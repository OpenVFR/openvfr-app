/**
 * One first-run / offer dialog at a time (web + native). A dialog that is on
 * screen holds a claim; low-priority offers (the country picker) wait until
 * no claim is held instead of stacking on top of another dialog.
 */
const claims = new Map<symbol, string>()
const listeners = new Set<() => void>()

/** Hold the gate (as `owner`) until the returned release function is called. */
export function claimModal(owner = 'modal'): () => void {
  const id = Symbol(owner)
  claims.set(id, owner)
  listeners.forEach(l => l())
  return () => {
    if (claims.delete(id)) listeners.forEach(l => l())
  }
}

/** Whether someone holds the gate; `except` ignores that owner's own claim. */
export function isModalClaimed(except?: string): boolean {
  for (const owner of claims.values()) if (owner !== except) return true
  return false
}

/** Notified whenever a claim is taken or released. Returns unsubscribe. */
export function subscribeModalGate(l: () => void): () => void {
  listeners.add(l)
  return () => { listeners.delete(l) }
}
