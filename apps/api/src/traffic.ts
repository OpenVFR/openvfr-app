/**
 * server/src/traffic.ts
 *
 * OpenSky Network traffic poller + SSE broadcaster (Option A).
 *
 * Design:
 *  - One server-side OAuth2 token (client_credentials flow) shared globally.
 *  - One bounding-box poll per OPENSKY_POLL_INTERVAL_S for the whole of
 *    Europe (default box, see below) — credit cost 4/call, ONE call serves any
 *    number of connected clients (broadcast fans out, does not multiply calls).
 *    The polled batch is pruned to the known countries' boxes (dead space
 *    between them dropped).
 *  - Each client names the regions it works in (`?regions=se,dk`, see
 *    trafficRegions.ts) and gets only the targets inside them; the payload is
 *    serialised once per distinct region set. No `regions` = the default
 *    region only (clients predating the parameter only had Sweden's data).
 *  - Clients dead-reckon positions at 1 s intervals between polls.
 *
 *  - IDLE GATING: the poll loop only runs while at least one consumer is
 *    active — an open SSE connection (web), or a native `/api/traffic/latest`
 *    request within the last IDLE_TIMEOUT_MS. With zero consumers the loop
 *    stops rescheduling itself after its current cycle and goes to sleep;
 *    the next consumer touch (SSE connect or `/latest` request) restarts it
 *    immediately. Without this, the poller ran forever from server boot
 *    regardless of usage, burning the shared OpenSky account's daily credit
 *    quota 24/7 even overnight with zero users connected.
 *
 * Required env vars (optional — traffic disabled if unset):
 *   OPENSKY_CLIENT_ID      OAuth2 client ID from opensky-network.org account
 *   OPENSKY_CLIENT_SECRET  OAuth2 client secret
 *   OPENSKY_BBOX           lat_min,lon_min,lat_max,lon_max  (default: all known regions, ~34,-25.5,72,41)
 *   OPENSKY_POLL_INTERVAL_S  seconds between polls — explicit override.
 *                            If unset, computed automatically from
 *                            OPENSKY_DAILY_CREDITS and the bbox credit cost
 *                            (see computeDefaultIntervalS() below).
 *   OPENSKY_DAILY_CREDITS  account's daily credit quota (default: 4,000 —
 *                          the standard registered-account limit). OpenSky
 *                          DOUBLES this to 8,000/day per actively-feeding
 *                          ADS-B receiver linked to the account (see
 *                          https://opensky-network.org/data/data-sharing).
 *                          Set to 8000 (one feeder), 12000 (two), etc. once
 *                          feeding — the default poll interval halves
 *                          automatically to spend the extra budget on
 *                          fresher traffic instead of leaving it unused.
 *
 * Credit math (auto-computed, not hardcoded — see computeDefaultIntervalS()):
 *   Anything above 400 sq° (the Europe default ≈ 2,500 sq°) → 4 credits/call,
 *   so a bigger box costs nothing extra: poll all of Europe once.
 *   4,000 credits/day ÷ 4/call → 1,000 calls/day → ~89 s interval
 *   8,000 credits/day (1 feeder) ÷ 4/call → 2,000 calls/day → ~45 s interval
 *   (idle gating above means actual usage is normally far below this ceiling)
 *
 * OpenSky state vector index reference (array positions):
 *   0  icao24        string
 *   1  callsign      string | null
 *   2  origin_country string
 *   3  time_position  int | null
 *   4  last_contact   int | null
 *   5  longitude      float | null
 *   6  latitude       float | null
 *   7  baro_altitude  float | null  (metres)
 *   8  on_ground      boolean
 *   9  velocity       float | null  (m/s)
 *  10  true_track     float | null  (degrees clockwise from north)
 *  11  vertical_rate  float | null  (m/s, positive = climbing)
 *  12  sensors        int[] | null
 *  13  geo_altitude   float | null  (metres)
 *  14  squawk         string | null
 *  15  spi            boolean
 *  16  position_source int
 */

