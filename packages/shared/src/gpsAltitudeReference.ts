/**
 * gpsAltitudeReference — is this device's raw GPS altitude above the WGS-84
 * ellipsoid (needs the geoid correction, ./geoid.ts) or already above mean
 * sea level? Decided by the platform by default and VERIFIED on the ground.
 *
 * Default: native apps (expo-location `next` `altitude`, see ./gpsAltitude.ts)
 * report heights above the ellipsoid on both platforms; on the web, Android
 * browsers report ellipsoidal heights and other browsers sea level
 * (./geoid.ts gpsAltitudeIsEllipsoidal). If a future OS,
 * browser or location-library version changed that silently, correcting
 * anyway would put every GPS altitude 60-125 ft too LOW over the Nordics --
 * so the app checks it against ground truth:
 *
 *   While stationary on the ground with a good vertical fix, it collects
 *   samples of (raw GPS altitude - terrain elevation). Above the ellipsoid
 *   that difference is about the geoid height N (18-38 m here), above sea
 *   level about 0. The median of enough well-spaced samples tells them
 *   apart; anything in between stays undecided.
 *
 * The verdict is stored per environment (OS / browser / app version) and
 * re-checked when that changes; until then the platform default applies.
 * A check needs a consistent vertical fix (middle half of the offsets within
 * MAX_SPREAD_M) and one place per batch (SAME_SITE_M). A verdict that
 * contradicts the default is NOT applied on one site's evidence (a phone
 * upstairs or a local terrain-model error would flip a correct default):
 * it is kept as a candidate and applied when a second check at a site at
 * least CONFIRM_DISTANCE_M away agrees; a second site that agrees with the
 * default clears it. An applied contradiction is logged loudly: the
 * platform changed and ./geoid.ts's platform rule needs updating.
 *
 * Platform-free: the app calls initGpsAltitudeReference() once at startup
 * and feeds observeGroundSample() from its position + terrain hooks.
 */

import type { KeyValueStore } from './persistedCache'
import type { GpsAltitudeSource } from './gpsAltitude'
import { geoidHeightM } from './geoid'
import { distM } from './gpsPolicy'

export type GpsAltitudeRef = 'ellipsoid' | 'msl'

export interface GpsAltitudeRefVerdict {
  ref: GpsAltitudeRef
  /** Environment the check ran in (see initGpsAltitudeReference). */
  environment: string
  checkedAt: string
  /** Median of (raw GPS altitude - terrain elevation), m. */
  medianOffsetM: number
  /** Geoid height where the samples were taken, m. */
  geoidM: number
  samples: number
}

export interface GroundSample {
  /** Raw GPS altitude as the platform reported it (m, not corrected). */
  rawAltM: number
  /** Platform's vertical accuracy estimate (m), if any. */
  altAccuracyM?: number | null
  /** Terrain / aerodrome elevation AMSL at the position (m). */
  groundElevM: number
  lat: number
  lng: number
  speedKts: number
  /** Epoch ms. */
  t: number
}

// ── Sampling / decision rules ────────────────────────────────────────────────
/** Only on the ground, essentially stationary (taxi pause, run-up, parked). */
const MAX_SPEED_KTS = 3
/** Skip fixes whose own vertical accuracy estimate is worse than this. */
const MAX_ALT_ACCURACY_M = 12
/** Successive GPS fixes are correlated: take at most one sample per this. */
const MIN_SAMPLE_SPACING_MS = 5000
/** Samples needed before deciding. */
const MIN_SAMPLES = 20
/** Only decidable where the geoid is clearly away from 0. */
const MIN_GEOID_M = 12
/** How close the median must be to N (ellipsoid) or 0 (msl). */
const TOLERANCE_M = 8
/** The middle half of the offsets must lie within this: a consistent vertical fix, not a drifting one. */
const MAX_SPREAD_M = 10
/**
 * A verdict that CONTRADICTS the platform default (the platform changed) must be seen twice, at sites this far apart. One
 * site can be wrong for a reason that stays: a phone upstairs in a building (+10-20 m above the terrain model) or a local
 * terrain-model error would otherwise flip a correct default and put every altitude 80-125 ft off.
 */
const CONFIRM_DISTANCE_M = 500
/** One batch of samples = one place: a sample farther than this from the batch's first one starts a new batch (flight or drive in between). Smaller than CONFIRM_DISTANCE_M, so a batch never spans two "sites". */
const SAME_SITE_M = 300
/** Samples farther than this from the running median are dropped as outliers. */
const OUTLIER_M = 40

