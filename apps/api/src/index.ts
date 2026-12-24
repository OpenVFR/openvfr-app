/**
 * open-vfr API server — Hono + Node.js
 *
 * Single endpoint: POST /api/poh-extract  →  text/event-stream (SSE)
 *
 * Flow:
 *   1. Receive PDF via multipart/form-data (field: "file")
 *   2. Write to a temp file, upload to Azure OpenAI Files API (purpose: user_data)
 *   3. SSE: {"stage":"uploading"}
 *   4. Poll until file.status === "processed"
 *   5. SSE: {"stage":"processing"}
 *   6. Call responses.create with the file_id
 *   7. SSE: {"stage":"extracting"}
 *   8. Parse JSON from output_text, stream result
 *   9. SSE: {"result":{...}}  or  {"error":"...","retryAfterSeconds?:N}
 *  10. Always clean up: delete temp file + remote file
 *
 * Required env vars:
 *   AZURE_OPENAI_ENDPOINT    e.g. https://<your-resource>.services.ai.azure.com/
 *   AZURE_OPENAI_API_KEY     Azure AI Services key
 *   AZURE_OPENAI_DEPLOYMENT  Deployment name (e.g. gpt-4o)
 * PORT defaults to 5200.
 */

// First: adds the tile host key to fetches of TILES_BASE_URL (see the file).
import './tileKeyFetch'
import { serve } from '@hono/node-server'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { streamSSE } from 'hono/streaming'
import { POH_CATEGORIES } from '@open-vfr/shared/pohImport'
import OpenAI, { toFile } from 'openai'
import { writeFileSync, createReadStream, unlinkSync } from 'node:fs'
import { trafficConfig, registerClient, startTrafficPoller, getFreshBatch, touchActivity } from './traffic'
import { startOgnRelay } from './ognTraffic'
import { startNotamPoller, getNotamsForIcao, getRegionalNotams, getAerodromeNotamTexts, notamReadiness, notamTimeOf } from './notam'
import { parseRegionsParam } from '@open-vfr/shared/notamRegionScope'
import { parseCellsParam } from '@open-vfr/shared/trafficCells'
import { DEFAULT_REGION_CODES } from '@open-vfr/shared/regions'
import { getAvailableCountries } from './countries'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { auth, isReviewAccountEmail, ASSISTANT_MCP, ASSISTANT_UI_ALL, MCP_RESOURCE, SCOPE_BRIEFING, SCOPE_ROUTES, SCOPE_ROUTES_WRITE, SCOPE_AIRCRAFT_WRITE, SCOPE_LOGS, APP_ORIGIN } from './auth'
import { upsertUserAircraft, upsertUserRoute, userPlaces, upsertUserPlace, userFlightSummaries, mintPostgrestJwt } from './briefingData'
import { createMcpEndpoint } from './mcp'
import { createAssistantAccess, assistantClientName, cleanupAssistantTables, type Query } from './assistantAccess'
import { admin } from './admin'
import { assertAuthenticatedRoleExists } from './pgRoles'
import { pool as dbPool } from './db'
import { effectiveMinBuilds, isAppPlatform, minBuildRows, MIN_VERSION, parseBuild, parseVersionName, recordLaunch } from './appVersion'
import { mountExternalProxies, proxyForUser } from './externalProxy'
import { createDemElevation, parseDemSources } from './demElevation'
import { tileManifestReady } from './tileManifestSync'
import { createWxGrid, parseWxGridSources } from './wxGrid'
import { RateLimiter, limitFromEnv } from './rateLimiter'
import { pohUsageLine } from './pohUsage'
import { PohGuards, pohGuardConfigFromEnv, countPdfPages } from './pohGuards'
import { BodyTooLarge, BodyTimedOut, readLimitedFormData, looksLikePdf } from './upload'
import { createWeatherCache, type WxUpstreamResult } from './weatherCache'
import { chartDocumentRoutes } from './chartDocuments'
import { createBriefingService, parseRouteInput, parseDepartureTime, BriefingInputError, currentBriefingUser, type WeatherFor } from './briefingService'
import { setOpenMeteoFetch } from '@open-vfr/shared/openMeteo'
import { briefingText } from './briefing'
import { demRouteTerrain } from './routeTerrain'

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
const AZURE_ENDPOINT   = process.env['AZURE_OPENAI_ENDPOINT']   ?? ''
const AZURE_API_KEY    = process.env['AZURE_OPENAI_API_KEY']    ?? ''
const AZURE_DEPLOYMENT = process.env['AZURE_OPENAI_DEPLOYMENT'] ?? 'gpt-4o'
const PORT             = Number(process.env['PORT'] ?? 5200)
const MAX_FILE_MB      = 50
/** Whole multipart request for /api/poh-extract: the file plus form overhead. */
const POH_BODY_LIMIT   = (MAX_FILE_MB + 1) * 1024 * 1024
/** Every other /api/* request carries small JSON (auth, admin) or nothing. */
const API_BODY_LIMIT   = 1024 * 1024
/** The whole POH upload must arrive within this; a slower sender is cut off and its upload slot freed. */
const POH_BODY_DEADLINE_MS = 60_000