import { ALL_BOXES, EUROPE_BOX, filterScope, inAnyBox, scopeForRequest, type RegionScope, type ScopeRequest } from './trafficRegions'
import { ensureAircraftDb } from './aircraftDb'
import { withIdentity } from './aircraftIdentity'

// ── Types ─────────────────────────────────────────────────────────────────────

export interface TrafficState {
  /** ICAO 24-bit transponder address (hex, lowercase). */
  icao24:       string
  callsign:     string | null
  /** Latitude degrees WGS-84. Null if no recent position. */
  lat:          number | null
  /** Longitude degrees WGS-84. Null if no recent position. */
  lon:          number | null
  /** Barometric (pressure, 1013.25 hPa) altitude metres. Null if unknown. */
  altM:         number | null
  /**
   * GNSS altitude metres. Null if unknown. Compare THIS with own GPS
   * altitude: pressure altitude is off by ~30 ft per hPa of QNH difference,
   * so on a high-pressure day low traffic reads below sea level.
   */
  geoAltM:      number | null
  /** Ground speed m/s. Null if unknown. */
  velocityMs:   number | null
  /** True track degrees clockwise from north. Null if unknown. */
  trackDeg:     number | null
  /** Vertical rate m/s (+climb, −descend). Null if unknown. */
  vertRateMs:   number | null
  /** Whether the transponder reports the aircraft is on the ground. */
  onGround:     boolean
  /** Unix timestamp (seconds) of the last message from this aircraft (any kind). */
  lastContact:  number | null
  /**
   * Unix timestamp (seconds) the lat/lon above was measured. Clients
   * dead-reckon from THIS, not from the batch's polledAt: the batch is
   * rebroadcast every few seconds (OGN ticker), while an OpenSky position
   * only changes once per poll and can already be some seconds old when
   * polled. Null when unknown (clients fall back to polledAt).
   */
  posTime:      number | null
  /**
   * ICAO ADS-B emitter category (state vector index 17).
   * 0=no info  1=light  2=small  3=large  4=HVL/B757  5=heavy
   * 6=high-perf  7=rotorcraft  8=glider  9=LTA  10=parachutist
   * 11=ultralight  12=reserved  13=UAV  14=space  15-19=surface/obstacle
   *
   * OGN targets are mapped onto this same enum from FLARM's own aircraft-type
   * nibble (see ognTraffic.ts) so client icon/UI code needs zero source-aware
   * branching — a glider is category 8 whether it came from an ADS-B
   * transponder or a FLARM/OGN tracker.
   */
  category:     number | null
  /** Which upstream feed this target came from. See docs/architecture.md — combined, never one-replaces-the-other. */
  source:       'opensky' | 'ogn'
  /** Looked up by the server (aircraftIdentity.ts); left out when unknown or when the owner does not want it shown. */
  registration?: string
  /** ICAO type designator, e.g. A359. */
  typeCode?:     string
  /** Manufacturer and model in words. */
  model?:        string
}

export interface TrafficBatch {
  /** Unix timestamp (seconds) when the OpenSky poll was made. */
  polledAt: number
  states:   TrafficState[]
}

export interface TrafficConfig {
  available:    boolean
  bbox:         [number, number, number, number] | null   // [latMin, lonMin, latMax, lonMax]
  intervalS:    number
  /** Whether the OGN (Open Glider Network) APRS-IS feed is enabled (see ognTraffic.ts). Always free/unmetered -- no credential gate like OpenSky. */
  ognAvailable: boolean
}

// ── Config ────────────────────────────────────────────────────────────────────

const CLIENT_ID     = process.env['OPENSKY_CLIENT_ID']     ?? ''
/** Same switch as ognTraffic.ts / trafficConfig.ognAvailable. */
const OGN_ENABLED   = process.env['OGN_ENABLED'] !== 'false'
const CLIENT_SECRET = process.env['OPENSKY_CLIENT_SECRET'] ?? ''

