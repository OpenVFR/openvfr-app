/**
 * server/src/ognDdbPrivacy.ts
 *
 * OGN Devices Database (DDB) tracking-opt-out filter.
 *
 * OGN's data usage rules (https://www.glidernet.org/ogn-data-usage/) require
 * anyone consuming OGN data to "follow DDB tracking privacy choices" as a
 * condition of the ODbL license. A pilot can register their device in
 * https://ddb.glidernet.org and set `tracked=N` — that's a SEPARATE
 * mechanism from FLARM's own "no-tracking" bit in the APRS id field:
 *
 *   - no-tracking bit (see ognTraffic.ts's ID_RE/noTrack handling): rejected
 *     by the OGN ground receiver itself, never reaches APRS-IS at all. Any
 *     packet we receive has already passed this filter — nothing to do here.
 *   - DDB tracked=N: the packet DOES still reach APRS-IS (OGN's own ground
 *     network can't distinguish it from a tracked device at the RF level),
 *     but the pilot has separately registered their device ID as "please
 *     don't show my live position downstream". This is the opt-out THIS
 *     module implements — periodically download the DDB's public CSV,
 *     build a set of opted-out device IDs, and filter their positions out
 *     of the merged traffic batch before it ever reaches a client.
 *
 * The DDB also names the aircraft (registration, model): ddbIdentity() hands
 * them out for the traffic popups. `identified=N` means "do not show who this
 * is": those devices get no registration or model at all, not even from the
 * aircraft database (aircraftIdentity.ts), and until the list has loaded
 * nobody does. The raw APRS callsign is already anonymized upstream (random
 * underscore-prefixed daily callsign) for such devices.
 */

import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

// Canonical URL WITH trailing slash: the non-slash form 301s to this, and
// the DDB's per-IP rate limiter counts both hops -- every attempt cost two
// requests and tripped its burst limit after a couple of container restarts
// (confirmed live: persistent 429s for 10+ minutes after a deploy).
const DDB_DOWNLOAD_URL = 'https://ddb.glidernet.org/download/'

/**
 * On-disk copy of the last successfully fetched opt-out set, so a restart
 * is privacy-correct immediately without a network round-trip (and without
 * spending DDB rate-limit budget at all). Same /data mount as the NOTAM
 * cache; default matches docker-compose.prod.yml's api volume.
 */
const DDB_CACHE_FILE = process.env['DDB_CACHE_FILE'] || '/data/ogn-ddb-optout.json'

/** Refresh the opt-out list once a day — device opt-out status changes rarely, no need to poll more often. */
const REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000

/**
 * Retry schedule while we have NO successful fetch yet. Until the first
 * success, isTrackingOptedOut() fails open (every device shown), so a
 * failed boot fetch -- e.g. a 429 from the DDB after two container starts
 * in quick succession, seen live on a deploy -- must NOT wait a full day
 * to retry: that would show opted-out gliders for up to 24h. Backs off
 * from 5 min up to 1 h (the DDB's limiter is strict; hammering it only
 * extends the ban). Only reached without a complete on-disk cache.
 */
const RETRY_MIN_MS = 5 * 60 * 1000
const RETRY_MAX_MS = 60 * 60 * 1000

/** Set of uppercase 6-hex device IDs with tracked=N in the DDB. Empty until the first successful fetch. */
let _optedOut = new Set<string>()
/** null until a list with the identity columns was read (a cache file of an older version has none). */
let _identities: DdbIdentities | null = null
let _refreshTimer: ReturnType<typeof setInterval> | null = null
let _retryDelayMs = RETRY_MIN_MS
let _fetchedOnce = false

interface DdbRow { type: string; id: string; model: string; registration: string; tracked: string; identified: string }

/**
 * The rows of the DDB file. CSV-ish format, single-quoted fields, `#`-prefixed comment lines:
 *   'F','DDA5BA','TypeName','Registration','CN','Y','Y','1'
 * Columns: device_type, device_id, aircraft_model, registration, cn, tracked, identified, aircraft_type.
 * The only parser of it: the opt-out list and the identities must never read a line differently.
 */