// ---------------------------------------------------------------------------
// System prompt
// ---------------------------------------------------------------------------
const SYSTEM_PROMPT = `You are an expert in extracting information from Pilot Operating Handbooks (POH) for use in creating aircraft profiles in EFB / VFR apps.

Search the ENTIRE attached PDF thoroughly — including all tables, performance charts, limitations sections, and appendices — to find the values below.

ACCURACY RULE: Only include a value if you found it explicitly stated in the document. Do not invent numbers. However, DO include values even if the label wording differs from below — use the equivalent data. Do not substitute a value from a DIFFERENT concept just because the wording sounds similar (e.g. a pre-flight/take-off minimum fuel requirement is NOT the same thing as a post-flight/landing fuel reserve — confirm which one the document is actually describing before assigning it to a field, and omit the field if unsure).

Return ONLY a raw JSON object with any of these keys you found (omit keys not found):

- "name": aircraft model name (string, e.g. "Cessna 172S Skyhawk")
- "icaoType": ICAO type designator (string, e.g. "C172", "GYRO", "GLID")
- "category": what kind of aircraft this is, exactly one of ${Object.keys(POH_CATEGORIES).map(c => `"${c}"`).join(', ')}: ${Object.entries(POH_CATEGORIES).map(([c, d]) => `${c} = ${d}`).join('; ')}. Choose the most specific one that fits (a gyroplane is "GYRO", not "SEP"; a helicopter is "HELI").
- "cruiseAltFt": typical cruise / operating altitude in feet — look for VH, cruise altitude, normal operating altitude. Convert from metres (×3.281) if needed.
- "cruiseIas": typical cruise IAS in knots — look for VH, cruise speed, normal cruise, recommended cruise. Convert from km/h (×0.5400) or mph (×0.8690).
- "fuelBurnLhr": cruise fuel consumption in L/hr — look for fuel flow, consumption at cruise power. Convert from US gal/hr (×3.785) or UK gal/hr (×4.546).
- "maxFuelL": total USABLE fuel capacity in litres for the STANDARD (non-optional) tank — total capacity minus unusable fuel. If only total capacity and unusable fuel are given, compute usable = total − unusable. Use the standard tank, not optional/auxiliary tanks. Convert from US gal (×3.785) or UK gal (×4.546).
- "taxiFuelL": taxi / engine warmup fuel in litres — look for ground run, taxi allowance, warm-up fuel.
- "landingFuelL": fixed fuel reserve that must remain in the tank AT LANDING/AFTER the flight, in litres — look for "final reserve", "landing reserve", "minimum fuel at destination", "reserve fuel", VFR reserve, 45-minute reserve. Convert from US gal (×3.785) or UK gal (×4.546).
  DO NOT confuse this with a pre-flight/take-off minimum fuel requirement (e.g. "minimum fuel for take-off", "minimum fuel quantity before flight", a pre-flight checklist minimum, or a fuel-gauge placard minimum). Those specify how much fuel must be aboard BEFORE departure — a completely different concept from a reserve that must remain AFTER landing. If the document only states a pre-flight/take-off minimum and never explicitly states a post-flight/landing reserve, omit this key entirely rather than reusing the take-off number.
- "serviceCeilingFt": service ceiling or maximum operating altitude in feet. Convert from metres (×3.281).
- "rocSlFpm": best rate of climb at sea level in fpm — look for Vy climb rate, ROC, rate of climb. Convert from m/s (×197) or m/min (×3.281).
- "rocCeilingFpm": rate of climb at the service ceiling in fpm — the value the document gives, or the rate by which it defines the service ceiling (often 100 fpm); omit it otherwise.
- "climbIas": best rate of climb speed (Vy) in knots. Convert from km/h (×0.5400) or mph (×0.8690).
- "climbFuelLhr": fuel burn during climb at sea level in L/hr. Convert as above.
- "climbFuelCeilingLhr": fuel burn during climb near the service ceiling in L/hr; omit it if the document gives only one climb fuel flow.
- "unusableFuelL": unusable fuel in litres for the standard tank(s). Convert from US gal (×3.785) or UK gal (×4.546).
- "descentFpm": typical descent rate in fpm, positive value. Convert from m/s (×197) or m/min (×3.281).
- "descentIas": typical descent IAS in knots. Convert from km/h or mph.
- "descentFuelLhr": fuel burn during descent in L/hr.
- "bestGlideIas": best glide speed in knots (gliders / TMG / autogyros only). Convert if needed.
- "glideRatio": best glide ratio as a number e.g. 30 for 30:1 (gliders / TMG / autogyros only).
- "maxCrosswindKts": maximum demonstrated crosswind velocity in knots. Convert from km/h (×0.5400) or m/s (×1.944).
- "takeoffDist50ftM": take-off distance over a 50 ft (15 m) obstacle in metres, at maximum take-off mass, sea level, standard temperature, paved dry runway, no wind. Convert from feet (×0.3048).
- "landingDist50ftM": landing distance from 50 ft (15 m) in metres, same conditions. Convert from feet (×0.3048).
- "vs0Kts", "vs1Kts", "vxKts", "vfeKts", "vaKts", "vnoKts", "vneKts": the V-speeds in knots IAS (Vs0 stall with full flaps, Vs1 stall clean, Vx best angle of climb, Vfe max flap extended, Va manoeuvring at max mass, Vno max structural cruising, Vne never exceed).
- "fuelTypes": array of the fuel grades the engine is approved for, using only these codes: "AVGAS100LL", "AVGAS_UL91", "MOGAS" (motor gasoline / unleaded car fuel), "JETA1" (also for diesel engines). Put the grade the document recommends first.
- "takeoffSpeedKts": speed at which the aircraft leaves the ground in knots — look for rotation speed (VR), lift-off speed (VLOF) or normal take-off speed. Convert from km/h (×0.5400) or mph (×0.8690).

Output ONLY the JSON object. No markdown, no explanation, no code fences.`