const STORAGE_KEY = 'openvfr.gpsAltitudeReference'
const CANDIDATE_KEY = 'openvfr.gpsAltitudeReference.candidate'

/** A contradicting result waiting for confirmation at a second site (not applied). */
export interface GpsAltitudeRefCandidate {
  ref: GpsAltitudeRef
  environment: string
  lat: number
  lng: number
}

/**
 * The decision for a set of offsets (raw - ground, m) at geoid height N.
 * Exported for tests.
 */
export function classifyOffsets(offsetsM: readonly number[], geoidM: number): { ref: GpsAltitudeRef | null; medianM: number } {
  if (offsetsM.length === 0) return { ref: null, medianM: NaN }
  const sorted = [...offsetsM].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  const medianM = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
  if (offsetsM.length < MIN_SAMPLES || Math.abs(geoidM) < MIN_GEOID_M) return { ref: null, medianM }
  const q = (f: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * f))]!
  if (q(0.75) - q(0.25) > MAX_SPREAD_M) return { ref: null, medianM }
  const nearEllipsoid = Math.abs(medianM - geoidM) <= TOLERANCE_M
  const nearMsl = Math.abs(medianM) <= TOLERANCE_M
  if (nearEllipsoid && !nearMsl) return { ref: 'ellipsoid', medianM }
  if (nearMsl && !nearEllipsoid) return { ref: 'msl', medianM }
  return { ref: null, medianM }
}

// ── State ────────────────────────────────────────────────────────────────────
let platformDefault: GpsAltitudeRef = 'msl'
let environment = ''
let kv: KeyValueStore | null = null
let verdict: GpsAltitudeRefVerdict | null = null
let candidate: GpsAltitudeRefCandidate | null = null
/** How the latest real fix's altitude was obtained (native only, see ./gpsAltitude.ts). */
let lastSource: GpsAltitudeSource | null = null
let offsets: number[] = []
let geoidSum = 0
let lastSampleAt = -Infinity
/** Where the current batch of samples started. */
let batchSite: { lat: number; lng: number } | null = null
/** Bumped on every change of `verdict` / `candidate`, so a slow storage read in init never overwrites newer state. */
let stateEpoch = 0
const listeners = new Set<() => void>()

/**
 * Set the platform default (native: ellipsoid; web: ./geoid.ts gpsAltitudeIsEllipsoidal) and
 * load a stored verdict if it was made in the same environment, e.g.
 * `android 34 app 1.4.0` or a browser user agent. Call once at startup.
 */
export async function initGpsAltitudeReference(opts: {
  platformDefault: GpsAltitudeRef
  environment: string
  store?: KeyValueStore
}): Promise<void> {
  platformDefault = opts.platformDefault
  environment = opts.environment
  kv = opts.store ?? null
  verdict = null
  candidate = null
  const epoch = ++stateEpoch
  let storedVerdict: GpsAltitudeRefVerdict | null = null
  let storedCandidate: GpsAltitudeRefCandidate | null = null
  try {
    const raw = await kv?.getItem(STORAGE_KEY)
    const v = raw ? (JSON.parse(raw) as GpsAltitudeRefVerdict) : null
    if (v && v.environment === environment && (v.ref === 'ellipsoid' || v.ref === 'msl')) storedVerdict = v
  } catch { /* unreadable: check again */ }
  try {
    const raw = storedVerdict ? null : await kv?.getItem(CANDIDATE_KEY)
    const c = raw ? (JSON.parse(raw) as GpsAltitudeRefCandidate) : null
    if (c && c.environment === environment && (c.ref === 'ellipsoid' || c.ref === 'msl') && Number.isFinite(c.lat) && Number.isFinite(c.lng)) storedCandidate = c
  } catch { /* unreadable: no candidate */ }
  // Assigned only if nothing changed meanwhile (a ground sample handled during the reads wins over the older stored state).
  if (epoch === stateEpoch) { verdict = storedVerdict; candidate = storedCandidate }
  notify()
}

/**
 * Native: record how the altitude of the latest real fix was obtained
 * ('os-msl' = the OS's own sea-level height, 'geoid' = ellipsoidal minus the
 * EGM96 geoid, 'raw' = used as reported). Only notifies on a change, so it is
 * cheap to call per fix. Shown in the settings line.
 */
