/**
 * Data-pipeline status for the admin API: which datasets a country has,
 * when each was last loaded (data_loads), the pipeline's run history and
 * operator-requested runs (pipeline_jobs, see
 * db/migrations/20261011000000_pipeline_jobs.sql), and what the tile host
 * actually serves (manifest.json + one HEAD per file).
 *
 * Read-only except for queueing a run; the pipeline itself does the work.
 */
import { TILE_FETCH_HEADERS } from './tileFetch.js'
import { countryArchiveFile, countryCuratedFiles, countryDatasetFile, countryDisplayTilesFile, countryMefFile, type CountryArchive } from '@open-vfr/shared/countryData'
import { ARCHIVE_TWIN_PREFIX, getCachedTileManifest, terrainArchiveName } from '@open-vfr/shared/tileManifest'
import { pool } from './db.js'
import { tileManifestReady } from './tileManifestSync.js'

/**
 * Jobs an operator may request. Ids are the `job` values the pipeline
 * writes to pipeline_jobs; a self-hosted pipeline that wants retry buttons
 * picks up queued rows with these ids. `when`: 'ready' = refresh of a
 * country whose data exists; 'pending' = first build of an enabled country
 * that has none yet (or whose build failed). `countries`: the job only applies to these (it has a data source
 * for them alone); without it the job applies to every country.
 */
export const PIPELINE_JOBS = {
  ofmx:         { label: 'Aviation data (AIRAC)',     when: 'ready' },
  // AIP supplement areas added to the airspace file; the pipeline has a source for Sweden (LFV DAIM), Germany,
  // Denmark and Austria. Keep in sync with the pipeline's sup_airspace_ext.py FETCHERS.
  sup_airspace: { label: 'Temporary areas (AIP SUP)', when: 'ready', countries: ['se', 'de', 'dk', 'at'] },
  // Soaring sectors added to the airspace file as class GLDR; keep in sync with the pipeline's gliding_sectors_ext.py FETCHERS.
  // Sweden: Svenska Segelflygförbundet (OpenAir). Denmark: soaringweb.org's AY GSEC blocks (unofficial, volunteer-maintained).
  gliding_sectors: { label: 'Gliding sectors', when: 'ready', countries: ['se', 'dk', 'de'] },
  // Daily Use Plan into <cc>-activation.json (planned activity of restricted / danger areas); keep in sync with the pipeline's dup_activation.py FETCHERS.
  dup_activation: { label: 'Daily use plan', when: 'ready', countries: ['se'] },
  obstacles:    { label: 'Obstacles',                 when: 'ready' },
  landmarks:    { label: 'Landmarks',                 when: 'ready' },
  water:        { label: 'Water',                     when: 'ready' },
  aeroways:     { label: 'Aeroways',                  when: 'ready' },
  landuse:      { label: 'Landuse',                   when: 'ready' },
  basemap:      { label: 'Basemap',                   when: 'ready' },
  // Terrain relief archive; not scheduled (terrain does not change), a manual refresh after the served countries changed.
  hillshade:    { label: 'Hillshade',                 when: 'ready' },
  // The terrain archive (real heights + relief) that replaces the hillshade one in apps that know it: its first run publishes it.
  terrain:      { label: 'Terrain (heights, relief, 3D)', when: 'ready',
    confirm: 'This publishes to all users. Apps with terrain support use the new file at once, on the web and on phones; older apps ignore it and keep the hillshade file. Phones that stored this country\'s terrain are offered the new file, which is larger. Taking it back needs a command on the server.' },
  // Highest terrain per cell, for the MSA. Read by every released app.
  mef:          { label: 'MSA grid (highest terrain)', when: 'ready',
    confirm: 'This publishes to all users. The new grid reaches all pilots at once and changes minimum safe altitudes. A grid that is lower than the published one is refused.' },
  // Elevation lines in feet. The archive ends at zoom 11, which only apps that read its depth from the manifest can draw beyond.
  contours:     { label: 'Contour lines', when: 'ready',
    confirm: 'This publishes to all users. The lines are in feet from now on. App versions that expect the old files (every 50 m, to zoom 12) show no contour lines when zoomed in and no labels: publish only when those versions are retired.' },
  build:        { label: 'Full build',                when: 'pending' },
} as const satisfies Record<string, { label: string; when: 'ready' | 'pending'; countries?: readonly string[]; confirm?: string }>

export type PipelineJob = keyof typeof PIPELINE_JOBS