function* ddbRows(text: string): Generator<DdbRow> {
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const [type = '', id = '', model = '', registration = '', , tracked = '', identified = ''] = trimmed.split(',').map(f => f.trim().replace(/^'|'$/g, '').trim())
    yield { type, id: id.toUpperCase(), model, registration, tracked, identified }
  }
}

/** Device ids with tracked=N. Any id counts, also one that is no 6-digit hex: an opt-out is never dropped for its looks. */
export function parseDdbCsv(text: string): Set<string> {
  const optedOut = new Set<string>()
  for (const { id, tracked } of ddbRows(text)) if (id && tracked === 'N') optedOut.add(id)
  return optedOut
}

export interface DdbDevice { registration: string | null; model: string | null }

export interface DdbIdentities {
  /** Keyed like TrafficState.icao24: the address for ICAO devices, `ogn-` + id for FLARM / OGN trackers. */
  devices: Map<string, DdbDevice>
  /** Same keys: identified=N or tracked=N. */
  withheld: Set<string>
}

/** Registration and model per device, and the devices whose owner does not want to be identified. */
export function parseDdbIdentities(text: string): DdbIdentities {
  const devices = new Map<string, DdbDevice>()
  const withheld = new Set<string>()
  const ambiguous = new Set<string>()
  for (const { type, id, model, registration, tracked, identified } of ddbRows(text)) {
    if (!/^[0-9A-F]{6}$/.test(id)) continue
    const key = type === 'I' ? id.toLowerCase() : `ogn-${id.toLowerCase()}`
    if (tracked !== 'Y' || identified !== 'Y') { withheld.add(key); continue }
    // A FLARM and an OGN tracker with the same id cannot be told apart in the feed: name neither.
    if (devices.has(key)) ambiguous.add(key)
    const known = model && !/^unknown$/i.test(model) ? model.slice(0, 60) : null
    if (known || registration) devices.set(key, { registration: registration.slice(0, 12).toUpperCase() || null, model: known })
  }
  for (const key of ambiguous) devices.delete(key)
  return { devices, withheld }
}

/**
 * What the DDB says about a target (TrafficState.icao24): 'withheld' = show
 * neither registration nor model, null = nothing known. While the list is
 * expected but not loaded, everything is withheld.
 */
export function ddbIdentity(icao24: string): DdbDevice | 'withheld' | null {
  if (!_identities) return _refreshTimer ? 'withheld' : null
  const key = icao24.toLowerCase()
  return _identities.withheld.has(key) ? 'withheld' : _identities.devices.get(key) ?? null
}

/**
 * Whether a freshly parsed opt-out list may replace the current one. A 200
 * that is not the CSV (a maintenance or error page) parses to an empty set,
 * and a cut-off download to a much smaller one: taking either would show the
 * positions of pilots who opted out (and save that to disk). Opt-outs only
 * accumulate, so a list that is empty or under half the current size is
 * refused and the current one kept. Exported for tests.
 */
export function plausibleOptOutList(next: ReadonlySet<string>, current: ReadonlySet<string>): boolean {
  return next.size > 0 && next.size >= current.size / 2
}

async function refresh(): Promise<boolean> {
  try {
    // A stalled download must not hang the boot retry loop (it waits for this answer).
    const res = await fetch(DDB_DOWNLOAD_URL, { signal: AbortSignal.timeout(60_000) })
    if (!res.ok) {
      console.error(`[ogn-ddb] Download failed: ${res.status}`)
      return false
    }
    const text = await res.text()
    const optedOut = parseDdbCsv(text)
    if (!plausibleOptOutList(optedOut, _optedOut)) {
      console.error(`[ogn-ddb] Download refused: ${optedOut.size} opt-out device IDs (have ${_optedOut.size}); not the DDB list, or cut off. Keeping the current list.`)
      return false
    }
    _optedOut = optedOut
    _identities = parseDdbIdentities(text)
    _fetchedOnce = true
    console.log(`[ogn-ddb] Loaded ${optedOut.size} tracking-opt-out device IDs`)
    saveCache(optedOut, _identities)
    return true
  } catch (err) {
    console.error('[ogn-ddb] Fetch error:', err instanceof Error ? err.message : String(err))
    return false
  }
}