export function noteGpsAltitudeSource(source: GpsAltitudeSource): void {
  if (source === lastSource) return
  lastSource = source
  notify()
}

/** Reference to apply to raw GPS altitudes now. */
export function gpsAltitudeReference(): GpsAltitudeRef {
  return verdict?.ref ?? platformDefault
}

/** For a settings / diagnostics line. */
export function gpsAltitudeReferenceStatus(): {
  ref: GpsAltitudeRef
  source: 'verified' | 'platform-default'
  platformDefault: GpsAltitudeRef
  verdict: GpsAltitudeRefVerdict | null
  /** A contradicting check awaiting confirmation at a second site; not applied. */
  candidate: GpsAltitudeRefCandidate | null
  /** Native: how the latest fix's altitude was obtained, null before the first fix / on the web. */
  lastSource: GpsAltitudeSource | null
  pendingSamples: number
  /** Median raw-minus-terrain offset (m) of the pending samples, null if none. */
  pendingMedianM: number | null
  /** Mean geoid height (m) over the pending samples, null if none. */
  pendingGeoidM: number | null
} {
  const n = offsets.length
  return {
    ref: gpsAltitudeReference(), source: verdict ? 'verified' : 'platform-default', platformDefault, verdict, candidate, lastSource,
    pendingSamples: n,
    pendingMedianM: n ? Math.round(classifyOffsets(offsets, geoidSum / n).medianM * 10) / 10 : null,
    pendingGeoidM: n ? Math.round((geoidSum / n) * 10) / 10 : null,
  }
}

/**
 * Settings / About line for the current reference. `value` is short (one
 * row); `detail` explains it; `mismatch` = the measured reference differs
 * from the platform default, i.e. the platform changed.
 */
export function describeGpsAltitudeReference(
  st: ReturnType<typeof gpsAltitudeReferenceStatus>,
  fmtDate: (iso: string) => string = (iso) => iso.slice(0, 10),
  /** What to call the device in the text ('phone' by default; native passes 'device', as it runs on phones and tablets). */
  device = 'phone',
): { value: string; detail: string; mismatch: boolean } {
  const v = st.verdict
  if (st.lastSource === 'os-msl') {
    // The phone's own sea-level height is in use: nothing is corrected by the
    // app. The on-ground check still runs on the raw (ellipsoidal) height,
    // which only matters as the fallback if the OS stops supplying MSL.
    return {
      value: `Sea level \u00b7 from the ${device}`,
      detail: `The ${device} reports GPS altitude above mean sea level itself (iOS, Android 14 and newer), and the app uses that value as it is. `
        + (st.ref === 'ellipsoid'
          ? 'Without it (older Android) the app subtracts the geoid height from the height above the WGS-84 ellipsoid.'
          : 'Without it the raw GPS height is used as reported.'),
      mismatch: false,
    }
  }
  const what = st.ref === 'ellipsoid' ? 'Geoid-corrected' : 'Sea level'
  const mismatch = !!v && v.ref !== st.platformDefault
  const value = v ? `${what} \u00b7 verified ${fmtDate(v.checkedAt)}` : `${what} \u00b7 not verified yet`
  const how = st.ref === 'ellipsoid'
    ? 'This device reports GPS height above the WGS-84 ellipsoid; the app subtracts the geoid height to show altitude above mean sea level.'
    : 'This device reports GPS altitude above mean sea level; the app uses it as it is.'
  const check = v
    ? ` Checked against the terrain while stationary on the ground: raw GPS was ${v.medianOffsetM} m above the terrain where the geoid is ${v.geoidM} m (${v.samples} samples).`
    : ` Assumed for this platform; it is checked automatically against the terrain the next time the ${device} is stationary on the ground with GPS on${st.pendingSamples ? ` (${st.pendingSamples} samples so far${st.pendingMedianM != null ? `: raw GPS ${st.pendingMedianM} m above the terrain, geoid ${st.pendingGeoidM} m; it decides when that is within ${TOLERANCE_M} m of 0 or of the geoid height, with at least ${MIN_SAMPLES} samples. Indoors, upstairs or with a weak vertical fix it stays undecided` : ''})` : ''}.`
  const warn = mismatch ? ' This differs from what the platform is known to report: the measured reference is used.' : ''
  const pending = !v && st.candidate
    ? ` One ground check differed from what the platform is known to report; it is applied only when a second check at another site agrees (until then the platform default is used).`
    : ''
  return { value, detail: how + check + warn + pending, mismatch }
}