// Parse bbox from env — four comma-separated floats.  Default = Sweden.
function parseBbox(raw: string): [number, number, number, number] {
  const parts = raw.split(',').map(Number)
  if (parts.length === 4 && parts.every(isFinite)) {
    return parts as [number, number, number, number]
  }
  // Default: every known region (see trafficRegions EUROPE_BOX, ~2,500 sq°,
  // 4 credits/call whatever the size)
  return [...EUROPE_BOX] as [number, number, number, number]
}

/** OPENSKY_BBOX set and valid (not the derived Europe default). */
const BBOX_EXPLICIT = process.env['OPENSKY_BBOX'] !== undefined && process.env['OPENSKY_BBOX'].split(',').map(Number).filter(isFinite).length === 4
export const BBOX   = parseBbox(process.env['OPENSKY_BBOX'] ?? '')

/** Credits per /states/all call: area(sq deg) <= 25 -> 1, <= 100 -> 2, <= 400 -> 3, else 4. */
function bboxCreditCost(bbox: [number, number, number, number]): number {
  const [latMin, lonMin, latMax, lonMax] = bbox
  const areaSqDeg = Math.max(0, latMax - latMin) * Math.max(0, lonMax - lonMin)
  if (areaSqDeg <= 25) return 1
  if (areaSqDeg <= 100) return 2
  if (areaSqDeg <= 400) return 3
  return 4
}

/**
 * Compute the default poll interval so that continuous polling spends the
 * full configured daily credit budget (with a small safety margin) instead
 * of leaving unused headroom on the table — e.g. once a feeder receiver
 * doubles the account's quota, the interval should automatically shrink to
 * take advantage of it.
 */
function computeDefaultIntervalS(dailyCredits: number, bbox: [number, number, number, number]): number {
  const creditCost = bboxCreditCost(bbox)
  const SAFETY_MARGIN = 0.97  // stay just under the ceiling, matches prior manual math
  const maxCallsPerDay = (dailyCredits * SAFETY_MARGIN) / creditCost
  const secondsPerDay = 86_400
  return Math.max(30, Math.ceil(secondsPerDay / maxCallsPerDay))
}

const DAILY_CREDITS = Math.max(1, parseInt(process.env['OPENSKY_DAILY_CREDITS'] ?? '4000', 10))

const INTERVAL_S    = Math.max(
  30,
  parseInt(
    process.env['OPENSKY_POLL_INTERVAL_S'] ?? String(computeDefaultIntervalS(DAILY_CREDITS, BBOX)),
    10,
  ),
)

/** Upper bound per OpenSky request (body included). Without it one hung
 *  request stalls the poll loop for good: _polling stays true, so
 *  ensurePolling() never restarts it. poll() catches the abort and retries
 *  on the normal schedule. */
const FETCH_TIMEOUT_MS = 30_000

const OPENSKY_TOKEN_URL = 'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token'
const OPENSKY_STATES_URL = 'https://opensky-network.org/api/states/all'

// ── Token manager ─────────────────────────────────────────────────────────────

let _token: string | null = null
let _tokenExpiresAt = 0  // unix ms

async function getToken(): Promise<string> {
  const now = Date.now()
  // Refresh if missing or within 60 s of expiry
  if (_token && now < _tokenExpiresAt - 60_000) return _token

  const body = new URLSearchParams({
    grant_type:    'client_credentials',
    client_id:     CLIENT_ID,
    client_secret: CLIENT_SECRET,
  })

  const res = await fetch(OPENSKY_TOKEN_URL, {
    method:  'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body:    body.toString(),
    signal:  AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`OpenSky token request failed: ${res.status} ${text.slice(0, 200)}`)
  }

  const data = await res.json() as { access_token: string; expires_in: number }
  _token = data.access_token
  _tokenExpiresAt = now + (data.expires_in ?? 1800) * 1000
  return _token
}

