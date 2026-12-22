/**
 * Admin API -- /api/admin/*  (web admin UI at /admin).
 *
 * Security model (see AGENTS.md "Server API Security Baseline"):
 *   - AUTH: every route requires a valid session whose user has
 *     ba_user.role = 'admin' (set by hand in the DB; nothing here can grant
 *     it). Non-admins get 403.
 *   - SECOND FACTOR, one of two modes (a mailbox takeover alone is never enough):
 *       a) CF_ACCESS_TEAM_DOMAIN + CF_ACCESS_AUD set: every request needs a
 *          valid Cloudflare Access JWT whose email matches the admin
 *          (accessJwt.ts). Email-OTP sign-in is allowed.
 *       b) otherwise passkey-only: the admin needs >=1 registered passkey,
 *          and only a passkey sign-in creates a session for an admin account
 *          (adminSessionGuard.ts, called from auth.ts).
 *     Either way the session must be younger than ADMIN_MAX_SESSION_HOURS
 *     (default 12); older ones must sign in again.
 *   - ORIGIN: if ADMIN_APP_ORIGIN is set, a request carrying any other Origin
 *     is rejected, and writes must carry it. Unset = auth's trusted origins.
 *   - RATE LIMIT: per-admin sliding window (ADMIN_RATE_PER_MIN, default 120).
 *   - CSRF: state-changing methods additionally require an `Origin` header in
 *     the trusted-origins list (same list better-auth uses).
 *   - DATA: aggregate counts + account metadata from the ba_* tables only,
 *     plus in-memory aggregate counters of this process (external-API relay
 *     usage, app launches per build). No user content (routes, positions, flight logs) and no IP
 *     addresses are exposed; the openvfr_api role couldn't read user content anyway.
 *   - BANS: better-auth admin plugin (auth.api.banUser / unbanUser), called
 *     server-side; the plugin's own HTTP endpoints are not exposed.
 *   - Responses are `Cache-Control: no-store`.
 */

import { Hono, type MiddlewareHandler } from 'hono'
import { auth, TRUSTED_ORIGINS, ADMIN_APP_ORIGIN } from './auth.js'
import { ACCESS_CONFIG, createAccessVerifier } from './accessJwt.js'
import { pool } from './db.js'
import { adminSessionUsable } from './adminSessionGuard.js'
import { revokeAssistantTokens } from './assistantAccess.js'
import { invalidateCountries } from './countries.js'
import { EUROPEAN_REGIONS, isSupportedRegion } from '@open-vfr/shared/regions'
import { currentAiracCycle } from '@open-vfr/shared/airac'
import { countryPipelineDetail, countrySummaries, isPipelineJob, jobAppliesTo, PIPELINE_JOBS, queuePipelineJob, queuedCount } from './pipeline.js'
import { externalApiUsage } from './externalProxy.js'
import { RateLimiter, limitFromEnv } from './rateLimiter.js'
import { APP_PLATFORMS, envMinBuilds, isAppPlatform, MAX_BUILD, minBuildRows, parseBuild, seenBuilds, setMinBuild } from './appVersion.js'

const MAX_QUEUED_JOBS = 20

const MAX_SESSION_MS = limitFromEnv('ADMIN_MAX_SESSION_HOURS', 12) * 3_600_000
const verifyAccess = ACCESS_CONFIG ? createAccessVerifier(ACCESS_CONFIG) : null
if (ACCESS_CONFIG) console.log(`[admin] Cloudflare Access required (${ACCESS_CONFIG.issuer})`)

const RATE_PER_MIN = limitFromEnv('ADMIN_RATE_PER_MIN', 120)

const adminLimiter = new RateLimiter([{ windowMs: 60_000, max: RATE_PER_MIN }]) // keyed by admin user id
function rateLimited(userId: string): boolean {
  return adminLimiter.take(userId).waitS > 0
}

type AdminEnv = { Variables: { adminEmail: string; adminHeaders: Headers } }