/** False for a job that has no data source for this country (see `countries`). */
export function jobAppliesTo(job: PipelineJob, cc: string): boolean {
  const countries: readonly string[] | undefined = (PIPELINE_JOBS[job] as { countries?: readonly string[] }).countries
  return !countries || countries.includes(cc)
}

export function isPipelineJob(v: unknown): v is PipelineJob {
  return typeof v === 'string' && Object.hasOwn(PIPELINE_JOBS, v)
}

/**
 * Every per-country dataset: its data_loads name, file, and the job that
 * refreshes it (null = only produced by a full build). The `airspace` file is also changed by
 * `sup_airspace` (AIP supplement areas added after each OFMX build); `job` names the one that builds it.
 */
const DATASETS: { id: string; file: (cc: string) => string; job: PipelineJob | null; archive?: CountryArchive }[] = [
  { id: 'airspace',          file: cc => countryDatasetFile(cc, 'airspace'),         job: 'ofmx' },
  { id: 'aerodromes',        file: cc => countryDatasetFile(cc, 'aerodromes'),       job: 'ofmx' },
  { id: 'navaids',           file: cc => countryDatasetFile(cc, 'navaids'),          job: 'ofmx' },
  { id: 'waypoints',         file: cc => countryDatasetFile(cc, 'waypoints'),        job: 'ofmx' },
  { id: 'runways',           file: cc => countryDatasetFile(cc, 'runways'),          job: 'ofmx' },
  { id: 'runway_thresholds', file: cc => countryDatasetFile(cc, 'runwayThresholds'), job: 'ofmx' },
  { id: 'obstacles',         file: cc => countryDatasetFile(cc, 'obstacles'),        job: 'obstacles' },
  { id: 'landmarks',         file: cc => countryDatasetFile(cc, 'landmarks'),        job: 'landmarks' },
  { id: 'water',             file: cc => countryDatasetFile(cc, 'water'),            job: 'water' },
  // Large lakes taken from the water polygons by the same job; the glide check reads this file, not the water file.
  { id: 'lakes',             file: cc => countryDatasetFile(cc, 'lakes'),            job: 'water' },
  { id: 'aeroways',          file: cc => countryDatasetFile(cc, 'aeroways'),         job: 'aeroways' },
  { id: 'landuse',           file: cc => countryArchiveFile(cc, 'landuse'),          job: 'landuse', archive: 'landuse' },
  { id: 'basemap',           file: cc => countryArchiveFile(cc, 'basemap'),          job: 'basemap', archive: 'basemap' },
  { id: 'hillshade',         file: cc => countryArchiveFile(cc, 'hillshade'),        job: 'hillshade', archive: 'hillshade' },
  { id: 'terrain',           file: terrainArchiveName,                               job: 'terrain' },
  { id: 'mef',               file: countryMefFile,                                   job: 'mef' },
  { id: 'contours',          file: cc => countryArchiveFile(cc, 'contours'),         job: 'contours', archive: 'contours' },
  // Map labels made with the landmarks from the same extract.
  { id: 'summits',           file: cc => countryDisplayTilesFile(cc, 'summits'),     job: 'landmarks' },
]

// Where the apps download tiles from (manifest.json + per-country files).
// Unset = the file check is skipped.
const TILES_BASE_URL = (process.env['TILES_BASE_URL'] ?? '').trim().replace(/\/+$/, '')
const FETCH_TIMEOUT_MS = 6000
const SAFE_FILE = /^[a-z0-9][a-z0-9.-]{0,80}$/

interface CountrySummaryRow { country: string; airac: string | null; oldest: Date | null; datasets: number }
interface JobSummaryRow { country: string; active: number; failed: number }