// ── SSE client registry ───────────────────────────────────────────────────────

type SseWriter = (data: string) => void

/** Open SSE clients -> their region scope. */
const _clients = new Map<SseWriter, RegionScope>()
/** Region-set key -> scope + last /latest request (epoch ms): native has no open connection. */
const _latestScopes = new Map<string, { scope: RegionScope; at: number }>()
/** Most distinct /latest region sets remembered (a client can send any valid combination). */
const MAX_LATEST_SCOPES = 256

// Union of the regions consumers asked for, cached: recomputed only when a
// consumer registers/leaves/uses a new set, or when a /latest set expires.
let _activeCodes: string[] = []
let _activeDirty = true
let _activeNextExpiry = Infinity

/** Drops expired /latest sets (the only time-based part of the union). */
function pruneLatestScopes(now: number): void {
  for (const [key, v] of _latestScopes) {
    if (now - v.at >= IDLE_TIMEOUT_MS) { _latestScopes.delete(key); _activeDirty = true }
  }
}

/**
 * Union of the region codes any active consumer asked for (open SSE streams,
 * /latest requests within IDLE_TIMEOUT_MS), sorted. ognTraffic.ts builds its
 * APRS-IS filter from it, so the OGN firehose only covers where someone is
 * looking. Cached; also evicts expired /latest sets when one is due.
 */
export function activeRegionCodes(): string[] {
  const now = Date.now()
  if (!_activeDirty && now < _activeNextExpiry) return _activeCodes
  pruneLatestScopes(now)
  const out = new Set<string>()
  for (const sc of _clients.values()) for (const c of sc.codes) out.add(c)
  let next = Infinity
  for (const v of _latestScopes.values()) {
    for (const c of v.scope.codes) out.add(c)
    next = Math.min(next, v.at + IDLE_TIMEOUT_MS)
  }
  _activeCodes = [...out].sort()
  _activeNextExpiry = next
  _activeDirty = false
  return _activeCodes
}

// The batch reduced to one region scope, built once per batch and scope
// (every /latest and every SSE broadcast of the same set shares it).
const _scoped = new Map<string, { batch: TrafficBatch; json?: string }>()

function scopedFor(batch: TrafficBatch, scope: RegionScope): { batch: TrafficBatch; json?: string } {
  let e = _scoped.get(scope.key)
  if (!e) { e = { batch: filterScope(batch, scope) }; _scoped.set(scope.key, e) }
  return e
}

function scopedJson(batch: TrafficBatch, scope: RegionScope): string {
  const e = scopedFor(batch, scope)
  return (e.json ??= JSON.stringify(e.batch))
}

export function registerClient(write: SseWriter, req?: ScopeRequest | null): () => void {
  _clients.set(write, scopeForRequest(req))
  _activeDirty = true
  touchActivity()
  // Immediately send the latest batch if we have one
  if (_lastBatch) {
    try { write(scopedJson(_lastBatch, _clients.get(write)!)) } catch { /* client gone */ }
  }
  return () => { _clients.delete(write); _activeDirty = true }
}

function broadcast(batch: TrafficBatch): void {
  for (const [write, scope] of _clients) {
    try { write(scopedJson(batch, scope)) } catch { _clients.delete(write); _activeDirty = true }
  }
}

// ── Activity tracking (idle gating) ──────────────────────────────────────────
//
// The poll loop only runs while at least one consumer is "active":
//   - web: an open SSE connection (tracked via _clients.size)
//   - native: a `/api/traffic/latest` request within the last IDLE_TIMEOUT_MS
//     (native has no persistent connection — it's a plain polling GET every
//     20 s, 70 s in older versions — so a recent request is treated as a live consumer heartbeat)
//
// touchActivity() must be called from both registerClient() and the
// `/api/traffic/latest` route handler.

