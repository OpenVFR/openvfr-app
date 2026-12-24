import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localTimeNote, parseUtcInput, utcInputValue } from './utcInput'

describe('UTC date input', () => {
  beforeEach(() => { vi.stubEnv('TZ', 'Europe/Stockholm') })
  afterEach(() => { vi.unstubAllEnvs() })

  it('reads and writes UTC whatever the device time zone', () => {
    expect(parseUtcInput('2026-07-01T10:00')!.toISOString()).toBe('2026-07-01T10:00:00.000Z')
    expect(utcInputValue(new Date('2026-07-01T10:00:00Z'))).toBe('2026-07-01T10:00')
    expect(parseUtcInput('')).toBeNull()
    expect(parseUtcInput('2026-07-01')).toBeNull()
    expect(utcInputValue(null)).toBe('')
  })
  it('notes the local time, with the day when it differs', () => {
    expect(localTimeNote(new Date('2026-12-25T10:00:00Z'))).toBe('11:00 local')
    expect(localTimeNote(new Date('2026-07-01T10:00:00Z'))).toBe('12:00 local')
    expect(localTimeNote(new Date('2026-07-01T22:30:00Z'))).toBe('Thu 00:30 local')
  })
})