const requireAdmin: MiddlewareHandler<AdminEnv> = async (c, next) => {
  c.header('Cache-Control', 'no-store')

  // Origin first, before any DB/session work. Browsers always send Origin on
  // cross-origin fetches, so this stops script on any other origin (e.g. the
  // main app, which shares the session cookie) at the server, not only via CORS.
  const origin = c.req.header('origin')
  const isWrite = c.req.method !== 'GET' && c.req.method !== 'HEAD'
  const allowed = ADMIN_APP_ORIGIN ? [ADMIN_APP_ORIGIN] : TRUSTED_ORIGINS
  if (origin ? !allowed.includes(origin) : isWrite) return c.json({ error: 'Bad origin' }, 403)

  const session = await auth.api.getSession({ headers: c.req.raw.headers })
  if (!session?.user) return c.json({ error: 'Unauthenticated' }, 401)
  const { id, email, role } = session.user as { id: string; email: string; role?: string | null }
  if (role !== 'admin') return c.json({ error: 'Forbidden' }, 403)
  // Before the second-factor checks (DB / JWKS work), so a flood is cheap to refuse.
  if (rateLimited(id)) return c.json({ error: 'Too many requests' }, 429)

  // Past this point the caller is a confirmed admin, so specific codes are
  // safe to return (the UI uses them to explain what to do).
  const created = new Date(session.session.createdAt).getTime()
  if (!(Date.now() - created < MAX_SESSION_MS)) {
    return c.json({ error: 'Admin session expired; sign in again with your passkey', code: 'reauth_required' }, 403)
  }
  if (verifyAccess) {
    const r = await verifyAccess(c.req.header('cf-access-jwt-assertion'), email)
    if (!r.ok) {
      console.warn(`[admin] Access check failed for ${email}: ${r.reason}`)
      return c.json({ error: 'Cloudflare Access login required for this account', code: 'access_required' }, 403)
    }
  } else {
    const pk = await pool.query('SELECT 1 FROM ba_passkey WHERE "userId" = $1 LIMIT 1', [id])
    if (!pk.rowCount) {
      return c.json({ error: 'Register a passkey on this account first', code: 'passkey_required' }, 403)
    }
    // The session itself must come from a passkey sign-in: one made by an email code before the role was granted would
    // otherwise pass on the strength of a passkey registered since.
    if (!adminSessionUsable((session.session as { signInMethod?: unknown }).signInMethod)) {
      return c.json({ error: 'Sign in again with your passkey', code: 'reauth_required' }, 403)
    }
  }

  c.set('adminEmail', email.toLowerCase())
  c.set('adminHeaders', c.req.raw.headers)
  await next()
}

export const admin = new Hono<AdminEnv>()
admin.use('*', requireAdmin)

// GET /api/admin/me -- lets the UI decide whether to render (200) or not.
admin.get('/me', (c) => c.json({ email: c.get('adminEmail'), mode: verifyAccess ? 'access' : 'passkey' }))

// GET /api/admin/overview -- KPIs + 30-day series.
admin.get('/overview', async (c) => {
  const [totals, signups, active] = await Promise.all([
    pool.query(`
      SELECT
        (SELECT count(*) FROM ba_user)::int                                                 AS users,
        (SELECT count(*) FROM ba_user WHERE "emailVerified")::int                           AS verified,
        (SELECT count(*) FROM ba_user WHERE "createdAt" > now() - interval '7 days')::int   AS new_7d,
        (SELECT count(*) FROM ba_user WHERE "createdAt" > now() - interval '30 days')::int  AS new_30d,
        (SELECT count(DISTINCT "userId") FROM ba_passkey)::int                              AS with_passkey,
        (SELECT count(*) FROM ba_session WHERE "expiresAt" > now())::int                    AS active_sessions,
        (SELECT count(DISTINCT "userId") FROM ba_session WHERE "updatedAt" > now() - interval '1 day')::int   AS active_1d,
        (SELECT count(DISTINCT "userId") FROM ba_session WHERE "updatedAt" > now() - interval '7 days')::int  AS active_7d,
        (SELECT count(DISTINCT "userId") FROM ba_session WHERE "updatedAt" > now() - interval '30 days')::int AS active_30d,
        (SELECT count(*) FROM ba_user WHERE banned)::int                                      AS banned
    `),
    pool.query(`
      SELECT to_char(d::date, 'YYYY-MM-DD') AS day, coalesce(n, 0)::int AS count
      FROM generate_series(current_date - 29, current_date, '1 day') d
      LEFT JOIN (SELECT "createdAt"::date AS day, count(*) AS n FROM ba_user GROUP BY 1) u ON u.day = d::date
      ORDER BY d
    `),
    pool.query(`
      SELECT to_char(d::date, 'YYYY-MM-DD') AS day, coalesce(n, 0)::int AS count
      FROM generate_series(current_date - 29, current_date, '1 day') d
      LEFT JOIN (SELECT "updatedAt"::date AS day, count(DISTINCT "userId") AS n FROM ba_session GROUP BY 1) s
        ON s.day = d::date
      ORDER BY d
    `),
  ])
  return c.json({ totals: totals.rows[0], signupsPerDay: signups.rows, activePerDay: active.rows })
})