// ---------------------------------------------------------------------------
// OpenAI client pointed at the AI Foundry project-scoped /v1 endpoint.
// This endpoint is OpenAI-API-compatible — it does NOT accept api-version.
// Auth via "api-key" header (same key as Azure AI Services).
// ---------------------------------------------------------------------------
let openai: OpenAI | null = null
if (AZURE_ENDPOINT && AZURE_API_KEY) {
  const baseURL = AZURE_ENDPOINT.replace(/\/$/, '') + '/openai/v1'
  openai = new OpenAI({
    baseURL,
    apiKey: AZURE_API_KEY,
    defaultHeaders: { 'api-key': AZURE_API_KEY },
  })
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------
const app = new Hono()

// Request body cap for every /api/* route, enforced before any handler reads
// the body (Content-Length up front, chunked bodies while streaming), so a
// client can't make the server buffer an arbitrarily large body. POH upload
// has its own larger cap, applied only after its auth check (see below), so
// an anonymous caller can't make it buffer 50 MB either.
const apiBodyLimit = bodyLimit({
  maxSize: API_BODY_LIMIT,
  onError: (c) => c.json({ error: 'Request body too large.' }, 413),
})
app.use('/api/*', async (c, next) => {
  if (c.req.path === '/api/poh-extract') return next()
  return apiBodyLimit(c, next)
})

app.get('/health', (c) => c.json({ ok: true }))

// ---------------------------------------------------------------------------
// /api/version — force-update gate
//
// The native app checks this on launch and when it returns to the foreground
// (apps/native/src/hooks/useForceUpdate.ts). Below its platform's `minBuild`
// (or `minVersion`) it shows a blocking "Update required" page; on Android
// the Play immediate-update flow is offered first.
//
// Raise the minimum build (admin dashboard, "App versions") in the same
// deploy that ships a backend change old app builds can no longer talk to.
// This endpoint cannot know that on its own. See appVersion.ts.
//
// `?platform=android&build=57&version=0.22.56` (sent by the app) is counted per build in
// memory for the dashboard; anything else in those parameters is ignored.
// ---------------------------------------------------------------------------
app.get('/api/version', async (c) => {
  const platform = c.req.query('platform')
  const build = parseBuild(c.req.query('build'))
  if (isAppPlatform(platform) && build !== null) recordLaunch(platform, build, Date.now(), parseVersionName(c.req.query('version')))
  c.header('Cache-Control', 'no-store')
  return c.json({
    minVersion: MIN_VERSION,
    minBuild: effectiveMinBuilds(await minBuildRows()),
  })
})

// ---------------------------------------------------------------------------
// /.well-known — required for native passkeys
//
// SUPERSEDED when the WebAuthn RP ID is a domain this API doesn't serve
// (the usual multi-subdomain layout: RP ID = registrable apex, API on
// api.<apex>, app on app.<apex>). iOS/Android fetch these two files from
// https://<rpID>/.well-known/ and never from this API; whatever static
// site sits on the apex must serve them instead (build-time generation
// from the same env vars). These handlers are left in place harmlessly as
// a reference implementation / fallback for a deployment that serves this
// API on the RP ID host itself.
//
// iOS: apple-app-site-association tells the OS that this domain is associated
//   with the app's bundle ID so the platform authenticator accepts passkey
//   assertions from it.  Set APPLE_TEAM_ID in .env.prod.
//
// Android: assetlinks.json associates the domain with your APK signing cert.
//   Set ANDROID_PACKAGE and ANDROID_SHA256_FINGERPRINT in .env.prod.
//   Get the fingerprint with:
//     keytool -list -v -keystore release.keystore
//   or from Play Console → Setup → App integrity → SHA-256 certificate fingerprint.
// ---------------------------------------------------------------------------
// Unconfigured = 404, not a placeholder file: a well-formed association with
// a fake team id / fingerprint looks valid to the OS and fails confusingly.
app.get('/.well-known/apple-app-site-association', (c) => {
  const teamId = process.env['APPLE_TEAM_ID']?.trim()
  const bundle = process.env['IOS_BUNDLE_ID']?.trim() || 'org.openvfr.app'
  if (!teamId) return c.json({ error: 'Not found' }, 404)
  return c.json({
    webcredentials: {
      apps: [`${teamId}.${bundle}`],
    },
  })
})

app.get('/.well-known/assetlinks.json', (c) => {
  const pkg          = process.env['ANDROID_PACKAGE']?.trim() || 'org.openvfr.app'
  // Comma-separated: one per signing cert (Play App Signing key, upload key).
  const fingerprints = (process.env['ANDROID_SHA256_FINGERPRINT'] ?? '')
    .split(',').map((f) => f.trim()).filter(Boolean)
  if (fingerprints.length === 0) return c.json({ error: 'Not found' }, 404)
  return c.json([{
    relation: [
      'delegate_permission/common.handle_all_urls',
      'delegate_permission/common.get_login_creds',
    ],
    target: {
      namespace:               'android_app',
      package_name:            pkg,
      sha256_cert_fingerprints: fingerprints,
    },
  }])
})

// ---------------------------------------------------------------------------
// Auth token endpoint — issues a short-lived PostgREST JWT.
// Must be registered BEFORE the catch-all /api/auth/* handler.
// ---------------------------------------------------------------------------
app.get('/api/auth/token', async (c) => {
  const session = await auth.api.getSession({ headers: c.req.raw.headers })
  if (!session?.user) return c.json({ error: 'Unauthenticated' }, 401)

  // Short-lived: PostgREST can't see a ban, sign-out or account deletion, so
  // this lifetime is how long such a token keeps working. Clients refetch
  // shortly before expiresAt.
  const { jwt, expiresAt: exp } = mintPostgrestJwt({ id: session.user.id, email: session.user.email }, 15 * 60)
  return c.json({ jwt, expiresAt: exp })
})

// Per-account capability flags for the UIs. Before the /api/auth/* catch-all.
app.get('/api/auth/account-flags', async (c) => {
  const session = await auth.api.getSession({ headers: c.req.raw.headers })
  if (!session?.user) return c.json({ error: 'Unauthenticated' }, 401)
  return c.json({
    passkeyAllowed: !isReviewAccountEmail(session.user.email),
    // The built-in POH extractor (a cloud model the server is configured with); the endpoint itself needs this same session.
    pohExtract: openai !== null,
    // Assistant connection: the MCP endpoint URL to paste into an assistant, when the server offers it.
    assistantMcpUrl: ASSISTANT_MCP && (ASSISTANT_UI_ALL || (session.user as { role?: string | null }).role === 'admin') ? MCP_RESOURCE : null,
  })
})

// ---------------------------------------------------------------------------
// better-auth — catch-all for all /api/auth/* routes.
// Registered after /api/auth/token so that endpoint takes priority.
// ---------------------------------------------------------------------------
// better-auth's admin-plugin endpoints (incl. user impersonation) are never
// exposed over HTTP; /api/admin calls them server-side. Must precede the catch-all.
app.all('/api/auth/admin/*', (c) => c.json({ error: 'Not found' }, 404))

app.all('/api/auth/*', (c) => auth.handler(c.req.raw))

// Admin API (/api/admin/*) -- own auth (role 'admin'), rate limit and Origin
// check; see admin.ts.
app.route('/api/admin', admin)

// ---------------------------------------------------------------------------
// Shared auth guard — the native app requires login, so every /api/* data
// endpoint (aviation data, weather, NOTAM, traffic, POH) requires a valid
// session. Only /health and /.well-known/* (platform verification) and the
// /api/auth/* routes themselves stay open. Works uniformly for native
// (Authorization bearer header, via the `bearer` better-auth plugin) and web
// (session cookie).
// ---------------------------------------------------------------------------
async function requireSession(c: import('hono').Context): Promise<{ id: string; role?: string | null } | null> {
  const session = await auth.api.getSession({ headers: c.req.raw.headers })
  return session?.user ?? null     // `role` comes from the admin plugin (ba_user.role)
}

// Official chart documents (experimental): auth + per-user rate limit +
// host allow-list; disabled unless CHART_DOCUMENT_HOSTS is set. See
// chartDocuments.ts for the full checklist.
app.route('/api/charts', chartDocumentRoutes({ requireUser: requireSession }))

// ---------------------------------------------------------------------------
// POH extraction guards. Every call sends a whole PDF to a paid model in one request, so cost is bounded here and not
// only by the deployment's capacity: per-user hourly/daily limits, a daily limit over ALL users (sign-up is open),
// a cap on extractions running at once, a page limit per PDF and a cap on answer tokens. See ./pohGuards.
// In memory (one api instance); a restart resets the counters.
// ---------------------------------------------------------------------------
const pohGuards = new PohGuards(pohGuardConfigFromEnv())

const HOUR_MS = 60 * 60 * 1000
const DAY_MS  = 24 * HOUR_MS

function pohLimitResponse(c: import('hono').Context, r: { status: 429 | 503, retryAfterSeconds: number, reason: string }): Response {
  c.header('Retry-After', String(r.retryAfterSeconds))
  const wait = r.retryAfterSeconds >= 120 ? `${Math.ceil(r.retryAfterSeconds / 60)} min` : `${r.retryAfterSeconds} s`
  return c.json({ error: `${r.reason} Try again in ${wait}.`, retryAfterSeconds: r.retryAfterSeconds }, r.status)
}

app.post('/api/poh-extract', async (c) => {
  // ── Require an authenticated session — every call costs real money via
  // Azure OpenAI, this endpoint must never be reachable anonymously.
  const session = await auth.api.getSession({ headers: c.req.raw.headers })
  if (!session?.user) {
    return c.json({ error: 'Authentication required.' }, 401)
  }

  // Not configured: the env var names are for the operator (startup warning), not for the pilot reading this.
  if (!openai) {
    return c.json({ error: 'POH extraction is not available on this server.' }, 503)
  }

  const early = pohGuards.precheck(session.user.id)
  if (!early.allowed) return pohLimitResponse(c, early)

  // A place to read the body, before reading it (see PohGuards.tryUpload); given back in the finally, whatever
  // the way out, so no early return can leak it and lock the account out of uploads.
  const upload = pohGuards.tryUpload(session.user.id)
  if (!upload.allowed) return pohLimitResponse(c, upload)

  // ── Parse multipart body (size-capped while streaming, and within a deadline) ──
  let file: FormDataEntryValue | null
  let bytes: Uint8Array = new Uint8Array(0)
  try {
    const body = await readLimitedFormData(c.req.raw, POH_BODY_LIMIT, POH_BODY_DEADLINE_MS)
    file = body.get('file')
    if (file && typeof file !== 'string') {
      if (file.size > MAX_FILE_MB * 1024 * 1024) {
        return c.json({ error: `File is ${(file.size / (1024 * 1024)).toFixed(1)} MB — maximum is ${MAX_FILE_MB} MB.` }, 413)
      }
      bytes = new Uint8Array(await file.arrayBuffer())
    }
  } catch (err) {
    if (err instanceof BodyTooLarge) {
      return c.json({ error: `File too large — maximum is ${MAX_FILE_MB} MB.` }, 413)
    }
    if (err instanceof BodyTimedOut) {
      return c.json({ error: 'The upload took too long. Try again on a faster connection.' }, 408)
    }
    return c.json({ error: 'Failed to parse request body.' }, 400)
  } finally {
    upload.release()
  }

  if (!file || typeof file === 'string') {
    return c.json({ error: 'No PDF file uploaded. Send a "file" field in multipart/form-data.' }, 400)
  }

  const fileMb = file.size / (1024 * 1024)

  if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
    return c.json({ error: 'Only PDF files are accepted.' }, 400)
  }

  if (!looksLikePdf(bytes)) {
    return c.json({ error: 'Only PDF files are accepted.' }, 400)
  }

  // Pages bound the size of the model request far better than megabytes do (a scanned manual can be hundreds of pages
  // in 50 MB). Unknown (null: an unusual encoding) falls back to the size cap above. Not charged.
  const pages = countPdfPages(bytes)
  if (pages !== null && pages > pohGuards.config.maxPages) {
    return c.json({
      error: `This PDF has ${pages} pages; the limit is ${pohGuards.config.maxPages}. Upload only the pages with limitations, weight and balance, and performance.`,
    }, 413)
  }

  // A place among the running extractions first, then the charge (user and global, together): a refusal costs
  // nobody a quota, and a slot taken here is always given back in the finally of the stream below.
  const slot = pohGuards.tryAcquire()
  if (!slot.allowed) return pohLimitResponse(c, slot)
  const chargedAt = Date.now()
  const charge = pohGuards.charge(session.user.id, chargedAt)
  if (!charge.allowed) { slot.release(); return pohLimitResponse(c, charge) }

  const tmpPath = join(tmpdir(), `poh-${randomUUID()}.pdf`)
  try { writeFileSync(tmpPath, bytes) } catch (e) { slot.release(); throw e }
  const fileName = file.name

  // ── Stream SSE back to client ───────────────────────────────────────────
  return streamSSE(c, async (stream) => {
    let uploadedFileId: string | null = null

    try {
      // 1. Upload PDF to Files API
      await stream.writeSSE({ data: JSON.stringify({ stage: 'uploading' }) })
      const uploadedFile = await openai!.files.create({
        file: await toFile(createReadStream(tmpPath), fileName, { type: 'application/pdf' }),
        purpose: 'assistants',
      })
      uploadedFileId = uploadedFile.id
      console.log(`[poh-extract] Uploaded ${uploadedFileId} (${fileMb.toFixed(1)} MB)`)

      // 2. With purpose='assistants' files are processed synchronously — no polling needed.
      // Emit 'processing' stage for UI consistency then move straight to extraction.
      await stream.writeSSE({ data: JSON.stringify({ stage: 'processing' }) })

      // 3. Run the model
      await stream.writeSSE({ data: JSON.stringify({ stage: 'extracting' }) })
      // Reasoning-family models (o-series, some gpt-5.x variants) reject an
      // explicit `temperature` param outright (400) since it's fixed
      // internally. Rather than hardcode a fragile model-name allowlist,
      // try with temperature first and retry once without it on that
      // specific error.
      const buildRequest = (withTemperature: boolean) => ({
        model: AZURE_DEPLOYMENT,
        // The answer is one small JSON object; the cap stops a reasoning model from spending without bound.
        max_output_tokens: pohGuards.config.maxOutputTokens,
        ...(withTemperature ? { temperature: 0 } : {}),
        input: [
          {
            type: 'message' as const,
            role: 'user' as const,
            content: [
              {
                type: 'input_file' as const,
                file_id: uploadedFileId!,
              },
              {
                type: 'input_text' as const,
                text: SYSTEM_PROMPT + '\n\nExtract all performance data from the attached POH/AFM PDF now.',
              },
            ],
          },
        ],
      })

      let response
      const modelStart = Date.now()
      try {
        response = await openai!.responses.create(buildRequest(true))
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (msg.includes("'temperature' is not supported")) {
          console.log('[poh-extract] Model rejects temperature param — retrying without it')
          response = await openai!.responses.create(buildRequest(false))
        } else {
          throw err
        }
      }

      console.log(pohUsageLine(response.usage, fileMb, Date.now() - modelStart))

      // Extract output text — try SDK convenience property first, then walk the
      // output array manually (the project-scoped endpoint nests it differently).
      let rawText = response.output_text ?? ''
      if (!rawText) {
        for (const item of (response.output ?? [])) {
          const content = (item as { content?: Array<{ type: string; text?: string }> }).content ?? []
          for (const block of content) {
            if (block.type === 'output_text' && block.text) { rawText = block.text; break }
          }
          if (rawText) break
        }
      }
      console.log(`[poh-extract] Raw output (${rawText.length} chars): ${rawText.slice(0, 1000)}`)

      const cleaned = rawText
        .replace(/^```[a-z]*\n?/i, '')
        .replace(/\n?```$/i, '')
        .trim()

      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(cleaned) as Record<string, unknown>
      } catch {
        console.error('[poh-extract] Non-JSON response:', cleaned.slice(0, 400))
        throw new Error('Model returned a response that could not be parsed as JSON. Try again.')
      }

      await stream.writeSSE({ data: JSON.stringify({ result: parsed }) })

    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)

      // Dump everything the OpenAI SDK gives us — err.message alone often
      // truncates the actual API error body (e.g. "400 There was an issue..."
      // hides the real validation detail). APIError instances carry status,
      // code, and the raw response body under `.error`.
      const sdkErr = err as {
        status?: number
        code?: string
        type?: string
        error?: unknown
        headers?: unknown
        request_id?: string
      }
      console.error('[poh-extract] Full error detail:', {
        message: msg,
        status: sdkErr?.status,
        code: sdkErr?.code,
        type: sdkErr?.type,
        request_id: sdkErr?.request_id,
        body: sdkErr?.error,
        stack: err instanceof Error ? err.stack : undefined,
      })

      // The SDK's own status first; the text only when there is none (a digit string in a message proves nothing).
      const httpStatus = typeof sdkErr?.status === 'number' ? sdkErr.status : null
      if (httpStatus === 401 || (httpStatus === null && /AuthenticationFailed|InvalidApiKey|\b401\b/.test(msg))) {
        console.error('[poh-extract] Auth error:', msg)
        await stream.writeSSE({ data: JSON.stringify({ error: 'POH extraction service is misconfigured on the server.' }) })
        return
      }
      if (httpStatus === 429 || (httpStatus === null && /TooManyRequests|RateLimitReached|\b429\b/.test(msg))) {
        const retryMatch = /retry.?after[:\s]+(\d+)/i.exec(msg)
        const retrySecs = retryMatch?.[1] ? parseInt(retryMatch[1], 10) + 5 : 65
        console.error('[poh-extract] Rate limit (retrySecs=%d):', retrySecs, msg)
        // Nothing was extracted: do not count it against the user's hourly/daily quota.
        pohGuards.refund(session.user.id, chargedAt)
        await stream.writeSSE({ data: JSON.stringify({
          error: `POH extraction service is busy. Retry in ${retrySecs} seconds.`,
          retryAfterSeconds: retrySecs,
        }) })
        return
      }

      // Generic text only -- the raw SDK message can carry the deployment
      // name, endpoint host, request ids, or upstream validation detail.
      // Full detail is already logged above. The one client-safe message we
      // produce ourselves (unparseable model output) is passed through.
      const clientMsg = msg.startsWith('Model returned a response')
        ? msg
        : 'POH extraction failed. Try again later.'
      console.error('[poh-extract] Error:', msg)
      await stream.writeSSE({ data: JSON.stringify({ error: clientMsg }) })

    } finally {
      slot.release()
      try { unlinkSync(tmpPath) } catch { /* ignore */ }
      if (uploadedFileId) {
        try { await openai!.files.delete(uploadedFileId) } catch { /* ignore */ }
      }
    }
  })
})