/** Per-country data summary for the countries list. */
export async function countrySummaries(): Promise<Map<string, {
  airacCycle: string | null; oldestLoadAt: Date | null; datasetsLoaded: number; activeJobs: number; failedJobs: number
}>> {
  const [loads, jobs] = await Promise.all([
    pool.query<CountrySummaryRow>(`
      SELECT trim(country) AS country,
             min(airac_cycle) FILTER (WHERE airac_cycle IS NOT NULL) AS airac,
             min(loaded_at) AS oldest,
             count(*)::int AS datasets
      FROM data_loads GROUP BY 1`),
    pool.query<JobSummaryRow>(`
      SELECT country,
             count(*) FILTER (WHERE status IN ('queued', 'running'))::int AS active,
             count(*) FILTER (WHERE rn = 1 AND status = 'failed')::int     AS failed
      FROM (
        SELECT trim(country) AS country, status,
               row_number() OVER (PARTITION BY country, job ORDER BY requested_at DESC) AS rn
        FROM pipeline_jobs
      ) t
      GROUP BY 1`),
  ])
  const out = new Map<string, { airacCycle: string | null; oldestLoadAt: Date | null; datasetsLoaded: number; activeJobs: number; failedJobs: number }>()
  const get = (cc: string) => {
    let v = out.get(cc)
    if (!v) out.set(cc, v = { airacCycle: null, oldestLoadAt: null, datasetsLoaded: 0, activeJobs: 0, failedJobs: 0 })
    return v
  }
  for (const r of loads.rows) Object.assign(get(r.country), { airacCycle: r.airac, oldestLoadAt: r.oldest, datasetsLoaded: r.datasets })
  for (const r of jobs.rows) Object.assign(get(r.country), { activeJobs: r.active, failedJobs: r.failed })
  return out
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS)
  try { return await fetch(url, { ...init, headers: { ...TILE_FETCH_HEADERS, ...(init.headers as Record<string, string> | undefined) }, signal: ctl.signal, cache: 'no-store' }) }
  finally { clearTimeout(t) }
}

interface ManifestJson {
  generated_at?: string
  files?: Record<string, { bytes?: number; sha256?: string }>
}

/**
 * What the tile host serves for one country: the manifest's entry per file
 * and a HEAD per file (size + Last-Modified as stored). Fixed base URL and
 * a strict file-name pattern, so nothing user-supplied reaches the URL.
 */
async function tileHostFiles(cc: string, expected: string[]) {
  if (!TILES_BASE_URL) return { configured: false as const }
  let manifest: ManifestJson | null = null
  let manifestError: string | null = null
  try {
    const res = await fetchWithTimeout(`${TILES_BASE_URL}/manifest.json`, {})
    if (res.ok) manifest = await res.json() as ManifestJson
    else manifestError = `manifest.json: HTTP ${res.status}`
  } catch (e) {
    manifestError = `manifest.json: ${(e as Error).name === 'AbortError' ? 'timeout' : 'unreachable'}`
  }

  // The country's files, including the next- archive twins (see ARCHIVE_TWIN_PREFIX in @open-vfr/shared/tileManifest).
  const listed = Object.keys(manifest?.files ?? {}).filter(n => n.startsWith(`${cc}-`) || n.startsWith(`${ARCHIVE_TWIN_PREFIX}${cc}-`))
  const names = [...new Set([...expected, ...listed])].filter(n => SAFE_FILE.test(n)).sort()
  const stamp = Date.now()

  const items = await Promise.all(names.map(async name => {
    const m = manifest?.files?.[name]
    let status: number | null = null
    let bytes: number | null = null
    let lastModified: string | null = null
    let error: string | null = null
    try {
      // Unique query: skip any edge-cached copy, ask the bucket itself.
      // identity: a compressed answer has no Content-Length (stored size).
      const res = await fetchWithTimeout(`${TILES_BASE_URL}/${name}?admin-check=${stamp}`,
        { method: 'HEAD', headers: { 'accept-encoding': 'identity' } })
      status = res.status
      const len = res.headers.get('content-length')
      bytes = len !== null && /^\d+$/.test(len) ? Number(len) : null
      const lm = res.headers.get('last-modified')
      lastModified = lm ? new Date(lm).toISOString() : null
    } catch (e) {
      error = (e as Error).name === 'AbortError' ? 'timeout' : 'unreachable'
    }
    return {
      name,
      expected: expected.includes(name),
      manifestBytes: typeof m?.bytes === 'number' ? m.bytes : null,
      manifestSha256: typeof m?.sha256 === 'string' ? m.sha256 : null,
      status, bytes, lastModified, error,
    }
  }))

  return {
    configured: true as const,
    baseUrl: TILES_BASE_URL,
    manifestGeneratedAt: manifest?.generated_at ?? null,
    manifestError,
    items,
  }
}

interface LoadRow { dataset: string; airac_cycle: string | null; loaded_at: Date; row_count: number }
interface RunRow {
  id: string; job: string; trigger: string; requested_by: string | null; requested_at: Date
  started_at: Date | null; finished_at: Date | null; status: string; message: string | null; log_tail: string | null
}

/**
 * The files the tile host should serve for one country. Archive names follow the loaded tile manifest like in the apps
 * (`next-<cc>-<kind>.pmtiles` when listed, see countryArchiveFile); a plain archive the manifest still lists next to
 * its next- twin is expected too (the release before the switch reads it). `listed` = the manifest's file names.
 * Exported for tests.
 */