const IDLE_TIMEOUT_MS = 90_000  // above native's poll interval (20 s; 70 s in older app versions and while retrying)

let _lastActivityAt = 0

const _activityListeners: (() => void)[] = []

export function touchActivity(req?: ScopeRequest | null): void {
  _lastActivityAt = Date.now()
  if (req !== undefined) {
    const scope = scopeForRequest(req)
    if (!_latestScopes.has(scope.key)) _activeDirty = true
    _latestScopes.set(scope.key, { scope, at: _lastActivityAt })
    // Bounded even with OGN off (nothing else calls activeRegionCodes then).
    pruneLatestScopes(_lastActivityAt)
    if (_latestScopes.size > MAX_LATEST_SCOPES) {
      const oldest = [..._latestScopes.entries()].sort((x, y) => x[1].at - y[1].at)[0]
      if (oldest) { _latestScopes.delete(oldest[0]); _activeDirty = true }
    }
  }
  ensureAircraftDb()
  ensurePolling()
  for (const fn of _activityListeners) fn()
}

/** Called on every consumer touch. ognTraffic.ts uses it to open its socket
 *  at once instead of on its next idle-watcher tick (up to 20 s later). */
export function onConsumerActivity(fn: () => void): void {
  _activityListeners.push(fn)
}

// ── Freshness (for /api/traffic/latest) ─────────────────────────────────────

/** Older than this (or no OpenSky poll that recent) = left over from before
 *  the feeds went idle, not live traffic. */
const FRESH_BATCH_MAX_AGE_S = INTERVAL_S + 30

/** Unix s of the last completed OpenSky poll. */
let _openskyOkAt = 0
/** Epoch ms until which OpenSky can't produce (failed poll, 429 backoff). */
let _openskyBlockedUntil = 0
/** Epoch ms the OGN socket connected (0 = not connected). */
let _ognConnectedAt = 0
/** How long OGN must have been connected before its batch counts as live:
 *  the first rebuild after connecting can come within a second, holding only
 *  the first few aircraft of the burst the server sends after login. */
const OGN_WARMUP_MS = 5_000

/** ognTraffic.ts reports its socket state (connected now / closed). */
export function setOgnConnected(connected: boolean): void {
  // Already connected: keep the original time (a filter-only reconnect is no new warm-up).
  _ognConnectedAt = connected ? (_ognConnectedAt || Date.now()) : 0
}

function openskyCanPoll(): boolean {
  return Boolean(CLIENT_ID && CLIENT_SECRET) && Date.now() >= _openskyBlockedUntil
}

/** Whether any feed can still produce a fresh batch. */
function anyFeedCanProduce(): boolean {
  return openskyCanPoll() || OGN_ENABLED
}

/**
 * Fresh = built recently AND, while OpenSky can poll, after a completed
 * OpenSky poll. The OGN ticker rebuilds the batch every 5 s as soon as its
 * socket exists (before any data), so polledAt alone would call an empty
 * just-woken batch fresh. Exported for tests.
 */
export function batchIsFresh(b: TrafficBatch | null, nowS: number = Date.now() / 1000): boolean {
  if (!b || nowS - b.polledAt > FRESH_BATCH_MAX_AGE_S) return false
  if (openskyCanPoll()) return nowS - _openskyOkAt <= FRESH_BATCH_MAX_AGE_S
  // OGN alone: built after OGN had been connected for OGN_WARMUP_MS.
  return _ognConnectedAt > 0 && b.polledAt * 1000 >= _ognConnectedAt + OGN_WARMUP_MS
}

/** /latest requests waiting for a fresh batch; settled by settleWaiters(). */
const _freshWaiters = new Set<() => void>()

/** Wakes the waiting /latest requests once there is nothing more to wait for. */
function settleWaiters(): void {
  if (_freshWaiters.size === 0) return
  if (!batchIsFresh(_lastBatch) && anyFeedCanProduce()) return
  for (const done of [..._freshWaiters]) done()
}