// ---------------------------------------------------------------------------
// Traffic — GET /api/traffic/config
// ---------------------------------------------------------------------------
app.get('/api/traffic/config', async (c) => {
  if (!(await requireSession(c))) return c.json({ error: 'Authentication required.' }, 401)
  return c.json(trafficConfig)
})

// ── Traffic — GET /api/traffic/latest (single snapshot, native app polling)
//
// touchActivity() marks this as a live consumer heartbeat — the idle-gated
// poll loop (server/src/traffic.ts) treats a recent /latest request the same
// as an open SSE connection, restarting/keeping the poller alive for native
// clients which have no persistent connection of their own.
app.get('/api/traffic/latest', async (c) => {
  if (!(await requireSession(c))) return c.json({ error: 'Authentication required.' }, 401)
  // `?cells=55_12,55_13` (current apps: 1-degree cells around position, route
  // and view, @open-vfr/shared/trafficCells) or `?regions=se,dk` (released apps,
  // as for /api/notam/regional); neither = default region only.
  const regions = parseRegionsParam(c.req.query('regions'))
  if (regions && !Array.isArray(regions)) return c.json({ error: regions.error }, 400)
  const cells = parseCellsParam(c.req.query('cells'))
  if (cells && !Array.isArray(cells)) return c.json({ error: cells.error }, 400)
  const scopeReq = { regions: regions ?? null, cells: cells ?? null }
  touchActivity(scopeReq)
  // Up to 10 s for fresh data when the feeds were idle: the first poll after
  // a quiet period otherwise returned nothing usable (see getFreshBatch).
  // `fresh` (judged on the server's clock) tells the app whether to poll
  // again soon or at its normal interval.
  const { batch, fresh } = await getFreshBatch(10_000, scopeReq)
  if (!batch) return c.json({ polledAt: 0, states: [], fresh: false })
  return c.json({ ...batch, fresh })
})

