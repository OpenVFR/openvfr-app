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

export interface DailyUsePlanRow {
  desig: string
  name: string
  upper: string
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
  /** When the plan was created, as the publisher prints it ("2026-12-10 18:57"). */
  created: string | null
  areas: Record<string, DailyUsePlanRow[]>
}

export const ACTIVATION_SCHEMA = 'openvfr.activation/1'
const DATE = /^\d{4}-\d{2}-\d{2}$/

export function parseDailyUsePlans(raw: unknown): DailyUsePlan[] {
  if (!raw || typeof raw !== 'object') return []
  const r = raw as Record<string, unknown>
  if (r['schema'] !== ACTIVATION_SCHEMA || !Array.isArray(r['plans'])) return []
  const src = (r['source'] ?? {}) as Record<string, unknown>
  const out: DailyUsePlan[] = []
  for (const p of r['plans'] as unknown[]) {
    if (!p || typeof p !== 'object') continue
    const q = p as Record<string, unknown>
    if (typeof q['date'] !== 'string' || !DATE.test(q['date']) || typeof q['version'] !== 'number') continue
    const areas: Record<string, DailyUsePlanRow[]> = {}
    for (const [desig, rows] of Object.entries((q['areas'] ?? {}) as Record<string, unknown>)) {
      if (!Array.isArray(rows)) continue
      areas[desig] = rows.filter((x): x is DailyUsePlanRow => !!x && typeof x === 'object' && typeof (x as DailyUsePlanRow).start_raw === 'string')
    }
    out.push({
      country: String(r['country'] ?? ''),
      attribution: String(src['attribution'] ?? src['name'] ?? ''),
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
/** A plan changes up to 6-7 times a day; the file's URL is versioned by the tile manifest, so a re-read is cheap. */
export const PLAN_CACHE_MS = 10 * 60 * 1000

export function configureDailyUsePlans(loader: DailyUsePlanLoader | null): void {
  _loader = loader
  _cache = null
}

/** The plans of every active country; [] when nothing is configured or loadable. Never rejects. */
export async function loadDailyUsePlans(nowMs: number = Date.now()): Promise<DailyUsePlan[]> {
  if (!_loader) return []
  if (_cache && nowMs - _cache.at < PLAN_CACHE_MS) return _cache.plans
  try {
    const files = await _loader()
    const plans = files.flatMap(parseDailyUsePlans)
    _cache = { at: nowMs, plans }
    return plans
  } catch {
    return _cache?.plans ?? []
  }
}

/** The designator an area's name starts with ("ESR22A VÄTTERN" -> "ESR22A"), or null for an area that is not a restricted / danger area. */
export function areaDesignator(name: string): string | null {
  const m = /^(ES[DR]\d{1,3}[A-Z]?)\b/i.exec(name.trim())
  return m ? m[1]!.toUpperCase() : null
}

const isTime = (raw: string): boolean => raw.includes(':')

/** "09:00Z–15:00Z", "from 08:00Z until 13 dec", "until 15:30Z (since 7 dec)", "1 jan–31 dec": the cells as the plan prints them, in words where one is a date. */
function window(r: DailyUsePlanRow): string {
  const a = r.start_raw
  const b = r.end_raw
  if (isTime(a) && isTime(b)) return `${a}Z–${b}Z`
  if (isTime(a)) return `from ${a}Z until ${b}`
  if (isTime(b)) return `until ${b}Z (since ${a})`
  return `${a}–${b}`
}

function rowText(r: DailyUsePlanRow): string {
  // The "information" column repeats the activity's own explanation ("UAV 120m- GND"): not shown twice.
  const info = r.activity.startsWith('UAV') && r.info.startsWith('UAV') ? '' : r.info
  const extra = [r.activity, info].filter(Boolean).join(', ')
  return extra ? `${window(r)} (${extra})` : window(r)
}

const startKey = (r: DailyUsePlanRow): string => (isTime(r.start_raw) ? r.start_raw : '00:00')

/**
 * The plan's entry for one area, as lines for the area's text: one per plan from today on ("Daily use plan 2026-12-10, version 5
 * (created 2026-12-10 18:57): 09:00Z–15:00Z, 18:00Z–21:00Z"), "not listed" when the plan has no entry for it, then the source and the
 * caveat. null when the area is not one the plan covers (not an ES R/D area) or no plan is loaded.
 */
export function dailyUsePlanLines(name: string, plans: readonly DailyUsePlan[], nowMs: number = Date.now()): string | null {
  const desig = areaDesignator(name)
  if (!desig || plans.length === 0) return null
  const today = new Date(nowMs).toISOString().slice(0, 10)
  const mine = plans.filter((p) => p.date >= today).sort((a, b) => a.date.localeCompare(b.date))
  if (mine.length === 0) return null
  const lines = mine.map((p) => {
    const head = `Daily use plan ${p.date}, version ${p.version}${p.created ? ` (created ${p.created})` : ''}`
    const rows = p.areas[desig]
    return rows?.length ? `${head}: ${[...rows].sort((x, y) => startKey(x).localeCompare(startKey(y))).map(rowText).join(', ')}` : `${head}: not listed`
  })
  const who = mine[0]!.attribution
  lines.push(`Planned activity only, not a clearance: check NOTAM before flight.${who ? ` Source: ${who}.` : ''}`)
  return lines.join('\n')
}