/**
 * The latest batch and whether it is fresh, waiting up to maxWaitMs for a
 * fresh one when the feeds were idle (no batch yet, or one left over from
 * before they went to sleep). Without this, the first native /latest request
 * after a quiet period only woke the poller and got an empty or hours-old
 * batch back; the app then showed no traffic until its next poll ~70 s
 * later. Answers at once when no feed can produce (no OpenSky credentials or
 * OpenSky failing / backing off, and OGN disabled). Woken by the batch
 * updates, no polling loop.
 */
export function getFreshBatch(maxWaitMs: number, req?: ScopeRequest | null): Promise<{ batch: TrafficBatch | null; fresh: boolean }> {
  const scope = scopeForRequest(req)
  const answer = () => ({ batch: _lastBatch ? scopedFor(_lastBatch, scope).batch : null, fresh: batchIsFresh(_lastBatch) })
  if (batchIsFresh(_lastBatch) || !anyFeedCanProduce()) return Promise.resolve(answer())
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); _freshWaiters.delete(done); resolve(answer()) }
    const timer = setTimeout(done, maxWaitMs)
    _freshWaiters.add(done)
  })
}

/** Exported: ognTraffic.ts's own idle watcher gates its persistent APRS-IS
 *  socket on the same signal, so OGN connects/disconnects in step with
 *  whether anyone is actually looking at the traffic layer. */
export function hasActiveConsumers(): boolean {
  if (_clients.size > 0) return true
  return Date.now() - _lastActivityAt < IDLE_TIMEOUT_MS
}

// ── State ─────────────────────────────────────────────────────────────────────

export function getLatestBatch(): TrafficBatch | null {
  return _lastBatch
}

let _lastBatch: TrafficBatch | null = null
let _pollTimer: ReturnType<typeof setTimeout> | null = null
let _polling = false

/** Latest OpenSky states from the most recent poll (source of truth for the ADS-B half of the merge). */
let _openskyStates: TrafficState[] = []

/**
 * Latest per-target OGN state, keyed by TrafficState.icao24. Updated
 * per-packet by ognTraffic.ts (updateOgnState()) as APRS-IS messages arrive —
 * cheap map writes, no broadcast on every packet. A separate ticker
 * (pruneAndBroadcastOgn(), driven by ognTraffic.ts) periodically prunes stale
 * entries and triggers a merged rebroadcast, decoupling OGN's much higher
 * message rate from the SSE fan-out cadence.
 */
const _ognStates = new Map<string, TrafficState>()

/**
 * Union OpenSky + OGN into one broadcast batch, deduped by icao24.
 * Exported for tests.
 *
 * Dedup rule: if the SAME icao24 is reported by both feeds (OGN targets
 * whose "id" field carries address-type=ICAO — mostly ADS-B relayed by OGN
 * ground receivers, see ognTraffic.ts), keep the state with the NEWER
 * position. OpenSky's is up to one poll interval old by design and can be
 * minutes old for low-level traffic its receivers barely hear; an OGN
 * receiver near the airfield may have heard the same aircraft seconds ago.
 * Ties go to OpenSky (it carries the on-ground flag). Targets only OGN can
 * see (gliders, tow planes, ultralights without ADS-B) pass through, tagged
 * source:'ogn'.
 */
export function mergeTrafficStates(opensky: TrafficState[], ogn: Iterable<TrafficState>): TrafficState[] {
  const byIcao = new Map<string, TrafficState>()
  for (const s of opensky) byIcao.set(s.icao24.toLowerCase(), s)
  const age = (s: TrafficState) => s.posTime ?? s.lastContact ?? 0
  for (const s of ogn) {
    const key = s.icao24.toLowerCase()
    const prev = byIcao.get(key)
    if (prev && age(prev) >= age(s)) continue
    // OGN has no on-ground flag and often no category / callsign: keep what
    // OpenSky knew about the same aircraft (on ground only while still slow).
    byIcao.set(key, prev ? {
      ...s,
      callsign: s.callsign ?? prev.callsign,
      geoAltM:  s.geoAltM ?? prev.geoAltM,
      category: s.category || prev.category,
      onGround: prev.onGround && (s.velocityMs ?? 0) < 25,
    } : s)
  }
  return [...byIcao.values()]
}

