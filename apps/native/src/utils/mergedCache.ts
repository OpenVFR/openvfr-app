/**
 * The merged country files of geoJsonCache: kept per set of countries and versions, and completed later when a country failed.
 *
 * The contract for everything derived from a merge (airspace index, station list, profile): its KEY changes whenever the data
 * may have become better, so a derived result is kept as long as its key is the current one, complete or not.
 *
 * An incomplete merge (a country missing, or an older stored copy standing in) stays as it is while just the countries that
 * failed are asked for again, so a poor link makes no work for the readers. When one arrives the key changes and `onChange` tells them.
 */

/** One country's share of a merge; `outdated`: an older stored copy stood in for a failed download. */
export interface CountryPart<T> { data: T; outdated?: boolean }
type Parts<T> = readonly (CountryPart<T> | null)[]

export interface MergeJob<T> {
  dataset: string
  /** Names the countries and each file's version and place: the key without its revision. */
  sources: string
  countries: readonly string[]
  /** `currentOnly`: fail rather than fall back to an older stored copy (a retry: that one is in use already). */
  read: (cc: string, currentOnly: boolean) => Promise<CountryPart<T>>
  merge: (parts: T[]) => T
}

/** Turns `sources` into the current key. Shared by all caches: nothing else knows how a key is made up. */
export class KeyRevisions {
  private readonly revisions = new Map<string, number>()
  private last = 0
  /** Of sources without an entry. Raised when the entries are thrown away: a key once revised never comes back. */
  private floor = 0
  constructor(private readonly max = 200) {}

  key(sources: string): string {
    const revision = this.revisions.get(sources) ?? this.floor
    return revision > 0 ? `${sources}#${revision}` : sources
  }

  revise(sources: string): void {
    if (this.revisions.size >= this.max && !this.revisions.has(sources)) { this.revisions.clear(); this.floor = ++this.last }
    this.revisions.set(sources, ++this.last)
  }
}

interface Entry<T> {
  job: MergeJob<T>
  key: string
  merged: Promise<T>
  /** null while the first load runs. */
  parts: Parts<T> | null
  waitMs: number
  timer: ReturnType<typeof setTimeout> | null
  /** Due, but retries are paused: resume() takes it up. */
  paused: boolean
  /** Last error per country, so that each is logged once and not at every retry. */
  errors: Map<string, string>
}

export interface MergedCacheOptions {
  revisions: KeyRevisions
  /** Merges kept per dataset. */
  max: number
  /** The first wait before asking again; doubled up to `maxWaitMs` while nothing arrives. */
  waitMs: number
  maxWaitMs: number
  /** Is this exactly a set some reader follows now? Others are not completed, but loaded anew when asked for. */
  isInUse: (countries: readonly string[]) => boolean
  mayRetry: () => boolean
  /** Keys changed: readers should load again. */
  onChange: () => void
}

const isCurrent = (part: CountryPart<unknown> | null): boolean => part !== null && !part.outdated
const isIncomplete = (e: { parts: Parts<unknown> | null }): boolean => e.parts !== null && !e.parts.every(isCurrent)

function join<T extends object>(job: MergeJob<T>, parts: Parts<T>): T {
  const ok = parts.flatMap(p => (p ? [p.data] : []))
  if (ok.length === 0) throw new Error(`No ${job.dataset} data could be loaded`)
  const missing = job.countries.filter((_, i) => !parts[i])
  const merged = job.merge(ok)
  return missing.length > 0 ? { ...merged, missingCountries: missing } : merged
}

export class MergedCache<T extends object> {
  /** By key, least recently used first. */
  private readonly entries = new Map<string, Entry<T>>()
  constructor(private readonly o: MergedCacheOptions) {}

  /** The merge of a job, marked `missingCountries` when some country's file failed. Rejects only when all failed. */
  load(job: MergeJob<T>): Promise<T> {
    const key = this.o.revisions.key(job.sources)
    const known = this.entries.get(key)
    if (known) { this.put(known); return known.merged }
    const e: Entry<T> = { job, key, merged: null!, parts: null, waitMs: this.o.waitMs, timer: null, paused: false, errors: new Map() }
    e.merged = this.firstLoad(e)
    this.put(e)
    return e.merged
  }

