import { afterEach, describe, expect, it, vi } from 'vitest'
import { holdFlightLogLock, liveFlightLogIds, orphanedLogAction, ORPHAN_MIN_AGE_MS, NEW_LOG_GRACE_MS } from './flightLogLock'

/** Minimal in-memory Web Locks: one holder per name, released when the callback's promise settles. */
function fakeLocks() {
  const held = new Set<string>()
  return {
    request: (name: string, cb: () => Promise<void>) => {
      held.add(name)
      return cb().finally(() => held.delete(name))
    },
    query: async () => ({ held: [...held].map(name => ({ name })) }),
  }
}

afterEach(() => { vi.unstubAllGlobals() })

describe('flight log lock', () => {
  it('reports a log as live while a tab holds its lock, and not after release', async () => {
    vi.stubGlobal('navigator', { locks: fakeLocks() })
    const release = holdFlightLogLock('a')
    expect(await liveFlightLogIds()).toEqual(new Set(['a']))
    release()
    await new Promise(r => setTimeout(r, 0))
    expect(await liveFlightLogIds()).toEqual(new Set())
  })

  it('returns null without the Web Locks API', async () => {
    vi.stubGlobal('navigator', {})
    expect(await liveFlightLogIds()).toBeNull()
    expect(() => holdFlightLogLock('a')()).not.toThrow()
  })
})

describe('orphanedLogAction', () => {
  const now = 1_000_000_000
  it('keeps a log another tab is recording, even one without track points yet', () => {
    expect(orphanedLogAction({ id: 'a', updatedAt: 0, trackLength: 0 }, new Set(['a']), now)).toBe('keep')
  })
  it('closes or removes a log nobody holds', () => {
    const old = now - NEW_LOG_GRACE_MS
    expect(orphanedLogAction({ id: 'a', updatedAt: old, trackLength: 5 }, new Set(), now)).toBe('close')
    expect(orphanedLogAction({ id: 'a', updatedAt: old, trackLength: 0 }, new Set(), now)).toBe('remove')
  })
  it('leaves a just-created log alone even unlocked (its tab takes the lock right after inserting it)', () => {
    expect(orphanedLogAction({ id: 'a', updatedAt: now - 1000, trackLength: 0 }, new Set(), now)).toBe('keep')
  })
  it('without Web Locks keeps recently written logs only', () => {
    expect(orphanedLogAction({ id: 'a', updatedAt: now - 1000, trackLength: 0 }, null, now)).toBe('keep')
    expect(orphanedLogAction({ id: 'a', updatedAt: now - ORPHAN_MIN_AGE_MS, trackLength: 3 }, null, now)).toBe('close')
  })
})