function saveCache(optedOut: Set<string>, ids: DdbIdentities): void {
  try {
    mkdirSync(dirname(DDB_CACHE_FILE), { recursive: true })
    const tmp = `${DDB_CACHE_FILE}.tmp`
    writeFileSync(tmp, JSON.stringify({ savedAt: new Date().toISOString(), optedOut: [...optedOut], devices: [...ids.devices], withheld: [...ids.withheld] }))
    renameSync(tmp, DDB_CACHE_FILE)  // atomic: never leave a half-written cache
  } catch (err) {
    console.warn('[ogn-ddb] Could not persist cache:', err instanceof Error ? err.message : String(err))
  }
}

/** Returns true if a previously saved list was loaded. Any parse/read failure is treated as "no cache". */
function loadCache(): boolean {
  try {
    const raw = JSON.parse(readFileSync(DDB_CACHE_FILE, 'utf8')) as { savedAt?: string; optedOut?: unknown; devices?: [string, DdbDevice][]; withheld?: string[] }
    if (!Array.isArray(raw.optedOut)) return false
    _optedOut = new Set(raw.optedOut.filter((x): x is string => typeof x === 'string'))
    if (Array.isArray(raw.devices) && Array.isArray(raw.withheld)) _identities = { devices: new Map(raw.devices), withheld: new Set(raw.withheld) }
    _fetchedOnce = true
    console.log(`[ogn-ddb] Loaded ${_optedOut.size} tracking-opt-out device IDs from disk (saved ${raw.savedAt ?? 'unknown'})`)
    return true
  } catch {
    return false
  }
}

/** Boot-time fetch with backoff until the first complete list; the daily refresh takes over after that. */
async function refreshUntilFirstSuccess(): Promise<void> {
  if (await refresh()) return
  const missing = _fetchedOnce ? 'No identities yet (cached opt-out list in use, everyone withheld)' : 'No opt-out list yet (failing open)'
  console.warn(`[ogn-ddb] ${missing} -- retrying in ${Math.round(_retryDelayMs / 1000)}s`)
  setTimeout(() => { void refreshUntilFirstSuccess() }, _retryDelayMs)
  _retryDelayMs = Math.min(_retryDelayMs * 2, RETRY_MAX_MS)
}

/**
 * Called once at server boot. Fetches the DDB immediately (best-effort —
 * failure just means the opt-out set stays empty until the next successful
 * refresh) and schedules a daily refresh.
 */
export function startDdbPrivacyRefresh(): void {
  if (_refreshTimer) return
  if (loadCache() && _identities) {
    // Complete and privacy-correct from the cached list already; a plain
    // refresh (no retry loop) is enough -- if it 429s, the daily timer tries
    // again. A cache of an older version has the opt-outs (in use from here
    // on) but no identities: those need the retry loop, or every aircraft
    // would stay withheld for a day.
    void refresh()
  } else {
    void refreshUntilFirstSuccess()
  }
  // A daily refresh that fails just keeps the previous (still valid) list;
  // only a start without a complete cache needs the retry loop above.
  _refreshTimer = setInterval(() => { void refresh() }, REFRESH_INTERVAL_MS)
}

/**
 * True if this 6-hex device ID (uppercase or lowercase) has opted out of
 * tracking via the DDB. ognTraffic.ts checks this before calling
 * updateOgnState() so an opted-out device's position never enters the
 * merged batch in the first place.
 *
 * Before the first successful DDB fetch completes, this always returns
 * false (fail-open on the DDB call itself, not on user privacy — the
 * no-tracking APRS bit is still enforced upstream by OGN's own ground
 * receivers regardless of whether this module has loaded yet).
 */
export function isTrackingOptedOut(deviceIdHex: string): boolean {
  if (!_fetchedOnce) return false
  return _optedOut.has(deviceIdHex.toUpperCase())
}