// GET /api/admin/external-apis -- Open-Meteo / OpenTopoData relay usage
// against the shared free-tier budgets (externalProxy.ts). Counts only: no
// user ids, no IPs, no coordinates. In memory: resets when the api restarts.
admin.get('/external-apis', (c) => c.json({ upstreams: externalApiUsage() }))

const SORTS: Record<string, string> = {
  created:    'u."createdAt" DESC',
  lastActive: 'last_active DESC NULLS LAST',
  email:      'u.email ASC',
}

// GET /api/admin/users?q=&sort=created|lastActive|email&limit=&offset=
admin.get('/users', async (c) => {
  const q      = (c.req.query('q') ?? '').trim().toLowerCase().slice(0, 100)
  const order  = SORTS[c.req.query('sort') ?? 'created'] ?? SORTS['created']!
  const limit  = Math.min(Math.max(Number(c.req.query('limit')  ?? 50) | 0, 1), 200)
  const offset = Math.max(Number(c.req.query('offset') ?? 0) | 0, 0)
  const like   = `%${q.replace(/[\\%_]/g, m => '\\' + m)}%`

  const bannedOnly = c.req.query('banned') === '1'
  const { rows } = await pool.query(`
    SELECT u.id, u.email, u.name, u."emailVerified", u."createdAt",
           (SELECT count(*) FROM ba_passkey p WHERE p."userId" = u.id)::int                           AS passkeys,
           (SELECT count(*) FROM ba_session s WHERE s."userId" = u.id AND s."expiresAt" > now())::int AS sessions,
           (SELECT max(s."updatedAt") FROM ba_session s WHERE s."userId" = u.id)                      AS last_active,
           u.banned, u.role,
           count(*) OVER ()::int                                                                      AS total
    FROM ba_user u
    WHERE ($1 = '' OR lower(u.email) LIKE $2 OR lower(u.name) LIKE $2)
      AND (NOT $5::boolean OR u.banned)
    ORDER BY ${order}
    LIMIT $3 OFFSET $4
  `, [q, like, limit, offset, bannedOnly])

  return c.json({
    total: rows[0]?.total ?? 0,
    users: rows.map(r => ({
      id: r.id, email: r.email, name: r.name, emailVerified: r.emailVerified,
      createdAt: r.createdAt, passkeys: r.passkeys, sessions: r.sessions,
      lastActive: r.last_active, banned: r.banned, isAdmin: r.role === 'admin',
    })),
  })
})

// GET /api/admin/users/:id -- account detail: sessions (no IPs) + passkeys.
admin.get('/users/:id', async (c) => {
  const id = c.req.param('id')
  const user = await pool.query(
    `SELECT id, email, name, "emailVerified", "createdAt", "updatedAt", role, banned, "banReason", "banExpires"
     FROM ba_user WHERE id = $1`, [id])
  const u = user.rows[0]
  if (!u) return c.json({ error: 'Not found' }, 404)
  const [sessions, passkeys] = await Promise.all([
    pool.query(`SELECT id, "createdAt", "updatedAt", "expiresAt", "userAgent"
                FROM ba_session WHERE "userId" = $1 ORDER BY "updatedAt" DESC LIMIT 50`, [id]),
    pool.query(`SELECT id, name, "deviceType", "backedUp", "createdAt"
                FROM ba_passkey WHERE "userId" = $1 ORDER BY "createdAt" DESC`, [id])
  ])
  return c.json({
    user: { ...u, isAdmin: u.role === 'admin' },
    sessions: sessions.rows, passkeys: passkeys.rows,
  })
})

// POST /api/admin/users/:id/ban { reason?, days? } -- ban (revokes all sessions;
// blocks sign-in until unbanned or expiry). `days` omitted = permanent.
admin.post('/users/:id/ban', async (c) => {
  const id   = c.req.param('id')
  const body = await c.req.json().catch(() => null) as { reason?: unknown; days?: unknown } | null
  const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 500) : ''
  const days   = typeof body?.days === 'number' && body.days > 0 && body.days <= 3650 ? body.days : undefined

  const target = await pool.query('SELECT email, role FROM ba_user WHERE id = $1', [id])
  if (!target.rows[0]) return c.json({ error: 'Not found' }, 404)
  if (target.rows[0].role === 'admin') return c.json({ error: 'Admins cannot be banned' }, 400)

  await auth.api.banUser({
    headers: c.get('adminHeaders'),
    body: { userId: id, banReason: reason || undefined, banExpiresIn: days ? days * 86400 : undefined },
  })
  // An assistant's tokens outlive sessions: end them too (the /mcp handler also refuses banned users).
  await revokeAssistantTokens((sql, params) => pool.query(sql, params), id)
  console.log(`[admin] ${c.get('adminEmail')} banned ${target.rows[0].email}${days ? ` for ${days}d` : ''}`)
  return c.json({ ok: true })
})