function recomputeAndBroadcast(): void {
  _lastBatch = { polledAt: Math.floor(Date.now() / 1000), states: mergeTrafficStates(_openskyStates, _ognStates.values()) }
  _scoped.clear()
  broadcast(_lastBatch)
  settleWaiters()
}

/** Called by ognTraffic.ts on every parsed APRS-IS aircraft beacon. Map write only — no broadcast per packet. */
export function updateOgnState(state: TrafficState): void {
  _ognStates.set(state.icao24, withIdentity(state))
}

/** Called by ognTraffic.ts for a device that keeps reporting impossible positions (ognPlausibility.ts). */
export function removeOgnState(icao24: string): void {
  _ognStates.delete(icao24)
}

/** Called periodically by ognTraffic.ts (independent of OpenSky's ~65 s poll cycle) to prune stale OGN targets and push a merged rebroadcast at OGN's own, much faster, cadence. */
export function pruneAndBroadcastOgn(staleS: number): void {
  const nowS = Date.now() / 1000
  for (const [k, v] of _ognStates) {
    if (v.lastContact != null && nowS - v.lastContact > staleS) _ognStates.delete(k)
  }
  recomputeAndBroadcast()
}

// ── Poller ────────────────────────────────────────────────────────────────────

async function poll(): Promise<number> {
  try {
    const token = await getToken()
    const [latMin, lonMin, latMax, lonMax] = BBOX
    // extended=1: adds the emitter category (index 17). Without it every
    // target came back category-less and drew as the generic icon.
    const url = `${OPENSKY_STATES_URL}?lamin=${latMin}&lomin=${lonMin}&lamax=${latMax}&lomax=${lonMax}&extended=1`

    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal:  AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })

    if (res.status === 429) {
      const parsedRetry = parseInt(res.headers.get('X-Rate-Limit-Retry-After-Seconds') ?? '', 10)
      // A missing or malformed header must not become NaN: setTimeout(NaN) is an immediate re-poll.
      const retryAfter = Number.isFinite(parsedRetry) && parsedRetry > 0 ? Math.min(parsedRetry, 86_400) : 120
      console.warn(`[traffic] Rate limited — backing off ${retryAfter} s`)
      _openskyBlockedUntil = Date.now() + retryAfter * 1000
      settleWaiters()
      return retryAfter * 1000
    }

    if (!res.ok) {
      console.error(`[traffic] Poll failed: ${res.status}`)
      _openskyBlockedUntil = Date.now() + INTERVAL_S * 1000
      settleWaiters()
      return INTERVAL_S * 1000
    }

    const json = await res.json() as { time: number; states: unknown[][] | null }
    const polledAt = json.time ?? Math.floor(Date.now() / 1000)
    const rawStates = json.states ?? []

    const states: TrafficState[] = rawStates
      .filter((s): s is unknown[] => Array.isArray(s))
      .filter(s => s[5] != null && s[6] != null)  // must have lat/lon
      .map(s => ({
        icao24:      String(s[0] ?? ''),
        callsign:    s[1] != null ? String(s[1]).trim() || null : null,
        lat:         typeof s[6] === 'number' ? s[6] : null,
        lon:         typeof s[5] === 'number' ? s[5] : null,
        altM:        typeof s[7] === 'number' ? s[7] : null,
        geoAltM:     typeof s[13] === 'number' ? s[13] : null,
        velocityMs:  typeof s[9] === 'number' ? s[9] : null,
        trackDeg:    typeof s[10] === 'number' ? s[10] : null,
        vertRateMs:  typeof s[11] === 'number' ? s[11] : null,
        onGround:    Boolean(s[8]),
        lastContact: typeof s[4] === 'number' ? s[4] : null,
        posTime:     typeof s[3] === 'number' ? s[3] : typeof s[4] === 'number' ? s[4] : null,
        category:    typeof s[17] === 'number' ? s[17] : null,
        source:      'opensky' as const,
      }))

    // Default box only: drop its dead space (sea, countries we have no data
    // for). An explicit OPENSKY_BBOX is honoured as is (it may lie outside
    // the known regions).
    _openskyStates = BBOX_EXPLICIT ? states : states.filter(st => inAnyBox(st.lat, st.lon, ALL_BOXES))
    _openskyStates = _openskyStates.map(st => withIdentity(st))
    _openskyOkAt = Math.floor(Date.now() / 1000)
    _openskyBlockedUntil = 0
    recomputeAndBroadcast()
    console.log(`[traffic] Polled ${states.length} OpenSky targets (${_openskyStates.length} kept) (+${_ognStates.size} OGN), broadcast to ${_clients.size} clients`)
    return INTERVAL_S * 1000

  } catch (err) {
    console.error('[traffic] Poll error:', err instanceof Error ? err.message : String(err))
    _openskyBlockedUntil = Date.now() + INTERVAL_S * 1000
    settleWaiters()
    return INTERVAL_S * 1000
  }
}

