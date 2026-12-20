import { describe, it, expect } from 'vitest'
import { pruneExpired } from './pruneExpired'
import notamNotifications from '../hooks/useNotamNotifications.ts?raw'
import airspaceNotifications from '../hooks/useAirspaceNotifications.ts?raw'

describe('pruneExpired', () => {
  it('returns the same array when nothing expired (the setState bails out, no re-render)', () => {
    const items = [{ expiresAt: 2_000 }, { expiresAt: 3_000 }]
    expect(pruneExpired(items, 1_000)).toBe(items)
    const empty: { expiresAt: number }[] = []
    expect(pruneExpired(empty, 1_000)).toBe(empty)
  })

  it('drops expired items', () => {
    expect(pruneExpired([{ expiresAt: 2_000 }, { expiresAt: 3_000 }], 2_000)).toEqual([{ expiresAt: 3_000 }])
  })
})

describe('notification hooks prune without re-rendering the map every second', () => {
  it.each([
    ['useNotamNotifications', notamNotifications],
    ['useAirspaceNotifications', airspaceNotifications],
  ])('%s', (_name, src) => {
    expect(src).toMatch(/pruneExpired\(prev, Date\.now\(\)\)/)
    // The timer only runs while a notification is shown.
    expect(src).toMatch(/if \(!hasNotifications\) return/)
    expect(src).not.toMatch(/prev\.filter\(n => n\.expiresAt > now\)\)/)
  })
})
