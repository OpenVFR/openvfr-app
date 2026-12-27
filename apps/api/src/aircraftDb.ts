/**
 * aircraftDb.ts -- registration, type and model of an aircraft by its ICAO 24-bit address.
 *
 * The traffic feeds carry only the address, the callsign and a rough category. The rest comes from the OpenSky
 * Network's aircraft database: one CSV (~110 MB, ~600,000 aircraft, a new file every few months). It is streamed, never
 * held whole, and reduced to one short text line per aircraft:
 *
 *   <hex>\t<registration>\t<type code>\t<model>\n
 *
 * That text (~25 MB) is kept in one Buffer, with a sorted number per line for the lookup (AircraftIndex), and saved to
 * AIRCRAFT_DB_CACHE_FILE so a restart needs no download. Owner and operator columns are deliberately not read.
 *
 * Loaded at the first traffic consumer, not at boot: a server nobody uses for traffic downloads nothing.
 *
 * Env vars (optional):
 *   AIRCRAFT_DB_URL         CSV to use instead of the newest OpenSky file (same column names), or `off`.
 *   AIRCRAFT_DB_CACHE_FILE  default /data/aircraft-db.tsv
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

export interface AircraftIdentity {
  registration: string | null
  /** ICAO type designator (Doc 8643), e.g. A359. */
  typeCode: string | null
  /** Manufacturer and model, e.g. "Airbus A350-941". */
  model: string | null
}

const BUCKET_URL = 'https://s3.opensky-network.org/data-samples'
const DB_URL     = (process.env['AIRCRAFT_DB_URL'] ?? '').trim()
const CACHE_FILE = process.env['AIRCRAFT_DB_CACHE_FILE'] || '/data/aircraft-db.tsv'

/** How often to look for a newer file; downloaded only when its URL changed. */
const CHECK_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000
const RETRY_MIN_MS      = 60 * 60 * 1000
const DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000
/** Fewer aircraft than this = not the database (an error page) or cut off: refused. */
const MIN_AIRCRAFT = 100_000

/** The file itself is not usable. Downloading the same ~110 MB again changes nothing. */
class RefusedFile extends Error {}

/** When to try again after `failures` failed attempts in a row (0 = it worked): 1 h, doubling up to the weekly check. A refused file waits for that check. */
export function nextAttemptMs(failures: number, refused = false): number {
  if (failures === 0 || refused) return CHECK_INTERVAL_MS
  return Math.min(RETRY_MIN_MS * 2 ** (failures - 1), CHECK_INTERVAL_MS)
}

// ── Index ─────────────────────────────────────────────────────────────────────

/** Address (24 bits) and line offset (28 bits) in one exact double: sorts natively, 8 bytes per aircraft. */
const OFFSET_SPAN = 2 ** 28

/** Lines of the format above, in any order. */
export class AircraftIndex {
  private readonly keys: Float64Array
  constructor(readonly text: Buffer) {
    if (text.length >= OFFSET_SPAN) throw new Error('aircraft database too large')
    let n = 0
    for (let i = text.indexOf(10); i !== -1; i = text.indexOf(10, i + 1)) n++
    const keys = new Float64Array(n)
    let start = 0, used = 0
    for (let i = text.indexOf(10); i !== -1; i = text.indexOf(10, start)) {
      const hex = text.toString('latin1', start, start + 6)
      if (/^[0-9a-f]{6}$/.test(hex) && text[start + 6] === 9) keys[used++] = parseInt(hex, 16) * OFFSET_SPAN + start
      start = i + 1
    }
    this.keys = keys.subarray(0, used).sort()
  }

  get size(): number { return this.keys.length }

  get(icao24: string): AircraftIdentity | null {
    if (!/^[0-9a-f]{6}$/i.test(icao24)) return null
    const min = parseInt(icao24, 16) * OFFSET_SPAN
    let lo = 0, hi = this.keys.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (this.keys[mid]! < min) lo = mid + 1; else hi = mid
    }
    const key = this.keys[lo]
    if (key === undefined || key >= min + OFFSET_SPAN) return null
    const start = key - min
    const [, registration, typeCode, model] = this.text.toString('utf8', start, this.text.indexOf(10, start)).split('\t')
    return { registration: registration || null, typeCode: typeCode || null, model: model || null }
  }
}