export function subscribeGpsAltitudeReference(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

function notify(): void {
  for (const fn of listeners) fn()
}

/**
 * Feed one real GPS fix with the terrain elevation under it. Ignored unless
 * stationary, accurate, well spaced and where the geoid height is known and
 * large; no-op once this environment has a verdict.
 */
export function observeGroundSample(s: GroundSample): void {
  if (verdict) return
  if (!(s.speedKts <= MAX_SPEED_KTS)) return
  if (s.altAccuracyM != null && !(s.altAccuracyM <= MAX_ALT_ACCURACY_M)) return
  if (!Number.isFinite(s.rawAltM) || !Number.isFinite(s.groundElevM)) return
  if (s.t - lastSampleAt < MIN_SAMPLE_SPACING_MS) return
  const n = geoidHeightM(s.lat, s.lng)
  if (n == null || Math.abs(n) < MIN_GEOID_M) return
  // One batch = one place (anchored at the batch's first sample, so slow drift across a site is not mixed in either).
  if (batchSite && distM(batchSite, s) > SAME_SITE_M) { offsets = []; geoidSum = 0 }
  if (offsets.length === 0) batchSite = { lat: s.lat, lng: s.lng }
  const offset = s.rawAltM - s.groundElevM
  if (offsets.length >= 5) {
    const median = classifyOffsets(offsets, n).medianM
    if (Math.abs(offset - median) > OUTLIER_M) return
  }
  lastSampleAt = s.t
  offsets.push(offset)
  geoidSum += n
  const geoidM = geoidSum / offsets.length
  const { ref, medianM } = classifyOffsets(offsets, geoidM)
  if (!ref) {
    // Never decided after many samples (e.g. the DEM is off here): start over.
    if (offsets.length >= MIN_SAMPLES * 3) { offsets = []; geoidSum = 0 }
    notify()
    return
  }
  const result: GpsAltitudeRefVerdict = {
    ref, environment, checkedAt: new Date(s.t).toISOString(),
    medianOffsetM: Math.round(medianM * 10) / 10, geoidM: Math.round(geoidM * 10) / 10, samples: offsets.length,
  }
  const site = batchSite ?? { lat: s.lat, lng: s.lng }
  offsets = []
  geoidSum = 0
  if (ref !== platformDefault) {
    if (!(candidate?.ref === ref && distM(candidate, site) >= CONFIRM_DISTANCE_M)) {
      // First contradicting result (or the same place again / a different answer): keep the default, wait for a second site.
      if (candidate?.ref !== ref) setCandidate({ ref, environment, ...site })
      notify()
      return
    }
    console.warn(`[gps-altitude] this device's GPS altitude is ${ref === 'msl' ? 'already above mean sea level' : 'above the WGS-84 ellipsoid'}, ` +
      `not ${platformDefault === 'msl' ? 'sea level' : 'ellipsoidal'} as assumed for the platform (median offset ${result.medianOffsetM} m, geoid ${result.geoidM} m, ` +
      `${result.samples} samples, confirmed at two sites, ${environment}). Using the measured reference; update the default (native: apps/native/index.js, web: gpsAltitudeIsEllipsoidal in @open-vfr/shared/geoid).`)
  }
  setCandidate(null)   // agrees with the default, or was just confirmed
  verdict = result
  stateEpoch++
  persist(STORAGE_KEY, JSON.stringify(result))
  notify()
}

function setCandidate(c: GpsAltitudeRefCandidate | null): void {
  if (!c && !candidate) return
  candidate = c
  stateEpoch++
  persist(CANDIDATE_KEY, c ? JSON.stringify(c) : '')
}

/** Best-effort write: a store that throws (localStorage quota / blocked, sync) or rejects (async) must never break a fix or leave state half-updated, so callers set module state first. */
function persist(key: string, value: string): void {
  try {
    void Promise.resolve(kv?.setItem(key, value)).catch(() => {})
  } catch { /* unavailable: the state still holds for this session */ }
}

/** Test-only reset. */
export function __resetGpsAltitudeReferenceForTests(): void {
  platformDefault = 'msl'; environment = ''; kv = null; verdict = null; candidate = null; lastSource = null; stateEpoch = 0
  offsets = []; geoidSum = 0; lastSampleAt = -Infinity; batchSite = null; listeners.clear()
}