// ---------------------------------------------------------------------------
// Traffic — GET /api/traffic/stream  (SSE, long-lived)
//
// Each client receives events of the form:
//   data: {"polledAt":N,"states":[...]}
//
// The connection is kept alive by a 30-second "heartbeat" comment so proxies
// (nginx, Cloudflare) don't close idle SSE connections.
// ---------------------------------------------------------------------------
// Per-user cap on concurrent SSE connections. Each open stream holds a
// writer + heartbeat timer for as long as the client keeps it open; without
// a ceiling one authenticated account could pin thousands of them and
// exhaust file descriptors/memory. A real user has a handful of tabs/devices
// at most.
const SSE_MAX_PER_USER = limitFromEnv('SSE_MAX_PER_USER', 5)
const sseConnections = new Map<string, number>()

app.get('/api/traffic/stream', async (c) => {
  const user = await requireSession(c)
  if (!user) return c.json({ error: 'Authentication required.' }, 401)
  // Either feed is enough: an OGN-only deployment (no OpenSky credentials)
  // still streams gliders/FLARM traffic.
  if (!trafficConfig.available && !trafficConfig.ognAvailable) {
    return c.json({ error: 'Traffic is not configured on this server.' }, 503)
  }
  // `?cells=` (area, current apps) or `?regions=se,dk` (released apps): only
  // targets inside are streamed. Neither = default region only.
  const regions = parseRegionsParam(c.req.query('regions'))
  if (regions && !Array.isArray(regions)) return c.json({ error: regions.error }, 400)
  const cells = parseCellsParam(c.req.query('cells'))
  if (cells && !Array.isArray(cells)) return c.json({ error: cells.error }, 400)

  const open = sseConnections.get(user.id) ?? 0
  if (open >= SSE_MAX_PER_USER) {
    return c.json({ error: 'Too many open traffic streams for this account.' }, 429)
  }
  sseConnections.set(user.id, open + 1)
  let released = false
  const release = (): void => {
    if (released) return
    released = true
    const n = (sseConnections.get(user.id) ?? 1) - 1
    if (n <= 0) sseConnections.delete(user.id); else sseConnections.set(user.id, n)
  }

  const { readable, writable } = new TransformStream()
  const writer = writable.getWriter()
  const enc = new TextEncoder()

  // Every message is a full snapshot, so one that cannot be sent yet may simply be skipped: a client that has
  // stopped reading would otherwise have a batch per OGN tick queued in memory until its connection finally dies.
  let skipped = 0
  const write = (data: string): void => {
    if (writer.desiredSize !== null && writer.desiredSize <= 0) {
      if (++skipped > 6) cleanup(true)  // stalled for ~30 s of ticks: tear it down, the client reconnects on its own
      return
    }
    skipped = 0
    writer.write(enc.encode(`data: ${data}\n\n`)).catch(() => cleanup())
  }

  const unregister = registerClient(write, { regions: regions ?? null, cells: cells ?? null })

  // Heartbeat keeps nginx / intermediary proxies from closing the connection.
  const heartbeatInterval = setInterval(() => {
    writer.write(enc.encode(': heartbeat\n\n')).catch(() => cleanup())
  }, 30_000)

  // `abort`: a stalled client has chunks queued that a close() would wait behind, leaving the socket open; abort tears the response down.
  function cleanup(abort = false): void {
    clearInterval(heartbeatInterval)
    unregister()
    release()
    if (abort) writer.abort().catch(() => {})
    else writer.close().catch(() => {})
  }

  // Detect client disconnect: when the request is aborted, clean up.
  c.req.raw.signal.addEventListener('abort', () => cleanup(), { once: true })

  return new Response(readable, {
    headers: {
      'Content-Type':  'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection':    'keep-alive',
      'X-Accel-Buffering': 'no',  // disable nginx proxy buffering
    },
  })
})

