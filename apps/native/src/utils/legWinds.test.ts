import { test, expect } from 'vitest'
import { autoLegWinds } from './legWinds'

test('a global wind applies to every leg, also while no forecast is loaded', () => {
  // The forecast is not fetched while a global wind is set: its list is empty.
  expect(autoLegWinds(3, { dirDeg: 270, speedKts: 20 }, [])).toEqual([
    { dirDeg: 270, speedKts: 20 }, { dirDeg: 270, speedKts: 20 }, { dirDeg: 270, speedKts: 20 },
  ])
})

test('without a global wind each leg takes its forecast, else still air', () => {
  expect(autoLegWinds(3, null, [{ dirDeg: 90, speedKts: 10 }, null])).toEqual([
    { dirDeg: 90, speedKts: 10 }, null, null,
  ])
})

test('one entry per leg, whatever the forecast list length', () => {
  expect(autoLegWinds(1, null, [{ dirDeg: 90, speedKts: 10 }, { dirDeg: 180, speedKts: 5 }])).toHaveLength(1)
  expect(autoLegWinds(0, { dirDeg: 90, speedKts: 10 }, [])).toEqual([])
})
