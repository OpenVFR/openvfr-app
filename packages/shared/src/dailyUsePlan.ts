/**
 * The Daily Use Plan: what the country's air traffic authority has planned for its restricted and danger areas today and tomorrow
 * (Sweden: LFV, published as PDF, read into `<cc>-activation.json` by the data pipeline). The charted area says where it is; only
 * the plan says whether it is used. A tap on the area leads with the plan's entry.
 *
 * It is planned activity, not a clearance: LFV's own disclaimer says it must not be used for operational flight planning, changes
 * not shown might occur (up to 6-7 versions a day), and NOTAMs are checked before flight. The text says so, with the version and the
 * time the plan was created, and names the source.
 *
 * Each platform registers how to load the files once (configureDailyUsePlans); loading never throws (no file, no plan).
 */

import type { Feature, FeatureCollection, MultiPolygon, Polygon } from 'geojson'
import { buildAirspaceIndex } from './notamMapLayers'
import { onTileManifestChanged } from './tileManifest'

export interface DailyUsePlanRow {
  desig: string
  name: string
  upper: string
  /** The window in UTC (ISO), null when the plan's cells could not be resolved. */
  start: string | null
  end: string | null
  start_raw: string
  end_raw: string
  activity: string
  info: string
  section: string
}

export interface DailyUsePlan {
  country: string
  attribution: string
  /** YYYY-MM-DD, the day the plan is for (UTC). */
  date: string
  version: number
  /** When the plan was created, ISO UTC ("2026-12-10T17:57:15Z"); the publisher's printed stamp is local time without a zone, so the pipeline sends the PDF's own time. */
  created: string | null
  areas: Record<string, DailyUsePlanRow[]>
}

export const ACTIVATION_SCHEMA = 'openvfr.activation/1'
const DATE = /^\d{4}-\d{2}-\d{2}$/
const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback)

export function parseDailyUsePlans(raw: unknown): DailyUsePlan[] {
  if (!raw || typeof raw !== 'object') return []
  const r = raw as Record<string, unknown>
  if (r['schema'] !== ACTIVATION_SCHEMA || !Array.isArray(r['plans'])) return []
  const src = r['source'] && typeof r['source'] === 'object' ? (r['source'] as Record<string, unknown>) : {}
  const out: DailyUsePlan[] = []
  for (const p of r['plans'] as unknown[]) {
    if (!p || typeof p !== 'object') continue
    const q = p as Record<string, unknown>
    if (typeof q['date'] !== 'string' || !DATE.test(q['date']) || typeof q['version'] !== 'number') continue
    const areas: Record<string, DailyUsePlanRow[]> = {}
    const rawAreas = q['areas']
    if (rawAreas && typeof rawAreas === 'object' && !Array.isArray(rawAreas)) {
      for (const [desig, rows] of Object.entries(rawAreas as Record<string, unknown>)) {
        if (!Array.isArray(rows)) continue
        areas[desig] = rows
          .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as Record<string, unknown>)['start_raw'] === 'string')
          .map((x): DailyUsePlanRow => ({
            desig: str(x['desig'], desig),
            name: str(x['name']),
            upper: str(x['upper']),
            start: typeof x['start'] === 'string' ? x['start'] : null,
            end: typeof x['end'] === 'string' ? x['end'] : null,
            start_raw: str(x['start_raw']),
            end_raw: str(x['end_raw']),
            activity: str(x['activity']),
            info: str(x['info']),
            section: str(x['section']),
          }))
      }
    }
    out.push({
      country: str(r['country']),
      attribution: str(src['attribution'] ?? src['name']),
      date: q['date'], version: q['version'],
      created: typeof q['created'] === 'string' ? q['created'] : null,
      areas,
    })
  }
  return out
}

export type DailyUsePlanLoader = () => Promise<unknown[]>

let _loader: DailyUsePlanLoader | null = null
let _cache: { at: number; plans: DailyUsePlan[] } | null = null
let _inFlight: Promise<DailyUsePlan[]> | null = null
let _gen = 0
/**
 * A plan changes up to 6-7 times a day, so it is re-read at most this often. The pipeline deliberately leaves
 * `<cc>-activation.json` out of manifest.json, so its URL is the bare,
 * unversioned one: each re-read is a plain request whose freshness depends on the tile host's cache lifetime for that
 * file, and a tile-manifest update says nothing about the plan (it only triggers an early re-read).
 */