// ---------------------------------------------------------------------------
// Model wind + terrain — GET /api/open-meteo/forecast, GET /api/elevation/eudem25m
// Free third-party APIs limited per IP, i.e. one budget shared by all users
// of this server. Auth: session required. Rate limit: per-user hourly +
// daily cap on cache misses, plus server-wide upstream budgets under the
// free-tier limits. Input: endpoint + parameter allowlist, bounded
// coordinate counts. Errors: upstream detail logged, client gets a generic
// reason (+ Retry-After). See ./externalProxy.ts.
// ---------------------------------------------------------------------------
// Terrain also comes from this deployment's own terrain archives whenever
// OpenTopoData can't answer at once (see ./demElevation.ts):
// ELEVATION_DEM_SOURCES unset = <TILES_BASE_URL>/<cc>-hillshade.pmtiles (or
// its next- twin the tile manifest lists) for the available countries, `off`,
// or a list of archive URLs / file paths.
const tilesBaseUrl = (process.env['TILES_BASE_URL'] ?? '').trim().replace(/\/+$/, '')
const availableCountryCodes = async () => (await getAvailableCountries())?.map((c) => c.code) ?? null
const demElevation = createDemElevation({
  sources: parseDemSources(process.env['ELEVATION_DEM_SOURCES']),
  tilesBaseUrl,
  countries: availableCountryCodes,
  manifestReady: tileManifestReady,
})
// Model wind/weather comes from this deployment's precomputed per-country
// weather grids wherever they cover the request (see ./wxGrid.ts):
// WX_GRID_SOURCES unset = <TILES_BASE_URL>/wx/<cc>/latest.json for the
// available countries, `off`, or a list of pointer/grid URLs / file paths.
const wxGrid = createWxGrid({
  sources: parseWxGridSources(process.env['WX_GRID_SOURCES']),
  tilesBaseUrl,
  countries: availableCountryCodes,
})
mountExternalProxies(app, requireSession, undefined, {
  'open-meteo': wxGrid && {
    answer: (_endpoint, q) => wxGrid.answer(q, q.get('latitude') ?? '', q.get('longitude') ?? ''),
    // Grid answers cost no third-party budget; caps only stop abuse (a map
    // view is one request per pan/zoom, the in-flight gauge a few per minute).
    perUser: { hourly: 3000, daily: 20000 },
    anonymous: { hourly: 200, daily: 1000 },
    status: wxGrid.status,
  },
  elevation: demElevation && {
    answer: (_endpoint, q) => demElevation(q.get('locations') ?? ''),
    // Local answers cost no third-party budget; caps only stop abuse
    // (live ground elevation + look-ahead profile in flight are ~10 requests/min).
    perUser: { hourly: 3000, daily: 20000 },
    anonymous: { hourly: 200, daily: 1000 },
  },
})

// ---------------------------------------------------------------------------
// Weather — GET /api/weather?icao=ESSA
// Proxies to aviationweather.gov (free, no API key required).
// Returns { metar: string | null, taf: string | null }.
// Cache (./weatherCache.ts): 5 minutes fresh, identical concurrent misses
// share one upstream call; when upstream fails the last good report (up to
// 90 min old) is served and the station is not asked again for a minute;
// failures are logged as one summary line per minute.
// Client IP is never forwarded upstream.
// Auth: session. Rate limit: per-user hourly + daily cap on cache MISSES
// (hits are free), so one account can't walk the ICAO space and burn the
// shared upstream allowance. Normal use (popups, route weather, the map's
// weather highlight) stays far below it.
// ---------------------------------------------------------------------------
const WX_TIMEOUT_MS = 10_000
const wxMissLimiter = new RateLimiter([
  { windowMs: HOUR_MS, max: limitFromEnv('WX_HOURLY_LIMIT', 600) },
  { windowMs: DAY_MS,  max: limitFromEnv('WX_DAILY_LIMIT', 3000) },
])

async function fetchWxUpstream(icao: string): Promise<WxUpstreamResult> {
  const headers = { 'User-Agent': 'open-vfr/1.0', 'Accept': 'application/json' }
  const signal = AbortSignal.timeout(WX_TIMEOUT_MS)
  const [metarResp, tafResp] = await Promise.all([
    fetch(`https://aviationweather.gov/api/data/metar?ids=${icao}&format=json&hours=3`, { headers, signal }),
    fetch(`https://aviationweather.gov/api/data/taf?ids=${icao}&format=json`, { headers, signal }),
  ])
  // 204 = no report for this station: a valid, cacheable answer. Any other
  // non-2xx is an upstream failure -- not cached, so a brief outage doesn't
  // read as "no METAR" for the next 5 minutes.
  const fine = (r: Response) => r.ok || r.status === 204
  const reason = `upstream HTTP metar=${metarResp.status} taf=${tafResp.status}`
  if (!fine(metarResp) && !fine(tafResp)) throw new Error(reason)

  let metar: string | null = null
  let taf: string | null = null

  if (metarResp.ok) {
    const text = await metarResp.text()
    if (text.trim()) {
      try {
        const arr = JSON.parse(text) as { rawOb?: string }[]
        metar = arr[0]?.rawOb ?? null
      } catch (parseErr) {
        console.error(`[weather] METAR JSON parse failed for ${icao}:`, parseErr)
      }
    }
  }
  if (tafResp.ok) {
    const text = await tafResp.text()
    if (text.trim()) {
      try {
        const arr = JSON.parse(text) as { rawTAF?: string }[]
        taf = arr[0]?.rawTAF ?? null
      } catch (parseErr) {
        console.error(`[weather] TAF JSON parse failed for ${icao}:`, parseErr)
      }
    }
  }

  const failed: ('metar' | 'taf')[] = []
  if (!fine(metarResp)) failed.push('metar')
  if (!fine(tafResp)) failed.push('taf')
  return { data: { metar, taf }, failed, ...(failed.length ? { reason } : {}) }
}

const wxCache = createWeatherCache({ fetchUpstream: fetchWxUpstream })