// POST /api/admin/users/:id/unban
admin.post('/users/:id/unban', async (c) => {
  const id = c.req.param('id')
  await auth.api.unbanUser({ headers: c.get('adminHeaders'), body: { userId: id } })
  console.log(`[admin] ${c.get('adminEmail')} unbanned user ${id}`)
  return c.json({ ok: true })
})

type RegistryRow = {
  code: string; enabled: boolean; enabled_at: Date | null; tiles_ready_at: Date | null; last_error: string | null
}

function registryJson(code: string, name: string, r: RegistryRow | undefined) {
  return {
    code, name,
    enabled:      r?.enabled ?? false,
    enabledAt:    r?.enabled_at ?? null,
    tilesReadyAt: r?.tiles_ready_at ?? null,
    lastError:    r?.last_error ?? null,
    available:    !!r?.enabled && !!r.tiles_ready_at,
  }
}

// GET /api/admin/countries -- every supported country with its registry
// state (see db/migrations/20261001000000_countries.sql) and a data summary:
// oldest AIRAC cycle among its aviation datasets, oldest dataset load, and
// pipeline jobs queued/running or whose latest run failed. `available` is
// what clients see: enabled AND built by the data pipeline.
admin.get('/countries', async (c) => {
  const [{ rows }, summary] = await Promise.all([
    pool.query<RegistryRow>('SELECT code, enabled, enabled_at, tiles_ready_at, last_error FROM countries'),
    countrySummaries(),
  ])
  const byCode = new Map(rows.map(r => [r.code.trim(), r]))
  return c.json({
    currentAirac: currentAiracCycle(),
    // Only countries openflightmaps publishes data for (SUPPORTED_REGION_CODES).
    countries: EUROPEAN_REGIONS.filter(({ code }) => isSupportedRegion(code)).map(({ code, name }) => {
      const s = summary.get(code)
      return {
        ...registryJson(code, name, byCode.get(code)),
        airacCycle:     s?.airacCycle ?? null,
        oldestLoadAt:   s?.oldestLoadAt ?? null,
        datasetsLoaded: s?.datasetsLoaded ?? 0,
        activeJobs:     s?.activeJobs ?? 0,
        failedJobs:     s?.failedJobs ?? 0,
      }
    }),
  })
})

// GET /api/admin/countries/:code -- one country's data in detail: per-dataset
// loads (AIRAC cycle, last success, rows), pipeline jobs (latest run with log
// tail, whether a run may be requested), recent runs, and the files the tile
// host serves (manifest entry + HEAD: size, Last-Modified). Pipeline output
// only; no user data.
admin.get('/countries/:code', async (c) => {
  const code = c.req.param('code').toLowerCase()
  if (!isSupportedRegion(code)) return c.json({ error: 'Unsupported country (no openflightmaps data)' }, 404)
  const name = EUROPEAN_REGIONS.find(r => r.code === code)?.name ?? code
  const { rows } = await pool.query<RegistryRow>(
    'SELECT code, enabled, enabled_at, tiles_ready_at, last_error FROM countries WHERE code = $1', [code])
  const reg = registryJson(code, name, rows[0])
  const detail = await countryPipelineDetail(code, { enabled: reg.enabled, ready: !!reg.tilesReadyAt })
  return c.json({ ...reg, currentAirac: currentAiracCycle(), ...detail })
})

