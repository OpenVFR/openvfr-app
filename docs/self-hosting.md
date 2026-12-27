# Self-hosting OpenVFR

This repository contains the full application (web PWA, native app, API
server, database schema) but **not** the map/aviation data itself. That
data is large (hundreds of MB to GB), refreshed on its own cadence
(AIRAC cycles for airspace/aerodromes, monthly for OSM-derived layers,
effectively-static for terrain), and produced by a separate data-prep
pipeline that isn't part of this repository.

To self-host a fully working instance, you need to (1) run the app stack
in this repo, and (2) generate the data files below yourself and place
them where the app expects them.

## 1. Run the app stack

```sh
pnpm install
docker compose up -d db api postgrest
pnpm dev
```

See the root [README.md](../README.md) and [`apps/native/README.md`](../apps/native/README.md)
for web/native dev details, and `docker-compose.yml` for the full service
list (PostGIS, Hono API, PostgREST).

## 2. Generate the map/aviation data

The app expects the following files in `apps/web/public/tiles/` (web) —
native reads the same files over HTTP from wherever you serve them (see
`apps/native/src/config.ts`'s `TILE_BASE`):

| File | Format | Contents |
|---|---|---|
| `se-basemap.pmtiles` | PMTiles | OSM-derived vector basemap, country-bbox detail only (z7-12) |
| `europe-overview.pmtiles` | PMTiles | Shared low-zoom (z0-6) continent-wide overview, NOT country-specific -- built once, fills the gap outside the country basemap's bbox so pan/zoom-out doesn't show bare gray past the detail archive's edge |
| `se-airspace.geojson` | GeoJSON | Airspace polygons (class, type, altitudes) |
| `se-aerodromes.geojson` | GeoJSON | Aerodrome points + runway/frequency data |
| `se-navaids.geojson` | GeoJSON | VOR/NDB points |
| `se-waypoints.geojson` | GeoJSON | Named VFR reporting/mandatory points |
| `se-runways.geojson` | GeoJSON | Runway centerlines |
| `se-obstacles.geojson` | GeoJSON | Obstacle points (towers, turbines, etc.) |
| `se-landmarks.geojson` | GeoJSON | Visual landmarks (churches, masts, water towers) |
| `se-aeroways.geojson` | GeoJSON | Taxiways/aprons/unlabelled runways, windsocks, helipads and model flying fields (points) |
| `se-water.geojson` | GeoJSON | Water polygons (kept for older app versions' offline download; the apps and the API no longer read it) |
| `se-lakes.geojson` | GeoJSON | Large lakes (surface 10 km² or more), simplified polygons taken from the water polygons; the glide check ("can I land on water") reads this file. Without it, the glide check covers the sea only and the briefing says so |
| `se-landuse.pmtiles` | PMTiles | Landuse polygons (farmland/residential/etc.), tiled |
| `se-terrain.pmtiles` | PMTiles (raster-dem, Terrarium encoding, 256 px lossless WebP or PNG) | Relief shading (z0-10, may be smoothed) and ground elevation (the deepest zoom, which must hold real, unsmoothed heights: use z11) |
| `se-hillshade.pmtiles` | PMTiles (raster-dem, Terrarium encoding, PNG) | The older form of the same, used when `manifest.json` lists no `se-terrain.pmtiles` |
| `se-contours.pmtiles` | PMTiles (vector) | Elevation isolines (source layer `contours`): `elev_ft`, or `elev_m` for an archive in metres |
| `se-summits.pmtiles` | PMTiles (vector), optional | Summits and mountain passes (source layer `summits`, z8-12), already thinned: the feature's first zoom is where it shows. `kind` (`peak`, `pass`), `ft` / `m` (height as text, "~ " in front when approximate; only characters the map font has), `tf` / `tm` (name and height on two lines), `sort` (smaller = more important) |
| `se-obstacles.pmtiles`, `se-landmarks.pmtiles`, `se-aeroways.pmtiles` | PMTiles (vector), optional | The same three datasets tiled for display (source layers `obstacles` z8-12, `landmarks` z10-12, `aeroways` z12-14, every feature kept). The native app draws these for countries in view that are not on the route, under the own position or home; without them it draws only the GeoJSON of those countries |
| `se-airspace.pmtiles` | PMTiles (vector), optional | The country's airspace tiled for display (source layer `airspace`, z4-10, tile buffer 64, every feature kept). Holds ALL of the country's own airspace; an airspace that another country's file also has (same identity, limits and geometry) carries `also_<cc>: 1` for each such country, so the app draws it once. The native app draws airspace from these; without one it draws that country's GeoJSON |
| `se-mef.mef` | Binary grid, optional | Highest terrain per cell (format in `packages/shared/src/mefGrid.ts`), for the offline minimum safe altitude and for terrain the elevation API could not give. Header flag `SEA_MASKED` (bit 0) says its no-data cells are open sea; grids built before that flag existed lack it, so the apps treat their no-data cells as unknown terrain (sea crossings show terrain gaps) until you rebuild them with the current pipeline (`--force`). Release the rebuilt grids together with app versions that read the flag |
| `search-index.json` | JSON, optional | Every country's aerodromes, navaids and reporting points, only what a search result shows: `{"v":1,"countries":[...],"items":[[kind,id,name,sub,cc,lng,lat],...]}` (format in `packages/shared/src/searchIndex.ts`). Search, flight-log place names and the aerodrome link use it; without it they load every country's files |
| `manifest.json` | JSON | Content hashes per file, for cache-busting (see `packages/shared/src/tileManifest.ts`) |

Every file except `europe-overview.pmtiles`, `search-index.json` and `manifest.json` is per country
(`se-*` = Sweden, `no-*` = Norway, ...). The apps load the files of the
countries they need (view, route, own position, home country; see `docs/architecture.md`); see
`apps/web/src/styles/map-style.ts` / `@open-vfr/shared/countryData` for the
wiring and `docs/architecture.md`'s data table for the property schema each
file needs.

### Countries served (`countries` table)

Which countries the apps offer is decided by the `countries` table
(migration `20261001000000_countries.sql`), not by the apps. `GET
/api/countries` lists a country only when it is `enabled` **and**
`tiles_ready_at` is set; the web/native country pickers in Settings are
built from that list. The migration seeds Sweden as enabled and ready.
Only countries openflightmaps publishes aviation data for can be served
(`SUPPORTED_REGION_CODES` in `packages/shared/src/regions.ts`: se fi dk nl
be de pl fr it at ch cz sk hu si hr ro bg gr mt); the admin API refuses the
rest and `/api/countries` never lists them.

- **Enable/disable:** the admin UI's Countries section
  (`POST /api/admin/countries/:code { "enabled": true }`)
  (admin API below), or by hand:
  `UPDATE countries SET enabled = true, enabled_at = now() WHERE code = 'no';`
  (insert the row first if it doesn't exist).
- **Mark data ready:** your data pipeline sets `tiles_ready_at = now()` (and
  clears `last_error`) once every file for that country is generated and
  served. Until then the country stays hidden from clients, so nobody can pick
  a country whose files don't exist.

### Pipeline runs (`pipeline_jobs` table, optional)

The admin UI's country detail shows each dataset's last load (`data_loads`:
AIRAC cycle, time, row count), the files the tile host serves, and the
pipeline's run history, and can request a run. Both are a contract with your
data pipeline via the `pipeline_jobs` table (migration
`20261011000000_pipeline_jobs.sql`); a pipeline that ignores it still works,
the UI then just has no history and requested runs stay queued.

- **History:** when a scheduled job starts on a country, insert a row with
  `status = 'running'`, `trigger = 'schedule'`, `started_at = now()`; when it
  ends, set `status` to `ok`/`failed`, `finished_at`, a one-line `message`
  and optionally the last few KB of output in `log_tail`. Failures are the
  point: `data_loads` only records successes.
- **Requested runs:** `POST /api/admin/countries/:code/jobs { "job": "ofmx" }`
  inserts a `queued` row. Poll for queued rows, set them `running`, run the
  job for that country, finish them as above. Job ids (see
  `apps/api/src/pipeline.ts`): `ofmx` (airspace, aerodromes, navaids,
  waypoints, runways, runway thresholds), `obstacles`, `landmarks`, `water`
  (also rebuilds the lakes file), `aeroways`, `landuse`, `basemap`,
  `hillshade`, `terrain` (`<cc>-terrain.pmtiles`; its first run publishes it), `mef` (the terrain
  maximum grid) (refreshes of a ready country) and `build`
  (first build of an enabled country without data).
- At most one `queued`/`running` row per (job, country) is allowed (unique
  index): a scheduled run that cannot insert its row should skip that
  country, since another run is already active.
- Set `TILES_BASE_URL` on the api (your public tile host) for the file check:
  it reads `manifest.json` and sends one `HEAD` per country file (size,
  `Last-Modified`).

NOTAMs need no per-country setup: the api keeps NOTAMs for every country in
`packages/shared/src/regions.ts` and filters per request.

### Data sources (all open-licensed — see root README's Data & attribution)

- **Airspace / aerodromes / navaids / waypoints / runways**: [OpenFlightMaps](https://www.openflightmaps.org/)
  OFMX + ShapeExtension XML feeds.
- **Obstacles**: [OpenAIP](https://www.openaip.net/) (requires a free API key).
- **Landmarks / landuse / water / aeroways**: [OpenStreetMap](https://www.openstreetmap.org/copyright)
  via a country `.osm.pbf` extract (e.g. [Geofabrik](https://download.geofabrik.de/)),
  filtered with [osmium-tool](https://osmcode.org/osmium-tool/).
- **Basemap**: [Protomaps](https://protomaps.com/) (`@protomaps/basemaps`),
  or any other Protomaps/OpenMapTiles-schema PMTiles basemap build.
- **Hillshade / contours**: [Copernicus DEM GLO-30](https://registry.opendata.aws/copernicus-dem/),
  converted to Terrarium-RGB raster-dem PMTiles (hillshade) and vector
  isolines via `gdal_contour` (contours).

### High-level pipeline

The general shape of a data-prep pipeline for each dataset type:

1. **Vector aviation data (airspace/aerodromes/navaids/waypoints/runways)**:
   parse OFMX + ShapeExtension XML into GeoJSON matching the property
   schema in `docs/architecture.md`.
2. **Obstacles**: fetch from OpenAIP's REST API, convert to GeoJSON.
3. **OSM-derived layers (landmarks/landuse/water/aeroways)**: download a
   country `.osm.pbf` extract, filter with `osmium tags-filter` /
   `osmium export` for the relevant tags, convert to GeoJSON. **Lakes**:
   from the water polygons keep the lakes of 10 km² or more, simplify the
   outlines, and write `<cc>-lakes.geojson` (a GeoJSON FeatureCollection of
   Polygon / MultiPolygon features; write it to a temporary name and rename
   it, so a half-written file is never served).
4. **Landuse tiling**: raw landuse GeoJSON is large (hundreds of MB) — tile
   it into PMTiles with [tippecanoe](https://github.com/felt/tippecanoe)
   (source-layer name: `landuse`).
5. **Terrain**: download Copernicus GLO-30 DEM tiles for your region, mosaic,
   then either encode as Terrarium-RGB raster-dem PMTiles (terrain)
   or extract vector isolines with `gdal_contour` and tile with tippecanoe
   (contours, source-layer `contours`, `elev_ft` property, integer feet).
5b. **Display tiles and search index** (optional): tile obstacles, landmarks, taxiways and airspace (with the `also_<cc>`
   flags, see the table) with tippecanoe without
   dropping anything (`-r1 --no-feature-limit --no-tile-size-limit`, zooms as in the table above), and write
   `search-index.json` from the aerodromes, navaids and waypoints files.
6. **Manifest**: compute a sha256 per output file and write `manifest.json`
   in the shape `packages/shared/src/tileManifest.ts` expects, so the app's
   cache-busting/update-check logic works.
   Per file: `{"sha256": "...", "bytes": N}`, for a PMTiles archive also
   `"maxzoom": Z` (its deepest zoom; contours are taken as 12 without it),
   optionally `"levels": {"low":
   {"maxzoom": 10, "bytes": N1}, "medium": {"maxzoom": 11, "bytes": N2}}` for
   the basemap, landuse and contour archives: the native offline download at
   Low/Medium fetches only the first `bytes` of the archive (one Range
   request) and sets its max zoom. Publish levels only for an archive laid
   out so that its first `bytes` hold every tile up to `maxzoom` (directories
   and tiles in zoom order); otherwise the device stores a cut-off file that
   still passes the size check. Without `levels` a level download fetches the
   whole file.
7. Drop all output files into `apps/web/public/tiles/` for local dev, or
   your own object storage / static file host in production (set
   `VITE_TILES_BASE_URL` / `EXPO_PUBLIC_TILE_BASE` to point at it).

Automation for this pipeline (cron scheduling, incremental refresh,
region-bbox tables, etc.) is not included in this repository — build your
own tooling around the steps above, matching the file formats and property
schemas documented in `docs/architecture.md`.

## 3. Auth / API configuration

The `api` service (Hono) needs these environment variables — copy the
root `.env.example` to `.env` (and `apps/native/.env.example` /
`apps/web/.env.example` for the clients) and fill in; see
`docker-compose.yml` for the full list and defaults:

- `BETTER_AUTH_SECRET` — 32+ character random secret. It also signs the
  PostgREST JWTs, so it guards all user data. The api refuses to start with
  the public `docker-compose.yml` dev default when `BETTER_AUTH_URL` is
  `https://`.
- `OTP_SENDS_PER_IP_DAILY` / `OTP_SENDS_PER_EMAIL_DAILY` — optional, daily
  caps on sign-in code emails per client IP (default 30) and per address
  (default 10), on top of better-auth's 3/min per IP. Fixed-code test /
  review accounts are exempt.
- `WX_HOURLY_LIMIT` / `WX_DAILY_LIMIT` — optional, per-user caps on
  `/api/weather` cache misses (default 600 / 3000).
- `BRIEFING_HOURLY_LIMIT` / `BRIEFING_DAILY_LIMIT` — optional, per-user
  caps on route briefings (`POST /api/briefing`, default 30 / 150). A
  briefing's weather lookups also count against the weather caps.
- `POSTGREST_INTERNAL_URL` — optional, the api's own address for PostgREST
  (e.g. `http://postgrest:3001` in the compose file). Route briefings read
  the user's saved routes and aircraft through it with a short-lived token
  for that user, so row-level security applies; the api's database role
  keeps no access to user tables. Unset = briefings work only for routes
  sent in the request.
- `APPLE_TEAM_ID`, `ANDROID_SHA256_FINGERPRINT` (comma-separated, one per
  signing cert) — only when this API itself serves the passkey association
  files on the RP ID host; unset, `/.well-known/apple-app-site-association`
  and `/.well-known/assetlinks.json` answer 404.
- `ANDROID_PASSKEY_ORIGIN` — comma-separated `android:apk-key-hash:<base64url
  SHA-256 of a signing cert>` values, one per cert an Android build may be
  signed or reported with. Keep it the same set as the SHA-256 fingerprints in
  `assetlinks.json`. List every cert in the app's history, not only the
  current one: after a signing-key rotation, Android can report the hash of an
  older cert. A missing one makes passkey sign-in and registration fail with
  "Authentication failed", and the API log says
  `Unexpected authentication response origin "android:apk-key-hash:…"` with the
  exact value to add. Convert a hex fingerprint with
  `python3 -c "import base64,sys;print(base64.urlsafe_b64encode(bytes.fromhex(sys.argv[1].replace(':',''))).rstrip(b'=').decode())" <SHA256>`.
  When a cert is added, also add its colon-separated hex SHA-256 to
  `ANDROID_SHA256_FINGERPRINT` wherever `assetlinks.json` is generated (the
  product site's build environment, or this API's env when it serves the file
  itself), and rebuild that site. Both lists must hold the same certs.
- `BETTER_AUTH_URL` / `BETTER_AUTH_APP_ORIGIN` — your deployed origin(s)
- `BETTER_AUTH_COOKIE_DOMAIN` — optional, parent domain for the session
  cookie (e.g. `.example.org`) when the app and api are on different
  subdomains. `BETTER_AUTH_COOKIE_PREFIX` — optional cookie name prefix
  (default `better-auth`); give each deployment that shares a parent cookie
  domain its own prefix, or the browser sends both deployments'
  same-named session cookies to each.
- **Force-update gate.** `GET /api/version` tells the native apps the
  oldest build still allowed per platform (`minBuild.android`,
  `minBuild.ios`: Android versionCode / iOS build number). The app checks it
  on launch and on every return to the foreground
  (`apps/native/src/hooks/useForceUpdate.ts`); below it, the app is replaced
  by a blocking **Update required** page (on Android, Google Play's
  immediate in-app update is offered first). A block is never newly imposed
  while the device moves at flying speed, and offline the app keeps
  working. Raise the minimum in the same deploy that ships a backend change
  older builds can no longer talk to.
  - Set it from the admin dashboard (**App versions**: `GET`/`POST
    /api/admin/app-versions`, stored in the `app_min_build` table). The
    dashboard also lists the builds that launched since the api started,
    with counts, so you see what a new minimum would block. Takes effect
    within about a minute, no restart.
  - `APP_MIN_BUILD_ANDROID` / `APP_MIN_BUILD_IOS` — optional defaults used
    while the dashboard has not set a value (unset = `0` = no minimum).
  - `APP_MIN_VERSION` — optional semver floor, defaults to `0.0.0` (no-op).
    Read by app builds from before build-number support (they only offer
    the store's own update flow, which can be dismissed); newer builds check
    it too. Prefer the build minimum: the version name is not raised with
    every build.
- `AZURE_OPENAI_ENDPOINT` / `AZURE_OPENAI_API_KEY` — optional, enables POH
  PDF auto-fill (`/api/poh-extract`); the app works without it. Filling a
  profile from a POH through the pilot's own AI assistant (copy the prompt,
  paste the answer back) needs no server configuration and works either way.
  `AZURE_OPENAI_DEPLOYMENT` names the model deployment. Each extraction sends
  the whole PDF to the model in one request and costs real money, so it is
  guarded: login required, and these limits, all optional positive integers:
  `POH_DAILY_LIMIT` (5) and `POH_HOURLY_LIMIT` (3) per user,
  `POH_GLOBAL_DAILY_LIMIT` (50) over all users (sign-up is open, so per-user
  limits alone do not bound the total), `POH_MAX_CONCURRENT` (2) running at
  once, `POH_MAX_PAGES` (250) per PDF and `POH_MAX_OUTPUT_TOKENS` (16000) for
  the answer. The counters are in memory, so a restart resets them. Each
  extraction writes one log line with its token usage and time.
- `OPENSKY_CLIENT_ID` / `OPENSKY_CLIENT_SECRET` — optional, enables live
  ADS-B traffic overlay. The api polls all known regions (Iceland to Cyprus)
  in one call by default: a call over 400 sq° costs 4 credits whatever the
  size. Each client only receives the regions it asks for (`?regions=`).
  `OPENSKY_DAILY_CREDITS` (default 4000; 8000 with a feeder) derives the poll
  interval (4000 -> ~89 s, 8000 -> ~45 s). `OPENSKY_BBOX`
  (south,west,north,east) restricts the polled area (set it only to poll less
  than that); `OPENSKY_POLL_INTERVAL_S` overrides the interval, and must stay
  above `86400 x credits per call / daily credits`.
- `OGN_ENABLED` — default `true`: merges Open Glider Network traffic
  (FLARM, and ADS-B heard by OGN ground receivers) into the same overlay;
  no credentials needed. It receives only the regions clients currently ask
  for (one area term per region; the filter is widened at once and narrowed
  after 10 minutes), unless both `OGN_FILTER_LAT` and `OGN_FILTER_LON` are
  set, which switch it to a circle of `OGN_FILTER_RADIUS_KM` (default 350)
  around that point.
- `AIRCRAFT_DB_URL` — optional. Registration and type of traffic targets come
  from the OpenSky Network's aircraft database: at the first traffic request
  the api downloads the newest file (~110 MB, reduced to ~25 MB in memory and
  in `AIRCRAFT_DB_CACHE_FILE`, default `/data/aircraft-db.tsv`) and looks for
  a newer one once a week. Set a URL to use another CSV with the same column
  names, or `off` to leave it out. Glider and tracker names come from the OGN
  device database, which the api loads anyway.
- `NMS_CLIENT_ID` / `NMS_CLIENT_SECRET` — optional, enables NOTAM lookup
  via the FAA's NOTAM Management Service (NMS-API). **No self-service
  signup** — request credentials by emailing 7-AWA-NAIMES@faa.gov or
  calling 866-466-1336; you'll first get staging (`api-staging.cgifederal-aim.com`)
  credentials to validate, then must separately request production
  onboarding once staging testing passes. Without these vars set, NOTAM
  lookup is disabled entirely: the NOTAM endpoints answer `501` and the apps
  say "NOTAMs are not set up on this server" (never an empty "no NOTAMs"
  list). With them set, the endpoints answer `502` ("NOTAMs unavailable")
  until the first poll has loaded the list, and again if the poller has
  failed for about 13 minutes.
  Optional overrides `NMS_AUTH_HOST` / `NMS_API_HOST` default to the
  staging hosts — set both to the `api-nms.aim.faa.gov` production hosts
  once your production onboarding is approved (see `apps/api/src/notam.ts`
  header for exact URLs). NMS-API enforces a strict **account-wide**
  production rate limit (1 delta pull / 3 min, 1 full pull / 24h) —
  `notam.ts` runs a single shared background poller (not a call per user
  request) specifically to respect this; do not add per-request calls to
  NMS-API elsewhere.
- `ACS_CONNECTION_STRING` + `EMAIL_SENDER_ADDRESS` — optional, enable
  transactional email (Azure Communication Services Email) for auth OTP
  codes (or `BREVO_API_KEY` + `BREVO_SENDER_EMAIL` for Brevo instead, used
  when no connection string is set); without either, nothing is sent and, unless `NODE_ENV=production`,
  each message (sign-in code, account-deletion link) is printed to the api's console instead (fine for
  local dev and single-user self-hosting; with `NODE_ENV=production` only a warning without the code)
- `CHART_DOCUMENT_HOSTS` — optional, experimental. Comma-separated hostnames
  of official chart publishers whose PDFs `/api/charts/document` may pass
  through to the web app (in-app viewer and map overlay of charts listed in
  `<cc>-charts.public.json` / `<cc>-charts.preview.json`, which the API reads from `TILES_BASE_URL`; see
  docs/architecture.md "Charts index"). Empty, or `TILES_BASE_URL` unset =
  endpoint disabled. Limits: `CHART_DOCUMENT_MAX_MB` (20),
  `CHART_DOCUMENT_HOURLY_LIMIT` (120) / `CHART_DOCUMENT_DAILY_LIMIT` (600)
  per user. Documents are streamed through, never held or cached in the api (the old `CHART_DOCUMENT_CACHE_MB` is ignored). The web
  client shows the charts of the public index to every user and those of the preview index (airfields not released) to
  accounts with role `admin` who switch on "Include unreviewed" (there is no build flag); the endpoint enforces the same split
  (a chart only in the preview index: 404 unless the account is an admin). `CHART_DOCUMENT_ADMIN_ONLY=1` makes the endpoint
  refuse every non-admin account (403), documents of released airfields included; the web client asks `GET /api/charts/config`
  and then does not offer charts to non-admins at all. **Upgrade note:** the charts index used to be one file, `<cc>-charts.json`
  (admins only). The app and the api now read `<cc>-charts.public.json` (the released airfields' charts, shown to every signed-in
  user) and `<cc>-charts.preview.json` (every airfield's, admins who switch on "Include unreviewed"), both listed in
  `manifest.json`. A deployment that still publishes only the old name has **no charts** until it publishes the new files (the api
  logs a warning when the manifest lists the old name but not the new one); there is deliberately no fallback to the old name,
  because it would show everything to everyone. Upgrade in this order: publish the two new files (keep the old one until the
  end), then deploy the api, then the web app; a web app newer than the api treats the missing `/api/charts/config` route as
  admin-only and offers charts to admins only until the api is updated. The preview file is on the public tile host and readable by anyone who knows
  the URL: only the app's switch and the api's document check are gated.
- `TILES_BASE_URL` — optional, your public tile host (e.g.
  `https://tiles.example.org`); the admin country detail checks
  `manifest.json` and each country file there, and route briefings read the
  aerodrome, airspace and obstacle files from it. Unset = that check is
  skipped and briefings have no airspace or aerodrome data
- Fixed-code accounts, for sign-in without an inbox (both off by default):
  - `APP_REVIEW_TEST_EMAIL` + `APP_REVIEW_TEST_OTP` — one account for
    app-store review (both or neither).
  - `APP_TEST_ACCOUNTS` — `email:code,email:code`, any number of accounts for
    automated tests, kept separate from the review account.
  Each listed address signs in with its own fixed code instead of a random one
  (no email is sent) and cannot register passkeys. Codes are digits only (the
  login screens cannot type anything else) and at most 32 long, and must differ
  between accounts. The review account's code needs at least 10 digits; a test
  account's needs 32 (so exactly 32). A bad entry stops the api from starting. The
  codes never expire, so treat them as secrets and use dedicated addresses.
  See `apps/api/src/fixedOtpAccounts.ts`.

### Assistant connection (MCP, optional)

With `ASSISTANT_MCP=on` the api lets a pilot connect their own AI assistant
(any assistant that supports remote MCP servers with OAuth) to read
OpenVFR data: route briefings, aerodrome information, METAR/TAF and NOTAMs,
and, if the pilot allows it, their saved routes, places and aircraft and flight summaries. Changes need their own consent.

- UI visibility: `ASSISTANT_UI` is unset = only accounts with the admin role
  see the assistant parts of the web and mobile apps (connector address,
  connected assistants) while you verify it; `ASSISTANT_UI=all` shows them to
  every signed-in user. The MCP endpoint itself works for anyone who has the
  address and approves the consent, so this is not access control.
- MCP endpoint: `<BETTER_AUTH_URL>/mcp` (POST only). Discovery documents:
  `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`
  and `/.well-known/openid-configuration` (plus their path-suffixed forms),
  all on the api origin. Route them to the api in your reverse proxy
  (`docker/nginx.conf` has the locations); they are public, `/mcp` does its
  own token check.
- Sign-in and consent are pages of the web app:
  `<BETTER_AUTH_APP_ORIGIN>/oauth/login` and `/oauth/consent` (the SPA
  fallback must serve `index.html` there). The pilot sees the assistant's
  name and can leave out saved routes and aircraft, or flight summaries; the account panel lists
  connected assistants with Disconnect. The consent page marks an assistant
  as verified (its Client ID Metadata Document's domain) or not verified
  (self-registered: shows where it sends the browser back), and every
  approval is confirmed to the account's email address.
- Assistants identify themselves with a Client ID Metadata Document (re-read
  every hour; if that read fails for a passing reason such as a timeout or a
  5xx, the stored copy keeps working for up to 6 hours; a client is withdrawn
  by answering 404 at its client ID URL, not by an outage), or
  register themselves (open Dynamic Client Registration, 10 per hour per IP).
  A registered client can only get tokens for the MCP endpoint, and only
  after a user signs in and approves it. Access tokens last an hour; refresh
  tokens rotate, a replayed one is refused, and unused ones expire after 90
  days. Disconnecting an assistant deletes its consent and its refresh and access
  tokens (`assistantAccess.ts`; better-auth's own `delete-consent` removes only
  the consent), and every `/mcp` request checks that the user is not banned and
  still has a consent for that assistant, so both end access at once. An admin
  ban also deletes the user's assistant tokens. A token carries only the scopes
  the consent grants at that moment, so narrowing a consent narrows tokens issued
  before. Nobody manages OAuth clients over the api's own client endpoints
  (they are refused for every session); clients register themselves.
- The api removes expired and revoked tokens (a day after they end) and
  clients that registered but were never approved or were disconnected (after
  14 days), once a day.
- Tables `ba_jwks` and `ba_oauth_*` (migration `20261201000000`), used only by
  the api role.
- Testing with a real assistant during development: local MCP clients
  (coding assistants, the MCP SDK) can use `http://localhost`; cloud
  assistants need a public https URL. Put a tunnel in front of the web dev
  server (it proxies `/api`, `/mcp` and `/.well-known/*`), set
  `BETTER_AUTH_URL` and `BETTER_AUTH_APP_ORIGIN` to the tunnel URL, give the
  api a real `BETTER_AUTH_SECRET` (the dev default is refused on https) and
  let Vite answer to the tunnel host with `VITE_DEV_ALLOWED_HOSTS`.
- Scopes: `briefing:read` (every token), `routes:read` (saved routes, places and
  aircraft), `routes:write` (create and change saved routes and places),
  `aircraft:write` (create and change aircraft profiles; both writes need
  `routes:read` too, the consent page links them) and `logs:read`
  (per-flight summaries from `user_flight_logs`, selected without the
  `track_json` column: no GPS tracks); writes never
  delete. Every permission the assistant asks for is ticked on the consent page and can be unticked. They go through
  PostgREST as the user, run the same checks as the app (route points are
  resolved against the aerodrome, navaid and reporting-point datasets from
  `TILES_BASE_URL`), and mark the route (`user_routes.assistant_review`) or
  profile (`assistantReview`) until the pilot saves it in the app.
- Server-side briefings use the same data as the apps: terrain from the DEM
  archives (`ELEVATION_DEM_SOURCES`, no third-party call) or else the
  `<cc>-mef.mef` grid from `TILES_BASE_URL`; forecast wind through the
  Open-Meteo proxy in-process, counted against the user's proxy caps; METAR/TAF
  through the weather cache; the user's synced MSA margins, airspace alert
  levels, planned departure and global wind.
- Limits: `MCP_HOURLY_LIMIT` / `MCP_DAILY_LIMIT` (tool calls per user, default
  120 / 600), `MCP_WRITE_HOURLY_LIMIT` / `MCP_WRITE_DAILY_LIMIT` (route and
  aircraft writes, default 20 / 60); briefing tools also count against `BRIEFING_*` and weather
  lookups against `WX_*`. Saved routes and aircraft need
  `POSTGREST_INTERNAL_URL`; briefings need `TILES_BASE_URL`.

### Admin API

`/api/admin/*` (user list, sign-up/activity stats, ban/unban, enabling
countries, per-country data status and pipeline runs, external-API relay
usage, minimum native app build) is a JSON API
for an operator dashboard. This repo ships only the API; the admin web UI is
deployed separately on its own origin, so script on the main app's origin can
never drive it. Set `ADMIN_APP_ORIGIN` to that UI's origin (e.g.
`https://admin.example.org`): it is trusted for sign-in and passkeys, and it
becomes the *only* origin `/api/admin/*` accepts (requests with any other
`Origin` get 403). Also allow that origin in your reverse proxy's CORS for
`/api/auth/` and `/api/admin/`.

The bundled web proxy (`docker/nginx.conf`) answers `/api/admin/*` with 404:
on the app's origin, which carries the session cookie, the admin API must not
be reachable while `ADMIN_APP_ORIGIN` is unset. Point the admin UI at the api
directly, or set `ADMIN_APP_ORIGIN` and remove that block from the proxy.

Access requires `ba_user.role = 'admin'`. There is no signup path for it --
grant it by hand after the account exists:

```sql
UPDATE ba_user SET role = 'admin' WHERE email = 'you@example.org';
```

A compromised mailbox (email OTP) alone must never be enough, so admins need a
second factor, in one of two modes:

- **Passkey-only (default).** The admin account needs a registered passkey,
  and only a passkey sign-in creates a session for an admin account (a
  correct email code is answered like a wrong one). Bootstrap: sign in by
  OTP, register a passkey, *then* grant the role. Lost the passkey? Demote
  (`SET role = 'user'`), sign in by OTP, register a new passkey, promote again.
  The admin API also checks the session itself: only a session created by a
  passkey sign-in is accepted (`ba_session."signInMethod" = 'passkey'`), and
  an admin can add a passkey only from such a session. After granting the
  role, sign in once more with the passkey. Sessions from before this check
  (migration `20261221000000`) need that too.

  When you grant the role (also when promoting again after a lost passkey),
  first make sure every passkey on the account is the owner's, and end the
  account's other sessions: a passkey someone else registered while they had
  the mailbox would sign in as a valid admin, and nothing can tell it apart.

  ```sql
  SELECT id, name, "createdAt", "deviceType" FROM ba_passkey WHERE "userId" = '<id>';
  DELETE FROM ba_passkey WHERE id = '<unknown passkey id>';
  DELETE FROM ba_session WHERE "userId" = '<id>';
  UPDATE ba_user SET role = 'admin' WHERE id = '<id>';
  ```
- **Cloudflare Access.** If the admin UI and `/api/admin/*` sit behind a
  Cloudflare Access application, set `CF_ACCESS_TEAM_DOMAIN` (e.g.
  `myteam.cloudflareaccess.com`) and `CF_ACCESS_AUD` (the application's
  Audience tag). The api then verifies the `Cf-Access-Jwt-Assertion` token on
  every admin request (signature, audience, issuer, expiry, and that its email
  matches the admin account) and email-OTP sign-in is allowed for admins. Use
  an Access login method that is not the same mailbox.

Either way admin sessions expire after `ADMIN_MAX_SESSION_HOURS` (default 12).

Admins see account metadata and aggregate counts only -- never routes,
positions or flight logs. Banning uses better-auth's admin plugin: it
revokes the user's sessions and blocks sign-in while `banned` is set
(optional expiry). A ban is stored on the user row, so deleting the account
removes it. An already-issued PostgREST JWT stays valid until its 15 min expiry.

### Curated aerodrome details and their preview files (optional, experimental)

If your data pipeline publishes `<cc>-aerodrome-details.geojson` (circuits, noise-sensitive areas, holdings), the
app draws them (no build flag: without the file nothing is shown). A pipeline
may also publish `<cc>-aerodromes.preview.geojson` and `<cc>-aerodrome-details.preview.geojson`: the same data with values that
have not been reviewed yet, marked. The app reads them only when a signed-in **admin** switches Settings → "Curated data" to
"Include unreviewed"; everyone else always reads the approved files. **The preview files sit on the same public tile host as every
other file: anyone who knows the URL can download them.** The admin switch decides what the app shows, it is not access control. If
unreviewed values must stay private, do not publish the preview files to the public host.

### Operator notices (optional)

The apps can show notices such as planned maintenance or an outage. They are
read from a small public JSON document configured at build time
(`VITE_STATUS_URL` for web, `EXPO_PUBLIC_STATUS_URL` for native; unset = no
notices). Host it **apart from the api** (object storage, CDN, static host)
so it stays reachable when the api is down, with CORS allowing your web
app's origin and a short cache lifetime (about a minute). Add its origin to
the web app's CSP `connect-src` (`apps/web/public/_headers`; the build
rewrites the listed origins from `VITE_STATUS_URL`).

```json
{
  "version": 1,
  "messages": [{
    "id": "2026-11-15-maintenance",
    "severity": "warning",
    "title": "Planned maintenance",
    "body": "Sign-in and sync unavailable 06:00-07:00 UTC. Maps and offline data keep working.",
    "startsAt": "2026-11-15T05:00:00Z",
    "endsAt": "2026-11-15T07:00:00Z",
    "platforms": ["web", "android", "ios"],
    "url": "https://example.org/status"
  }]
}
```

`severity` is `info`, `warning` or `critical`; only `id`, `severity` and
`title` are required. A notice shows between `startsAt` and `endsAt` (each
optional); `info`/`warning` can be dismissed per `id`, `critical` stays
until `endsAt`. `platforms`, `minAppVersion` and `maxAppVersion` narrow who
sees it. Text is plain (no HTML) and length-limited; invalid entries are
ignored. Rules and limits: `packages/shared/src/systemMessages.ts`. The apps
re-fetch every 10 minutes and when brought to the foreground, and keep the
last copy for offline use.

### Upgrading a database created before the `openvfr_` role prefix

The database roles were renamed so they cannot collide with another project's roles on a shared Postgres server
(roles belong to the whole server, not to one database): `anon`, `authenticated`, `authenticator`, `api_app`,
`cron_app`, `martin_ro` became `openvfr_anon`, `openvfr_authenticated`, `openvfr_authenticator`, `openvfr_api`,
`openvfr_cron`, `openvfr_martin`. The migrations were edited in place, and `dbmate` does not re-run migrations it
already applied, so an existing database keeps the old names. Either start over (local development:
`docker compose down -v`) or rename the roles once, as the `openvfr` superuser, **on a server that holds nothing but
this database** (grants, policies and memberships follow the role):

```sql
ALTER ROLE anon          RENAME TO openvfr_anon;
ALTER ROLE authenticated RENAME TO openvfr_authenticated;
ALTER ROLE authenticator RENAME TO openvfr_authenticator;
ALTER ROLE api_app       RENAME TO openvfr_api;      -- only if your database has it
ALTER ROLE cron_app      RENAME TO openvfr_cron;     -- only if your database has it
ALTER ROLE martin_ro     RENAME TO openvfr_martin;   -- only if your database has it
```

Then set `PGRST_DB_ANON_ROLE=openvfr_anon` for PostgREST and use the new role names in the connection URLs of the
api, PostgREST and cron (and re-set their passwords: renaming clears an MD5 password).

## 4. Production deployment notes

- Serve the web app's `dist/` output (or the `docker/Dockerfile` image)
  behind any static host or reverse proxy that supports HTTP Range
  requests (required for PMTiles).
- **The tile host must honour HTTP Range on `.pmtiles` on every request,
  answering `206 Partial Content` with exactly the bytes asked for.** A
  PMTiles archive is one large file that clients read in small slices
  (typically 16-64 KB per tile); if the host ever answers a Range request
  with `200 OK` and the whole file, every map tile fetch downloads the
  entire archive -- several hundred MB -- and the native app's HTTP layer
  buffers it into memory, crashing with `OutOfMemoryError`. This has
  been observed happening *intermittently* on a large multipart-uploaded
  object fronted by a CDN whose per-object cache limit was smaller than
  the archive (every request went to origin uncached). Verify with:
  `curl -sI -H 'Range: bytes=100000000-100016383' https://<tiles>/se-basemap.pmtiles`
  -- expect `HTTP/1.1 206` and `Content-Length: 16384`, never `200`. Repeat
  a few times; a single `200` is a failure. Object-storage backends and
  CDNs generally honour Range, but check yours, and keep single archives
  under your CDN's per-object cache limit where possible so they can be
  served from cache at all. The native app also guards against this
  (`apps/native/plugins/withMapLibreHttpGuard.js` refuses non-206 answers
  to Range requests), but that only turns a crash into a missing tile.
- **Tile caching: versioned URLs only.** The apps fetch every tile file
  as `<file>?v=<first 12 hex digits of its sha256>`, taken from the tile
  host's `manifest.json` (`packages/shared/src/tileManifest.ts`). A new
  upload has a new hash and therefore a new URL, so a versioned response
  can be cached for as long as you like. Before their first tile fetch
  the apps wait for the manifest (about 3 s at most) and use the bare,
  unversioned URL only when it can't be loaded. Both apps keep the last
  manifest on the device and use it when the network copy is not there
  within about a second (offline, weak signal), so they keep asking for the
  versioned URLs their caches hold; a downloaded offline copy on native is
  read without waiting. Configure the host and any CDN so
  that:
  - `manifest.json` is never cached (`Cache-Control: no-cache` or a CDN
    bypass); it decides which version every other URL names.
  - Versioned requests may be cached at the edge and in browsers, e.g.
    `Cache-Control: public, max-age=31536000, immutable` on the objects.
    The cache key must include the query string.
  - Unversioned requests are always revalidated: send clients
    `Cache-Control: no-cache` (or `max-age=0`) for them and do not let an
    edge cache keep them without revalidation. They still happen (older
    app builds, a start without a reachable manifest, scripts), and a
    long-lived cached copy of an unversioned URL serves outdated airspace
    and obstacles to everyone who asks for it. With object metadata of
    `immutable` for a year this needs a rule on the host or CDN that
    rewrites `Cache-Control` for requests without `v=`.
  - If you match versioned requests by a query-string test, match the
    parameter `v` itself, not just the text `v=` (a parameter such as
    `dev=` contains it too), or don't add parameters whose name ends in
    `v`. Any other query parameter becomes part of the cache key and
    splits the cache per value.
- **Cloudflare (R2 behind a custom domain):** the CDN cache cannot store
  objects over 512 MB on the Free, Pro and Business plans (Enterprise:
  5 GB by default). If a cache rule marks such an archive as cache-eligible
  (for example "eligible for cache" on the whole hostname), Cloudflare may
  intermittently ignore `Range` and stream the entire object. Add a Cache
  Rule placed *after* any broader cache rule (later rules override earlier
  ones) that matches `ends_with(http.request.uri.path, ".pmtiles")` on the
  tile hostname with **Cache eligibility: Bypass cache**. Requests then go
  straight to R2, which serves correct `206` responses for any archive
  size, so no per-file size list needs maintaining. Confirm with
  `curl -sI https://<tiles>/se-basemap.pmtiles | grep -i cf-cache-status`
  (expect `BYPASS` or `DYNAMIC`, not `HIT`/`MISS`) and repeat the Range
  check above several hundred times, since the failure is intermittent.
  Archives well under the limit can be served from the cache again by a
  second, later rule that makes versioned `.pmtiles` requests (query
  `v=`) cache-eligible and excludes the large ones by name; keep strong
  ETags on for it (PMTiles readers compare the ETag between range reads)
  and repeat the Range check through it. Check each archive's size
  against the limit before uploading, since the archives grow over time.
  For GeoJSON, make only versioned requests cache-eligible, and add a
  response-header rule for requests without `v=` as described in the
  previous point.
- Optional tile host key: you can restrict a separate tile host to your own clients by answering
  only (a) browser requests whose `Origin` is your web app and (b) requests carrying
  `?ovk=<key>` (a CDN/WAF rule; leave `manifest.json` open so app update checks keep working).
  Your clients then need the key: the native app (`EXPO_PUBLIC_TILE_KEY`, added to every tile
  URL and tile fetch), the API server (`TILES_KEY`, added to every fetch under
  `TILES_BASE_URL`) and the web dev-server `/tiles` proxy (`DEV_TILES_KEY`). The web
  build never gets a key: it is recognised by its Origin. Keys are 16-128 characters of
  `A-Z a-z 0-9 _ -`; a malformed native key fails the build (`app.config.js`). They are not
  secrets (the native key ships in the app), only a barrier against other apps reusing your
  host. Unset = no change. See `packages/shared/src/tileKey.ts`.
  **Rollout and rolling a key:** native builds that are already installed send no key, and each
  build carries exactly one, so (1) switch the host rule to blocking only once the oldest build
  you still support carries a key (run it in log-only mode first and watch the keyless native
  traffic, then raise your minimum build), and (2) to roll a key, make the host accept the old
  and the new key together, move the clients to the new one, and remove the old one only after
  the last build holding it is gone. Replacing a key in place blocks every client that still has
  the old one.
- You can deploy the frontend, API, and tile storage as one origin
  (simplest) or three separate origins (see `apps/web/src/utils/env.ts`'s
  `VITE_API_BASE_URL`/`VITE_TILES_BASE_URL`) — both are supported.
- To show Privacy / Terms links on the sign-in screen, set
  `VITE_SITE_BASE_URL` (web) and `EXPO_PUBLIC_SITE_BASE` (native) to the
  origin of a site serving `/privacy` and `/terms`. Unset hides the links.
- `docker/nginx.conf` is a working reference reverse-proxy config for the
  single-origin case (proxies `/api/*` to the API service and `/rest/*` to
  PostgREST; serves `/tiles/*` and hashed JS/CSS assets with appropriate
  caching). It passes the client IP to the API on `/api/auth/` only, where
  the sign-in rate limits are per IP (without an IP every client shares one
  bucket, and a few requests block sign-in for everybody), and drops any
  `CF-Connecting-IP` a client sends (the API trusts that header). Behind
  another proxy or CDN, restore the real client address in nginx first
  (`ngx_http_realip_module`). With a variable in `proxy_pass` (as there, for
  start-up order), a URI part replaces the whole request URI: strip a path
  prefix with `rewrite ... break` instead, as the `/rest/` location does.
- Request body size in your reverse proxy: `/rest/` needs at least 17 MB
  (a flight log is uploaded in one request; its 1 Hz track passes nginx's
  1 MB default after about 2 h of flight, and the database caps one track
  at 16 MiB), `/api/poh-extract` at least 51 MB (50 MB PDF). The API itself
  caps every other `/api/*` body at 1 MB.
- `/api/open-meteo/` (model wind, Open-Meteo) and `/api/elevation/`
  (terrain, OpenTopoData) are relayed by the API server
  (`apps/api/src/externalProxy.ts`): session required, per-user caps, a
  response cache, and a server-wide budget kept under the free tiers'
  per-IP limits (Open-Meteo 600/min, 5 000/h, 10 000/day; OpenTopoData
  1/s, 1 000/day), which all your users share because they leave through
  your server's IP. In any reverse-proxy config of your own, route these
  two paths to the API like `docker/nginx.conf` does: not straight to the
  third-party hosts, and without an nginx cache (it would answer cached
  requests without the session check). `EXTERNAL_PROXY_ANONYMOUS` (API
  server env): `off` (default) answers requests without a session 401;
  `limited` still serves them, with tight per-IP caps and a capped share of
  the upstream budget, only for app builds that predate the session
  requirement. Any other value means `off`. `OPEN_METEO_MAX_IN_FLIGHT`
  (1-4, default 2): Open-Meteo requests the relay keeps in flight at once;
  the free API processes one request per IP at a time and rejects more than
  five pending, so lower it to 1 if other software shares your public IP
  and the api logs `429 (Too many concurrent requests)`.
- Terrain does not depend on OpenTopoData's small free budget alone: whenever
  it can't answer at once (the caller's hourly/daily cap used up, the
  server-wide budget used up or paused after a 429/503, a queue longer than
  2 s, or an error) and no cached answer exists, the API answers
  `/api/elevation/` from your own `<cc>-hillshade.pmtiles` (Copernicus
  GLO-30, ~75-150 m per pixel at the archive's max zoom, coarser than
  OpenTopoData's 25 m but fine for the profile, MSA and AGL limits). Those
  answers cost no upstream budget (`X-Cache: LOCAL`; own per-user cap of
  3 000/h, 20 000/day). `ELEVATION_DEM_SOURCES` (API server env): unset =
  `<TILES_BASE_URL>/<cc>-hillshade.pmtiles` for every available country
  (`<cc>-terrain.pmtiles` or the `next-<cc>-hillshade.pmtiles` twin
  instead when `manifest.json` lists one, the same rule the apps use; nothing when `TILES_BASE_URL` is
  unset); `off`; or a comma-separated list
  of archive URLs and/or absolute file paths (e.g. a volume with the archives
  mounted into the API container, which avoids HTTP entirely). Over HTTP the
  API only accepts `206` answers no larger than the range it asked for, so
  the Range requirement on the tile host above applies here too. The set is
  re-read every hour (every 2 minutes after the registry or an archive
  could not be read), so new countries and rebuilt archives are picked up.
- Model wind/weather does not have to depend on Open-Meteo's free budget
  either: the API answers `/api/open-meteo/` locations from precomputed
  per-country **weather grids** (`apps/api/src/wxGrid.ts`) whenever a grid
  holds the exact request (`X-Cache: LOCAL`, no upstream budget, own
  per-user cap of 3 000/h, 20 000/day). The apps only ever ask for points on
  a 0.05° lattice (`snapCoord`) or at aerodrome coordinates, in knots and
  unix time, so a finite set of points per country covers every in-country
  request; points outside every grid, other request shapes and grids older
  than 2 h go the normal relay way (cache, then upstream). A grid is an
  `OVWX` file (layout documented at the top of `wxGrid.ts`): Open-Meteo's
  answers for every lattice point inside the country plus a sea/border
  buffer and for each aerodrome — `minutely_15` slots of the surface bundle
  and all pressure-level winds (Open-Meteo's `current` is the `minutely_15`
  value of the current slot), and optionally hourly wind per level from
  00:00 UTC yesterday for 17 days (route-planning forecast wind; without it
  those few requests use the upstream budget) — produced by a scheduled job of your own against a
  self-hosted Open-Meteo instance (`ghcr.io/open-meteo/open-meteo` in remote
  mode answers exactly like the public API with its default model
  selection; self-hosting has no call limits and no commercial-use
  restriction). Publish each build under a new file name and then a pointer
  `{"file": "<name>.wxg"}` next to it; the API re-reads pointers every 2
  minutes and reads grids with Range requests (same `206` rule as above).
  Serve the pointer with `Cache-Control: no-cache` or a max-age of at most
  ~60 s, and make sure your tile host / CDN does not override that with a
  long edge TTL: a pointer cached for hours keeps the API on an old grid,
  which it stops using after 2 h (requests then go upstream again). The
  `.wxg` files themselves never change and may be cached like the other
  versioned tile files.
  `WX_GRID_SOURCES` (API server env): unset =
  `<TILES_BASE_URL>/wx/<cc>/latest.json` for every available country
  (nothing when `TILES_BASE_URL` is unset; a missing pointer just means no
  grid for that country); `off`; or a comma-separated list of pointer and/or
  `.wxg` http(s) URLs / absolute file paths (relative paths are ignored with
  a warning; the same rule applies to `ELEVATION_DEM_SOURCES`). The admin External APIs data shows
  which grid each country uses and its age.
  Open-Meteo's free tier is for
  non-commercial use only (open-meteo.com/en/terms); a commercial
  deployment needs an Open-Meteo API subscription.

## 5. App updates (native, optional)

The native app can take JavaScript and asset updates from your own static
host, without a store release (`expo-updates`, Expo Updates protocol v1). Off
unless configured: without it the app only runs the bundle built into the
binary. Changes to native code (new or upgraded native packages, Expo/React
Native upgrades, config plugins, permissions, icons) always need a store
build; each binary only takes updates built for its exact native setup.

**Build** (`apps/native/app.config.js`, set like the other build variables):

- `EXPO_UPDATES_BASE`: https origin of the update host. The app checks
  `<base>/manifest` once per cold start (and again on return to the
  foreground after an hour or more in the background), never waits for it,
  and uses a new update from the next cold start. An update published with
  `--urgent`, and a roll back to the built-in bundle, are applied at the next
  safe moment instead: the app restarts into it when it was just opened or
  comes back from the background, never while a flight is active, and at most
  once per update (`apps/native/src/components/AppUpdateGate.tsx`).
  A crash at start that expo-updates cannot recover from (a native exception
  in the map library, say) is caught by a crash-loop breaker: a start counts
  as unhealthy (only a start that mounts the map counts) until the map style
  has loaded and the app stayed up ten seconds, or the app went to the
  background. After two unhealthy starts in a row
  with the same update, the next start shows a screen without the map that
  fetches an update and restarts into it, with "Start normally" to try again
  (`apps/native/src/utils/bootGuard.ts`, `SafeModeScreen.tsx`; rules in
  `packages/shared/src/bootGuard.ts`).
- `EXPO_UPDATES_CODE_SIGNING_CERT`: the signing certificate, as its PEM text
  (handy as a CI variable; written to the gitignored
  `apps/native/.updates-certificate.pem` when the config loads) or as a path
  relative to `apps/native`; required. It belongs to your deployment: keep it
  out of the repository like the other build identifiers. Create a key pair once with
  `npx expo-updates codesigning:generate --key-output-directory <secret dir>
  --certificate-output-directory <dir> --certificate-validity-duration-years 10
  --certificate-common-name "<your name>"`. Keep the private key out of the
  repo (a CI secret); the app accepts only updates signed with it.
- The runtime version is a fingerprint of the native setup and of this
  config: build and publish with the same values of every variable
  `app.config.js` reads (`EXPO_UPDATES_BASE`, `EXPO_UPDATES_CODE_SIGNING_CERT`,
  `EAS_PROJECT_ID`, `EAS_OWNER`, `PASSKEY_RP_ID`, ...). `EXPO_PUBLIC_*` values
  do not change it, but the update carries them: publish with the build's.
  `node scripts/updates/runtime.mjs --platform <p>` prints it.
  Install dependencies from the lockfile before publishing: native packages
  count by name and version, the pnpm patches in `patches/` by content
  (`apps/native/fingerprint.config.js`).
- Updates must not break data stored on the device for the code they
  replace: a channel switch or a rollback can start older JS on data a newer
  update wrote. Keep local storage changes readable by the previous version.

**Publish** (from `apps/native`, same environment as the build; CI does this
with `.github/workflows/publish-update.yml`, see the README next to it):

```bash
node scripts/updates/publish.mjs --platform android --channel production --key <private-key.pem> [--upload]
```

It exports the bundle, signs the manifest and writes `dist-updates/bucket/`,
laid out as the host serves it: `assets/<sha256>` (content-addressed, never
changed: cache for a year), `m/<channel>/<platform>/<runtime>` (the live
update, a static `multipart/mixed` file), `state/...` (what is live, and a
rollback pin), `history/...` (every published manifest) and
`runtimes/<platform>/<runtime>.json` (store builds per runtime,
`--register-build`). With `--upload` it writes them to an S3-compatible bucket
(`R2_UPDATES_ACCOUNT_ID` or `R2_UPDATES_ENDPOINT`, `R2_UPDATES_BUCKET`,
`R2_UPDATES_ACCESS_KEY_ID`, `R2_UPDATES_SECRET_ACCESS_KEY`, optional
`R2_UPDATES_REGION`, default `auto`): assets and history first, then `m/`,
then `state/`. Otherwise upload them yourself in the order listed in
`dist-updates/objects-<platform>-<channel>.json`, with the content types it
lists (the `m/` object must be served as `multipart/mixed; boundary=...`
exactly). The signing key can also come from `EXPO_UPDATES_PRIVATE_KEY` (PEM
text); it is checked against the certificate the app is built with, and no
child process (bundler, config plugins) ever sees it: `--prepare` does all of
that in a step without secrets, `--prepared` signs and uploads.
`--require-build` refuses a runtime no store build has, `--skip-unchanged`
publishes nothing when the live update has the same files, `--from <history key
or file>` / `--previous` publish an earlier update again (rollback; the assets
are already on the host; a rollback pins the code it left, which
`--respect-pin` then does not publish again; a rollback takes the runtime from
the history key or `--runtime`, so an older store build can still be rolled
back), `--verify-live` (with `--go-live`) reads the update back through the
public host and fails unless it is served as published, `--rollback-to-embedded` sends
clients back to the built-in bundle, `--urgent` marks a new update or a
rollback as urgent (see above). The header of `publish.mjs` lists every
option.

**Host**: any static host that answers `GET /manifest` with the file
`m/<expo-channel-name>/<expo-platform>/<expo-runtime-version>` (three
request headers; check each before it becomes a path: platform `ios` or
`android`, no `/` or `..` anywhere), served as
`multipart/mixed; boundary=openvfr-update-part-7c1e5a9d` with
`cache-control: private, max-age=0`, and adds the response headers
`expo-protocol-version: 1` and `expo-sfv-version: 0`; and serves
`assets/<hash>` with its content type and
`cache-control: public, max-age=31536000, immutable`. `apps/native/scripts/updates/nginx.conf` does
this; behind a CDN, either do not cache `/manifest` or include the three
headers in the cache key. A 404 means "no update" and the app keeps what it
has.

**The app's own HTTP cache**: on Android, expo-updates checks through an OkHttp
client with a disk cache keyed by URL, and `/manifest` is one URL for every
channel. A 404 stored while the phone asked for a channel with no update came
back as a `304` (the stored copy's date as `If-Modified-Since`) after the switch
to the second channel, and the phone never saw its update. The builds therefore send
`cache-control: no-store` with every update request (`updates.requestHeaders`
in `app.config.js`, repeated in the channel override in `src/appUpdates.ts`), so
the manifest is never read from or stored in that cache. Builds from before
this need a fresh install or any later response for that URL to recover.

**Channels**: every binary asks for `production`. When the build has a
second backend (`EXPO_PUBLIC_STAGING_API_BASE`), switching the app to it
also switches the update channel to `staging`, and back. Under `staging` the
built-in bundle is not used as a fallback, so the first start after
switching waits for the staging download; publish a `staging` update for every
runtime your testers have. (`staging` was called `beta` until 2026-12-06; a phone that still remembers the old name is switched to `staging` by the app, see
`src/appUpdates.ts`. The channel names live in `updateChannelNames.js`.) Note: `app.config.js` loads `updateChannels.js`, and the native
fingerprint (the runtime) covers the files the config loads, so **any edit to
`updateChannels.js`, even a comment, gives every build a new runtime** and needs new
store builds. Anything the JavaScript or the scripts alone use goes in a file the
config does not load.

**Cleanup**: `node scripts/updates/cleanup.mjs [--dry-run]` (bucket variables as
for `--upload`; CI runs it after every successful publish). Per channel,
platform and runtime it keeps the live update and its original, plus the
newest 3 (staging) / 5 (production) original updates as rollback targets; the
latter only for the 3 newest runtimes per platform by registered store build
(all runtimes when a platform has none registered); older runtimes keep only
what is live, so old installs still get their last update. Other history
entries are deleted. Assets no kept update refers to are deleted by the first
run at least 24 hours after the run that found them unreferenced (a device may
still be downloading a replaced update); never by age (an unchanged asset is
still used by today's update). If what `state/` says is live is missing or
unreadable, or the `m/` object serves something else (a publish stopped
between the two writes), it deletes nothing and names the group. Each
successful run writes `gc/last-success.json`: an old one means the cleanup
keeps failing or no longer runs. Run it only when no publish runs at the same
time (publishing skips assets that already exist). Options: `--keep-<channel>`
(staging 3, production 5), `--keep-runtimes`, `--grace-hours` (whole numbers). One
update costs about the size of its JavaScript bundle per platform (several MB);
images and fonts are stored once.