import { describe, it, expect, beforeEach } from 'vitest'
import {
  retryPmtiles, warmPmtilesArchives, pmtilesSourceIds, recoveryDelayMs, getPmtilesHealth, resetPmtilesHealth,
  subscribePmtilesHealth, RETRY_DELAYS_MS,
} from './pmtilesRetry'

const noSleep = async () => {}
const online = () => true

function failing(times: number, value = 'tile') {
  let calls = 0
  return { read: async () => { calls++; if (calls <= times) throw new Error('boom'); return value }, calls: () => calls }
}

beforeEach(() => resetPmtilesHealth())

describe('retryPmtiles', () => {
  it('returns at once when the first read works', async () => {
    const f = failing(0)
    let evicted = 0
    expect(await retryPmtiles(f.read, { archive: 'a', evict: () => { evicted++ }, sleep: noSleep, isOnline: online })).toBe('tile')
    expect(f.calls()).toBe(1)
    expect(evicted).toBe(0)
  })

  it('tries again after each delay and evicts the cached archive before every retry', async () => {
    const f = failing(3)
    let evicted = 0
    const waited: number[] = []
    const out = await retryPmtiles(f.read, {
      archive: 'a', evict: () => { evicted++ }, isOnline: online,
      sleep: async ms => { waited.push(ms) },
    })
    expect(out).toBe('tile')
    expect(f.calls()).toBe(4)
    expect(evicted).toBe(3)
    expect(waited).toEqual([...RETRY_DELAYS_MS])
  })

  it('gives up with the last error after the last delay and reports failed', async () => {
    const f = failing(99)
    await expect(retryPmtiles(f.read, { archive: 'a', evict: () => {}, sleep: noSleep, isOnline: online })).rejects.toThrow('boom')
    expect(f.calls()).toBe(RETRY_DELAYS_MS.length + 1)
    expect(getPmtilesHealth()).toBe('failed')
  })

  it('does not retry a read the map cancelled, and says nothing about health', async () => {
    const ac = new AbortController()
    let calls = 0
    const read = async () => { calls++; ac.abort(); throw Object.assign(new Error('x'), { name: 'AbortError' }) }
    await expect(retryPmtiles(read, { archive: 'a', signal: ac.signal, evict: () => {}, sleep: noSleep, isOnline: online })).rejects.toThrow()
    expect(calls).toBe(1)
    expect(getPmtilesHealth()).toBe('ok')
  })

  it('stops waiting when the map cancels during a delay', async () => {
    const ac = new AbortController()
    const f = failing(99)
    await expect(retryPmtiles(f.read, {
      archive: 'a', signal: ac.signal, evict: () => {}, isOnline: online,
      sleep: async () => { ac.abort() },
    })).rejects.toThrow('boom')
    expect(f.calls()).toBe(1)
  })

  it('does not wait offline: fails at once (the reload on reconnect redoes it)', async () => {
    const f = failing(99)
    const waited: number[] = []
    await expect(retryPmtiles(f.read, { archive: 'a', evict: () => {}, isOnline: () => false, sleep: async ms => { waited.push(ms) } })).rejects.toThrow()
    expect(f.calls()).toBe(1)
    expect(waited).toEqual([])
  })

  it('shows nothing for one hiccup, "slow" from the second failed attempt, "ok" again after a success', async () => {
    const seen: string[] = []
    const unsub = subscribePmtilesHealth(() => seen.push(getPmtilesHealth()))
    const f = failing(3)
    await retryPmtiles(f.read, { archive: 'a', evict: () => {}, isOnline: online, sleep: async () => { seen.push(`sleep:${getPmtilesHealth()}`) } })
    unsub()
    // Attempt 1 failed -> still ok while waiting; attempt 2 failed -> slow; attempt 3 failed -> slow; success -> ok.
    expect(seen).toEqual(['sleep:ok', 'slow', 'sleep:slow', 'sleep:slow', 'ok'])
    expect(getPmtilesHealth()).toBe('ok')
  })

  it('a read cancelled after two failed attempts takes its failures back (no notice stuck at "slow")', async () => {
    const ac = new AbortController()
    const f = failing(99)
    let sleeps = 0
    await expect(retryPmtiles(f.read, {
      archive: 'a', signal: ac.signal, evict: () => {}, isOnline: online,
      sleep: async () => { if (++sleeps === 2) { expect(getPmtilesHealth()).toBe('slow'); ac.abort() } },
    })).rejects.toThrow('boom')
    expect(f.calls()).toBe(2)
    expect(getPmtilesHealth()).toBe('ok')
  })

  it('tracks archives separately: a working one does not hide a failing one', async () => {
    await expect(retryPmtiles(failing(99).read, { archive: 'bad', evict: () => {}, sleep: noSleep, isOnline: online })).rejects.toThrow()
    await retryPmtiles(failing(0).read, { archive: 'good', evict: () => {}, sleep: noSleep, isOnline: online })
    expect(getPmtilesHealth()).toBe('failed')
    await retryPmtiles(failing(0).read, { archive: 'bad', evict: () => {}, sleep: noSleep, isOnline: online })
    expect(getPmtilesHealth()).toBe('ok')
  })
})

describe('warmPmtilesArchives', () => {
  function protocol(existing: string[] = []) {
    const tiles = new Map<string, unknown>(existing.map(u => [u, {}]))
    return { tiles, add(a: object) { tiles.set((a as { url: string }).url, a) } }
  }
  const make = (fail: string[] = []) => (url: string) => ({
    url,
    getHeader: async () => { if (fail.includes(url)) throw new Error('down'); return {} },
  })

  it('reads each archive header and registers the archive', async () => {
    const p = protocol()
    expect(await warmPmtilesArchives(p, ['u1', 'u2'], make())).toBe(2)
    expect([...p.tiles.keys()].sort()).toEqual(['u1', 'u2'])
  })

  it('leaves an archive the map already has alone', async () => {
    const p = protocol(['u1'])
    expect(await warmPmtilesArchives(p, ['u1', 'u2'], make())).toBe(1)
  })

  it('swallows a failed read and does not register that archive', async () => {
    const p = protocol()
    expect(await warmPmtilesArchives(p, ['u1', 'u2'], make(['u1']))).toBe(1)
    expect(p.tiles.has('u1')).toBe(false)
  })

  it('does not replace an instance the map created while the header was read', async () => {
    const p = protocol()
    const mapsOwn = {}
    const slow = (url: string) => ({ url, getHeader: async () => { p.tiles.set(url, mapsOwn) } })
    expect(await warmPmtilesArchives(p, ['u1'], slow)).toBe(0)
    expect(p.tiles.get('u1')).toBe(mapsOwn)
  })
})

describe('pmtilesSourceIds / recoveryDelayMs', () => {
  it('picks only vector sources that read a pmtiles archive', () => {
    expect(pmtilesSourceIds({
      protomaps: { type: 'vector', url: 'pmtiles://https://t/se-basemap.pmtiles?v=1' },
      airspace: { type: 'geojson' },
      dem: { type: 'raster-dem', url: 'pmtiles://https://t/se-hillshade.pmtiles' },
      other: { type: 'vector', url: 'https://t/tiles.json' },
    })).toEqual(['protomaps'])
    expect(pmtilesSourceIds(undefined)).toEqual([])
  })

  it('backs off from 15 s to at most 2 minutes', () => {
    expect([0, 1, 2, 3, 4, 9].map(recoveryDelayMs)).toEqual([15000, 30000, 60000, 120000, 120000, 120000])
  })
})