  clear(): void {
    for (const e of [...this.entries.values()]) this.drop(e)
  }

  /** The app is back in front or the connection is back: ask at once for what is missing. */
  resume(): void {
    for (const e of [...this.entries.values()]) {
      if (!e.timer && !e.paused) continue   // complete, or being asked for right now
      if (e.timer) clearTimeout(e.timer)
      e.waitMs = this.o.waitMs
      void this.retry(e)
    }
  }

  private holds(e: Entry<T>): boolean { return this.entries.get(e.key) === e }

  private put(e: Entry<T>): void {
    this.entries.delete(e.key)
    this.entries.set(e.key, e)
    const same = [...this.entries.values()].filter(x => x.job.dataset === e.job.dataset)
    for (const old of same.slice(0, Math.max(0, same.length - this.o.max))) this.drop(old)
  }

  /** An incomplete merge takes its key with it: else what others derived from it would pass for current. */
  private drop(e: Entry<T>): void {
    if (e.timer) clearTimeout(e.timer)
    this.entries.delete(e.key)
    if (isIncomplete(e)) this.o.revisions.revise(e.job.sources)
  }

  private rekey(e: Entry<T>): void {
    this.entries.delete(e.key)
    this.o.revisions.revise(e.job.sources)
    e.key = this.o.revisions.key(e.job.sources)
    this.put(e)
  }

  private async firstLoad(e: Entry<T>): Promise<T> {
    const { countries, read } = e.job
    const parts = await Promise.all(countries.map(cc => read(cc, false).catch((err: unknown) => { this.report(e, cc, err); return null })))
    e.parts = parts
    try {
      const merged = join(e.job, parts)
      if (isIncomplete(e)) this.afterIncompleteLoad(e)
      return merged
    } catch (err) {
      if (this.holds(e)) this.entries.delete(e.key)   // the next reader tries again
      throw err
    }
  }

  private afterIncompleteLoad(e: Entry<T>): void {
    if (this.holds(e)) {
      if (this.o.isInUse(e.job.countries)) this.retryLater(e)
      else this.drop(e)
      return
    }
    // Dropped while it was loading, but its readers get it under this key: if that is still the current one, change it.
    if (this.o.revisions.key(e.job.sources) !== e.key) return
    const newer = this.entries.get(e.key)
    if (newer) this.rekey(newer)
    else this.o.revisions.revise(e.job.sources)
    this.o.onChange()
  }

  private retryLater(e: Entry<T>): void {
    e.timer = setTimeout(() => { void this.retry(e) }, e.waitMs)
  }

  private async retry(e: Entry<T>): Promise<void> {
    e.timer = null
    e.paused = false
    if (!this.holds(e) || !e.parts) return
    if (!this.o.isInUse(e.job.countries)) { this.drop(e); return }
    if (!this.o.mayRetry()) { e.paused = true; return }

    const before = e.parts
    const parts = await Promise.all(before.map((part, i) => {
      const cc = e.job.countries[i]!
      return isCurrent(part) ? part : e.job.read(cc, true).catch((err: unknown) => { this.report(e, cc, err); return part })
    }))
    if (!this.holds(e)) return
    if (parts.every((part, i) => part === before[i])) {
      e.waitMs = Math.min(e.waitMs * 2, this.o.maxWaitMs)
      this.retryLater(e)
      return
    }
    e.parts = parts
    e.merged = Promise.resolve(join(e.job, parts))
    e.waitMs = this.o.waitMs
    this.rekey(e)
    if (isIncomplete(e)) this.retryLater(e)
    this.o.onChange()
  }

  private report(e: Entry<T>, cc: string, err: unknown): void {
    const text = String(err)
    if (e.errors.get(cc) === text) return
    e.errors.set(cc, text)
    console.warn(`[mergedCache] ${e.job.dataset} for ${cc} failed:`, err)
  }
}
