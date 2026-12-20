/**
 * The native flight-log store (src/db) against an in-memory AsyncStorage whose calls resolve a little later, like the
 * real one: writes queued before a wipe must not survive it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const store = new Map<string, string>()
const later = <T>(v: () => T) => new Promise<T>(r => setTimeout(() => r(v()), 1))

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: (k: string) => later(() => store.get(k) ?? null),
    setItem: (k: string, v: string) => later(() => { store.set(k, v) }),
    removeItem: (k: string) => later(() => { store.delete(k) }),
    getAllKeys: () => later(() => [...store.keys()]),
    getMany: (ks: string[]) => later(() => Object.fromEntries(ks.map(k => [k, store.get(k) ?? null]))),
    setMany: (e: Record<string, string>) => later(() => { for (const [k, v] of Object.entries(e)) store.set(k, v) }),
    removeMany: (ks: string[]) => later(() => { for (const k of ks) store.delete(k) }),
  },
}))

const { flightLogs } = await import('../db')

const log = (id: string) => ({
  id, startedAt: 1, endedAt: 0, aircraftId: '', registration: '', trackJson: '[]',
  departureIcao: '', arrivalIcao: '', distanceNm: 0, maxAltFt: 0, updatedAt: 1,
})

describe('flightLogs.wipeAll', () => {
  beforeEach(() => store.clear())

  it('removes every log', async () => {
    await flightLogs.upsert(log('a'))
    await flightLogs.upsert(log('b'))
    await flightLogs.wipeAll()
    expect(await flightLogs.getAll()).toEqual([])
  })

  it('runs after writes queued before it (a log saved just before sign-out does not come back)', async () => {
    const writes = [flightLogs.upsert(log('a')), flightLogs.upsert(log('b')), flightLogs.patch('a', { distanceNm: 3 })]
    const wipe = flightLogs.wipeAll()
    await Promise.all([...writes, wipe])
    expect(await flightLogs.getAll()).toEqual([])
  })

  it('tells the log lists', async () => {
    const { onFlightLogsChanged } = await import('../db')
    const cb = vi.fn()
    const off = onFlightLogsChanged(cb)
    await flightLogs.wipeAll()
    off()
    expect(cb).toHaveBeenCalled()
  })
})