app.get('/api/weather', async (c) => {
  const user = await requireSession(c)
  if (!user) return c.json({ error: 'Authentication required.' }, 401)
  const icao = (c.req.query('icao') ?? '').toUpperCase().trim()
  if (!/^[A-Z]{4}$/.test(icao)) return c.json({ error: 'Invalid ICAO identifier' }, 400)

  let waitS = 0
  const r = await wxCache.get(icao, () => {
    waitS = wxMissLimiter.take(user.id).waitS
    return waitS <= 0
  })
  if (r.kind === 'limited') {
    c.header('Retry-After', String(Math.min(waitS, 3600)))
    return c.json({ error: 'Weather request limit reached. Try again later.' }, 429)
  }
  if (r.kind === 'unavailable') return c.json({ error: 'Weather service unavailable' }, 502)
  return c.json(r.data)
})

// ---------------------------------------------------------------------------
// Route briefing — POST /api/briefing
// Body: { routeId } (a saved route, by id or name) or { waypoints, legOverrides }
// plus optional { aircraftId }; `?format=text` answers in plain text.
// Auth required (reads the user's saved routes/aircraft through PostgREST as
// that user). Rate limited per user: each briefing can look up weather for a
// few aerodromes (counted against the user's weather budget too).
// ---------------------------------------------------------------------------
const briefingLimiter = new RateLimiter([
  { windowMs: HOUR_MS, max: limitFromEnv('BRIEFING_HOURLY_LIMIT', 30) },
  { windowMs: DAY_MS,  max: limitFromEnv('BRIEFING_DAILY_LIMIT', 150) },
])

// Server-side briefings ask Open-Meteo through the same proxy as the apps,
// in-process, charged to the user the briefing runs for.
setOpenMeteoFetch(async (url) => {
  const userId = currentBriefingUser()
  if (!userId) return new Response(JSON.stringify({ error: true, reason: 'No user' }), { status: 401 })
  const u = new URL(url, 'http://localhost')
  const res = await proxyForUser('open-meteo', userId, u.pathname, u.search)
  // The open-meteo client closes one gate for the whole process on a 429/503. A user's own cap is not
  // an upstream throttle: answer it with a status that fails only this call and leaves the gate open.
  if (res.status === 429 && /Request limit reached/i.test(await res.clone().text())) {
    return new Response(res.body, { status: 403, headers: res.headers })
  }
  return res
})
const weatherFor: WeatherFor = async (userId, icao) => {
  if (!/^[A-Z]{4}$/.test(icao)) return null
  const r = await wxCache.get(icao, () => wxMissLimiter.take(userId).waitS <= 0)
  return r.kind === 'ok' ? r.data : null
}
const briefings = createBriefingService({
  weather: weatherFor,
  // Terrain from the deployment's own DEM archives (no third-party budget).
  terrain: demRouteTerrain(demElevation),
})

app.post('/api/briefing', async (c) => {
  const user = await requireSession(c)
  if (!user) return c.json({ error: 'Authentication required.' }, 401)
  const limit = briefingLimiter.take(user.id)
  if (limit.waitS > 0) {
    c.header('Retry-After', String(Math.min(limit.waitS, 3600)))
    return c.json({ error: 'Briefing limit reached. Try again later.' }, 429)
  }
  let body: Record<string, unknown>
  try { body = await c.req.json() } catch { return c.json({ error: 'Send a JSON body.' }, 400) }
  try {
    const aircraftId = typeof body['aircraftId'] === 'string' ? body['aircraftId'] : undefined
    // Optional planned departure (ISO 8601), an hour ago to 16 days ahead.
    let departureMs: number | undefined
    if (body['departure'] !== undefined) {
      const dep = typeof body['departure'] === 'string' ? parseDepartureTime(body['departure']) : { ok: false as const, error: 'departure must be an ISO 8601 string.' }
      if (!dep.ok) return c.json({ error: dep.error }, 400)
      departureMs = dep.ms
    }
    const briefing = typeof body['routeId'] === 'string'
      ? (await briefings.briefSavedRoute(user, body['routeId'], aircraftId, departureMs)).briefing
      : await briefings.briefRoute(user, parseRouteInput(body), await briefings.aircraftById(user, aircraftId), departureMs !== undefined ? { departureMs } : {})
    c.header('Cache-Control', 'no-store')
    if (c.req.query('format') === 'text') return c.text(briefingText(briefing))
    return c.json(briefing)
  } catch (err) {
    if (err instanceof BriefingInputError) return c.json({ error: err.message }, 400)
    console.error('[briefing] failed:', err)
    return c.json({ error: 'Briefing failed. Try again later.' }, 502)
  }
})

// ---------------------------------------------------------------------------
// Assistant connection (MCP) — opt-in with ASSISTANT_MCP=on (see auth.ts).
//
// POST /mcp: MCP tools for the pilot's own AI assistant (read, and change with their consent). Public
// route by design: the MCP endpoint does its own auth -- a missing or bad
// token gets 401 with the protected-resource metadata link (RFC 9728) so the
// assistant can start sign-in; a valid token must be bound to this endpoint
// and carry briefing:read. Rate limited per user (MCP_HOURLY_LIMIT /
// MCP_DAILY_LIMIT), and the tools use the briefing and weather limits too.
// Body capped at 1 MB like /api/*.
//
// /.well-known/oauth-authorization-server, /.well-known/openid-configuration
// and /.well-known/oauth-protected-resource: public discovery documents,
// answered by better-auth's provider plugins.
// ---------------------------------------------------------------------------
if (ASSISTANT_MCP) {
  for (const path of [
    '/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/*',
    '/.well-known/openid-configuration', '/.well-known/openid-configuration/*',
    '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/*',
  ]) app.on(['GET', 'HEAD'], path, (c) => auth.handler(c.req.raw))

  const assistantQuery: Query = (sql, params) => dbPool.query(sql, params)
  const assistantAccess = createAssistantAccess(assistantQuery)
  // Expired tokens and never-approved clients: once shortly after start, then daily.
  setTimeout(() => { void cleanupAssistantTables(assistantQuery) }, 60_000).unref()
  setInterval(() => { void cleanupAssistantTables(assistantQuery) }, 24 * 60 * 60_000).unref()
  const mcpEndpoint = createMcpEndpoint(auth, {
    briefings,
    weather: weatherFor,
    appOrigin: APP_ORIGIN.replace(/\/+$/, ''),
    resource: MCP_RESOURCE,
    scopeBriefing: SCOPE_BRIEFING,
    scopeRoutes: SCOPE_ROUTES,
    scopeAircraftWrite: SCOPE_AIRCRAFT_WRITE,
    saveAircraft: upsertUserAircraft,
    scopeRoutesWrite: SCOPE_ROUTES_WRITE,
    saveRoute: upsertUserRoute,
    places: userPlaces,
    savePlace: upsertUserPlace,
    scopeLogs: SCOPE_LOGS,
    flights: userFlightSummaries,
    clientName: (clientId) => assistantClientName(assistantQuery, clientId),
    access: assistantAccess.check,
    takeBriefing: (userId) => briefingLimiter.take(userId).waitS <= 0,
    jwksUrl: `http://127.0.0.1:${PORT}/api/auth/jwks`,
  })
  app.post('/mcp', apiBodyLimit, async (c) => {
    try {
      return await mcpEndpoint(c.req.raw)
    } catch (err) {
      console.error('[mcp] failed:', err)
      return c.json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null }, 500)
    }
  })
  // Stateless server: no stream to open or session to end.
  app.on(['GET', 'DELETE'], '/mcp', (c) => c.body(null, 405, { Allow: 'POST' }))
}