// ── CSV ───────────────────────────────────────────────────────────────────────

/** Fields of one CSV line; `quote` is doubled inside a quoted field. */
export function csvFields(line: string, quote: string): string[] {
  const out: string[] = []
  let i = 0
  for (;;) {
    let field = ''
    if (line[i] === quote) {
      i++
      for (;;) {
        const end = line.indexOf(quote, i)
        if (end === -1) { field += line.slice(i); i = line.length; break }
        field += line.slice(i, end)
        i = end + 1
        if (line[i] !== quote) break
        field += quote
        i++
      }
      const comma = line.indexOf(',', i)
      i = comma === -1 ? line.length : comma
    } else {
      const comma = line.indexOf(',', i)
      const end = comma === -1 ? line.length : comma
      field = line.slice(i, end)
      i = end
    }
    out.push(field)
    if (i >= line.length) return out
    i++  // the comma
  }
}

const clean = (s: string | undefined, max: number) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, max).trim()

/** "Airbus" + "A350-941" -> "Airbus A350-941"; the maker is left out when the model starts with its first word. */
export function modelName(manufacturer: string, model: string): string {
  if (!model) return ''  // a maker alone says nothing about the aircraft
  if (!manufacturer || model.toLowerCase().startsWith(manufacturer.split(' ')[0]!.toLowerCase())) return model
  return `${manufacturer} ${model}`
}

/** Turns CSV lines into index lines; call with the header first. Returns '' for a row without anything to show. */
export function rowReducer(): (line: string) => string {
  let quote = '"'
  let col: Record<'icao24' | 'registration' | 'typecode' | 'manufacturerName' | 'model', number> | null = null
  let columns = 0
  return (line) => {
    if (!col) {
      if (line[0] === "'") quote = "'"
      const names = csvFields(line, quote)
      const at = (name: string) => {
        const i = names.indexOf(name)
        if (i === -1) throw new Error(`not the aircraft database: no column ${name}`)
        return i
      }
      col = { icao24: at('icao24'), registration: at('registration'), typecode: at('typecode'), manufacturerName: at('manufacturerName'), model: at('model') }
      columns = names.length
      return ''
    }
    const f = csvFields(line, quote)
    if (f.length !== columns) return ''  // a field with a line break, or a cut-off line
    const hex = f[col.icao24]!.trim().toLowerCase()
    if (!/^[0-9a-f]{6}$/.test(hex) || hex === '000000') return ''
    const rawReg = clean(f[col.registration], 12).toUpperCase()
    const registration = /^[A-Z0-9][A-Z0-9-]*[A-Z0-9]$/.test(rawReg) && !rawReg.includes('UNKNOWN') ? rawReg : ''  // "-UNKNOWN-", "TC-"
    const rawType = clean(f[col.typecode], 8).toUpperCase()
    const typeCode = /^[A-Z0-9]{2,4}$/.test(rawType) ? rawType : ''
    const model = clean(modelName(clean(f[col.manufacturerName], 40), clean(f[col.model], 40)), 60)
    return registration || typeCode || model ? `${hex}\t${registration}\t${typeCode}\t${model}\n` : ''
  }
}

/**
 * Reduces the CSV stream to `#<url>` and the index lines, pausing often: the api has a fraction of a core and must keep
 * answering meanwhile. The lines go into one growing buffer: small in memory next to the api's other data.
 */