export const PLAN_CACHE_MS = 10 * 60 * 1000

/** Drops the cached plans (active-country switch or tile-manifest update), so the next call loads fresh data. */
export function invalidateDailyUsePlans(): void {
  _gen++
  _cache = null
  _inFlight = null
}

export function configureDailyUsePlans(loader: DailyUsePlanLoader | null): void {
  _loader = loader
  invalidateDailyUsePlans()
}

/** The plans of every active country; [] when nothing is configured or loadable. Never rejects. */
export function loadDailyUsePlans(nowMs: number = Date.now()): Promise<DailyUsePlan[]> {
  if (!_loader) return Promise.resolve([])
  if (_cache && nowMs - _cache.at < PLAN_CACHE_MS) return Promise.resolve(_cache.plans)
  if (_inFlight) return _inFlight
  const loader = _loader
  const gen = _gen
  const stale = _cache?.plans ?? []
  const p: Promise<DailyUsePlan[]> = Promise.resolve()
    .then(() => loader())
    .then((files) => {
      const plans = files.flatMap(parseDailyUsePlans)
      if (gen === _gen) _cache = { at: nowMs, plans }
      if (_inFlight === p) _inFlight = null
      return plans
    })
    .catch(() => {
      if (_inFlight === p) _inFlight = null
      return gen === _gen ? (_cache?.plans ?? stale) : []
    })
  _inFlight = p
  return p
}

/** The designator an area's name starts with ("ESR22A VÄTTERN" -> "ESR22A"), or null for an area that is not a restricted / danger area. */
export function areaDesignator(name: string): string | null {
  const m = /^(ES[DR]\d{1,3}[A-Z]?)\b/i.exec(name.trim())
  return m ? m[1]!.toUpperCase() : null
}

const isTime = (raw: string): boolean => raw.includes(':')

/** "09:00Z–15:00Z", "from 08:00Z until 13 dec", "until 15:30Z (since 7 dec)", "1 jan–31 dec": the cells as the plan prints them, in words where one is a date. */
function windowText(r: DailyUsePlanRow): string {
  const a = r.start_raw
  const b = r.end_raw
  if (isTime(a) && isTime(b)) return `${a}Z–${b}Z`
  if (isTime(a)) return b ? `from ${a}Z until ${b}` : `from ${a}Z`
  if (isTime(b)) return a ? `until ${b}Z (since ${a})` : `until ${b}Z`
  return b ? `${a}–${b}` : a
}

/** "2026-12-10T17:57:15Z" -> "2026-12-10 17:57Z". */
function createdText(iso: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso)
  return m ? `${m[1]} ${m[2]}Z` : iso
}

function rowText(r: DailyUsePlanRow): string {
  // The "information" column repeats the activity's own explanation ("UAV 120m- GND"): not shown twice.
  const info = r.activity.startsWith('UAV') && r.info.startsWith('UAV') ? '' : r.info
  const extra = [r.activity, info].filter(Boolean).join(', ')
  return extra ? `${windowText(r)} (${extra})` : windowText(r)
}

const startKey = (r: DailyUsePlanRow): string => (isTime(r.start_raw) ? r.start_raw : '00:00')

/**
 * The plan's entry for one area, as lines for the area's text: one per plan from today on ("Daily use plan 2026-12-10, version 5
 * (created 2026-12-10 17:57Z): 09:00Z–15:00Z, 18:00Z–21:00Z"), "not listed" when the plan has no entry for it, then the source and the
 * caveat. null when the area is not one the plan covers (not an ES R/D area) or no plan is loaded.
 */
