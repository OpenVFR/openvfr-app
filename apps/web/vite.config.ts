import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Agent as HttpAgent } from 'node:http'
import { Agent as HttpsAgent } from 'node:https'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { addTileKey, parseTileKey } from '../../packages/shared/src/tileKey.ts'

// Vite only exposes .env.local as import.meta.env (client-side) — it does NOT
// populate process.env for this config file itself. Without loadEnv() here,
// every `process.env['VITE_DEV_API_TARGET']` below silently evaluates to
// undefined and each proxy falls back to its localhost:5200/5300 default,
// even with VITE_DEV_API_TARGET correctly set in .env.local.
const env = loadEnv('development', process.cwd(), '')
const DEV_API_TARGET = env['VITE_DEV_API_TARGET']
// /tiles and /api/traffic have no localhost fallback, unlike the other
// /api/* proxies below: there's no local tile mirror or traffic poller to
// fall back to by default. Set these in .env.local to a running instance
// (yours, or one you have access to) to exercise these two locally; see
// docs/self-hosting.md. Left unset, these two proxy entries aren't
// registered at all (dev server 404s /tiles/* unless public/tiles/ is
// populated locally, per dev.sh).
// Dev-only sign-in against a REMOTE API (VITE_DEV_API_TARGET set to a hosted
// instance). better-auth rejects any Origin header that is not in that
// server's trusted list ("Invalid origin"), and a hosted instance rightly
// trusts only its own app origin, not http://localhost:<port>. Setting
// VITE_DEV_API_ORIGIN to that app origin makes the dev server's proxy present
// it on requests it forwards to the remote API, and strip the cookie Domain
// so the session cookie sticks on localhost. Nothing changes server-side, so
// production's trusted-origin list stays as strict as before; this exists
// only inside `vite` (dev server) and is not part of any build output. Unset
// (the default) = proxy forwards the browser's real Origin untouched.
const DEV_API_ORIGIN = DEV_API_TARGET ? (env['VITE_DEV_API_ORIGIN'] || '') : ''
const devApiOrigin = DEV_API_ORIGIN
  ? {
      cookieDomainRewrite: { '*': '' },
      configure: (proxy: { on: (ev: 'proxyReq', cb: (req: { setHeader: (k: string, v: string) => void; getHeader: (k: string) => unknown }) => void) => void }) => {
        proxy.on('proxyReq', (proxyReq) => {
          if (proxyReq.getHeader('origin')) proxyReq.setHeader('origin', DEV_API_ORIGIN)
          if (proxyReq.getHeader('referer')) proxyReq.setHeader('referer', `${DEV_API_ORIGIN}/`)
        })
      },
    }
  : {}
