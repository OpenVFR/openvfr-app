import { test, expect } from 'vitest'
import { legHandleMounted, pointHandleMounted, type HandleLock } from './routeHandles'

const unlocked: HandleLock = { editLocked: false, held: null, previewed: null }
const locked: HandleLock = { editLocked: true, unlockedLeg: null, unlockedPoint: null, held: null, previewed: null }

test('without the edit lock every point and leg has a handle', () => {
  expect(pointHandleMounted(3, unlocked)).toBe(true)
  expect(legHandleMounted(3, unlocked)).toBe(true)
})

test('locked: only the unlocked leg, its two ends and the unlocked point have handles', () => {
  const s = { ...locked, unlockedLeg: 1, unlockedPoint: 4 }
  expect(legHandleMounted(1, s)).toBe(true)
  expect(legHandleMounted(0, s)).toBe(false)
  expect(pointHandleMounted(1, s)).toBe(true)
  expect(pointHandleMounted(2, s)).toBe(true)
  expect(pointHandleMounted(3, s)).toBe(false)
  expect(pointHandleMounted(4, s)).toBe(true)
})

test('a held leg handle stays mounted when the in-flight unlock runs out mid-drag', () => {
  // Unlock expired (unlockedLeg back to null) while the finger is still on leg 2's midpoint.
  const s = { ...locked, held: { kind: 'leg' as const, index: 2 }, previewed: { kind: 'leg' as const, index: 2 } }
  expect(legHandleMounted(2, s)).toBe(true)
  expect(legHandleMounted(1, s)).toBe(false)
})

test('a held point handle stays mounted when the lock closes mid-drag', () => {
  const s = { ...locked, held: { kind: 'wp' as const, index: 2 }, previewed: null }
  expect(pointHandleMounted(2, s)).toBe(true)
  expect(pointHandleMounted(1, s)).toBe(false)
})

test('while a moved point is previewed, the midpoints of the two legs it changes go', () => {
  const s = { ...unlocked, held: { kind: 'wp' as const, index: 2 }, previewed: { kind: 'wp' as const, index: 2 } }
  expect(legHandleMounted(1, s)).toBe(false)
  expect(legHandleMounted(2, s)).toBe(false)
  expect(legHandleMounted(3, s)).toBe(true)
  // A point pressed but not moved yet keeps its legs' handles (no flicker on a tap).
  expect(legHandleMounted(1, { ...unlocked, held: { kind: 'wp', index: 2 }, previewed: null })).toBe(true)
})
