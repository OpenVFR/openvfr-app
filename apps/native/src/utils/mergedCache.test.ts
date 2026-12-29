import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KeyRevisions, MergedCache, type CountryPart, type MergeJob } from './mergedCache'

type Data = { names: string[]; missingCountries?: string[] }
const WAIT = 20_000, MAX_WAIT = 160_000

let inUse = true, allowed = true
let answers: Record<string, () => Promise<CountryPart<Data>>>
let reads: string[]
const onChange = vi.fn()
let revisions: KeyRevisions, cache: MergedCache<Data>

const part = (name: string, outdated = false): CountryPart<Data> => ({ data: { names: [name] }, ...(outdated ? { outdated } : {}) })
const gives = (name: string, outdated = false) => async () => part(name, outdated)
const fails = (why = 'no network') => async () => { throw new Error(why) }
const job = (sources = 'S', dataset = 'airspace'): MergeJob<Data> => ({
  dataset, sources, countries: ['dk', 'se'],
  read: (cc, currentOnly) => { reads.push(cc + (currentOnly ? '!' : '')); return answers[cc]!() },
  merge: parts => ({ names: parts.flatMap(p => p.names) }),
})
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockClear().mockImplementation(() => {})
  inUse = true; allowed = true; reads = []; onChange.mockClear()
  answers = { dk: gives('dk'), se: fails() }
  revisions = new KeyRevisions()
  cache = new MergedCache<Data>({ revisions, max: 2, waitMs: WAIT, maxWaitMs: MAX_WAIT, isInUse: () => inUse, mayRetry: () => allowed, onChange })
})
afterEach(() => { cache.clear(); vi.useRealTimers() })

describe('an incomplete merge', () => {
  it('is kept, and only the country that failed is asked for again', async () => {
    const first = await cache.load(job())
    expect(first).toEqual({ names: ['dk'], missingCountries: ['se'] })
    reads = []
    await wait(WAIT)
    expect(reads).toEqual(['se!'])
    expect(await cache.load(job())).toBe(first)
    expect(revisions.key('S')).toBe('S')
    expect(onChange).not.toHaveBeenCalled()
  })
  it('is completed under a new key, and the readers are told', async () => {
    await cache.load(job())
    answers.se = gives('se')
    await wait(WAIT)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(revisions.key('S')).not.toBe('S')
    expect(await cache.load(job())).toEqual({ names: ['dk', 'se'] })
    reads = []
    await wait(MAX_WAIT * 3)
    expect(reads).toEqual([])
  })
  it('is asked for less and less often, and at once again after resume', async () => {
    await cache.load(job())
    reads = []
    await wait(WAIT + 2 * WAIT + 4 * WAIT + 8 * WAIT)
    expect(reads).toHaveLength(4)
    await wait(MAX_WAIT * 2)
    expect(reads).toHaveLength(6)
    cache.resume()
    expect(reads).toHaveLength(7)
    await wait(2 * WAIT)
    expect(reads).toHaveLength(8)
  })
  it('waits while retries are paused', async () => {
    await cache.load(job())
    reads = []
    allowed = false
    await wait(MAX_WAIT * 5)
    expect(reads).toEqual([])
    allowed = true
    cache.resume()
    expect(reads).toEqual(['se!'])
  })
  it('of a set no longer in use is not asked for, but loaded anew when it is wanted', async () => {
    await cache.load(job())
    reads = []
    inUse = false
    await wait(MAX_WAIT)
    expect(reads).toEqual([])
    expect(onChange).not.toHaveBeenCalled()
    expect(revisions.key('S')).not.toBe('S')
    await cache.load(job())
    expect(reads).toEqual(['dk', 'se'])
  })
  it('logs a failure once, and again when it is another one', async () => {
    await cache.load(job())
    await wait(MAX_WAIT)
    expect(console.warn).toHaveBeenCalledTimes(1)
    answers.se = fails('HTTP 404')
    await wait(MAX_WAIT * 3)
    expect(console.warn).toHaveBeenCalledTimes(2)
  })
})

describe('the cache cleared while a merge is loading', () => {
  const slow = () => { let done!: () => void; answers.se = () => new Promise((_, no) => { done = () => no(new Error('late')) }); return () => done() }

  it('its incomplete result does not stand under the current key', async () => {
    const finish = slow()
    const p = cache.load(job())
    cache.clear()
    finish()
    expect((await p).missingCountries).toEqual(['se'])
    expect(revisions.key('S')).not.toBe('S')
    expect(onChange).toHaveBeenCalledTimes(1)
  })
  it('a newer load under that key is moved to the new one, not loaded again', async () => {
    const finish = slow()
    const old = cache.load(job())
    cache.clear()
    answers.se = gives('se')
    const newer = await cache.load(job())
    finish()
    await old
    reads = []
    expect(await cache.load(job())).toBe(newer)
    expect(reads).toEqual([])
  })
})

it('rejects when every country fails, and loads again next time', async () => {
  answers.dk = fails()
  await expect(cache.load(job())).rejects.toThrow('No airspace data')
  answers.dk = gives('dk'); answers.se = gives('se')
  expect((await cache.load(job())).names).toEqual(['dk', 'se'])
})

it('keeps the most recently used merges of each dataset', async () => {
  answers.se = gives('se')
  for (const s of ['A', 'B', 'A', 'C']) await cache.load(job(s))
  await cache.load(job('X', 'navaids'))
  reads = []
  await cache.load(job('A')); await cache.load(job('C'))
  expect(reads).toEqual([])
  await cache.load(job('B'))
  expect(reads).toEqual(['dk', 'se'])
})

it('revisions stay few, and a key that was left never comes back', () => {
  const r = new KeyRevisions(3), seen = new Set<string>()
  for (let i = 0; i < 50; i++) {
    const sources = `S${i % 7}`
    seen.add(r.key(sources))
    r.revise(sources)
    expect(seen.has(r.key(sources))).toBe(false)
  }
  expect((r as unknown as { revisions: Map<string, number> }).revisions.size).toBeLessThanOrEqual(3)
})