// ---------------------------------------------------------------------------
// NOTAM — GET /api/notam?icao=ESSA
//
// Backed by ./notam.ts's shared NMS-API (FAA NOTAM Management Service)
// poller/cache. This handler does NOT call NMS directly — NMS-API's
// production rate limit (1 delta pull / 3 min, ACCOUNT-WIDE not per-user)
// makes a live-call-per-request design unworkable. See notam.ts header for
// full design rationale (bootstrap vs. delta polling, classification
// filtering, why /notams/il is not used).
//
// Replaces the legacy external-api.faa.gov/notamapi/v1 integration (static
// client_id/client_secret headers, live call per request, per-user rate
// limit) — that endpoint had no documented rate limit at all, which no
// longer applies now that NMS-API imposes an explicit, tight, account-wide
// one. Fallback to aviationweather.gov (North American identifiers) is also
// dropped: this app only serves Swedish aerodromes (se-aerodromes.geojson),
// so that branch was unreachable in practice; NMS-API covers ESSA etc.
// directly under INTERNATIONAL classification.
// ---------------------------------------------------------------------------
// Not loaded is not empty: an empty list would read as "no NOTAMs" for a pilot.
// - No NMS credentials: 501 { notConfigured: true }. Permanent, so clients do not retry it and say NOTAMs are
//   not set up on this server.
// - Before the first successful poll (fresh server, no disk cache), or when the last successful poll is older
//   than NOTAM_STALE_MS (the poller keeps failing): 502, shown as "NOTAMs unavailable" with the client's own
//   last good list and its age. NOT 503: apps up to 0.25.0 read a 503 as an empty list and would say "No NOTAMs".
function notamNotReady(c: Context): Response | null {
  const state = notamReadiness()
  if (state === 'ok') return null
  if (state === 'not-configured') return c.json({ error: 'NOTAMs are not set up on this server', notConfigured: true }, 501)
  c.header('Retry-After', '60')
  return c.json({ error: state === 'stale' ? 'NOTAM list out of date' : 'NOTAMs not loaded yet' }, 502)
}

app.get('/api/notam', async (c) => {
  const user = await requireSession(c)
  if (!user) return c.json({ error: 'Authentication required.' }, 401)
  const icao = (c.req.query('icao') ?? '').toUpperCase().trim()
  if (!/^[A-Z]{4}$/.test(icao)) return c.json({ error: 'Invalid ICAO identifier' }, 400)

  const w = notamTimeOf(c.req.query('from'), c.req.query('to'), c.req.query('ahead'))
  if (w && 'error' in w) return c.json({ error: w.error }, 400)
  return notamNotReady(c) ?? c.json({ ...getNotamsForIcao(icao, w?.at), ...(w ? { window: w.window } : {}) })
})

// ---------------------------------------------------------------------------
// NOTAM (regional/FIR-wide) — GET /api/notam/regional
// Restricted/danger areas, navaid outages, AIRAC amendments, military
// notices, etc. filed against a whole FIR (e.g. ESAA) rather than a
// single airport ICAO — see notam.ts's getRegionalNotams() for the full
// rationale. Consumed by the web/native map layers, warnings and the
// regional NOTAM panel.
//
// Optional `?regions=se,dk` (ISO 3166-1 alpha-2 codes from
// @open-vfr/shared/regions) scopes the response to NOTAMs filed in, or
// geometrically reaching into, those regions. Clients send their selected
// region plus every region their route / position touches (see
// @open-vfr/shared/notamRegionScope). Omitted = Sweden, the only country
// clients predating the parameter served. Unknown codes -> 400. Auth required; no extra rate limit: it is
// an in-memory cache read with no upstream call per request.
// ---------------------------------------------------------------------------
app.get('/api/notam/regional', async (c) => {
  const user = await requireSession(c)
  if (!user) return c.json({ error: 'Authentication required.' }, 401)
  const regions = parseRegionsParam(c.req.query('regions'))
  if (regions && !Array.isArray(regions)) return c.json({ error: regions.error }, 400)
  const w = notamTimeOf(c.req.query('from'), c.req.query('to'), c.req.query('ahead'))
  if (w && 'error' in w) return c.json({ error: w.error }, 400)
  return notamNotReady(c) ?? c.json({ ...getRegionalNotams(regions ?? [...DEFAULT_REGION_CODES], w?.at), ...(w ? { window: w.window } : {}) })
})

// ---------------------------------------------------------------------------
// NOTAM (bulk per-aerodrome texts) — GET /api/notam/aerodrome-texts
// { [icao]: string[] } for every airport in the requested regions with at
// least one currently-active NOTAM. `?regions=se,dk` as for
// /api/notam/regional; omitted = Sweden, the only country older clients
// have aerodrome data for. Pure in-memory cache read (see notam.ts's
// getAerodromeNotamTexts() doc comment) — no external NMS-API call at
// request time, so no additional per-user rate limit beyond auth, same as
// its /api/notam and /api/notam/regional siblings above. Powers the map's
// towered-airport ATC status ring: client applies its own keyword-based
// ATC-closed / hours-changed heuristics (@open-vfr/shared/atcStatus) against
// this in one shot instead of one /api/notam request per towered airport.
// ---------------------------------------------------------------------------
app.get('/api/notam/aerodrome-texts', async (c) => {
  const user = await requireSession(c)
  if (!user) return c.json({ error: 'Authentication required.' }, 401)
  const regions = parseRegionsParam(c.req.query('regions'))
  if (regions && !Array.isArray(regions)) return c.json({ error: regions.error }, 400)
  return notamNotReady(c) ?? c.json(getAerodromeNotamTexts(regions ?? [...DEFAULT_REGION_CODES]))
})

// ---------------------------------------------------------------------------
// Countries — GET /api/countries
// Countries this deployment serves: enabled by an operator AND built by the
// data pipeline (see countries.ts and the countries migration). Web/native
// build their country picker from this, so a country only shows up once
// its data exists. Public, deliberately: no user data, no paid upstream,
// served from a 60 s in-memory cache, and the picker is needed before
// sign-in. 503 when the registry has never been readable.
// ---------------------------------------------------------------------------
app.get('/api/countries', async (c) => {
  const countries = await getAvailableCountries()
  if (!countries) return c.json({ error: 'Country list unavailable' }, 503)
  c.header('Cache-Control', 'public, max-age=60')
  return c.json({ countries })
})

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
serve({ fetch: app.fetch, port: PORT }, () => {
  console.log(`open-vfr API server listening on port ${PORT}`)
  void assertAuthenticatedRoleExists(dbPool)
  if (!AZURE_ENDPOINT || !AZURE_API_KEY) {
    console.warn('WARNING: Azure OpenAI not configured — /api/poh-extract will return 503')
  }
  startTrafficPoller()
  startOgnRelay()
  startNotamPoller()
})