export function dailyUsePlanLines(name: string, plans: readonly DailyUsePlan[], nowMs: number = Date.now()): string | null {
  const desig = areaDesignator(name)
  if (!desig || plans.length === 0) return null
  const today = new Date(nowMs).toISOString().slice(0, 10)
  const byDate = new Map<string, DailyUsePlan>()
  for (const p of plans) {
    if (p.date < today) continue
    const prev = byDate.get(p.date)
    if (!prev || p.version > prev.version) byDate.set(p.date, p)
  }
  const mine = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date))
  if (mine.length === 0) return null
  const lines = mine.map((p) => {
    const head = `Daily use plan ${p.date}, version ${p.version}${p.created ? ` (created ${createdText(p.created)})` : ''}`
    const rows = p.areas[desig]
    return rows?.length ? `${head}: ${[...rows].sort((x, y) => startKey(x).localeCompare(startKey(y))).map(rowText).join(', ')}` : `${head}: not listed`
  })
  const who = mine[0]!.attribution
  lines.push(`Planned activity only, not a clearance: check NOTAM before flight.${who ? ` Source: ${who}.` : ''}`)
  return lines.join('\n')
}

/** The plan sections that list standing areas (H24 active, military flight permitted): charted as they are, nothing planned about them. */
const STANDING_SECTION = /^[78]\./

/** A window this long is a standing or seasonal use (a year-long area, a winter's laser zone), not what the day's plan is about: no highlight. */
const SEASONAL_MS = 31 * 24 * 3600 * 1000

/**
 * Designators whose area the plan of today (UTC) has active right now: a row whose window contains `nowMs`. Standing areas
 * (sections 7 and 8) and windows of a month or more are left out. Planned activity, not a clearance: this only marks the area on the map, the text says the rest.
 */
export function plannedActiveDesignators(plans: readonly DailyUsePlan[], nowMs: number = Date.now()): Set<string> {
  const today = new Date(nowMs).toISOString().slice(0, 10)
  const out = new Set<string>()
  const plan = plans.filter((p) => p.date === today).sort((a, b) => b.version - a.version)[0]
  if (!plan) return out
  for (const [desig, rows] of Object.entries(plan.areas)) {
    for (const r of rows) {
      if (STANDING_SECTION.test(r.section) || !r.start || !r.end) continue
      const a = Date.parse(r.start)
      const b = Date.parse(r.end)
      if (b - a >= SEASONAL_MS) continue
      if (a <= nowMs && nowMs <= b) { out.add(desig); break }
    }
  }
  return out
}

/** The charted polygons of the areas the plan has active now, for a highlight source (properties: name). */
export function plannedActiveFeatures(
  index: readonly { name: string; designator: string; geometry: Polygon | MultiPolygon }[],
  plans: readonly DailyUsePlan[],
  nowMs: number = Date.now(),
): Feature<Polygon | MultiPolygon>[] {
  const active = plannedActiveDesignators(plans, nowMs)
  if (active.size === 0) return []
  return index.filter((e) => active.has(e.designator)).map((e) => ({ type: 'Feature', geometry: e.geometry, properties: { name: e.name } }))
}

const ACTIVE_TICK_MS = 60_000

/**
 * Watches the charted restricted/danger areas the Daily Use Plan has active right now: loads the airspace once, recomputes
 * every minute (re-reading the plan at most every PLAN_CACHE_MS), and reloads when the tile manifest updates. Shared by the
 * web and native `useDailyUsePlanAreas` hooks. Returns the unsubscribe function.
 */
export function watchDailyUsePlanAreas(
  loadAirspace: () => Promise<FeatureCollection>,
  onFeatures: (features: Feature<Polygon | MultiPolygon>[]) => void,
  everyMs: number = ACTIVE_TICK_MS,
): () => void {
  let live = true
  let run = 0
  let timer: ReturnType<typeof setInterval> | null = null
  const clearTimer = () => { if (timer) { clearInterval(timer); timer = null } }
  const start = () => {
    clearTimer()
    const myRun = ++run
    loadAirspace()
      .then((fc) => {
        if (!live || myRun !== run) return
        const index = buildAirspaceIndex(fc)
        if (index.length === 0) { onFeatures([]); return }
        const tick = () => {
          void loadDailyUsePlans().then((plans) => {
            if (live && myRun === run) onFeatures(plannedActiveFeatures(index, plans))
          })
        }
        tick()
        timer = setInterval(tick, everyMs)
      })
      .catch(() => { if (live && myRun === run) onFeatures([]) })
  }
  start()
  const offManifest = onTileManifestChanged(start)
  return () => { live = false; clearTimer(); offManifest() }
}