export function expectedTileFiles(cc: string, listed: ReadonlySet<string>): string[] {
  // Terrain is published per country on purpose, and one day replaces hillshade: each is expected where it is listed, and
  // hillshade as long as there is no terrain.
  const terrain = terrainArchiveName(cc)
  const notPublishedYet = (d: { id: string; file: (cc: string) => string }) => (d.id === 'terrain' || d.id === 'summits') && !listed.has(d.file(cc))
  const replacedByTerrain = (d: { id: string }) => d.id === 'hillshade' && listed.has(terrain) && !listed.has(countryArchiveFile(cc, 'hillshade'))
  const out = DATASETS.filter(d => !notPublishedYet(d) && !replacedByTerrain(d)).map(d => d.file(cc))
  for (const d of DATASETS) {
    const plain = d.archive ? `${cc}-${d.archive}.pmtiles` : null
    if (plain && d.file(cc) !== plain && listed.has(plain)) out.push(plain)
  }
  return [...out, ...countryCuratedFiles(cc)]
}

/** Everything the admin UI shows for one country. */
export async function countryPipelineDetail(cc: string, registry: { enabled: boolean; ready: boolean }) {
  // Archive names depend on the manifest; unreachable = the last one known, or plain names.
  await tileManifestReady()
  const expected = expectedTileFiles(cc, new Set(Object.keys(getCachedTileManifest()?.files ?? {})))
  const [loads, runs, latest, files] = await Promise.all([
    pool.query<LoadRow>(
      `SELECT dataset, airac_cycle, loaded_at, row_count FROM data_loads WHERE country = $1`, [cc]),
    pool.query<RunRow>(`
      SELECT id, job, trigger, requested_by, requested_at, started_at, finished_at, status, message, NULL AS log_tail
      FROM pipeline_jobs WHERE country = $1 ORDER BY requested_at DESC LIMIT 30`, [cc]),
    // Latest run per job, with its log tail.
    pool.query<RunRow>(`
      SELECT DISTINCT ON (job) id, job, trigger, requested_by, requested_at, started_at, finished_at, status, message, log_tail
      FROM pipeline_jobs WHERE country = $1 ORDER BY job, requested_at DESC`, [cc]),
    tileHostFiles(cc, expected),
  ])

  const loadBy = new Map(loads.rows.map(r => [r.dataset, r]))
  const latestBy = new Map(latest.rows.map(r => [r.job, r]))
  const run = (r: RunRow) => ({
    id: Number(r.id), job: r.job, trigger: r.trigger, requestedBy: r.requested_by,
    requestedAt: r.requested_at, startedAt: r.started_at, finishedAt: r.finished_at,
    status: r.status, message: r.message, logTail: r.log_tail,
  })

  return {
    datasets: DATASETS.map(d => {
      const l = loadBy.get(d.id)
      return {
        id: d.id, file: d.file(cc), job: d.job,
        airacCycle: l?.airac_cycle ?? null, loadedAt: l?.loaded_at ?? null, rowCount: l?.row_count ?? null,
      }
    }),
    jobs: (Object.keys(PIPELINE_JOBS) as PipelineJob[]).map(id => {
      const def = PIPELINE_JOBS[id]
      const last = latestBy.get(id)
      return {
        id, label: def.label,
        // Shown before the run is queued (admin UI), for jobs whose result reaches pilots in a way worth a second look.
        confirm: 'confirm' in def ? def.confirm : null,
        // Same rule as POST .../jobs: refreshes need built data, a build needs an enabled country without it.
        allowed: registry.enabled && jobAppliesTo(id, cc) && (def.when === 'ready' ? registry.ready : !registry.ready),
        last: last ? run(last) : null,
      }
    }),
    runs: runs.rows.map(run),
    files,
  }
}

/** Queue a run. Returns the row id, or 'busy' if one is already queued/running. */
export async function queuePipelineJob(job: PipelineJob, cc: string, requestedBy: string): Promise<number | 'busy'> {
  try {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO pipeline_jobs (job, country, requested_by) VALUES ($1, $2, $3) RETURNING id`,
      [job, cc, requestedBy],
    )
    return Number(rows[0]!.id)
  } catch (e) {
    if ((e as { code?: string }).code === '23505') return 'busy'
    throw e
  }
}

/** Requests waiting for the pipeline, across all countries (abuse cap). */
export async function queuedCount(): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM pipeline_jobs WHERE status = 'queued'`)
  return rows[0]?.n ?? 0
}
