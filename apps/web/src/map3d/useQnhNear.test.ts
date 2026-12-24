import { describe, it, expect } from 'vitest'
import { nextQnh } from './useQnhNear'

const MIN = 60_000
const old = { qnh: { qnhHpa: 1002, stations: ['ESMS'] }, lat: 55.5, lng: 13.4, at: 0 }

describe('nextQnh', () => {
  it('takes a new answer', () => {
    const q = { qnhHpa: 1005, stations: ['EKCH'] }
    expect(nextQnh(old, q, 55.6, 12.6, 30 * MIN)).toEqual({ qnh: q, lat: 55.6, lng: 12.6, at: 30 * MIN })
  })
  it('a refresh without an answer keeps the last QNH while it is near and recent', () => {
    expect(nextQnh(old, null, 55.6, 13.0, 60 * MIN)).toBe(old)
    expect(nextQnh(old, null, 55.6, 13.0, 121 * MIN)).toBeNull()
    expect(nextQnh(old, null, 58, 13.4, 30 * MIN)).toBeNull()
    expect(nextQnh(null, null, 55.6, 13.0, 0)).toBeNull()
  })
})