// POST /api/admin/countries/:code/jobs { job } -- ask the data pipeline to run
// one job for this country now (e.g. retry a failed AIRAC update). Only
// queues a row in pipeline_jobs; the pipeline picks it up (one at a time) and
// records the result. Refresh jobs need a country with built data; 'build'
// needs an enabled country without it. One queued-or-running run per
// (job, country) -- a second request gets 409 -- and at most MAX_QUEUED_JOBS
// waiting overall. Auth + per-admin rate limit come from requireAdmin.
admin.post('/countries/:code/jobs', async (c) => {
  const code = c.req.param('code').toLowerCase()
  if (!isSupportedRegion(code)) return c.json({ error: 'Unsupported country (no openflightmaps data)' }, 404)
  const body = await c.req.json().catch(() => null) as { job?: unknown } | null
  const job = body?.job
  if (!isPipelineJob(job)) return c.json({ error: `Body must be { job: ${Object.keys(PIPELINE_JOBS).join(' | ')} }` }, 400)

  const { rows } = await pool.query<{ enabled: boolean; tiles_ready_at: Date | null }>(
    'SELECT enabled, tiles_ready_at FROM countries WHERE code = $1', [code])
  const r = rows[0]
  if (!r?.enabled) return c.json({ error: 'Country is not enabled' }, 409)
  if (!jobAppliesTo(job, code)) return c.json({ error: 'This job has no data source for this country' }, 409)
  const ready = !!r.tiles_ready_at
  if (PIPELINE_JOBS[job].when === 'ready' && !ready) return c.json({ error: 'Country has no built data yet; request a full build instead' }, 409)
  if (PIPELINE_JOBS[job].when === 'pending' && ready) return c.json({ error: 'Country is already built; request individual refreshes instead' }, 409)

  if (await queuedCount() >= MAX_QUEUED_JOBS) return c.json({ error: 'Too many runs waiting; try again later' }, 429)
  const id = await queuePipelineJob(job, code, c.get('adminEmail'))
  if (id === 'busy') return c.json({ error: 'This job is already queued or running for this country' }, 409)
  console.log(`[admin] ${c.get('adminEmail')} queued pipeline job ${job} for ${code} (#${id})`)
  return c.json({ ok: true, id })
})

// POST /api/admin/countries/:code { enabled: boolean } -- enable/disable a
// country. Enabling a country without data queues it for the pipeline's
// next backfill run (it becomes available once tiles_ready_at is set);
// re-enabling one whose data still exists makes it available at once.
admin.post('/countries/:code', async (c) => {
  const code = c.req.param('code').toLowerCase()
  if (!isSupportedRegion(code)) return c.json({ error: 'Unsupported country (no openflightmaps data)' }, 404)
  const body = await c.req.json().catch(() => null) as { enabled?: unknown } | null
  if (typeof body?.enabled !== 'boolean') return c.json({ error: 'Body must be { enabled: boolean }' }, 400)
  await pool.query(`
    INSERT INTO countries (code, enabled, enabled_at, updated_at)
    VALUES ($1, $2, CASE WHEN $2 THEN now() END, now())
    ON CONFLICT (code) DO UPDATE SET
      enabled    = EXCLUDED.enabled,
      enabled_at = CASE WHEN EXCLUDED.enabled AND NOT countries.enabled THEN now() ELSE countries.enabled_at END,
      updated_at = now()
  `, [code, body.enabled])
  invalidateCountries()
  console.log(`[admin] ${c.get('adminEmail')} ${body.enabled ? 'enabled' : 'disabled'} country ${code}`)
  return c.json({ ok: true })
})

// GET /api/admin/app-versions -- minimum native app build per platform (the
// force-update gate behind /api/version) and the builds seen launching since
// the api started (counts only; reported by the apps themselves, unauthenticated).
admin.get('/app-versions', async (c) => {
  const rows = await minBuildRows()
  const env = envMinBuilds()
  const platforms = Object.fromEntries(APP_PLATFORMS.map((p) => {
    const row = rows?.find((r) => r.platform === p)
    return [p, row
      ? { minBuild: row.minBuild, source: 'dashboard', updatedAt: row.updatedAt, updatedBy: row.updatedBy, envDefault: env[p] }
      : { minBuild: env[p], source: 'env', updatedAt: null, updatedBy: null, envDefault: env[p] }]
  }))
  return c.json({ platforms, stored: rows !== null, seen: seenBuilds() })
})

// POST /api/admin/app-versions { platform: 'android' | 'ios', minBuild: number }
// -- set the minimum build. Apps below it are blocked within about a minute
// (api cache) at their next launch or return to the foreground.
admin.post('/app-versions', async (c) => {
  const body = await c.req.json().catch(() => null) as { platform?: unknown; minBuild?: unknown } | null
  const minBuild = typeof body?.minBuild === 'number' ? parseBuild(body.minBuild) : null
  if (!isAppPlatform(body?.platform) || minBuild === null) {
    return c.json({ error: `Body must be { platform: 'android' | 'ios', minBuild: whole number 0-${MAX_BUILD} }` }, 400)
  }
  await setMinBuild(body.platform, minBuild, c.get('adminEmail'))
  console.log(`[admin] ${c.get('adminEmail')} set minimum ${body.platform} build to ${minBuild}`)
  return c.json({ ok: true })
})