const DEV_TILES_TARGET   = env['VITE_DEV_TILES_TARGET']   || ''
// Optional key for a tile host that only serves its own clients (sent as ?ovk=, packages/shared/src/tileKey.ts, the same
// parsing and URL rules as native and the api): the proxy below adds it server-side, so it never reaches the browser bundle.
// Deliberately NOT VITE_-prefixed: VITE_* variables can be exposed to client code through import.meta.env.
const DEV_TILES_KEY = parseTileKey(env['DEV_TILES_KEY'], (m) => console.warn(`[vite] DEV_TILES_KEY: ${m}`))
// A path with its own ovk (a client-sent one) is replaced: the key of this dev server wins.
const withDevTilesKey = (path: string): string =>
  DEV_TILES_KEY ? addTileKey(path.replace(/([?&])ovk=[^&#]*&?/, '$1').replace(/[?&]$/, ''), DEV_TILES_KEY) : path
const DEV_TRAFFIC_TARGET = env['VITE_DEV_TRAFFIC_TARGET'] || DEV_API_TARGET || ''

// Shown under Settings -> App: the commit's version from the release tags and
// commit count (scripts/version.mjs), the same number the native app and the
// api get for this commit. Cloudflare Workers Builds (WORKERS_CI_COMMIT_SHA set)
// clones shallow and without tags: fetch them first. APP_VERSION overrides;
// package.json's version is the fallback (no git, no reachable tag).
function appVersion(): string {
  const fixed = (process.env['APP_VERSION'] ?? '').trim()
  if (fixed) return fixed
  const fallback = (JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }).version
  const script = fileURLToPath(new URL('../../scripts/version.mjs', import.meta.url))
  const args = process.env['WORKERS_CI_COMMIT_SHA'] ? [script, '--fetch'] : [script]
  try {
    const v = execFileSync('node', args, { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    if (/^\d+\.\d+\.\d+$/.test(v)) return v
    console.warn(`[version] using package.json's ${fallback}: scripts/version.mjs gave "${v}"`)
    return fallback
  } catch (e) {
    console.warn(`[version] using package.json's ${fallback}: ${String((e as { stderr?: unknown }).stderr ?? e).trim()}`)
    return fallback
  }
}
const APP_VERSION = appVersion()

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(APP_VERSION) },
  plugins: [
    // Hard stop: VITE_DEV_API_ORIGIN is a dev-server-only sign-in workaround
    // (see DEV_API_ORIGIN above). It has no meaning in a build, so a build that
    // sees it set -- e.g. a .env.local copied onto a CI/release machine --
    // fails instead of shipping with a dev override configured.
    {
      name: 'openvfr:forbid-dev-api-origin-in-build',
      config(_cfg: unknown, { command }: { command: string }) {
        if (command === 'build' && env['VITE_DEV_API_ORIGIN']) {
          throw new Error('VITE_DEV_API_ORIGIN is set. It is a dev-server-only sign-in override and must not be present for `vite build`. Remove it from the environment / .env.local and rebuild.')
        }
      },
    },
    react(),
    VitePWA({
      registerType: 'prompt',
      // Send cookies with the manifest request (crossorigin="use-credentials"). A manifest link is fetched
      // without credentials by default; behind an access gate (a proxy that signs users in, as on a protected
      // staging host) that request is redirected to the login page, which `manifest-src 'self'` then blocks.
      // Same origin, so no change for an open deployment.
      useCredentials: true,
      // Disable the service worker in dev mode — it can intercept Range requests
      // for large binary assets (PMTiles) and return cached error responses that
      // cause "Wrong magic number" errors on subsequent loads.
      devOptions: { enabled: false },
      workbox: {
        // Workbox's runtime inside sw.js itself. Otherwise sw.js loads workbox-*.js
        // with importScripts(<string>), which the Trusted Types CSP (public/_headers)
        // blocks in the worker scope (no policy there): the worker still activates,
        // but with no precache, no fetch handler and no runtime caching.
        inlineWorkboxRuntime: true,
        // Don't precache .pmtiles archives — they are large and fetched on demand
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        // pdf.js (lazy chunk, charts viewer/overlay only) is fetched on first
        // use instead of precached for everyone: charts need the network anyway.
        globIgnores: ['**/*.pmtiles', '**/*.mbtiles', '**/assets/pdf-*.js', '**/assets/pdf.worker*'],
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        // The start page always comes from the network when there is one (runtime rule below), never first from the precache: a browser
        // that installs the worker while a release is still spreading over the edge can precache the NEW files with the OLD start
        // page, which names scripts that are gone. Served from the precache, that was a blank page at every visit (release 0.32.0).
        // Both defaults put the precache first: '/' as index.html, and the navigation fallback.
        directoryIndex: null,
        navigateFallback: null,
        runtimeCaching: [
          {
            // Navigation requests (HTML page loads): the network, so the browser gets the current page and response headers (e.g.
            // CSP); offline or after 3 s the precached page, which fits this worker's own files.
            urlPattern: ({ request }: { request: Request }) => request.mode === 'navigate',
            // Self-contained: written into sw.js as text. The oldest precached page is the one of the active worker.
            handler: async ({ request }: { request: Request }): Promise<Response> => {
              const page = fetch(request).catch(() => undefined)
              const first = await Promise.race([page, new Promise<undefined>((done) => { setTimeout(done, 3000) })])
              if (first) return first
              return (await caches.match('/index.html', { ignoreSearch: true })) ?? (await page) ?? Response.error()
            },
          },
          {
            // The tile host's manifest.json: NetworkFirst, so it is current online and still there offline (the apps
            // version every tile URL with it). A request that hangs instead of failing is covered in the app:
            // after a short grace it uses the manifest stored in localStorage (main.tsx). Same logic as
            // isTileManifest() in pwa-rules.ts (inline: see below).
            //
            // No runtime cache for the aviation GeoJSON or the map archives: the web app needs a connection for map
            // data (it is the planning app; flying without a connection is the native app's job, with per-country
            // downloads). A small cache (it held about two countries' files) kept evicting with several countries
            // and only suggested an offline ability the web app does not have. The browser's HTTP cache still
            // serves repeat loads (versioned URLs). main.tsx deletes the cache an earlier version filled.
            urlPattern: ({ url }: { url: URL }) =>
              url.pathname.endsWith('/manifest.json') && (url.pathname.includes('/tiles/') || url.hostname.startsWith('tiles.')),
            handler: 'NetworkFirst' as const,
            options: {
              cacheName: 'tile-manifest',
              // No network timeout: a slow network must not swap in an older manifest; the cached copy is for offline only.
              expiration: { maxEntries: 4 },
            },
          },
          {
            // API response caches (elevation / wx / notam) are deleted on
            // sign-out by name: keep src/hooks/useAuth.ts API_RESPONSE_CACHES
            // in sync when renaming or adding one.
            // Elevation proxy (route terrain profiles + live ground elevation).
            // Terrain does not change, so CacheFirst: a route flown before keeps
            // its terrain line, MSA and AGL airspace lift offline. Keyed by the
            // full URL, so the same waypoints hit the same entry.
            // -v2: answers cached before 2026-12-23 may hold made-up heights
            // near borders (the API read the wrong country's archive).
            // -v3: before 2026-12-26 islands in lakes could be at lake level.
            urlPattern: /\/api\/elevation\/.*/,
            handler: 'CacheFirst' as const,
            options: {
              cacheName: 'elevation-cache-v3',
              expiration: { maxEntries: 400, maxAgeSeconds: 60 * 60 * 24 * 90 },
              cacheableResponse: { statuses: [200] },
            },
          },
          {
            // METAR / TAF proxy — the last answer (up to 10 minutes old) is
            // the fallback when the network fails or hangs. NetworkFirst, not
            // StaleWhileRevalidate: SWR answers from the cache ONLINE too, so a
            // popup showed the previous report (a SPECI already out) until it
            // was opened a second time. 3 s like the tile manifest: on a hanging
            // in-flight link the cached report shows after 3 s, not 10 (and
            // fetchWxResolved may ask several stations in turn).
            urlPattern: /\/api\/weather(\?.*)?$/,
            handler: 'NetworkFirst' as const,
            options: {
              cacheName: 'wx-cache',
              networkTimeoutSeconds: 3,
              expiration: { maxEntries: 50, maxAgeSeconds: 60 * 10 },
              cacheableResponse: { statuses: [200] },
            },
          },
          // No service-worker cache for NOTAMs (/api/notam*): a cached answer looked fresh to the client (stamped
          // "now", not unavailable), so an offline popup showed an old list as current. On failure the client keeps
          // its own last good list with its age and says "NOTAMs unavailable" (@open-vfr/shared/notamAvailability).
        ],
      },
      manifest: {
        name: 'OpenVFR',
        short_name: 'OpenVFR',
        description: 'Open source European VFR Electronic Flight Bag',
        theme_color: '#1a1a2e',
        background_color: '#1a1a2e',
        display: 'fullscreen',
        orientation: 'any',
        icons: [
          { src: 'pwa-64x64.png',            sizes: '64x64',   type: 'image/png' },
          { src: 'pwa-192x192.png',           sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png',           sizes: '512x512', type: 'image/png' },
          { src: 'maskable-icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
    }),
  ],

  build: {
    // Note: Rolldown (Vite 8) handles code splitting automatically.
    // The object form of manualChunks was removed in Vite 8.
    chunkSizeWarningLimit: 1200, // MapLibre is intentionally large
    // copyPublicDir stays at its default (true) so small icon assets
    // (aircraft_icons/, poi_icons/) are present in dist/ at the point
    // vite-plugin-pwa scans it for its precache manifest -- same as
    // before. public/tiles/* is stripped from dist/ in a separate step
    // AFTER this build finishes (scripts/remove-tiles-from-dist.mjs),
    // which is safe because *.pmtiles/*.mbtiles are already excluded from
    // the precache manifest via the PWA plugin's globIgnores below, so
    // removing them afterward doesn't affect what the service worker
    // already committed to precaching.
  },

  // Pre-bundle heavy dependencies so the browser doesn't need to transform
  // them on every cold start. Add any new large imports here.
  optimizeDeps: {
    include: [
      'maplibre-gl',
      'pmtiles',
      '@protomaps/basemaps',
      'rxdb',
      'rxdb/plugins/storage-dexie',
      'rxdb/plugins/dev-mode',
      'dexie',
      '@turf/along',
      '@turf/boolean-intersects',
      '@turf/helpers',
      '@turf/length',
      '@turf/line-intersect',
      '@turf/nearest-point-on-line',
    ],
  },

  server: {
    host: true,      // Listen on 0.0.0.0 — handy for LAN testing
    port: 5174,
    strictPort: true,
    // Extra Host names the dev server answers to (comma-separated; a leading
    // dot allows subdomains), e.g. `.trycloudflare.com` when a tunnel gives
    // the dev stack a public https URL to test the assistant connection with
    // a cloud assistant. Dev server only; unset = Vite's default (localhost).
    ...(process.env.VITE_DEV_ALLOWED_HOSTS
      // A bare '.', '*' or 'true' would answer to any Host and switch off Vite's DNS-rebinding protection: left out.
      ? { allowedHosts: process.env.VITE_DEV_ALLOWED_HOSTS.split(',').map(h => h.trim()).filter(h => h && h !== '.' && h !== '*' && h.toLowerCase() !== 'true') }
      : {}),
    // usePolling must NOT be set when running on the host — it disables
    // native FS events (ReadDirectoryChangesW on Windows) and makes HMR
    // poll every file every 100 ms. Only enable inside Docker bind mounts.
    proxy: {
      // Proxy tile requests to a real tile host instead of requiring a full
      // local public/tiles/ mirror. Local public/tiles/ commonly lags behind
      // the real pipeline output (missing files like se-aeroways.geojson,
      // se-water.geojson, or a stale se-landuse.geojson instead of the
      // current tiled se-landuse.pmtiles, plus multi-hundred-MB files like
      // se-hillshade.pmtiles/se-contours.pmtiles nobody wants to keep synced
      // locally). Same rationale as '/api/traffic' below -- there's no
      // separate 'dev' tile dataset, it's the same AIRAC-cadence static data
      // regardless of which frontend build fetches it. TILES_BASE_URL still
      // defaults to '/tiles' (src/utils/env.ts) so this proxy is transparent
      // to app code -- no VITE_TILES_BASE_URL override needed for local dev.
      // Only registered when VITE_DEV_TILES_TARGET is set (see above).
      ...(DEV_TILES_TARGET ? { '/tiles': {
        target: DEV_TILES_TARGET,
        changeOrigin: true,
        // Kept-alive connections, and up to 3 s per address instead of Node's 250 ms happy-eyeballs attempt: a map view
        // fires dozens of range reads at once, and a fresh connect through Docker Desktop's host gateway
        // (host.docker.internal, the local tile overlay) now and then stalls for seconds -- every read that needed a new
        // connection then failed with ETIMEDOUT (502) and the map showed "Map data is slow to load". Dev server only.
        agent: new (DEV_TILES_TARGET.startsWith('https:') ? HttpsAgent : HttpAgent)({
          keepAlive: true, maxSockets: 32, autoSelectFamilyAttemptTimeout: 3000,
        }),
        rewrite: (path: string) => withDevTilesKey(path.replace(/^\/tiles/, '')),
        // Strip If-Range before forwarding. Every tile URL here is content-
        // hashed (?v=<sha256 prefix>, see tileManifest.ts) -- a URL never
        // points at changed content, so conditional Range revalidation is
        // unnecessary. More importantly, Node's http-proxy appears to mangle
        // the If-Range header value in transit (confirmed: identical
        // If-Range request against the tile host directly correctly returns
        // 206, but through this proxy returns a full 200 with the whole
        // file's Content-Length) -- pmtiles.js then throws "Server
        // returned no content-length header or content-length exceeding
        // request" because the response body is way bigger than the
        // requested range. The browser's own HTTP cache auto-adds If-Range
        // on repeat range requests to an already-cached immutable URL, so
        // this reliably reproduces in normal use, not just synthetic curl
        // tests. Stripping the header sidesteps the proxy bug entirely and
        // is always safe given the immutable/hashed URL model above.
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq) => {
            proxyReq.removeHeader('if-range')
          })
        },
      } } : {}),
      // Terrain + model wind go through the API server (session, per-user
      // caps, shared upstream budget: apps/api/src/externalProxy.ts), same
      // as production -- not straight to the third-party APIs.
      '/api/elevation': {
        ...devApiOrigin,
        target: DEV_API_TARGET || 'http://localhost:5200',
        changeOrigin: true,
      },
      '/api/open-meteo': {
        ...devApiOrigin,
        target: DEV_API_TARGET || 'http://localhost:5200',
        changeOrigin: true,
      },
      '/api/poh-extract': {
        target: 'http://localhost:5200',
        changeOrigin: true,
      },
      // Only registered when a traffic target is configured (see
      // DEV_TRAFFIC_TARGET above) -- unlike the other /api/* proxies, there's
      // no localhost fallback: the OpenSky traffic poller runs against a
      // single account with a tight daily credit quota (server/src/traffic.ts)
      // -- a second independent poller from local dev would silently
      // double-burn that quota using the SAME OpenSky credentials, since both
      // would share the same .env values. Point this at an already-running
      // instance's poller instead of starting a second one.
      ...(DEV_TRAFFIC_TARGET ? { '/api/traffic': {
        target: DEV_TRAFFIC_TARGET,
        changeOrigin: true,
      } } : {}),
      '/api/weather': {
        ...devApiOrigin,
        // Overridable via VITE_DEV_API_TARGET so local dev can point at a
        // running API instance instead of requiring the full docker-compose
        // stack (db/api/postgrest) just to verify a frontend-only
        // change -- same reasoning as '/api/traffic' above, opt-in via env
        // rather than changing the default for everyone else.
        target: DEV_API_TARGET || 'http://localhost:5200',
        changeOrigin: true,
      },
      '/api/notam': {
        ...devApiOrigin,
        target: DEV_API_TARGET || 'http://localhost:5200',
        changeOrigin: true,
      },
      '/api/countries': {
        ...devApiOrigin,
        target: DEV_API_TARGET || 'http://localhost:5200',
        changeOrigin: true,
      },
      // Official chart documents (experimental, see src/utils/charts.ts).
      '/api/charts': {
        ...devApiOrigin,
        target: DEV_API_TARGET || 'http://localhost:5200',
        changeOrigin: true,
      },
      '/api/auth': {
        ...devApiOrigin,
        target: DEV_API_TARGET || 'http://localhost:5200',
        changeOrigin: true,
      },
      // Assistant connection (ASSISTANT_MCP=on on the api): the MCP endpoint
      // and its OAuth discovery documents live on the api origin, which in
      // dev is this server (BETTER_AUTH_URL).
      ...Object.fromEntries(['/mcp', '/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource', '/.well-known/openid-configuration']
        .map(p => [p, { ...devApiOrigin, target: DEV_API_TARGET || 'http://localhost:5200', changeOrigin: true }])),
      '/rest': {
        ...devApiOrigin,
        // Overridable via VITE_DEV_API_TARGET, same as '/api/auth' below — the
        // PostgREST JWT is signed with whichever auth server issued it, so
        // it must be sent to that SAME origin's PostgREST (shared JWT secret)
        // or every request 401s with a valid-looking but wrong-audience token.
        target: DEV_API_TARGET || 'http://localhost:5300',
        changeOrigin: true,
        // Rewrite /rest/table → /table only for the LOCAL PostgREST fallback,
        // which is root-mounted (no nginx in front). When targeting prod
        // (DEV_API_TARGET set), prod's own nginx already strips /rest before
        // forwarding to its PostgREST — also root-mounted there. Stripping it
        // again here double-strips the path down to just /user_routes, which
        // prod's nginx doesn't recognize and falls through to the Hono app's
        // 404 catch-all instead of PostgREST.
        rewrite: DEV_API_TARGET ? undefined : (path: string) => path.replace(/^\/rest/, ''),
      },
    },
  },
})