export async function reduceCsv(chunks: AsyncIterable<Uint8Array>, url = ''): Promise<Buffer> {
  const reduce = rowReducer()
  const decoder = new TextDecoder()
  let out = Buffer.allocUnsafe(1024 * 1024)
  let used = 0
  const add = (text: string) => {
    const need = used + Buffer.byteLength(text)
    if (need > out.length) {
      const bigger = Buffer.allocUnsafe(Math.max(need, Math.ceil(out.length * 1.5)))
      out.copy(bigger, 0, 0, used)
      out = bigger
    }
    used += out.write(text, used)
  }
  add(`#${url}\n`)
  let rest = ''
  let sincePause = 0
  for await (const chunk of chunks) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n')
    rest = lines.pop() ?? ''
    let text = ''
    for (const line of lines) if (line) text += reduce(line.endsWith('\r') ? line.slice(0, -1) : line)
    if (text) add(text)
    sincePause += chunk.length
    if (sincePause > 256 * 1024) { sincePause = 0; await sleep(5) }
  }
  if (rest) add(reduce(rest))
  return Buffer.from(out.subarray(0, used))
}

// ── Loading ───────────────────────────────────────────────────────────────────

/** Newest "complete" file in the bucket listing. Exported for tests. */
export function newestDatabaseKey(listingXml: string): string | null {
  const keys = [...listingXml.matchAll(/<Key>(metadata\/aircraft-database-complete-\d{4}-\d{2}\.csv)<\/Key>/g)].map(m => m[1]!)
  return keys.sort().at(-1) ?? null
}

async function databaseUrl(): Promise<string> {
  if (DB_URL) return DB_URL
  const res = await fetch(`${BUCKET_URL}?list-type=2&prefix=metadata/aircraft-database-complete`, { signal: AbortSignal.timeout(30_000) })
  if (!res.ok) throw new Error(`listing failed: ${res.status}`)
  const key = newestDatabaseKey(await res.text())
  if (!key) throw new Error('no database file in the listing')
  return `${BUCKET_URL}/${key}`
}

let _index: AircraftIndex | null = null
/** URL the loaded data came from (first line of the cache file, `#<url>`). */
let _loadedUrl = ''
let _started = false
let _failures = 0

function loadCache(): void {
  try {
    const text = readFileSync(CACHE_FILE)
    const index = new AircraftIndex(text)
    if (index.size < MIN_AIRCRAFT) {
      console.warn(`[aircraft-db] Cache not used: only ${index.size} aircraft in ${CACHE_FILE}`)
      return
    }
    _index = index
    _loadedUrl = text[0] === 35 ? text.toString('utf8', 1, text.indexOf(10)) : ''
    console.log(`[aircraft-db] Loaded ${index.size} aircraft from disk`)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return  // no cache yet
    console.warn(`[aircraft-db] Cache not used (${CACHE_FILE}):`, err instanceof Error ? err.message : String(err))
  }
}

async function refresh(): Promise<void> {
  let refused = false
  try {
    const url = await databaseUrl()
    if (!_index || url !== _loadedUrl) {
      const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) })
      if (!res.ok || !res.body) throw new Error(`download failed: ${res.status}`)
      const text = await reduceCsv(res.body, url)
      const index = new AircraftIndex(text)
      if (index.size < MIN_AIRCRAFT) throw new RefusedFile(`refused: only ${index.size} aircraft in ${url}`)
      _index = index
      _loadedUrl = url
      console.log(`[aircraft-db] Loaded ${index.size} aircraft from ${url}`)
      try {
        mkdirSync(dirname(CACHE_FILE), { recursive: true })
        writeFileSync(`${CACHE_FILE}.tmp`, text)
        renameSync(`${CACHE_FILE}.tmp`, CACHE_FILE)
      } catch (err) {
        console.warn('[aircraft-db] Could not save the cache:', err instanceof Error ? err.message : String(err))
      }
    }
    _failures = 0
  } catch (err) {
    _failures++
    refused = err instanceof RefusedFile
    console.error('[aircraft-db]', err instanceof Error ? err.message : String(err))
  }
  setTimeout(() => { void refresh() }, nextAttemptMs(_failures, refused)).unref()
}

/** Called on every traffic consumer request; does its work once. */
export function ensureAircraftDb(): void {
  if (_started || DB_URL === 'off') return
  _started = true
  loadCache()
  void refresh()
}

/** What the database knows about this address; null when unknown or not loaded yet. */
export function lookupAircraft(icao24: string): AircraftIdentity | null {
  return _index?.get(icao24) ?? null
}