function schedulePoll(): void {
  poll().then(delayMs => {
    // Idle gating: if no consumer has been active recently, stop rescheduling
    // and go to sleep. The next registerClient() (SSE connect) or
    // touchActivity() (native /latest request) call restarts the loop via
    // ensurePolling(). Without this the poller ran forever from server boot
    // regardless of usage, burning OpenSky credits 24/7 with 0 clients.
    if (!hasActiveConsumers()) {
      console.log('[traffic] No active consumers — poller going idle')
      _polling = false
      _pollTimer = null
      return
    }
    _pollTimer = setTimeout(schedulePoll, delayMs)
  })
}

/** (Re)start the poll loop if it isn't already running. Safe to call repeatedly. */
function ensurePolling(): void {
  if (!CLIENT_ID || !CLIENT_SECRET) return  // no-op if credentials unset
  if (_polling) return  // already running
  _polling = true
  console.log(`[traffic] Consumer activity detected — starting poller: bbox=${JSON.stringify(BBOX)}, interval=${INTERVAL_S}s, dailyCredits=${DAILY_CREDITS}, creditCost/call=${bboxCreditCost(BBOX)}`)
  schedulePoll()
}

// ── Public API ────────────────────────────────────────────────────────────────

export const trafficConfig: TrafficConfig = {
  available:    Boolean(CLIENT_ID && CLIENT_SECRET),
  bbox:         Boolean(CLIENT_ID && CLIENT_SECRET) ? BBOX : null,
  intervalS:    INTERVAL_S,
  // No credential gate -- OGN's APRS-IS feed is free/unmetered by design.
  // Only an explicit opt-out disables it (self-hosters without outbound
  // access to aprs.glidernet.org:14580, or who simply don't want it).
  ognAvailable: OGN_ENABLED,
}

/**
 * Called once at server boot. Does NOT start polling immediately — only logs
 * whether traffic is configured. The poll loop itself is idle-gated and only
 * starts when a real consumer shows up (see registerClient()/touchActivity()
 * + ensurePolling() above), so an idle server with credentials configured
 * still burns zero OpenSky credits until someone actually opens the map.
 */
export function startTrafficPoller(): void {
  if (!CLIENT_ID || !CLIENT_SECRET) {
    console.log('[traffic] No credentials configured — traffic poller disabled')
    return
  }
  console.log('[traffic] Credentials configured — poller will start on first consumer activity (idle-gated)')
}
