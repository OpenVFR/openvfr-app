# open-vfr Architecture

Deep-reference document for the project's technical design. Covers the full tech stack, map layer model, data pipeline, external sources, and phased roadmap. Intended for human contributors and as supplementary context when building features.

---

## 1. Technology Stack & Migration Path

| Domain | MVP (Current — Implemented) | Future State (Native EFB) |
| :--- | :--- | :--- |
| **Frontend Shell** | React PWA + Vite (TypeScript, CSS Modules) | React Native (Expo) |
| **Map Engine** | MapLibre GL JS + `@protomaps/basemaps` v4 | MapLibre Native |
| **Map Tile Format** | PMTiles (Cloud-Optimized, HTTP Range Requests) | PMTiles |
| **Tile Storage** | Server-side static files, no offline copy (the web app needs a connection for map data) | Device File System (per-country downloads + automatically kept aviation data) |
| **Aviation Data** | Static GeoJSON files served by Vite / nginx | *Same* |
| **Landuse / Landcover** | Static per-country PMTiles (`osm-landuse` vector source) | *Same* |
| **Local DB (Relational)** | RxDB via IndexedDB | AsyncStorage (RxDB-via-SQLite deferred — see `docs/native.md` §7) |
| **Backend DB** | PostgreSQL + PostGIS (docker-compose `db` service) | *Same* |
| **Backend API** | **Hono active** (POH extraction proxy on port 5200); PostgREST + better-auth deferred to Phase 6 | *Same* |
| **Data Harmonization** | *(planned Phase 4)* DuckDB (NOTAM/METAR ETL pipelines) | *Same* |

**Map data is static:** every map layer (basemap, airspace, aerodromes, navaids, obstacles, landmarks, landuse) is pre-built PMTiles/GeoJSON on object storage. Martin, the former MVT tile server, is retired: no layer used it any more. A **Hono API server** (`api` service, port 5200) is also active: it proxies POH PDF uploads to the Gemini File API and returns structured aircraft performance data.

**Hosting decision (supersedes the Phase 1.7 assumption below that Martin/PostGIS eventually serves *all* aviation layers):** bulk, AIRAC-cadence data (basemap, airspace, obstacles, navaids, waypoints, runways, and landuse once tiled) is pre-rendered to static PMTiles/GeoJSON and served from object storage/a CDN — zero egress cost regardless of read volume, which a live Martin/PostGIS tile server serving these same bulk layers would not have. Martin/PostGIS stays live and self-hosted **only** for genuinely dynamic data: NOTAM/METAR-TAF, temporary/live-toggled airspace activation, and user-generated content (custom minor-airport fields, noise-sensitive/DND zones, circuit patterns). See [`docs/self-hosting.md`](self-hosting.md) for how to generate and serve the static data yourself.

**Native migration path:** The React PWA is intentionally structured to allow a future move to React Native (Expo) for in-cockpit use. MapLibre GL JS → MapLibre Native, PMTiles via device filesystem, local persistence via `AsyncStorage` (same schema/key names as web's RxDB collections, round-trips through the server unchanged — RxDB-via-SQLite-adapter was investigated and deferred, see `docs/native.md` §7 for why). The aviation data format (GeoJSON) and data-prep pipeline are identical in both environments. The native app lives in `apps/native/` — see [`docs/native.md`](native.md) for full developer reference including passkey setup.

---

## 1.5 Phase 6 Backend Architecture (Planned)

User auth and cloud sync are deferred to Phase 6. The **Hono service is already running** (`api` service, port 5200) for the POH extraction proxy — Phase 6 will expand this same service rather than introduce a new container. When implemented, the full backend will be a thin layer on top of the existing PostgreSQL + PostGIS instance.

### Stack

```
PostgreSQL + PostGIS  (existing db service)
  ├── PostgREST        — auto-generated REST API over aviation/user tables
  └── better-auth      — auth middleware (manages its own tables in same PG)

Hono (TypeScript)      — thin HTTP gateway; mounts better-auth + proxies PostgREST
nginx                  — reverse proxy in front of everything
```

### Why this stack

This project uses self-hosted PostgreSQL + PostGIS (already running) with PostgREST, Hono, and better-auth added as lightweight services. Supabase is explicitly **not used** — it bundles ~8 containers (PostgREST + GoTrue + Realtime + Storage + Kong + Studio + ...) that would replace the existing `db` service and add significant operational overhead.

| Component | Why chosen |
|---|---|
| **PostgREST** | Auto-generates a REST API from PostgreSQL schema with row-level security. Zero code for CRUD on aviation/user data tables. Single stateless binary added to docker-compose. |
| **Hono** | Lightweight TypeScript web framework (~14 KB, zero deps). Mounts better-auth as middleware and adds any custom endpoints PostgREST can't express. Runs on Node.js, Bun, or any edge-worker runtime — same code. |
| **better-auth** | TypeScript auth library that lives in your codebase (not a separate service). Manages its own tables in the existing PostgreSQL instance via auto-migration. Provides `better-auth/react` hooks (`useSession`, `signIn`) that slot directly into the React PWA. Supports email/password, OAuth, magic link, passkeys, 2FA. |

### Data flow

```
React PWA
  → better-auth/react → Hono (auth endpoints)  → PostgreSQL (better-auth tables)
  → fetch/RxDB sync  → Hono → PostgREST        → PostgreSQL (user_routes, aircraft_profiles …)
  → MapLibre sources → static PMTiles/GeoJSON on object storage
```

### Cloud sync

User data lives on the device first (RxDB/IndexedDB on web, AsyncStorage on native) and works fully offline. Signed-in devices sync it two-way with the `user_*` tables through PostgREST, using one engine shared by both apps (`packages/shared/src/cloudSync.ts`, column mapping in `packages/shared/src/cloudSyncRows.ts`, local storage side in `apps/web/src/sync/cloudSync.ts` and `apps/native/src/sync/cloudSync.ts`):

- Every row carries `updatedAt`; the newest version wins. The database enforces this (migration `sync_tombstones`): an upload older than the stored row, or not newer than the row's delete, is ignored.
- Deletes leave a tombstone (`user_sync_tombstones`, written by a trigger on every `user_*` table). Clients delete through `rpc/sync_delete`, passing when the user deleted the row (it may have been queued offline), so a delete and a later re-create of the same settings key stay in order on that device's clock. A device removes its copy only when the tombstone is newer than its own last edit, so an upload that failed offline is never mistaken for a delete made elsewhere.
- Database rules are covered by `db/tests/sync_tombstones.test.sql`, `db/tests/user_data_limits.test.sql` and `db/tests/flight_log_updates.test.sql` (`psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/tests/<file>` as the migration owner; each one transaction, rolled back).
- Limits per user (migration `user_data_limits`, tests in `db/tests/user_data_limits.test.sql`): column size caps (e.g. one flight log track 16 MiB, one route's waypoints 1 MiB) and row counts (routes 5 000, aircraft 500, waypoints 20 000, settings 1 000, flight logs 10 000). Re-uploading or editing an existing row always passes; only a new row past the count is refused. Both limits raise `check_violation`, which PostgREST answers with 400: a permanent rejection the sync engine logs and does not retry.
- Tombstones are kept 365 days. A device offline longer than that may upload a row that was deleted elsewhere again.
- Device clocks: timestamps more than 2 minutes ahead of the server are clamped, and the device adopts the stored value, so one fast clock cannot make every other device's edits lose. Last-write-wins still compares device clocks otherwise.
- A device syncs in idempotent rounds: send queued deletes, compare `(id, updated_at)` lists and tombstones, download what is newer on the server, upload what is newer locally. Rounds run at sign-in, shortly after a local change, every 5 min, on app foreground / tab visible / back online, and with backoff after a failure until they go through. Every request has a timeout. A row the server rejects permanently (4xx) is not retried in that session; the engine keeps it with a reason (too large, account limit, refused; `rejectionReason`) and the route, aircraft and flight-log lists show "Not synced" on it, since it then exists on that device only.
- The PostgREST JWT used for sync is cached per account: stopping sync (sign-out, account switch) drops it, and sync only uses a JWT whose `sub` is the account being synced. A token left over from the previous account would download that account's rows into the new one's copy and later upload them into the new account.
- `user_flight_logs`: a completed log is editable by its owner since migration `flight_log_updates` (setting its aircraft, joining logs, the planned route in `route_json`), under the same last-write-wins guard. New logs still go up as plain inserts (`insertNewRows`: no UPDATE privilege needed), only logs the server has as upserts, and `route_json` is only sent when a log has one, so clients keep uploading new logs to a server without that migration. Joining two logs saves the combined log as a new one and deletes both parts (an insert, never an edit, so it is safe on such a server too). The in-progress log never leaves the device. Neither do simulated logs: flights flown in Simulate mode or from an external simulator are only logged when the "Log simulated flights" setting is on (default off), are marked `simulated` (any simulated fix marks the whole log, `simulatedFixAction` in `@open-vfr/shared/flightLogStats`), tagged SIM in the list, left out of totals and never synced (`isSyncableLog`); deleting one queues no server delete. Native does not sync settings (per-device); web syncs them by key with a locally kept modification time, and a setting never edited while signed in is download-only (it may be a default or a previous account's value).
- Sign-out first tries to send everything and asks before wiping local data that has not reached the server.

---

## 2. Map Rendering Architecture: The "Map Sandwich"

MapLibre GL JS renders all layers. Style is defined in `apps/web/src/styles/map-style.ts` (TypeScript, not a static JSON file). Layer and source IDs are declared as constants there.

**Never use Mapbox GL JS v2+, Mapbox Studio, or Mapbox APIs.** Use MapLibre GL JS exclusively.

### Source Groups (render order, bottom to top)

| # | Source ID | Type | File | Description |
|---|---|---|---|---|
| 1 | `protomaps` | vector/PMTiles | `apps/web/public/tiles/<cc>-basemap.pmtiles` (active country) | OSM basemap (terrain, water, roads, cities). maxzoom=12 |
| 2 | `ofm` | GeoJSON | `apps/web/public/tiles/se-airspace.geojson` | Airspace polygons |
| 3 | `ofm-aerodromes` | GeoJSON | `apps/web/public/tiles/se-aerodromes.geojson` | 191 aerodrome/heliport points |
| 4 | `ofm-navaids` | GeoJSON | `apps/web/public/tiles/se-navaids.geojson` | 90 VOR/NDB points |
| 5 | `ofm-waypoints` | GeoJSON | `apps/web/public/tiles/se-waypoints.geojson` | 296 MRP/RP waypoints |
| 6 | `ofm-runways` | GeoJSON | `apps/web/public/tiles/se-runways.geojson` | 190 runway centrelines |
| 7 | `openaip-obstacles` | GeoJSON | `apps/web/public/tiles/se-obstacles.geojson` | 3,667 obstacle points |
| 8 | `osm-landmarks` | GeoJSON | `apps/web/public/tiles/se-landmarks.geojson` | OSM visual landmarks (churches, masts, etc.) |
| 9 | `osm-landuse` | vector/PMTiles | `apps/web/public/tiles/se-landuse.pmtiles` | OSM farmland/residential/commercial/industrial polygons, tiled with tippecanoe. Fills Protomaps landcover gap at z11–z12. |

### Airspace Layers

Layers are grouped by *kind*, not by class. Layer IDs follow `airspace-{fill,inset,border,label}-{kind}`:

| Kind | Layer suffix | Contents | Colour |
|---|---|---|---|
| CTR | `-ctr` | `type == CTR`, any ICAO class A–F or unknown class (`class == CTR`) | per class (`controlledStyle()`); class C CTR is magenta; unknown class neutral grey (`unknownCtl*`); fill fades out above zoom 10–12 |
| TMA / CTA | `-tma` | every other class A–F polygon (TMA, CTA, …), and TMA/CTA of unknown class (`class` TMA/CTA) | A dark magenta; unknown class neutral grey with inset band; B/C/D blue with inset band; E same blue as a thicker line only (no band/fill); F thin lighter line; near-clear map fill |
| RMZ / ATZ / TMZ | `-g` | `type` in RMZ/ATZ/TMZ (filed under class G in the data) | thin dashed grey outline |
| Restricted | `-restricted`, `-border-danger` | class `R`, `TRA`, `TSA`, and danger areas (`class D` + `type D`) | red (R, danger dashed), paler orange (TRA and TSA); faint map fill (`rMapFill`, `traMapFill`) with an inset band (`RESTRICTED_INSET`), because stacked fills multiply and hide the map |
| Activity | `-activity` | GLDR, MODEL (default off; includes type `DRONE`: areas that only forbid drones and model aircraft, never warned about) | yellow/green |

Class G (the default airspace) is never drawn. The data's class `D` mixes ICAO Class D (type CTR/TMA) with danger areas (type `D`); `airspaceDisplayClass()` in `@open-vfr/shared/airspaceColors` maps the latter to `R`. Every polygon keeps its class in its on-map boundary label (e.g. `C 1500ft MSL-FL065`, `CTR D SFC-2000ft MSL`).

**TSA (temporary segregated area).** Class/type `TSA` (Denmark, FL125 and up) is drawn and treated exactly like a TRA (`TEMPORARY_RESERVED_CLASSES` / `isTemporaryReserved()` in `@open-vfr/shared/airspaceColors`): the restricted layers and switch (`RESTRICTED_FILTER` in `@open-vfr/shared/airspaceMapExpressions`; native has its own static-colour `tsa` variant), TRA orange, alert category `restricted` (red), pre-flight and leg advice as a restricted area, profile band with its designator. The on-map label adds the type (`<name>  ·  TSA  ·  <limits>`), popups and alert badges say TSA (`TEMP SEGREGATED`), speech says "segregated area". The restricted switch is not one of the optional switches the tile manifest's `airspace_classes` can hide (`airspaceLayers.ts`), so it stays for a country that only has TSAs.

**Controlled airspace of unknown class.** When a source record has no ICAO class, the data pipeline sets `class` to the type (`CTR`, `TMA`, `CTA`; `CLASSLESS_CONTROLLED_TYPES` in `@open-vfr/shared/airspaceColors`). The apps draw it on the controlled layers (`CONTROLLED_LAYER_CLASSES`, filters and label in `@open-vfr/shared/airspaceMapExpressions`, shared by web `map-style.ts` and native `AviationMap.tsx`, which has one static-colour `unknown-{ctr,tma}` variant) with the label `CTR unknown class SFC-2000` and treat it as needing a clearance (`needsClearance()`): alert category `controlled` (yellow), the pre-flight check (penetration with an "unknown class" title, the radio check), leg altitude advice, controlled-airspace-above in point searches, and the profile chip `CTR?`. Any new check that keys on ICAO classes must go through `needsClearance()` / `isControlledLayerClass()` rather than a literal `A`-`D` list.

Altitude filter: `AltitudeSlider` → `buildAltitudeFilter()` → `map.setFilter()` per layer. Uses `lower_ft` GeoJSON property. Default ceiling FL095 (9,500 ft). `AIRSPACE_BASE_FILTERS` constant in `map-style.ts` mirrors initial filter state — do not read filters back from the map object after `styledata`.

**`class` vs `type` distinction:** `class` = display bucket used for styling above. `type` = raw OFMX `codeType` (CTR, TMA, CTA, D, R…). Both fields are present; `AirspacePopup` uses `type` for the human-readable label and `class` for colour.

### Aerodrome Layers

- `aerodromes-icon` — MapLibre `symbol` layer. Canvas-drawn icons via `apps/web/src/utils/aerodromeIcons.ts`. AD/AH = blue circle + crosshair (`ad-airport`); HP = purple circle + H (`ad-heliport`). Icon size interpolates 0.45→0.85 across zoom.
- `aerodromes-label` — ICAO code. minzoom=8. `text-offset [0, 1.0]` clears the larger icon.
- Click popup: `AerodromePopup` via `queryRenderedFeatures` with ±10 px bbox hit detection. Shows frequencies, runways, PPR, contacts, fuel.

### Navaid Layers

- `navaids-vor-icon` + `navaids-vor-label` — MapLibre `symbol`. Canvas icon: indigo hexagon + 6 ticks + centre dot (`nav-vor`). minzoom=6/7.
- `navaids-ndb-icon` + `navaids-ndb-label` — MapLibre `symbol`. Canvas icon: orange double-circle + 4 cardinal ticks (`nav-ndb`). minzoom=6/8.

### Waypoint Layers

- `waypoints-mrp-icon` + `waypoints-mrp-label` — MapLibre `symbol`. Canvas icon: teal filled triangle (`wp-mrp`). minzoom=8/9.
- `waypoints-rp-icon` + `waypoints-rp-label` — MapLibre `symbol`. Canvas icon: lighter teal outline triangle (`wp-rp`). minzoom=9/10. Default off.

### Runway Layer

- `runways-line` — surface-colored: ASPH=grey, GRASS=green. minzoom=11, fades in at z12.

### Obstacle Layers

- `obstacles-circle` — `symbol` layer: one real symbol per crowd of the same `kind`, the tallest one, with the number it stands for in `obstacles-badge` + `obstacles-badge-count`; `obstacles-hazard` (`symbol`) lies over it in flight: the same picture in red or amber (a turbine stays white with a red or amber edge) for those near the own altitude (`hazardFilter`, `hazardIconImage`; pictures from `@open-vfr/shared/hazardIcon`, never a disc or ring, which reads as a NOTAM). The groups come with the data (`n8`..`n15`, highest top `t<z>` per feature, `@open-vfr/shared/pointSymbolStyle`), nothing is grouped on the device; a file without them draws every symbol. A tap on a group zooms in until it splits (in flight it opens the card). Icons via `registerObstacleImages()` in `apps/web/src/utils/obstacleIcons.ts`. minzoom=8 (known low ones from z9 / z10).
  - Properties of a grouped obstacle / landmark file, per whole zoom level z from 8 to 15: `n<z>` = drawn at z, stands for this many, itself included (missing: not drawn there; `n15` is on every feature, a file without it is not grouped). Obstacles also `t<z>` = highest top of the group in ft AMSL, only when another member reaches higher than the drawn one, and `e<z>` = 1 when that top rests on an estimated height. The tallest obstacle stands for a group, at most 2 NM from its members; one known to be lower than 90 m (zoom 8) or 60 m (zoom 9) has no symbol of its own there and only counts in a group near it. Landmarks: known 60 m or higher first, then a named one (a mast with `mast_type` lighting is a kind of its own), drawn where neither symbol nor number lands on another kind's symbol; below zoom 10 only lighthouses, water towers and 60 m or higher, low chimneys from 11, floodlights from 12. All are drawn (`n` = 1) from zoom 12 (obstacles) and 14 (landmarks).
- `obstacles-label` — `obstacleMapLabel`: top AMSL rounded up (of the group), minzoom=10; highest first where not all fit; exact figures of a single one from z13.
  - Icon shapes: wind turbine (tall slim tower + 3 tapered blades, white with a dark outline), tower (lattice mast, dark slate), chimney (tapering stack, dark slate), building (rect outline, grey), other (warning triangle, orange).
  - Icons drawn at 2× resolution onto `HTMLCanvasElement`, registered with `map.addImage(id, imageData, { pixelRatio: 2 })` inside `styledata` handler.
- License: CC BY-NC 4.0, © openAIP. Attribution required in UI.

### Landmark Layer

- `landmarks-icon` (web) / `landmarks-circle` (native) + `landmarks-badge(-count)` — grouped like the obstacles; `landmarks-label` — names from z13. OSM visual landmarks (churches, masts, windmills, water towers, chimneys, lighthouses). `mast_type: lighting` marks a floodlight (own symbol and name via `landmarkKind`, `kind` stays mast); `height_est_m` is the data's estimate for a mast type known to be low. Icons via `apps/web/src/utils/landmarkIcons.ts`. minzoom=8 (below 10 only lighthouses, water towers and 60 m+). Colours: `LANDMARK_COLORS` in `@open-vfr/shared/featureColors`.
- Deduplicated against OpenAIP at data-prep time (masts/chimneys within 200 m of an OpenAIP tower/chimney suppressed; windmills within 300 m of a wind_turbine suppressed).

### UI Controls

| Component | Location | Purpose |
|---|---|---|
| `RegionSelector` | Settings panel | Country picker built from `GET /api/countries` (`useCountries`). One active country at a time (`MAX_SELECTED_COUNTRIES` in `@open-vfr/shared/countries`); the selection is a list so the limit can be raised later. The active country drives the per-country tile sources. Region change swaps the `osm-landuse`/hillshade/contour sources — no style reload. |
| `LayerPanel` | Floating, below RegionSelector | Toggle visibility per `LAYER_GROUP`. CSS `--group-color` vars. |
| `AltitudeSlider` | Floating, top-right | Airspace ceiling filter (default FL095). |
| `AerodromePopup` | Absolute-positioned | Aerodrome click detail. `--popup-x`, `--popup-y`, `--popup-translate` CSS vars. Flips above/below viewport y. |
| `AirspacePopup` | Absolute-positioned | Airspace click detail. SVG altitude diagram, gap detection, ceiling-first sort. |

### Pluggable Basemap Architecture

The map supports swappable basemaps without reloading the MapLibre instance, preserving pan/zoom/rotation.

- **Default:** Protomaps vector tiles (`pmtiles://…`). **Alternative:** satellite raster tile provider.
- **Web UI:** Vector/Satellite segmented control at the top of the side pane's Layers section (`LayerPanel.tsx`), followed by the Altitude Filter slider — no separate map button or side-pane section for either.
- **Swap mechanism:** MapLibre runtime API (`map.addSource`, `map.addLayer`, `map.removeLayer`, `map.removeSource`, layer ordering). **Never reload the full style object** — this drops aviation sources, resets all filters, and clears registered images.
- **Offline fallback:** If basemap tiles fail, aviation layers continue rendering on a blank background.
- **Dynamic contrast:** `basemapMode: 'vector' | 'satellite'` React state triggers `map.setPaintProperty()` sweep in the `useEffect` that watches `basemapMode`. Two passes:
  1. `AVIATION_LABEL_LAYERS` (exported from `map-style.ts`) — `text-halo-color: '#ffffff'` always; `text-halo-width` 1.5→2.5 px on satellite, restored to 1.5 on vector.
  2. `AIRSPACE_BORDER_WIDTHS` (exported from `map-style.ts`) — per-layer `line-width` boosted on satellite (e.g. Class C 2.0→2.5, Class E 1.5→2.0); restored to original values (including `match` expressions) on vector. Both passes use the same `isSat` flag so the switch is a single atomic effect.

### Countries: active set, safety set, data on the device

There is no country picker. The data files are per country (`<cc>-airspace.geojson`, ...); the app derives which
countries to load (`packages/shared/src/countryScope.ts`):

- **Active set** = countries in view (from z6) + on the route + at the own position + the home country (route and position:
  every country within `POINT_MARGIN_KM`, 30 km, since the alerts look across a border before the aircraft reaches it;
  over the sea the nearest country within 150 km). Countries are coarse land outlines (`@open-vfr/shared/countryShapes`,
  generated by `packages/shared/scripts/build-country-shapes.mjs` from the API's Natural Earth outlines, ~120 KB), not
  the region boxes: those overlap (Bornholm lay in Germany's box, so a Malmö-Bornholm route loaded Germany's whole data
  for the alerts, ~1.6 GB on a device; central Czechia lay in Germany's and Austria's). Map layers,
  alerts, the vertical profile and lookups read these countries' files merged (`countryData.mergeFeatureCollections`,
  exact cross-border duplicates dropped). Web: `@open-vfr/shared/countryData`; native: `apps/native/src/utils/geoJsonCache.ts`
  (`loadTileGeoJson`, `tileDataSource`) and `hooks/useTileData.ts` for the map sources.
- **Safety set** = the active set without the view (route + position + home). Native readers about the flight -- alerts,
  vertical profile, MSA, pre-flight, nearest aerodrome, route weather, live PLOG -- read this set
  (`loadSafetyGeoJson`, `createSafetyTileDerived`), so panning the map never rebuilds their derived data. On web the
  position alerts (airspace, aerodrome proximity, obstacles), the vertical profile, MSA and the pre-flight check read it
  too (`loadSafetyCountryGeojson`, `useSafetyCountries`). The map layers
  and tap lookups read the active set -- except the heavy point layers (obstacles, landmarks, taxiways: Germany alone
  24 MB), which the map also reads for the safety set only: a view touching a large country pulled its whole files and
  froze the JS thread on a device. On native the map draws these three from their display tiles for EVERY country that
  has them (`<cc>-obstacles|landmarks|aeroways.pmtiles`, `DisplayTileLayers` in AviationMap: the same layer sets, ids
  `<id>@cc`, tap and snap included; the stored copy when on the device -- the tiles travel with their dataset in the
  offline download and the automatic save), only what the view needs; the safety set's GeoJSON is for the alerts and the
  declutter, and is drawn only for a country without tiles. As GeoJSON sources the safety countries' points alone cost
  ~300 MB natively (release, device). On web the countries in view outside the safety set use the tiles. Airspace on
  native likewise (`DisplayTileLayers` kind `airspace`, one layer list `airspaceLayers` for the GeoJSON source and the
  tiles): `<cc>-airspace.pmtiles` per country (from the tile pipeline, source layer `airspace`, z4-10, 1-3 MB each).
  Each archive holds all of its country's own airspace (SE's file has Bornholm's: SE alone on a device draws it offline);
  an airspace several countries publish is flagged `also_<cc>` and drawn from one shown archive only -- stored before
  remote (remote counts only online), then alphabetical -- the others hide it (`@open-vfr/shared/airspaceTileDedupe`,
  `extraFilter` of DisplayTileLayers). Per country, not one file of all: offline download, re-upload after a SUP change and the devices' re-download
  stay one country's size as countries are added. Saved and refreshed with the country's airspace, so in flight as current
  as the stored GeoJSON the alerts read. Taps, alerts and the profile keep reading the GeoJSON. On native the safety set's aviation files (a few MB per
  country, no archives) are saved to the device automatically while online (`hooks/useAviationAutoSave.ts`), and the
  terrain tiles within 10 NM of the route where the country's terrain is not downloaded (`hooks/useRouteTerrainSave.ts`,
  `utils/routeTerrainStore.ts`, `corridorTerrain` in shared), so a
  dropped connection in flight leaves airspace, obstacles and alerts working. Rules (pure, tested) in
  `packages/shared/src/deviceAviationData.ts`: missing safety countries are saved also in flight; updates of stored
  copies wait for the ground; auto-saved countries unused for 60 days are removed; the pilot's own downloads are never
  removed.
- **Archive names** (`countryArchiveFile`): `<cc>-<kind>.pmtiles`. In December 2026 basemap, landuse and hillshade were published as
  `next-<cc>-<kind>.pmtiles` for a while: a copy stored on a device under that name is still found, and deleted on the next download or
  removal (native `offlineCache` `storedName`, `ARCHIVE_TWIN_PREFIX`). The API server loads the tile manifest too
  (`apps/api/src/tileManifestSync.ts`, checked at most every 5 minutes when a name is needed), so its terrain DEM and the admin tile-file
  table use the terrain archive exactly where the apps do.
- **Search index** (`search-index.json`, `@open-vfr/shared/searchIndex`): every served country's aerodromes, navaids and
  reporting points without their details; web search and flight-log place names, and the native aerodrome link (which
  then loads only that country's file). Without it the apps fall back to the per-country files.
- **Map sources are files, not objects** (`useMapData` -> `geoJsonCache.mapDataUri`): MapLibre RN's GeoJSONSource
  stringifies an object `data` and passes the string as a prop, so object, string, prop copies and MapLibre's parse all
  stayed in memory. One country = its file (stored copy, else a natively downloaded copy in the cache folder); several =
  their `features` arrays joined as text into one cached file (`@open-vfr/shared/geojsonText`, nothing parsed). Objects
  only where code needs features (ATC ring, details, declutter). Release build, Galaxy Tab A11 (8 GB), tour Lund ->
  Copenhagen -> Hamburg -> Salzburg -> Lund, total PSS: objects 1038 / 1175 / 1526 / 1966 / 1852 MB; files 813-848 /
  936-983 / 1240-1302 / 1615-1648 / 1651-1705 MB (two runs); Hermes heap only 44-72 MB, the rest is native map memory
  **Where it goes with a 4-country route (per-mapping smaps, 2026-12-13, `apps/native/scripts/android-smaps.py`; a debuggable
  build, because `heapprofd`, `showmap` and `malloc_debug` do not work on this device, but `run-as ... cat /proc/PID/smaps` does).**
  Cold start, route ESME-EKCH-EDDH-LOWS, 110 s: ~690 MB with the planned profile hidden (no route: ~400 MB). Hermes heap
  (`[anon:hades-segment]`) ~165 MB and the C allocator (`[anon:libc_malloc]`) ~400 MB. Switching one thing off at a time
  (runtime flags, two cold starts each, run-to-run spread ~±40 MB): the JS-parsed point/area datasets of the route countries
  account for ~270 MB in total (Hermes 165 -> 30 MB, allocator 400 -> 270 MB): obstacles + landmarks ~150 MB, aerodromes /
  waypoints / navaids / runways ~100-180 MB, airspace ~25 MB. The planned vertical profile adds ~90 MB (4,660 native views
  from `react-native-svg` against 784 without it). The native GeoJSON map sources make no consistent difference. A flight
  (561 NM at 1200 kt) then adds ~250 MB allocator and ~70 MB Hermes on top (peak ~1.37 GB in the debuggable build).
  Follow-up measurements (same route, debuggable build, total PSS): the idle app does not leak (823-866 MB over 22 min,
  one reading 962; Hermes live bytes steady at 150-165 MB, ~1 GC per second); removing the per-feature `ObstructionPoint` copy
  (`buildObstructionPoints`) saves only ~10-20 MB of Hermes; `am send-trim-memory` frees ~30 MB, so the allocator holds little
  retained free memory. The decisive test: obstacles and landmarks cut to 10 NM around the route (4-7 % of the features, exact
  distance; half-degree cells keep 35 %) and read through the normal path gave 701 / 707 MB at 110 / 300 s against 825 / 850
  MB for the full files (Hermes 174 -> 84 MB, GC count halved). That is the target of a pre-indexed per-area store.
  Tried: reading obstacles / landmarks as a chunked stream and parsing only the cells along the route and around the
  aircraft: the corridor of a 650 NM route keeps 35-39 % of Germany's features, it is rebuilt several times while the
  position and route settle (each pass rescans every file, 10-33 s) and Hermes keeps the garbage, so the total moved by
  only ~20 MB; not shipped.
  **Obstacles and landmarks are tables on native** (`@open-vfr/shared/pointTable`, `loadSafetyPoints`): each country's file is parsed once,
  turned into columns of numbers and dropped. `pointsIn` gives the points of a box back as the same features in the same order, so
  alerts, profile, MSA and declutter run the same code as web; the types keep both datasets out of `loadTileGeoJson`. Emulator, release build,
  route EDDF-ESNQ (1,172 NM; DE, DK, SE: 158,000 points), total PSS, two runs: 1,389 / 1,412 -> 1,161 / 1,169 MB. Not loading them at all
  saves only ~70 MB more; the chart's bitmaps are 120-150 MB of the rest.
  (tile caches, indexes, GL). Heavy layers from tiles for every country (all four served countries' tiles available):
  585 / 731 / 1082 / 1380 / 1321 MB -- the start back at the single-country release's 584 MB; airspace from tiles too:
  541 / 684 / 1065 / 1329 / 1331 MB (measured with one archive of all countries; now per country). Basemap mounted by view (below): 947-964 / 1065-1080 / 1357-1386 / 1671-1674 / 1583-1624
  MB with four countries (the cap of 6 mounts them all: ~+100 MB at start, lower at the end); the gain grows with the
  number of served countries and on devices up to 4 GB (cap 3).
- **Zoomed out, no per-country ground sources.** Below zoom 6 (a route overview over several countries) the countries'
  basemap, landuse, relief and contour sources are not mounted (`groundSourcesWanted` in `@open-vfr/shared/countryScope`,
  hysteresis 5.7 / 6.2; the shared overview archive draws the map there): each held its whole country's tiles at that zoom.
  Cold start with a 561 NM route over SE, DK, DE and AT (1:6.5M), Galaxy Tab A11, release build, total PSS: 1,030-1,044 MB ->
  853-868 MB. **The display tiles must be published**: without the point-tile and airspace archives
  (`<cc>-obstacles|landmarks|aeroways|airspace.pmtiles`) the app draws the safety countries' GeoJSON as map sources, and the
  same start was 1,750 MB (the landmarks file alone about 600 MB). Simulated flight over that route at 1,200 kt with the map
  loading online in flight: peak 3,371 MB without the tiles, 2,311 MB with them, 2,254 MB with the zoom gate too.
- A camera move by code (map link, search result, locate) feeds the scope an approximate view at once
  (`approxViewBounds`): native did not report the viewport for it, so the countries stayed those of the old view.
- **Map files are versioned:** a stored copy keeps its URI when an update replaces it, so the map gets a copy named by its
  size and modification time (`geoJsonCache` `versionedCopy`), joined files are named by those, every file is written
  beside (unique `.part`) and moved into place, and the caches are dropped on a stored-file change. A load that missed a
  country (its file failed) is returned marked `missingCountries` and completed later. Web: not cached, loaded again after 20 s
  (`onCountryDataRetry`). Native: `mergedCache` keeps it and asks for just the countries that failed, or for which an older stored
  copy stands in: after 20 s, then less and less often (5 min at most), at once when the app comes to the front or the tile host answers
  again, and in the background only in flight. When one arrives, readers are told (`onPartialDataRetry`); nothing is recomputed while the
  retries fail. The contract for derived data (airspace index, stations): it is kept per data key, and the key changes when a
  country that had failed may be there (`tileDataKey`, web `countryDatasetSource`). Note: expo-file-system's `write`/`move`/`copy` are async;
  the code uses the `*Sync` variants (an un-awaited `move` raced the next write).
- **Native file order:** the stored copy when its recorded hash equals the manifest's (or no manifest is known), else the
  network with the stored copy as the fallback. Parsed files are cached per source and dropped a few minutes after their
  country left the active and safety sets.
- **Freshness:** each stored airspace file records its AIRAC cycle, so an expired copy is detected by date alone, offline
  (`useDataFreshness`: map notice, pre-flight prompt, Offline data screen with the last online check).
- **Offline readiness** (`@open-vfr/shared/offlineReadiness`): online the map streams every country in full, so what
  the pilot sees on the ground is no promise for the air (an app that draws only installed countries does not have this
  problem). Per country of the flight: aviation data, basemap (any level) and terrain (only when another country of
  the flight has it) on the device or not; terrain is then checked against the stored terrain itself at the route's
  points in that country (archives overlap at borders), `refineTerrainGaps`, native `hooks/useOfflineGaps` shared by the
  prompt and the banner. Shown as the pre-flight prompt `route-map-not-on-device` (route countries by
  `routeCountriesAlong`, no box margin: a coastal route must not ask for the neighbour's map) with a button to Offline
  data (`add` param ticks the countries), and on the map as `OfflineStatusBanner` (with a route or in flight; always
  when the tile host is unreachable). Connection = a HEAD of the tile manifest every 30 s while the map is shown
  (`utils/connectivity.ts`, two failures for offline); no NetInfo, which would change the native fingerprint.
- **In flight, stored map only** (default; setting `onlineMapInFlight` turns it off): while a flight is active the
  basemap, land use, relief and contours are mounted only from archives on the device (`storedMapOnly` prop of
  AviationMap, `CountryArchiveUrls.show`), and no remote "above level" source. A dropped connection then changes nothing
  on screen, and the pre-flight prompt describes exactly the in-flight map. Aviation layers are unaffected.

Basemap on native, mounted by view: the style holds only the overview and one hidden placeholder layer per stack
position (`basemapSlotLayers`, `slot:<base id>`); each country's stack is a `VectorSource` + layers mounted while the
country is in the scope or near the view, every layer inserted below its slot (so any set of countries keeps the
interleaved order, no style reload), capped by device memory (`capMapCountries`: 2 below 4 GB, else 6; the safety set
always in). With every served country in the style (the earlier design) each source kept its tile cache, the cost grew
with every served country. Relief, contours and the water cover follow the same set. A country downloaded at Low or
Medium also gets its remote archive above that level while online (`aboveLevelStack`, layers `<id>+hi`), so a small
download costs no detail online. iOS check pending (staging update): component layers go through the bridge's style
setters, which aborted iOS on data-driven colours (GeoJSON layers), and the theme has many.

Terrain on native: the offline DEM is one `CompositeDem` (`@open-vfr/shared/terrainDem`) over every downloaded
country's terrain archive (the country the point lies in decides, `demsForPoint`: past its own border an archive's heights
are made up), and
the minimum-altitude grids (MEF) are those of the active countries; the MEF file is part of the automatically saved set.

Terrain archive: `<cc>-terrain.pmtiles` (lossless WebP) when the manifest lists it, else the older
`<cc>-hillshade.pmtiles` (PNG); `countryTerrainFile(cc)` picks, `archiveNames` finds a stored copy under any
of the names. Zooms up to 10 are smoothed and only for relief shading; the deepest zoom (11) has real heights, also just
past the border, and is what every height lookup reads. WebP tiles are decoded by `webpLossless.ts`, plain TypeScript
because Hermes has neither an image API nor WebAssembly (same speed as the PNG path). Map sources take an archive's depth
from the manifest (`archiveMaxzoom`), so contours can be published at another depth.
Contour style: `contourStyle.ts` (reads `elev_ft`, else the older `elev_m`). Summits and passes: `summitLayers.ts` over
`<cc>-summits.pmtiles`, on the web added per country in view (`utils/summitTiles.ts`), on native a display tile kind. Which
summit shows from which zoom, and the label texts, are decided when the archive is made. The 3D view hides them and has its
own peaks. Ground height at a tap: `groundHere.ts`.

Terrain gaps (both apps, `@open-vfr/shared/virtualRadarCalc`): a route sample with no elevation (the elevation API's
`null`, a DEM without the tile) is unknown ground, never 0 ft. `fetchTerrainProfile` marks it `noData` with the higher
known neighbour (`fillTerrainGaps`); `resolveTerrainGaps` (applied by the
profile hosts and inside `terrainForMsa`) gives it the MEF cell maximum over land, or 0 ft without `noData` where the
grid holds sea level (the 0 ft code, or no data inside a grid whose header says SEA_MASKED: built with the land mask and no DEM
void over land), so a sea crossing is not reported as missing terrain. In a grid without that flag a no-data cell may be a void
over land and the gap stays unknown; grids built before the flag existed need a rebuild to get it.
`applyTerrainToBands` puts an AGL floor over a gap on sea level (the gap value is only an upper bound), and leaves an AGL ceiling open
where the grid does not bound the ground (`upperUnknown`). Feed it `terrainForLimits`.

### Protomaps POI Limitation

The `pois` layer in Protomaps v4 (wind turbines, churches, towers…) starts at minzoom=16. Our basemap is extracted at `--maxzoom=12`, so **almost no point POIs are in our tiles**. Never use Protomaps `pois` for obstacles — use OpenAIP for obstacle data instead. The exception is mountain peaks (`kind: peak`, with `elevation` in metres), which the archive does carry from z7; the 3D view labels them.

### 3D view (web)

Pilot guide: `docs/guide/3d-view.md`. Code: `apps/web/src/map3d/` (MapLibre and WebGL) and `packages/shared/src/scene3d/`
(pure geometry, unit-tested, ready for a native renderer).

- **Parts** (`apps/web/src/map3d/`): `useScene3d` holds what is shared (one `Scene3dLayer`, focus point, zoom and data
  steps) and composes one hook per job: `useSceneLifecycle`, `useAirspaceVolumes`, `usePathGeometry`, `useSceneObstacles`,
  `useSceneTags`, `useFollowCamera`. What needs no map is pure and tested in `packages/shared/src/scene3d/`.
- **Turning it on** (`useSceneLifecycle`): `setTerrain` + `setSky` + a raised `maxPitch`, its own DEM source and relief
  layer, basemap extras (`glBasemap.ts`) and one custom WebGL2 layer (`Scene3dLayer`). Everything goes through the runtime
  API. Turning it off removes all of it, each step on its own, and puts the bearing back. There is no style reload. After
  a lost WebGL context the same layer object is added again: it keeps its geometry and uploads it.
- **Terrain:** MapLibre takes one `raster-dem` source, but the DEM archives are per country. The `ovfr-dem://` protocol
  (`map3d/glDem.ts`) answers each tile from the archive of the country under the tile's centre, then any other that
  holds the centre, then one that only reaches into the tile, else a flat sea-level tile; a tile that could not be read is an error (MapLibre then draws its parent),
  never sea level. The DEM is the terrain archive (Terrarium, Copernicus GLO-30) up to z10, where it is smoothed for
  shading, so peaks read low: the 3D view says it is not for clearance. MapLibre's `queryTerrainElevation` answers 0 where
  no tile has loaded: use `terrainHeightM` (`sceneMap.ts`).
- **Airspace volumes:** `planAirspaceMesh` → terrain heights for AGL edges (`groundElevationsM`: the country's own
  archive only, z9, smoothed like the drawn terrain, so these volumes are marked approximate) → `buildAirspaceMesh`. The result is typed arrays: walls, caps and outlines, in mercator offsets from a local
  origin, z in metres. Limits go through `scene3d/limits3d`: GND/SFC below the terrain, AGL on the terrain, FL with
  the QNH (`useQnhNear`, METARs of the nearest aerodromes, else 1013 hPa and marked approximate). The 2D layers' own
  filters decide which polygons are drawn (`airspaceFilter3d.ts` evaluates `AIRSPACE_BASE_FILTERS` with the style-spec's
  `featureFilter`), together with the altitude ceiling and `airspaceEnded`. Only airspace within 120 km of the focus is
  built (90 km while following an aircraft), and the focus moves in 30 km steps.
- **Custom layer:** one shader for everything (vertex layout `VOLUME_STRIDE`). Each buffer keeps the origin it was built
  around; worldSize and the origin are folded into the matrix in float64 per frame (see the AGENTS.md gotcha on the
  matrix units). Highlights (entering/inside from the airspace alerts, the level band) are uniforms, so they need no
  rebuild. Name tags (`sceneLabels.ts`) are a few DOM elements, moved on MapLibre's `render` event with simple screen
  declutter.
- **Quiet picture:** `settings.clean` makes the flat symbols in `CLEAN_HIDDEN` transparent (opacity, not visibility: taps
  still find them; previous values restored) and limits obstacles / landmarks to the route and the view centre. Airspace
  fades with view depth in the shader (`fadeDistancesM`, scaled by the depth of the view centre), the 1,000 ft wall lines
  sooner. Ground: `satelliteShown` in `MapView` (the 3D view's own setting, never in flight).
- **Status card** (`useAirspaceStatus`, `Scene3dStatus`; pure part `scene3d/pathAirspace.ts`): crossings of the preview /
  replay path with the volumes drawn, or the stack over the map centre. Not in flight: the alerts are the one source there.
- **Follow camera:** the pose is applied with `calculateCameraOptionsFromTo` to a point a fixed distance ahead (it sets the
  zoom, so the detail) and `centerClampedToGround` off while following: with it on, MapLibre moves the camera whenever
  terrain tiles arrive. Lifted over high ground, the camera tilts down so that the aircraft keeps its place.
- **Other 3D content:** the route from `routePath3d` (the vertical profile's `plannedAltitudeLine`), with ribbon,
  curtain and drop lines; the obstacles the 2D obstacle layer shows in view (`queryRenderedFeatures`) as masts, using
  `effectiveHeight` for unknown heights; the landmarks the landmark layer shows as small models (`landmarkModels`; their
  `landmarks-icon` symbols and their badges get opacity 0 while 3D is on, so they stay tappable); line-like geometry is sized
  in screen pixels at the current zoom and rebuilt per half zoom level; live traffic at its altitude; the own aircraft (GPS, simulator or the route
  preview `useRoutePreview`, or a flight-log replay `useLogReplay`). A flight log shown on the map is drawn at its
  recorded altitudes (`flownPath3d`: pieces split at recording gaps, thinned to 2,500 points; ribbon + curtain in
  `FLOWN_COLOR`), its planned route replaces the working route, and `flownAtTime` drives the replay aircraft. Buildings are `fill-extrusion` on the basemap's `buildings` layer from z12; peaks come from
  `pois`.
- **Camera:** `scene3d/camera3d.cameraPose` (chase / pilot / overview) → `calculateCameraOptionsFromCameraLngLatAltRotation`
  → `jumpTo`, once per position update. Smooth motion adds `SMOOTH_FPS` frames until the next fix, never a free-running
  loop. A gesture by hand pauses following for `FOLLOW_PAUSE_MS`. The 2D follow in `MapView` is skipped while 3D is on.
  In flight the map renders at a pixel ratio of at most 1.5.
- **Native:** not built. MapLibre Native has no 3D terrain in a release (`feature/terrain-3d`, tracked in
  maplibre-native #5036) and the React Native wrapper has no custom layers. A WebView screen running this same scene
  (an Expo DOM component, tile reads through the app) was built and tested on a tablet, then removed: a second map
  engine (~450 MB), a new native module and online-only data were not worth it before native terrain exists (it is in
  the git history, `feat(native): 3D view in the mobile app`). The `scene3d` modules (geometry, camera, tags) are
  shared so a native renderer can reuse them; the MapLibre GL JS and WebGL2 part (`gl*.ts`) is the web app's.

---

## 2.5 Production Deployment

This section covers the general-purpose deployment topology shipped in this
repository (`docker/Dockerfile`, `docker/nginx.conf`, `docker-compose.yml`).
For how to generate the map/aviation data files this topology serves, and
for an optional split-subdomain deployment (frontend/API/tiles on separate
origins), see [`docs/self-hosting.md`](self-hosting.md).

Single-origin topology (`docker/nginx.conf`):

```
Internet
  └── nginx:1.30-alpine (:80)  — single public entry point
        ├── /api/*     →  api:5200    (Hono API server — auth, POH extraction, weather/NOTAM proxy)
        ├── /rest/*    →  postgrest:3001 (user data sync)
        └── /*         →  app:80      (React SPA + PMTiles static files)

db:5432  (PostGIS — not on host port, reachable only inside Docker network)
api:5200 (Hono — not on a public host port in production; accessed via nginx)
```

### Files

| File | Purpose |
|---|---|
| `docker-compose.yml` | Service definitions for `db`, `api`, `postgrest`, and an optional `app` (CI/Linux parity) container |
| `docker/nginx.conf` | Reverse-proxy config: Range-header passthrough for PMTiles, `/api/*`/`/rest/*` proxying (the web CSP and security headers are in `apps/web/public/_headers`, not here) |
| `docker/Dockerfile` | Two-stage build: `pnpm --filter web build`, then serves `dist/` via `nginx:1.30-alpine` |
| `docker/Dockerfile.server` | `node:26-alpine`, Corepack pnpm, installs `apps/api` deps via the root workspace, runs `tsx src/index.ts` |
| `apps/api/src/index.ts` | Hono app: `GET /health`, `POST /api/poh-extract` (Azure OpenAI proxy), better-auth handler |

### Security posture

- Secrets (`POSTGRES_PASSWORD`, `AZURE_OPENAI_API_KEY`, `BETTER_AUTH_SECRET`, etc.) are sourced from your own `.env`/environment — never hardcoded. The `api` service returns 503 for POH import if Azure OpenAI credentials are absent, so the app still runs without that feature enabled.
- **`db` has no public `ports:` entry in a production deploy** — unreachable from the host; only your reverse proxy should expose `api`/`app`/`postgrest`.
- **`server_tokens off`** in nginx — no version disclosure in headers or error pages.
- **Security headers** set once in the `server {}` block to guarantee inheritance (adding `add_header` in any `location {}` would silently drop the parent headers): `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: geolocation=(self), microphone=(), camera=()` (self: Go Flying and the Passive location mode use the Geolocation API), and a `Content-Security-Policy` covering MapLibre's inline styles + PMTiles WebWorker (`blob:`) + ESRI/Protomaps CDN `connect-src`.
- **PMTiles Range passthrough:** `proxy_set_header Range`, `proxy_pass_header Content-Range/Accept-Ranges` must stay explicit wherever tiles are proxied — a naive proxy silently drops these, breaking PMTiles random-access reads.

---

## 3. Data Pipeline

### A. Basemap — Protomaps PMTiles

- **Source:** `https://build.protomaps.com/{YYYYMMDD}.pmtiles` — daily OSM planet builds.
- **Action:** `pmtiles extract` clips the Sweden bbox (10.9,55.3,24.2,69.1) at `--minzoom=7 --maxzoom=12` → `apps/web/public/tiles/se-basemap.pmtiles` (~637 MB; one `<cc>-basemap.pmtiles` per country), plus a separate unclipped continent-wide extract at `--maxzoom=6` → `europe-overview.pmtiles` (~10 MB, built once, shared across countries — fixes a real bug where the old single z0-12 Sweden-only archive left bare gray canvas outside its bbox at ANY zoom, which regional NOTAM markers rendered over since NOTAM fetch radius is independent of basemap coverage).
- **Serving:** MapLibre fetches only tiles needed for the current viewport via HTTP Range Requests. Full file never downloaded unless doing an offline pre-cache.
- **Why PMTiles:** Single-file archive, no tile server required. Works with HTTP Range Requests in browsers and direct file reads on native.

#### Basemap Technology Rationale

Protomaps is the correct choice for this project's constraints (open-source, no commercial APIs, offline-capable PWA). Comparison against realistic alternatives:

| Option | Offline | License | Notes |
|---|---|---|---|
| **Protomaps (current)** | ✅ Single file | ODbL | Best fit. `@protomaps/basemaps` provides a ready-made MapLibre style. |
| OpenMapTiles / MapTiler | ⚠️ Self-host only | Proprietary free tier | MapTiler API key required; self-hosting the schema is complex. |
| Versatiles (Shortbread schema) | ✅ | ODbL | Fully open spec, good tooling, but less mature ecosystem and fewer ready styles. |
| Geofabrik PBF → tippecanoe | ✅ | ODbL | Full control over zoom levels; significant data pipeline work. |
| Stadia Maps | ❌ Hosted only | Requires API key | Not offline-capable; breaks the no-commercial-API constraint. |

**Known limitation — maxzoom 12:** The basemap is currently extracted at `--maxzoom=12`. At z13+ MapLibre overzooms the vector data, so road labels and building outlines get coarser exactly when runway/taxiway detail is visible. The fix is to re-extract `basemap.pmtiles` at `--maxzoom=14` or `--maxzoom=15` from a Geofabrik Sweden PBF. This would sharpen the background context at airport zoom levels without any other code changes. Tracked as a future improvement.

### B. Airspace, Aerodromes & Navaids — OFM OFMX

- **Format:** OFMX (OpenFlightMaps eXchange), based on AIXM 4.5 XML.
- **AIXM reference:** `https://aixm.aero/sites/default/files/imce/AIXM51HTML/index.html` — core feature model (airspace, aerodrome, navaid, waypoint) is stable from 4.5 → 5.1. SWIM NOTAM feeds (Phase 4) will be AIXM 5.x and require a separate parser.
- **Download URL:** `https://snapshots.openflightmaps.org/live/{AIRAC}/ofmx/esaa/latest/ofmx_es.zip`
- **Zip contents:**
  - `ofmx_es/isolated/ofmx_es.ofmx` — metadata (class, name, altitude limits, positions)
  - `ofmx_es/isolated/ofmx_es_ofmShapeExtension.xml` — pre-computed polygon coordinates (arcs already interpolated)
- **Parser:** `scripts/ofmx_to_geojson.py` — joins both files by `mid` UUID. Args: `<ofmx> <shape> <airspace_out> <aerodromes_out> <navaids_out> <waypoints_out> <runways_out>`
- **Outputs:**
  - `se-airspace.geojson` — Polygon. Props: `{class, type, name, upper, lower, upper_ft, lower_ft}`. Areas set up by an AIP supplement in the middle of an AIRAC cycle are added by the data pipeline from LFV's public DAIM WFS (`DAIM_TOPO:SUP`, CC BY 4.0) with `source: "sup"`, `active_from`, `active_until`, `schedule`, `sup_url`, and the schedule at the top of `remarks`. OFMX wins when a designator is in both. Their trigger NOTAMs ("TRIGGER NOTAM - AIP SUP 199/2026 ... ESR556 ... ESTABLISHED") carry no geometry, so `useNotamAirspaceMatch` finds the polygon here by designator. Clients skip a `sup` area whose `active_until` has passed (`@open-vfr/shared/airspaceInForce`: warnings, alerts, vertical profile, tap results; the map layer relies on the daily refresh). A start date in the future is not hidden. There is no activation state: SUP validity and schedule only. When a tap result's `schedule` is a regular weekday or daily one (`@open-vfr/shared/supSchedule`, read through `parseNotamSchedule`), a line "Now: in / outside its scheduled hours (until / next from ...)" leads the remarks; date-only, H24, absolute date spans and mixed date ranges give no line. Information only: it never hides an area or silences a warning.
  - `se-aerodromes.geojson` — Point (191). Props: `{icao, name, type, elevation_ft, frequencies[], fuel[], ppr, ppr_remarks[], contacts[], runways[]}`
    - `elevation_src`: only when the source's own elevation did not fit the terrain and was replaced: `openaip`, or `terrain` (read from the terrain model; the card says so). `elevation_was_ft` is the refused figure
    - `runways[]`: `{designator, length_m, width_m, surface, lighting[]?, visual_approach_aids[]?, declared_distances?, thresholds[]}`. `declared_distances` `{tora, toda, asda, lda}` (metres) is strip level: the SHORTEST of the two ends, kept for readers that predate per-end values.
    - `runways[].thresholds[]`: one entry per runway end, `{designator, lat?, lon?, true_brg?, mag_brg?, declared_distances?, displaced_m?, lda_derived?}` (`lda_derived: true`: that LDA is calculated, runway length minus displacement, not published). An end without a surveyed threshold is an entry with only `designator`: no position and no bearing, so anything that draws or computes from positions or bearings (circuit arrows, wind components) must skip it (`hasThresholdPosition` in `@open-vfr/shared/runwayDistances`). `declared_distances` `{tora?, toda?, asda?, lda?}` (metres) are for THAT end's take-off / landing direction; `displaced_m` is the displaced threshold of that end (0 or absent = none).
    - Display: the aerodrome card shows one line per end ("09: TORA 600 · LDA 625 m · THR displaced 75 m") when any end carries its own values, else the strip-level line (`runwayDeclaredLines`). Decisions (runway length check in the pre-flight check, fuel-stop runway check, minimum-runway filters) use the end's TORA for take-off and LDA for landing when published, else the strip value, else `length_m` (`runwayAvailable`, `runwayUsableM`; `runwayPerformance.ts` and `findDestination.ts` build on them).
  - `se-navaids.geojson` — Point (90). Props: `{kind, id, name, navaid_type, freq, freq_str, has_dme, elevation_ft}`
  - `se-waypoints.geojson` — Point (296). Props: `{id, name, wp_type, aerodrome}`
  - `se-runways.geojson` — LineString (190). Props: `{icao, designator, length_m, width_m, surface, mag_brg}`
- **Note:** OFM also provides OPENAIR (airspace-only) and raster `.mbtiles`. Neither is used.

### C. Obstacles — OpenAIP Core API

- **Source:** Official OpenAIP Core API, `https://api.core.openaip.net/api/obstacles` (paginated, `country`+`page`+`limit` query params). Requires a free API key (`x-openaip-api-key` header or `apiKey` query param) — register at https://www.openaip.net (user profile → API Clients).
  - **Migration note (2026):** the old anonymous public GCS bucket (`storage.googleapis.com/29f98e10-a489-4c82-ae5e-489dbcd4912f/{iso2}_obs.geojson`) switched to "requester pays" and started returning `400 UserProjectMissing` for anonymous downloads — no longer usable. Migrated to the documented REST API instead.
  - Sweden: ~3,667 features, paginated 1,000/page (4 pages).
- **License:** CC BY-NC 4.0, © openAIP. Attribution required in UI. Non-commercial use only.
- **Parsers:** obstacles are converted to static per-country GeoJSON (retired from PostGIS/Martin) — see `docs/self-hosting.md`.
- **Output:** `se-obstacles.geojson` — Point. Props: `{kind, name, elevation_m, height_m, elevation_ft}`
  - `kind` values: `wind_turbine` (2,500), `tower` (130), `building` (21), `chimney` (8), `other` (1,008)
  - `elevation_m` = AMSL; `height_m` = AGL (0 if unknown); `elevation_ft` = derived
  - OpenAIP type codes per the official API schema (differs from the old GCS bucket's numbering): 0=Obstacle (generic, inspect `osmTags`), 1=Chimney, 2=Building, 3=WindTurbine, 4=Tower

### D. OSM Landuse Polygons — static PMTiles (retired from PostGIS/Martin)

- **Source:** local `.osm.pbf` extract (Geofabrik primary, `download.openstreetmap.fr` fallback — `scripts/download_osm_pbf.sh`), filtered via `osmium-tool`. ODbL. Migrated off both PostGIS/Martin *and* live Overpass (see `scripts/osm_landuse_to_geojson.py` header) after Overpass banded queries started hitting repeated HTTP 504s under load.
- **Kinds:** `farmland` (farmland/meadow/orchard), `residential`, `commercial` (commercial/retail), `industrial`, `wetland`.
- **Why a separate layer at all, not just a sharper basemap:** Protomaps' `landcover` fill fades to 0 opacity by z10 (tuned for country/region overview, not close-in flight planning), and `basemap.pmtiles` itself is capped at `--maxzoom=12` (see the maxzoom-12 known limitation above) with no finer farmland/urban replacement layer in the Protomaps LIGHT theme at any zoom. Together this leaves a flat void at z10+ exactly where VFR planning/flying needs ground-reference detail. This layer fills that gap with explicit, ICAO-coloured OSM polygons rendered at every zoom.
- **Why a separate pipeline instead of just raising `basemap.pmtiles`'s maxzoom to 14/15 (the fix already tracked for the maxzoom-12 limitation above):** file size. `basemap.pmtiles` is 663 MB at maxzoom=12 covering *every* Protomaps layer (roads, buildings, water, admin, POIs, labels). Re-extracting the whole archive 2–3 zoom levels deeper to fix one narrow landuse gap would inflate that all-purpose file well past 1 GB — a cost paid by every user's download and offline cache, for detail we don't actually need sharper in most of those other layers. The dedicated osmium→tippecanoe pipeline instead targets only the 5 landuse kinds above: shipped `se-landuse.pmtiles` is **56.87 MB** (all zooms, tippecanoe-simplified) vs. the 400 MB raw pre-tippecanoe GeoJSON it's built from — roughly 10x+ smaller than the basemap-maxzoom-bump alternative for equivalent practical benefit. Revisit this decision if the maxzoom-12 basemap re-extract ever happens for other reasons (runway/taxiway sharpness) — it may then be cheaper to retire this layer and fold landuse into that rebuild.
- **Filter correctness — `wr/`, not `w/`:** `osmium tags-filter` must match both ways AND multipolygon relations (`wr/{tag}`, not `w/{tag}` alone). Large/complex farmland or urban areas are frequently mapped as multipolygon relations with `inner` member ways as holes (e.g. a real forest patch carved out of a farmland boundary). A ways-only filter drops that hole geometry: if the relation's outer way is *also* individually tagged (common duplicate tagging in OSM), tags-filter still matches it standalone, and `osmium export` then renders it as a plain closed-way polygon with no awareness of the relation's inner ring — painting a solid farmland/residential polygon straight over what should have been an excluded (e.g. forested) hole. Same fix applies to `scripts/osm_water_to_geojson.py`.
- **Loader:** `scripts/osm_landuse_to_geojson.py <country_code> <input_pbf> <output_geojson>` — `osmium tags-filter` + `osmium export`, stdlib only, no pip.
- **Cron refresh:** `scripts/cron_landuse.py`, monthly, staggered with `cron_water.py` — reuses the shared per-country `.osm.pbf` download (`scripts/download_osm_pbf.sh`) also used by the water script.
- **Tiling:** `se-landuse.geojson` → `se-landuse.pmtiles` via tippecanoe. Served as a static `pmtiles://` source from object storage, same pattern as `basemap.pmtiles` — zero egress cost, no Martin/PostGIS involved.
- **MapLibre source:** `osm-landuse` — `type:'vector'`, `pmtiles://` URL built by `getLanduseSource(region)` in `map-style.ts`. `source-layer:'landuse'`.
- **Region switching:** PMTiles url-based sources have no `setTiles()`. `RegionSelector`/region-change effect in `MapView.tsx` does `removeLayer`/`removeSource`/`addSource`/`addLayer` (same pattern as `osm-hillshade`'s region swap) — never a full style reload.
- **Colour palette:** ICAO chart convention, patched to match Protomaps' `landcover.farmland` override for a seamless z10→z11 handoff — farmland cream `rgba(242,237,200,1)`, residential `rgba(230,230,230,1)`, commercial `rgba(222,220,230,1)`, industrial `rgba(209,221,225,1)`, wetland `rgba(188,220,235,1)`.

### E. OSM Visual Landmarks — Overpass API

- **Source:** `https://overpass-api.de/api/interpreter` (HTTP POST). ODbL.
- **Parser:** `scripts/osm_landmarks_to_geojson.py` — filters churches, masts, windmills, water towers, chimneys and lighthouses from the country PBF.
- **Deduplication:** masts/chimneys within 200 m of an OpenAIP tower/chimney suppressed; windmills within 300 m of a wind_turbine suppressed.
- **Phase 1.7 plan:** Replace Overpass with Geofabrik daily `.osm.pbf` extract filtered by `osmium` (purpose-built C++ PBF streaming; faster than DuckDB for this task), load into PostGIS `landmarks` table with `country` column, serve via Martin.

### F. Charts index — official charts (optional, experimental)

Shown to every user for the airfields a deployment has **released**; the rest
is for accounts with role `admin` who switch on "Include unreviewed" in
Settings (the same switch as the curated data; no build flag). A deployment may
publish, next to the other per-country files, two indexes:
`<cc>-charts.public.json` (the released airfields' charts, read by everyone)
and `<cc>-charts.preview.json` (every airfield's, admins with the switch on,
falling back to the public one; **it sits on the public tile host like the
preview GeoJSON files, so anyone who knows the URL can read it**: the switch
is a view choice and the document endpoint's check, not secrecy): links to
each aerodrome's **official** published charts (national AIP visual approach,
aerodrome, ground movement, ... charts) and, where known, a georeference. How
the file is produced is up to the operator; the app only reads it, and an
absent file just means no Charts section. Parser and types:
`packages/shared/src/chartsIndex.ts` (`parseChartsIndex` drops malformed
entries and non-https URLs).

```jsonc
{
  "schema": "openvfr.charts/1",
  "country": "xx",
  "cycle": "2026-01-22",                       // effective date of the linked publication
  "source": { "name": "...", "url": "https://...", "attribution": "(c) ..." },
  "display": { "document": true, "overlay": true }, // what the publisher's terms allow
  "aerodromes": {
    "XXTT": {
      "name": "Testville",
      "info_url": "https://...",                // publisher's page for the aerodrome
      "charts": [{
        "id": "a1b2c3",                         // this edition ([A-Za-z0-9_-], used in API paths)
        "key": "XXTT-vac-xxtt-vac",             // optional: the chart across editions
        "title": "VAC - ICAO",
        "kind": "VAC",                         // VAC ADC PDC GMC IAC SID STAR AREA OBST OTHER
        "url": "https://.../XXTT VAC.pdf",      // the publisher's own document
        "effective": "2026-01-22",              // optional: this edition's effective date
        "sha256": "...", "bytes": 720372,       // optional: this edition's document
        "georef": {                             // optional, only if display.overlay
          "method": "graticule",                // or "control_points" (placed by hand)
          "page": 1, "page_size_pt": [595, 842],
          "corners": [[lon, lat] x4],           // whole page: TL, TR, BR, BL
          "crop": [0.05, 0.12, 0.95, 0.77],     // map frame as page fractions (l, t, r, b)
          "crop_corners": [[lon, lat] x4],      // map frame: TL, TR, BR, BL
          "grid": [[[lon, lat], ...], ...],     // optional, small-scale charts: corners of n x n equal pieces of the map frame,
                                                // rows from the top, (n + 1) x (n + 1) points; n is even; web draws them all, native at most 3 x 3 (overlayPieces)
          "grid_accuracy_m": 250,               // as accuracy_m, when drawn in those pieces
          "accuracy_m": 350, "printed_scale": 250000
        }
      }]
    }
  }
}
```

**Web:** `ChartsSection` in the aerodrome popup lists the charts (VFR kinds
first); every chart links to the publisher. Signed-in users also get an
in-app viewer (`ChartViewer`, pdf.js) and, for georeferenced charts, a map
overlay (`ChartOverlay`): the map frame (`crop`) is rendered client-side into
a MapLibre `canvas` source at `crop_corners` (one per piece when there is a `grid`), below the airspace layers, with
an opacity slider. A canvas source needs no network fetch, so it works under
the CSP (`connect-src` doesn't list `blob:`/`data:`). pdf.js is loaded on
first use only. Documents are always the publisher's own, never altered or
stored server-side: the endpoint streams them through (a few chunks in memory at most).

**Native (Android; iOS written, not compiled):** the same `ChartsSection` in the aerodrome sheet, an in-app viewer
(`ChartViewer`, 1x/2x/3x, pages) and the map overlay (`ChartOverlayLayer` + `ChartOverlayBar`: an `ImageSource` at
`crop_corners`, a raster layer below the airspace, opacity slider; with a `grid`, one `ImageSource` per piece, put on the map as
soon as it is drawn, from the middle outward). Differences from web, all deliberate:
- **Public index only.** Native reads `<cc>-charts.public.json` (released airfields) and never a preview file: there is no
  "include unreviewed" on native, and nothing in `apps/native` references a `*Preview` dataset (`charts.test.ts` checks the
  request). An unreleased airfield shows no Charts section.
- **No API in the path.** The device downloads the publisher's PDF itself (no CORS on a device), straight to a file in the cache,
  so the api holds no document. The URL comes from the index and must pass `checkChartDocumentUrl` (`@open-vfr/shared/chartDocument`:
  https, no credentials or port, `.pdf`; the host check is a sanity check only, there is no allow-list on a device), the file must be
  a PDF within 25 MB and, when the index lists `bytes`, exactly that size. At most 8 documents are kept (least recently used go).
- **Drawing pages** is `apps/native/modules/openvfr-pdf` (Android `PdfRenderer`, iOS PDFKit), a local Expo module. It is optional at
  runtime (`requireOptionalNativeModule`): a dev client built before it existed lists the charts and opens each at the publisher.
  Adding or changing it needs a new native build (`pnpm build:android:device`), not just Metro.
- Whether charts are offered at all follows the api's `GET /api/charts/config` (`adminOnly`), like web; native has no admin concept,
  so a deployment that refuses non-admins shows no charts on native.
- Not done on native: offline charts (the cache is only a convenience; a chart needs the network the first time) and the iOS build.

**Editions:** `id` changes with every new edition of a chart, `key` stays.
`effective`, `sha256` and `bytes` describe the edition, so an offline copy
(planned on native) can tell "current", "a newer edition exists" (same `key`,
other `id`) and "no longer published" (`key` gone). A device keeps its old
copy until the new one is downloaded.

**API pass-through:** publishers' document hosts don't send CORS headers, so
the web app fetches PDF bytes through `GET /api/charts/document/:country/:chartId`
(`apps/api/src/chartDocuments.ts`). The client names a chart, never a URL:
the API looks it up in the same published index (`<TILES_BASE_URL>/<cc>-charts.public.json`, or for an admin also `.preview.json`: a chart only the preview index lists is refused with 404 for every other account; `GET /api/charts/config` returns `{adminOnly}` so the web client can hide charts on a deployment that refuses every non-admin (`CHART_DOCUMENT_ADMIN_ONLY`);
found through `manifest.json` by content hash and re-checked every 10 minutes;
a failed reload keeps the last good index), so only documents the index lists
can be fetched, and serving a stored copy later would need no client change.
Further: session required, per-user hourly/daily limits, the index must allow
viewing (`display.document`), exact-match host allow-list `CHART_DOCUMENT_HOSTS`
(endpoint returns 404 while it or `TILES_BASE_URL` is empty), https + `.pdf`
only, at most one redirect and only to an allowed host, size cap, body must
start with `%PDF-`, served with `Content-Security-Policy: sandbox`. Only list
hosts of officially, freely published documents whose terms allow this.
Native apps (planned) fetch the documents directly and don't need it.

### F2. Aerodrome details — local information (optional, experimental)

Always on, no build flag: nothing is drawn unless the files below exist (and they hold released airfields' approved values only). A
deployment may publish `<cc>-aerodrome-details.geojson` (local geometry per
aerodrome: `noise_sensitive`, `avoid_area`, `glider_area`, `parachute_area`,
`model_area` areas with optional `floor`/`ceiling` `{ref: AGL|AMSL|FL|UNL, ft}`,
`circuit_leg` lines, `arrival_route` and `departure_route` lines (a fly-in / fly-out drawn on a club map or a VFR chart; drawn, labelled and switched like a circuit, in their own colours), extra `reporting_point`s, `taxiway`, `parking`; each with
`icao` or `local_id`, `name`, `remarks`, `geometry_quality`
(`exact` | `approximate` + `accuracy_m`) and `provenance`) and add
local-information fields to `<cc>-aerodromes.geojson`: `circuits`
(`[{runway, direction, altitude_ft, altitude_ref, aircraft}]`), `local_rules`,
`hours_remarks`, `areas`, `reporting_points`, with `provenance` per field.
Absent files or fields show nothing. Parser, labels, colours and the
schematic circuit: `packages/shared/src/aerodromeDetails.ts`.

**Web:** `AerodromeDetailsLayer` draws the details from zoom 9 below the
airspace layers (areas filled per kind with name and heights, circuit legs
with direction chevrons, points labelled; `reporting_point` features are the base layer's outline triangle `wp-rp` with their name, switched with web "VFR reporting points" / native VFR reporting points). An aerodrome that states a circuit
direction but has no drawn circuit gets a **turn arrow**: from the departure end
of the take-off runway, 0.15 NM straight on, then a quarter turn (radius 0.18 NM) toward the
circuit side, labelled "RWY 06 RH" (aircraft categories named only when the
circuit is not for everyone: "RWY 30 RH · gliders"). It says what the source
says ("after take-off, turn right") and never suggests a pattern size or shape.
A runway end no circuit row states, at an aerodrome that publishes a circuit for ordinary aircraft and where no drawn leg covers that end (ESME 06), gets the ICAO standard: a left-hand arrow drawn fainter and labelled "RWY 06 LH · standard", so it is never read as published (`standard: true`).
A circuit's runway is found by designator, then without an L/R/C suffix ("12R"
where the runway data says "12"); where an asphalt runway and a grass strip share
a designator, glider circuits go to the grass strip and all others to the paved
runway. Circuits gain detail with zoom (drawn legs from 9.5 with growing width,
turn arrows and chevrons from 10.5, runway labels from 11.5), have their own
"Traffic circuits" switch in the Layers panel, and follow the runway end tapped
in the aerodrome popup: while one is selected, that aerodrome shows only the
circuits for it. Holding points with a curated orbit direction (`holding` points in the
details file) get a circle with an arrowhead around the base layer's holding
symbol (left = counter-clockwise), switched with "Holding points"; the
waypoint popup and the aerodrome's local information show the direction and
where to hold. Web and native draw the same layers: their data, filters,
zoom steps, colours and the runway focus are defined once in
`packages/shared/src/aerodromeDetailsStyle.ts` (native uses one fixed-colour
layer per kind, `staticColorLayers`, because MapLibre Native on iOS aborts on
colours computed from feature properties). Native has the same
feature: the same "Traffic circuits"
and "Holding points" switches, local information in the aerodrome sheet, and
tappable runway ends. Dashed also: outlines read off a chart (`approximate`) and values whose
provenance says `review: "pending"` (only in local preview builds of a
deployment's own data, labelled "unreviewed"). The aerodrome popup gets a
"Local information" section (`LocalInfoSection`) with circuits, local rules,
hours, areas and reporting points and their sources.

### G. Dynamic Data — DuckDB (Phase 4, not yet implemented)

NOTAMs and METAR/TAF will be processed by DuckDB pipelines: download raw JSON from NOAA/Eurocontrol, spatial-join against the aerodromes table in PostGIS, export as clean GeoJSON or serve via Martin. DuckDB is the right tool here because these are tabular/JSON sources that benefit from SQL aggregation and columnar filtering. DuckDB is **not** used for OSM PBF processing — `osmium` is faster for that specific task.

**METAR/TAF parsing:** Raw text from NOAA Aviation Weather Center (public domain, no API key) will be decoded by a TypeScript METAR/TAF library (candidate: `metar-taf-parser`, MIT).

**Privacy proxy:** All METAR/TAF and NOTAM fetches will be routed through the Hono API server (`/api/weather`, `/api/notam`) — not directly from the browser. This hides the user's IP from NOAA and Eurocontrol, consistent with the existing POH extraction proxy. The Hono server can also cache responses to reduce repeated calls.

**Regional NOTAM scoping:** the server's NOTAM cache covers every supported region (`packages/shared/src/regions.ts`), civil and military alike -- upstream pulls can't be filtered to a country list, and a cache that only grows when a country is enabled would need a fresh full pull (1 per 24 h) to backfill it. Clients call `/api/notam/regional?regions=se,dk,...` with their selected countries plus every country their route crosses and their current position is in (`@open-vfr/shared/notamRegionScope`'s `notamRegionsFor()`, legs sampled every 10 NM; by the coarse land outlines of `@open-vfr/shared/countryShapes`, over the sea the nearest country -- the region boxes put Bornholm in Germany). The server keeps a NOTAM when it is filed in one of those regions (FIR / location ICAO prefix) or its own geometry comes within 12 NM (the territorial sea) of one of those countries' real outlines, islands included (cross-border areas; Natural Earth outlines in `apps/api/src/country-outlines.json`, built by `apps/api/scripts/build-country-outlines.ts`). Rectangles were too coarse: Sweden's covers the coasts of Finland and the Baltics. "Regional" means filed at FIR level or with Q-line scope E/W; pure aerodrome-scope NOTAMs are served per airport. Omitting `regions` means Sweden (older clients).

**NOTAM text geometry:** the api turns a NOTAM's free text into map geometry with `packages/shared/src/notamTextGeometry.ts`, so web and native get the finished result. One coordinate scanner (`findCoordinates` in `coordinateParse.ts`: compact, spaced and degree-mark notations, hemisphere before or after, each coordinate range-checked and rejected on its own) feeds everything. A coordinate run is a ring only after an area phrase, when it closes on its first vertex or says "point of origin"; otherwise it is a list of points. Arcs are densified and dropped when the stated radius disagrees with the real distance to the centre; "excluding" circles are returned as `excluded`, not drawn; edges "along the border/coastline" walk the country outline (`notamBorder.ts`, the same `country-outlines.json` as the region scoping) the shorter way, or stay straight and set `approximate`. The function returns a typed `reason` (`unclosed`, `arc-radius-mismatch`, `outside-qline`, `multiple-radii`, `self-intersecting`) when text that looked like a shape produced none. Every result is checked against the Q-line circle. Fields added to the NOTAM item: `vertical` (`{ source: 'fg' | 'text' | 'qline', pairs: { floor, ceiling }[] }` with `{ ref: 'AGL' | 'AMSL' | 'FL', ft }` limits, one pair per drawn area; from items F)/G), "VERTICAL LIMITS:" sections of the text when their count equals the area count, else the Q-line flight levels; `notamVertical.ts`) `areaApproximate`, and `points` (separate positions listed in the text: obstacle lists and `LAT … LONG …` lists, one map pin each; `reason: 'border-unresolved'` accompanies a polygon with a straight border edge). The map layers (`notamMapLayers.ts`) skip NOTAMs whose every floor is more than 500 ft above the airspace-ceiling filter (list and alert behaviour are unchanged) and outline `areaApproximate` polygons dashed. A two-position route ("A then along the coast to B") becomes a 1 NM-wide corridor polygon, approximate. A closed ring beside a further open run, an edge along a river/road, and an unreadable arc each refuse the text shape (Q-line circle) with a typed reason. In the detail views each coordinate found in the text (`notamTextSegments.ts`) is tappable and marks its point on the map through `notamCoordinateFocus.ts`.

**Countries served:** the `countries` table is the single list of countries a deployment serves. An operator enables a country (admin API); the data pipeline builds its files and sets `tiles_ready_at`; only then does `GET /api/countries` list it, and the web/native Settings country pickers are built from that list (one active country at a time for now; several selected countries are an open design question tracked in the infra todo). See `docs/self-hosting.md`.

---

## 4. data-prep Docker Container

File: `docker/Dockerfile.data-prep`

- Base: Alpine Linux 3.19, Python 3.11
- Python packages installed via `apk` (system packages, no pip): `py3-psycopg2`, `py3-lxml`, `py3-shapely` — see package table below
- Available tools: `pmtiles` CLI v1.30.1, `curl`, `bash`, `unzip`, `node`, `psql` (postgresql-client)
- Planned addition (Phase 1.7): `osmium-tool` for Geofabrik PBF tag filtering
- Volumes: `./data:/workspace/data`, `./public/tiles:/workspace/public/tiles`, `./scripts:/workspace/scripts`
- Environment: `DATABASE_URL` injected from docker-compose — allows `load_region.sh` to connect to the `db` service

```sh
# Run one-off command
docker compose --profile tools run --rm --entrypoint "" data-prep sh -c "..."

# Run prepare-tiles (strips Windows CRLF)
docker compose --profile tools run --rm --entrypoint "" data-prep sh -c "tr -d '\r' < scripts/prepare-tiles.sh | bash"

# Load a region into PostGIS (db must be running: docker compose up -d db)
docker compose --profile tools run --rm data-prep bash scripts/load_region.sh se 55.3,10.9,69.1,24.2
```

### Packages installed (Alpine apk, no pip)

| Package | Version | Used by |
|---|---|---|
| `py3-psycopg2` | 2.9.9 | `db_atomic_load.py` — transactional COPY |
| `py3-lxml` | 4.9.3 | Future OFMX parser refactor |
| `py3-shapely` | 2.0.2 | Future geometry operations refactor |

---

## 4.5 Data Refresh Jobs

All data updates run inside the `data-prep` container against the PostGIS `db` service.  
`db_atomic_load.py` wraps every load in a single PostgreSQL transaction (DELETE + COPY + metadata upsert), so the web app and Martin tile server always see either the old data or the new data — never an empty table.  
Load metadata (row count, timestamp, AIRAC cycle) is recorded in the `data_loads` table on every successful commit.

### Data refresh automation

The refresh lifecycle (fetching source data, converting to GeoJSON/PMTiles,
recording load metadata, writing `manifest.json`) is not part of this
repository's automation — see [`docs/self-hosting.md`](self-hosting.md) for
the pipeline shape and build your own scheduling around it (cron, CI, a
scheduled cloud job, or just running it manually per AIRAC cycle).

### Manifest format (`apps/web/public/tiles/manifest.json`)

Written atomically by `write_manifest.py` after every cron run (write to `.tmp`, then `os.replace`). The PWA reads this on startup to detect data updates.

```json
{
  "generated_at": "2026-04-28T10:00:00+00:00",
  "countries": {
    "se": {
      "airspace":   { "airac_cycle": "2604", "loaded_at": "2026-04-12T08:23:11+00:00", "row_count": 456 },
      "aerodromes": { "airac_cycle": "2604", "loaded_at": "2026-04-12T08:23:15+00:00", "row_count": 191 },
      "obstacles":  { "loaded_at": "2026-04-25T03:11:42+00:00", "row_count": 3667 },
      "landuse":    { "loaded_at": "2026-04-01T02:00:00+00:00", "row_count": 12345 }
    }
  }
}
```

### Frontend data-update detection (`useDataManifest`)

`apps/web/src/hooks/useDataManifest.ts` fetches `/tiles/manifest.json` with `cache: 'no-cache'` on every app mount. It compares `manifest.generated_at` against `localStorage` key `ovfr:manifest:seen_at`:

- **`hasUpdate = true`** → MapView shows a dismissable centre-top banner: *"Aviation data updated — reload to apply"* with a **Reload** button (`window.location.reload()`) and **✕** dismiss (`markSeen()` stores `generated_at` in localStorage).
- **`hasUpdate = false`** on 404 or network error — app continues normally (handles dev without PostGIS gracefully).
- The **Settings panel** always shows a *Data versions* section listing each country's AIRAC cycle and last-updated date when a manifest is available.

### Determining if data is stale (manual query)

```sql
SELECT dataset, country, airac_cycle, loaded_at, row_count
FROM   data_loads
ORDER  BY dataset, country;
```

OFM data is stale when `airac_cycle` doesn't match the current AIRAC (new cycle every 28 days, anchored to 2003-01-23).

---

## 5. External Data Sources

### Currently Integrated

| Source | Provides | URL / Access | License | Update cadence | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Protomaps** | OSM basemap vector tiles | `https://build.protomaps.com/{YYYYMMDD}.pmtiles` | ODbL | Daily | maxzoom=12, Sweden bbox. No POIs at our zoom level. |
| **OpenFlightMaps (OFM)** | Airspace, aerodromes, navaids, waypoints, runways | `https://snapshots.openflightmaps.org/live/{AIRAC}/ofmx/esaa/latest/ofmx_es.zip` | ODbL | Every 28-day AIRAC cycle | OFMX format (AIXM 4.5 XML). |
| **OpenAIP** | Obstacles (turbines, towers, chimneys) | `https://api.core.openaip.net/api/obstacles?country={ISO2}` (paginated) | CC BY-NC 4.0 | Weekly | Official Core API, requires free API key (`OPENAIP_API_KEY`, register at openaip.net → profile → API Clients). **Attribution required.** Non-commercial only. Old anonymous GCS bucket export retired (requester-pays now). |
| **OpenStreetMap** (Overpass) | VFR ground landmarks | `https://overpass-api.de/api/interpreter` | ODbL | On-demand | Sweden bbox hardcoded for now. Phase 1.7: replace with Geofabrik PBF + osmium. |
| **Copernicus DEM GLO-30** | Elevation for hillshade, contours, offline terrain | `copernicus-dem-30m` AWS open-data bucket | Free & open; the licence's notice for adapted data is required (`COPERNICUS_GLO30_NOTICE` in `@open-vfr/shared/attributionSources`); DOI 10.5270/ESA-c5d3d65 for citations | Per pipeline run | Built into `<cc>-hillshade.pmtiles` / `<cc>-contours.pmtiles`; the hillshade archive doubles as the terrain DEM (`@open-vfr/shared/terrainDem`): offline in the apps, and on the API server when OpenTopoData can't answer. |
| **Esri World Imagery** | Satellite basemap (planning only) | `server.arcgisonline.com` (legacy endpoint, fetched by the client) | Proprietary, Esri terms | Live | Locked off in flight modes; licensing open, see the infra todo. |
| **aviationweather.gov** (NOAA) | METAR, TAF | `https://aviationweather.gov/api/data/` via `/api/weather` | Public domain | Live, 5-min server cache | Session required. |
| **FAA NMS-API** | NOTAMs (worldwide, incl. European series) | NMS-API via the api's NOTAM poller (`apps/api/src/notam.ts`) | FAA terms, credentials issued by the FAA | Delta poll every few minutes | Session required; account-wide rate limit. |
| **OpenSky Network** | Live ADS-B traffic | OpenSky REST API (OAuth2) via `/api/traffic` | OpenSky terms (non-commercial) | Live | One server-side poller, credit-limited. |
| **Open Glider Network** | Live FLARM / glider traffic, device privacy flags | APRS-IS `aprs.glidernet.org:14580`, OGN DDB | ODbL + OGN data usage rules | Live | Merged with OpenSky; DDB opt-outs honoured (`ognDdbPrivacy.ts`). |
| **OpenSky aircraft database, OGN DDB** | Registration, type and model of traffic targets | CSV downloads, looked up by the api and sent with each target (`aircraftIdentity.ts`) | OpenSky: no licence stated, "as is"; DDB: ODbL | Checked weekly / daily | Nothing shown for DDB devices with `identified=N`. |
| **Open-Meteo** | Model wind (surface + pressure levels), weather-station readings | `/api/open-meteo/` (api relay, `externalProxy.ts`) -> `api.open-meteo.com` | Data CC BY 4.0; free API non-commercial only | 15-min `current`, hourly series | Session + per-user caps + shared budget under the per-IP free tier. In-country points are answered from precomputed per-country weather grids when the deployment publishes them (`apps/api/src/wxGrid.ts`, `WX_GRID_SOURCES`, docs/self-hosting.md), so only the rest uses the free budget. |
| **OpenTopoData** (`eudem25m`) | Terrain profile / live ground elevation | `/api/elevation/` (api relay) -> `api.opentopodata.org` | EU-DEM v1.1 (Copernicus): name the source, "produced with funding by the European Union", state adaptations, no implied EU endorsement | Static data, 7-day relay cache | Public API limit 1 call/s, 1 000/day shared. When it can't answer at once the relay answers from the deployment's own hillshade DEM (`apps/api/src/demElevation.ts`, `ELEVATION_DEM_SOURCES`). In flight the apps ask their own DEM first (live ground elevation, look-ahead profile) and fall back to the local DEM offline. |
| **Natural Earth** | Country outlines (NOTAM region scoping) | Bundled `apps/api/src/country-outlines.json` | Public domain | Static | 1:10m Admin 0, simplified. |
| **OpenStreetMap** (Overpass) | Landuse polygons | `https://overpass-api.de/api/interpreter` | ODbL | Monthly per country | Per-country via `load_region.sh`. Stored in PostGIS `landuse` table, served via Martin. Phase 1.7: replace with Geofabrik PBF. |

### Planned / Evaluated

| Source | Provides | URL / Access | License | Status | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Geofabrik** | Country `.osm.pbf` extracts | `https://download.geofabrik.de/<region>/<country>-latest.osm.pbf` | ODbL | Phase 1.7 | Daily builds. Replaces Overpass for landmarks + landuse. No rate limits. |
| **OFM (multi-region)** | Airspace/aerodromes/navaids for all European FIRs | `https://snapshots.openflightmaps.org/live/{AIRAC}/ofmx/<fir>/latest/ofmx_<cc>.zip` | ODbL | Phase 1.7 | 28-day AIRAC cadence. Retired from Postgres/Martin — converted to static per-country GeoJSON, served from object storage. |

| Source | Provides | URL / Access | License | Status | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Eurocontrol B2B / SWIM** | NOTAMs, AUP/UUP | Eurocontrol NM B2B API | Restricted | Phase 4 | Requires org-level access. AIXM 5.x format — needs separate parser. Eurocontrol's public GitHub repos contain only analytics packages, no operational data. |
| **NOAA Aviation Weather** (AIRMETs/SIGMETs) | AIRMET / SIGMET products | `https://aviationweather.gov/api/data/` | Public domain | Phase 4 | METAR/TAF from the same API are integrated (table above); AIRMET/SIGMET not yet. |
| **Eurocontrol NOTAM** | European NOTAMs | Eurocontrol NM B2B | Restricted | Phase 4 | May be replaceable with national AIP NOTAM feeds (Sweden: LFV). |
| **LFV (Luftfartsverket)** | Sweden AIP, NOTAMs | `https://aro.lfv.se/` | AIP copyright | Phase 4 | Swedish ANSP. AIP accessible via OFM for charting. |
| **LFV DAIM WFS** | Sweden: temporary R/D areas from AIP supplements (`DAIM_TOPO:SUP`), en-route obstacles (`mais:OBSE`) | `https://daim.lfv.se/geoserver/wfs` | CC BY 4.0 (`AccessConstraints` in its GetCapabilities; no fees; no availability guarantee; note the sibling WMS `mais/ows` is BY-NC-ND, not used) | Daily (SUP), AIRAC (obstacles) | AIP data, no NOTAM or activation layer (`TRA` comments say "activity notified in eAUP"). Attribution: LFV. Interface changes are announced at `https://daim.lfv.se/echarts/dronechart/API/`. |
| **LFV ARES (SWIM)** | Sweden: activation/deactivation of restricted areas, activation lists | EUR SWIM registry `eur-registry.swim.aero/service-description/lfv-ares` | Not public: mTLS with an X.509 certificate, subscription by agreement | Not used | Operational since 2025-12; AIXM 5.1.1 over SOAP/AMQP; would give live hot/cold state. Needs LFV agreement. |
| **OpenAeroVFR** | European VFR charts (raster) | `https://www.openaeromap.org` | CC BY-SA | Evaluated, not used | Raster PNG tiles — not compatible with our vector stack. |
| **OurAirports** | Global airport database (CSV) | `https://ourairports.com/data/` | Public domain | Evaluated, not used | Good fallback but OFM OFMX is richer for European data. |
| **OpenAIR** | User-imported supplemental airspace | User-supplied `.txt` file | Various (per file) | Phase 2 | Parachute drop zones, microlight sites, glider club areas, temporary restrictions not in OFM. Client-side parser → GeoJSON overlay. No server needed. |

---

## 6. Considered & Deferred Tools

| Tool | Status | Notes |
|---|---|---|
| **Martin** (Rust tile server) | Retired | Served PostGIS polygons as per-viewport MVT. Removed once every layer moved to static PMTiles/GeoJSON; bring it back only for genuinely dynamic layers (NOTAM/METAR-TAF, live airspace activation). |
| **PostGIS** | ✅ Active — `landuse` table + GIST indexes + MVT function | Schema lives in `db/migrations/` (dbmate) applied via `scripts/migrate.sh up`; run once after `docker compose up -d db` and after pulling any new migration. Future additions are the small dynamic/user-generated tables above, not the full bulk OFM dataset. |
| **DuckDB spatial** | Planned Phase 4 | Batch ETL for NOTAM JSON + METAR/TAF from NOAA API. Tabular/JSON sources that benefit from SQL aggregation. **Not** used for OSM PBF (osmium is faster for that). |
| **osmium-tool** | Planned Phase 1.7 | Fast C++ PBF streaming tool for filtering Geofabrik extracts by tag. Replaces Overpass for landmarks + landuse once added to data-prep container. |
| **MapLibre Tile Specification (MLT)** | Deferred | Next-gen MVT replacement. Experimental; no Protomaps support, no stable MapLibre GL JS rendering. Ignore until ecosystem matures (~2–3 years). |
| **Charites** (unvt/charites) | ❌ Not applicable | YAML-based MapLibre style authoring tool: write styles as split YAML files with variables, compile to `style.json`. Does not fit open-vfr because: (1) our style is built **programmatically in TypeScript** (`map-style.ts`) with runtime logic — altitude filters, `getLanduseUrl()`, layer interleaving via `findIndex` — none of which can be expressed in static YAML; (2) the **"never reload the full style object"** constraint means basemap swaps and layer updates must go through the MapLibre runtime API (`addSource`, `setTiles`, `setLayoutProperty`), not a compiled JSON replacement; (3) adopting Charites would require rewriting `map-style.ts` into static YAML and losing all computed logic, which is a regression. |
| **metar-taf-parser** (npm, TypeScript) | Evaluate for Phase 4 | MIT-licensed TypeScript library for decoding METAR/TAF text into structured objects (wind, visibility, temperature, QNH, cloud layers, weather phenomena). Preferred over hand-rolled regex. |
| **OpenAIR parser** | Implement for Phase 2 | Text format for airspace definitions (`.txt`). A client-side TypeScript parser converts OpenAIR files to GeoJSON matching the same `{class, upper_ft, lower_ft, name}` schema as OFM data. No server required — parse in browser on file drop. |
| **MapProxy** (`mapproxy.org`) | ❌ Not applicable | Python/WSGI WMS/WMTS/TMS caching + reprojection proxy — fetches from raster tile/WMS sources, re-tiles, caches to disk. Solves a problem we don't have: basemap + aviation vector layers are static PMTiles (single-file, HTTP Range) with no tile server, and Phase 4 dynamic layers are already covered by Martin (MVT from PostGIS). Only a future fit if we add a raster overlay from an open-licensed external WMS source (e.g. weather radar, NOTAM graphics) needing caching/reprojection to EPSG:3857 — niche, not core stack. |

---

## 7. Aviation UX Conventions

Design patterns specific to aviation UI that must be consistent across the app.

### METAR Flight Category Colours

Used wherever a METAR-derived condition is displayed: aerodrome popup header strip, METAR dot on map, weather station list.

| Category | Token | Hex | Condition |
|---|---|---|---|
| **VFR** | `--status-vfr` | `#2d8a4e` (green) | Ceiling ≥ 3,000 ft **and** vis ≥ 5 nm |
| **MVFR** | `--status-mvfr` | `#2563a8` (blue) | Ceiling 1,000–3,000 ft **or** vis 3–5 nm |
| **LIFR / IFR** | `--status-ifr` | `#c0392b` (red) | Ceiling < 1,000 ft **or** vis < 3 nm |
| **Unknown / stale** | `--status-wx-unknown` | `#7f3d8b` (magenta) | No data or data > 2 h old |

These four tokens must be added to `apps/web/src/styles/theme.css` when Phase 4 weather is implemented. **Never hard-code hex values in component CSS** — always reference the token.

### Airspace Ceiling Auto-Escalation

The `AltitudeSlider` enforces a pilot-set ceiling. When the aircraft's GPS altitude climbs within 500 ft of the ceiling, the ceiling must be automatically raised by 2,000 ft (with a toast notification) to prevent inadvertently hiding the airspace being entered. Implemented in `useGoFlying.ts` / `useAirspaceWarnings.ts` when Phase 3 is active.

### In-flight Alert Stack

One stack at the top of the map (`NotificationCenter`, web and native) carries every in-flight alert. It is built to stay quiet:

- **Obstacles** alert only when they lie in the forward corridor of the current track (±0.5 NM, 2 minutes ahead, 1–5 NM), or within 0.25 NM.  The aircraft altitude is tested against the tip + 500 ft; a sustained descent (smoothed, > 200 ft/min) is projected to the arrival at the obstacle, and the card advises the altitude that clears it. Below 30 kt ground speed there are no obstacle alerts. All obstacles are one merged card. Logic: `packages/shared/src/obstructionPoints.ts`.
- **Layout** (`alertStack.ts`): red alerts always get a full card; yellow alerts and notes share two card slots in total. Entered/left events, blue advisories (aerodrome nearby, ceiling filter) and anything that does not fit are one-line chips, with "+N more" beyond four.
- **Debounce** (`alertStability.ts`): a condition must hold 2 s before its card shows, and a shown card stays at least 5 s (2 s after the condition ends). Red alerts, events and notes show at once.
- **Airspace warning level** (`airspaceAlertLevel.ts`): per category (restricted/danger/TRA/TSA, class A, B/C/D + CTR/TMA (including CTR/TMA/CTA of unknown class), class E/F, ATZ/RMZ/TMZ, glider/model/other) the look-ahead warning is Alert (red or yellow card), Info (quiet blue chip) or Ignore. Defaults: restricted, A and B/C/D Alert; E/F Ignore; zones and glider/other Info. Restricted areas and class A can be quietened to Info but never ignored. Entered/left notices have their own switch. Several yellow airspaces at once (stacked sectors) merge into one "N airspaces" card (`airspaceAlertSummary.ts`); several NOTAM circles on web merge into one NOTAM card.
- **Aerodrome nearby** (within 1 NM and 1,500 ft, not on the route) only alerts while a route with at least two waypoints is planned; without a route a deliberate approach cannot be told from a fly-by.
- **Planned course:** with "Mute airspace warnings on planned course" on, yellow and blue airspace warnings are hidden while the aircraft is moving, within 1 NM of a route leg and tracking within 30° of it (`plannedCourse.ts`). Red hazards always show.
- **Recent alerts** (`alertLog.ts`): everything the stack showed in the last 30 minutes is logged; a muted "↺ N recent" pill under the stack lists what is no longer on screen (time in UTC, newest first), so a dismissed or timed-out alert can be looked up again.
- **Dismissal** (`alertDismiss.ts`): a dismissed alert stays muted while its hazard is still detected, and can alert again after the hazard has been absent for 60 s.
- **Settings → Alert banners** (web and native) turn off obstacle, aerodrome-nearby and airspace entered/left banners and set the warning level per airspace category.

### Auto Flying Mode

Flying mode (GPS) can start and stop itself from takeoff and landing detected in the position stream. The detector is a pure state machine in `packages/shared/src/autoFlyDetect.ts` (shared by web and native; unit-tested in `autoFlyDetect.test.ts`); it emits a `suggest-start` / `suggest-stop` event and never starts anything itself. The host app decides what to do with it, according to the **Auto flying mode** setting: **Off**, **Ask** (default, shows a prompt) or **Auto** (acts immediately).

| | Rule |
|---|---|
| Start suggestion | Ground speed ≥ start speed on 5 consecutive fixes with accuracy ≤ 100 m, while not flying, **and** GPS altitude ≥ 200 ft above the **highest** ground within ~500 m of the fix (`AIRBORNE_AGL_FT`; native `useGroundMaxElevation` → `areaMaxElevationFt`: centre + two rings of 8 points from the DEM, else one multi-point elevation API request; looked up by the native `useAutoFlyDetect` only when it can decide a start: not flying, at start speed and already ≥ 200 ft above the lowest altitude of the last 2 min (`lowestRecentAltFt` over the detector's own altitude window); only when no usable sample exists (< 2 min old, < 0.25 NM away) and at most 3 times per fast episode, so a drive costs at most a few requests on the shared free elevation API budget). The spot elevation lookup (`useTerrainElevation`, GPS-height gauge and alerts) also only refreshes with movement in flying mode; outside it, it samples only standing still, once per spot, for the GPS altitude reference check. Measuring from the highest ground absorbs bridges, embankments and valley roads, so the margin only covers GPS altitude noise. Without terrain (web on the ground, no DEM / API): ≥ 300 ft (`CLIMB_FT`) above the lowest altitude of the last 5 min. No altitude = no start. Speed alone started flights and logs on a drive (cars and trains exceed light-aircraft takeoff speeds). Fires once; re-arms only after speed drops below the landed speed. |
| Stop suggestion | After the aircraft was seen at ≥ takeoff speed and at least 60 s have passed: ground speed < landed speed on 10 consecutive fixes. A slow spell right after takeoff does not trigger it. |
| After a manual stop | No new start suggestion until speed has dropped below the landed speed. |

The three speeds come from the selected aircraft's **Takeoff speed** (`takeoffSpeedKts` in the aircraft profile; 0 = per-category default, see `DEFAULT_TAKEOFF_SPD_KTS`) through `autoFlyThresholds()`: takeoff = V, start = V + 10 kt, landed = ⅔ V (min 10 kt). The 30 kt default gives the original 40 / 30 / 20 kt. The flight-log takeoff/landing detection in `useFlightLog` uses the same takeoff and landed speeds. Because the start is only detected some 30–60 s after liftoff, both apps keep the last 5 min of real fixes (also with flying mode off) and a new log starts at the takeoff roll found there (`packages/shared/src/flightLogPreroll.ts`): its start time, track and departure come from the roll, not from the moment of detection.

**Flight log and stopping flying mode.** When flying mode is stopped (auto-stop on landing or manually) while the log is parked between circuits, the log stays open and the **Log split timeout** (park timer) closes it. Starting flying mode again within the timeout and taking off continues the same log. Stopping while still airborne closes the log immediately. The timeout is a setting on both platforms (Per leg, 1, 2, 5 (default), 10 or 30 min; options in `packages/shared/src/parkTimeout.ts`); Per leg closes the log at every landing.

**Log tail and stats.** When a log closes, the points recorded while parked waiting for the timer are trimmed (15 s of ground roll is kept) and the log ends at the last real movement, not when the timer fired. The log list shows airborne time, landings (touch-and-gos counted separately, since circuits stay in one log), max altitude and a gap warning. These are derived from the stored track on read by `packages/shared/src/flightLogStats.ts` (unit-tested), so they need no stored fields. The list has a period filter (all / 30 days / 90 days / this year), an aircraft filter (when more than one registration) and a totals line (flights, airborne time, landings, NM) over what is shown. A viewed log is drawn solid, with a dashed red bridge across each recording gap (`trackToGeoJson`). **Flown trail.** In flying mode the open log's track is also drawn live behind the aircraft (`live-trail` source on web, `live-trail-src` on native; setting *Flown trail*, default on): rebuilt every 5 s from `useFlightLog`'s `liveTrack()`, split at recording gaps and thinned per stretch to 2 000 points (`liveTrailGeoJson`, so a long flight never shows false gaps), drawn above the route and below the aircraft. After landing the last log's track stays until flying mode stops. Being the log itself, it starts at the takeoff roll and is absent for unlogged simulator flights. **Log review.** A viewed log opens in the vertical profile (web `VirtualRadar`, native `VerticalProfile`, `flown` prop) along the flown track: the track is simplified to at most 300 vertices (`flightLogProfile` in `packages/shared/src/flightLogProfile.ts`), every recorded point gets a distance on that path, and terrain is sampled from the local hillshade DEM every ~0.5 NM (`denseLookup`; the elevation API keeps 100 points where the DEM does not cover it). The chart shows the recorded altitude (below MSA in red, amber within 5 NM of an aerodrome on the track or the log's ends), recording gaps, a ground-speed line on its own scale, and, when the log carries the route planned at takeoff (`route_json`, `flightLogRoute.ts`), the planned level faintly where the track ran within 2 NM of the route. An aircraft on the flown line is dragged (or a spot tapped) to read elapsed time, UTC, altitude, ground speed, height above ground, MSA, planned level and the airspace the aircraft was in (limits as drawn: for review, not proof of an infringement); the map marks the same point. A log's events (takeoff, landing, touch-and-go, not recorded, airspace entered; class G, model-flying and glider areas left out) are listed under its entry in the log list (`flightLogEvents.ts`, worked out on opening) and open the log at that moment. The list also sets a log's aircraft afterwards and offers "Join with next part" when the next log continues a recording broken by a GPS loss (same aircraft, at most 10 min later, already flying at its start; `canMergeLogs`).

**Departure / arrival from the track (native).** Named by `logPlaceNear` (`packages/shared/src/flightLogAerodromes.ts`): the aerodrome within 2 NM, else the user's nearest saved place (user waypoint) within 2 NM; with both in range the aerodrome wins when within 0.5 NM or nearer. The departure is looked up at takeoff, the arrival when the log closes (`missingLogAerodromes`: the first track point by distance alone, the last one only when slower than the landed speed). At startup every finished log missing either gets them the same way (repairs logs closed abnormally earlier, fills GPX imports). An end in the air or away from both stays blank. Web still names them from the nearest aerodrome at takeoff / landing. **Unfinished logs (native).** A log a previous session left open (app closed or killed between circuits or in the air) is handled by `recoverOrphanedLogs` at startup: the newest one stays open while `canResumeLog` (`packages/shared/src/flightLogResume.ts`) allows (parked: the park timeout, takeoff within 2 NM; airborne: 10 minutes, within 2 NM plus 3 NM per minute since), so the next takeoff continues it with the time in between as a recording gap; a timer (`closeResumableLog`) or a takeoff elsewhere finishes it. All others are finished at once, parked tail trimmed like a normal close. **Aircraft (native).** The flight mode sheet lists the aircraft profiles to select and warns when none is selected; a non-simulated log that closes without an aircraft brings up a banner on the map (on the ground) whose aircraft buttons set it on the log and select it.

Each completed log can be exported as GPX (`trackToGpx` / `flightLogToGpx` in `packages/shared/src/gpx.ts`; web downloads the file, native opens the share sheet). Altitude is in metres, time is UTC, and ground speed and track (one decimal) ride in `<extensions>`; a recording gap starts a new `<trkseg>`. The file also carries the log's departure, arrival and registration as `ovfr:` extensions on the `<trk>` (the namespace is declared once, on `<gpx>`) and the planned route (`routeJson`) as a plain `<rte>` before it, with the leg overrides as one `ovfr:legOverrides` JSON element. A GPX file with a timed `<trk>` can be imported as a new log (`gpxToFlightLog`): start/end, distance and max altitude come from the track, ground speed and track are derived from the movement when the file has none, departure, arrival, registration and the planned route are read from our extensions and the `<rte>` when present (a file from another tool has none of them: departure and arrival stay blank, native fills them afterwards from the track ends, see below; its `<rte>` still becomes the planned route), and the user picks the aircraft that flew it before it is saved (the one with the file's registration preselected, else the selected one). Events are not stored, so they are recomputed from the imported track; `gpxTrack.test.ts` checks they come out identical after a round trip. Importing the same flight twice (same start and end) is refused.

Only the live position flying mode is auto-started or auto-stopped: the device GPS, or on native a connected X-Plane/MSFS feed (`useSimInput`), which stands in for the GPS (connecting is not flying; flying mode then flies on the feed, and disconnecting during such a flight ends it). The detector starts over when the source changes. The internal touch / keyboard simulator never auto-starts. The web app has no simulator input. On web the pre-flight position comes from the passive location dot (`usePassivePosition`), so detection only works while location is on (automatic at startup when permission was already granted). Native's GPS runs from launch at best accuracy (1 Hz) for the first two minutes (and for two minutes after any movement or after the app returns to the foreground), so opening the app already in the air, or starting a takeoff roll right away, prompts on the first fast fix; see "GPS power tiers" below. The setting is persisted per platform (web: RxDB `ovfr:autoFlyMode`; native: `autoFlyMode` in app settings). The flight-log detection in `useFlightLog` runs separately and only once flying mode is on.

### In-flight Vertical Profile: the Path Ahead

In flight the vertical profile (web `VirtualRadar`, native `VerticalProfile`) shows the path ahead of the aircraft, built by `packages/shared/src/pathAhead.ts`: 12 minutes at the current ground speed (at least 10 NM), plus max(1 NM, 5 %) behind so the aircraft is not on the very edge. Within 1 NM of the planned route (kept until more than 2 NM off) the path follows the remaining route from the aircraft, turns included, and each profile leg takes the planned level of the route leg it lies on (`pathAheadLegOverrides`); off the route, past its end or without one it is a straight line along the track at the current altitude (`followAircraft` scale). `nextPathAhead` rebuilds it after 0.5 NM, 20 s, a route change, an on/off-route change, or (straight path) a 5° track change; the aircraft marker moves along the current path in between. Because the path starts (and, unless it reaches the destination, ends) in the air, the planned-level line starts / ends at the planned level instead of the ground (`airborneEnds` / `plannedLineEnds`); before this, the look-ahead drew a climb from the ground under an aircraft already at its level. The whole planned route with the aircraft projected onto it (the planning view, with the off-track badge) is one header tap away; as the in-flight default it pinned the aircraft to one end of a route it was not flying.

### NOTAM Acknowledgement Model

Pilots should never lose track of which NOTAMs they've reviewed:
- Tapping a NOTAM dims it (opacity 0.5) — **session-only**, resets on each new planning session
- A brief non-blocking toast confirms: "Marked as Read"
- Dimmed NOTAMs remain visible (not hidden) so the full picture is preserved
- An "expand abbreviations" toggle decodes ICAO shorthand inline (stored in RxDB settings)
- A stale-data banner appears if NOTAM cache is > 1 h old
- Not loaded is never "no NOTAMs". A 502 (or 503) from the NOTAM endpoints (after `fetchWithRetry`'s retries) throws `NotamUnavailableError` (`@open-vfr/shared/fetchNotam`); per-aerodrome lists go through `fetchAerodromeNotamsState` (`@open-vfr/shared/notamAvailability`), which turns any failure into `unavailable: true` with the last good list of that aerodrome and its time (in memory, this session). The regional poller (`useRegionalNotamsState`, both apps) keeps its last list and reports `unavailable` / `fetchedAt` / `retry` (`sharedPoll`'s `pollNow`; a later subscriber is told when the latest request failed). The UI then shows "NOTAMs unavailable, try again" (`notamUnavailableText`, with the list's age) and a Try again button instead of the empty-list line

### Wind Correction Angle (WCA)

Each route leg must show the WCA alongside the magnetic heading (e.g. `093°M / WCA +3°`). This is the heading the pilot actually flies — not the track. Computed from `(wind vector × TAS) → ground vector` using the standard wind triangle. When global wind is zero, WCA = 0 and can be omitted from display.

#### Wind source per leg

Wind is a function of (time, position, level) and is never frozen into a leg. Effective wind per leg, in priority order:

1. **Manual leg wind** (`LegOverride.windDir/windSpd`, set in the leg panel). Only wind the pilot actually typed is saved; "Reset to forecast" drops it.
2. **Manual global wind** (WND row, applies to all legs). While set, the forecast is not fetched.
3. **Forecast wind** (`packages/shared/src/windForecast.ts`): Open-Meteo hourly series at the leg midpoint, leg altitude (10 m surface at or below 1000 ft, else the standard pressure level) and expected time = takeoff time (or now if unset) + still-air time flown so far, linearly interpolated between hours as u/v vectors. Horizon is now-1 day to +16 days; outside it, or offline, there is no forecast wind (still air).

`useRouteWinds` (web, owned by `SideDrawer`) and `PlanScreen` (native) compute the effective wind once per route/altitude/speed/takeoff-time change (debounced). The route table, `computeFuelPlan(..., legWinds)` and the pre-flight fuel check all use the same values, so ETE and fuel agree. The FCST button clears the 30-min cache and re-fetches.

### Virtual Radar obstacles

The minimum safe altitude looks at obstacles across the whole abeam corridor (5 NM either side by default, adjustable 1-10 NM), but the chart draws an obstacle only when it is within `OBSTACLE_DISPLAY_NM` (2 NM, `@open-vfr/shared/profileChart`) of the route line, or when it is the obstacle that sets the MSA at its position (always drawn and labelled). Between 1 NM and the display limit it fades to 65 %. A wind farm off to the side therefore no longer fills the chart with turbines nobody can see from the cockpit, while an obstacle that raises the MSA is never hidden. Web and native use the same rule.

### GPS power tiers (native)

The receiver and a foreground service are among the biggest battery drains, so what native asks the device for follows what the pilot is doing (`@open-vfr/shared/gpsPolicy`, applied by `useGps` / `tasks/locationTask.ts`):

| Tier | When | Request | Foreground service |
|---|---|---|---|
| `flight` | a GPS flight is on | best accuracy, 1 Hz | yes ("tracking flight" notification; recording and the map survive a locked screen) |
| `ground-active` | not flying, for 2 minutes after the app opens or returns to the foreground, or while moving (fix speed ≥ 4 kt, or a displacement beyond the position jitter) | best accuracy, 1 Hz | no |
| `ground-idle` | stationary | high accuracy (the satellite receiver), every 2 s on Android; the default profile on iOS | no |

While the app is in the background and no flight is on, nothing is requested at all. The flight tier's background part (the Android foreground service, the iOS location-updates handle) can fail to start or be stopped by the system without the watcher noticing: Android refuses to start the service from the background, a previous service can still be stopping, or the start is not confirmed within expo-location's 4 s wait. So `ensureFlightSession` (`tasks/locationTask.ts`) checks it and starts it again when the app returns to the foreground during a flight (the first moment Android allows a start again), and once 2 s after a start that failed while the app was in front. On iOS the registration can outlive its update stream (the stream ended with an error, the handle still reports started), so there it also restarts when no fix has come for 30 s, and at once on a task error while the app is in front. Without it the watcher is throttled as soon as the pilot switches app, and fixes, recording and alerts stop. Before this, GPS and the service ran at 1 Hz from launch until the app was swiped away, with a "tracking flight" notification while only planning. Screen-only polling (live traffic, wind, regional NOTAMs) also pauses while the app is in the background (`useAppActive`) and fetches again on return. The screen is kept awake only while flying; the internal barometer is opt-in. Check a change with `adb shell dumpsys location` (the app's requests and their priority and interval), `dumpsys notification` (no service notification on the ground) and `dumpsys sensorservice`.

### Voice alerts (native)

Opt-in (Settings → Voice alerts), only in flying mode. The alert stack's items after their debounce (`useStableItems` in `NotificationCenter`) carry a `phrase`; `useVoiceAlerts` speaks the ones that newly appeared, and `utils/voicePlayer` plays one at a time through the local Expo module `modules/openvfr-voice` (Android TextToSpeech, iOS AVSpeechSynthesizer; optional at runtime like `openvfr-pdf`, so an older dev client just has no voice). Wording, repeat rule and queue order are pure functions in `@open-vfr/shared/voiceAlerts`:

- Short phrases naming the kind of hazard, not its name ("Restricted area ahead", "Terminal area, 300 feet above"); distances to 0.5 NM ("close" below), heights to 100 ft; abbreviations and flight levels written out (`expandForSpeech`). English only.
- Spoken when an item appears; again only after `VOICE_REPEAT_MS` (3 min) or at once when its severity rises. Blue alerts are never spoken; advisories (aerodrome nearby, entered/left a red or yellow airspace, waypoint notes) have their own switch.
- Queue: alerts before advisories, red before yellow, then oldest; entries older than `VOICE_STALE_MS` (30 s, red 60 s) are dropped. The loop runs on the native module's promises only, never JS timers, which Android does not run in the background.
- Every item ends: a native watchdog (15 s) resolves an item whose engine never calls back (and iOS ends it on an audio interruption), with a 20 s JS backstop, so the queue never stalls. A failed Android engine start is retried after 60 s.
- Audio: a generated attention tone (no audio assets), then the phrase. Android uses `USAGE_ASSISTANCE_NAVIGATION_GUIDANCE` with transient focus that ducks other audio; iOS a `.playback` / `.voicePrompt` session with `.duckOthers`, active only while speaking, and `audio` in `UIBackgroundModes` so it can start from the background. The app keeps running in the background during a flight because of the flight GPS tier (above), which is what makes voice alerts audible with another app in front.
- GPS lost: "GPS signal lost" (red) after `GPS_LOST_AFTER_MS` without a fix in a real GPS flight, the rule of `useGps`'s `lost` banner. The countdown is a native timer in the voice module (`armGpsLost`), re-armed on every fix from the location events by `useGpsLostVoice`: upstream's banner uses a JS interval, and React Native pauses JS timers while the app is in the background, where a lost signal also brings no event that could wake JS. Spoken once per loss; a JS item that arrives while it plays waits for it instead of cutting it off. Not armed while muted.
- Keeping the radio clear (the phone cannot hear the intercom): a mute button at the bottom of the map control column (`VoiceMuteButton`, 10 min, an expiry time in `voiceMutedUntil` read through its own store so only the button re-renders, one timer only while muted; alerts that appear while muted count as heard); dismissing a card calls `cancelVoice`; within `VOICE_QUIET_NM` (5 NM) of the route's first or last point only red is spoken (`nearRouteEnds`); airspace the planned route flies through at its planned level (`airspaceKeysOnRoute`, computed in `useRouteAirspaceKeys` only while voice alerts are on in flight) is not spoken unless red; a Speak level (red / red+yellow / tones).
- The Android manifest needs the `TTS_SERVICE` `<queries>` entry (in the module's manifest) to see the speech engine on Android 11+.

### Attitude indicator (native)

Opt-in, supplementary, and experimental (not yet validated in real flights; the GPS turn indicator is the default instrument), drawn by `components/AttitudeIndicator.tsx` over the map in flying mode (bottom left by default). Turned on only in Settings → Flight instrument, on the ground, with the explanation (`instrumentEnabled`); only then does the Flying tools menu get a tile, which shows or hides it with no dialog. Never put a read-and-accept step in front of it in flight: the pilot reaching for it may be entering cloud. Two sources: an external simulator's `XATT` attitude line (parsed in `useSimInput`, kept in a value store, never React state) or the device's own motion sensors. The math is in `@open-vfr/shared/attitude` and has tests that fly coordinated turns, wind, gyro bias and lagging 1 Hz GPS through it.

- **Movable, in two steps.** `MovableInstrument` puts either instrument at the pilot's place. A hold (`INSTRUMENT_HOLD_MS`) or Move in the sheet only unlocks it, for `LEG_UNLOCK_MS` after the last touch; a separate drag moves it (same reasoning as the in-flight route-edit lock). The drag is a transform on the UI thread; the instrument is never remounted, since that would restart the attitude filter. The allowed area and the stored place (`instrumentPlaces`, fractions of that area per orientation, never synced) are pure functions in `src/utils/instrumentPlacement.ts`: clear of the controls and pills and of `ALERT_ROOM` at the top; a map too short for that keeps it beside the centred alert cards. The follow camera's avoid box (`followOffset`) takes the dropped position: the aircraft moves above the box, below it when there is no room above, else to the side.
- **Never the OS orientation.** Android's rotation vector / gravity and iOS's attitude level themselves on the accelerometer, which in a coordinated turn points through the cabin floor exactly as in level flight: they read wings level in a sustained bank. The filter integrates the raw gyroscope and corrects it toward the accelerometer only after removing what GPS explains (ground speed x turn rate, horizontal toward the inside of the turn, with the gyro's vertical rate pulled toward the GPS track rate so the term is exact in wind; d(ground speed)/dt along the nose; speed x flight-path rate), trusting the accelerometer less the further the rest is from 1 g. Gyro bias is learned from the accelerometer, fully while standing still, and about the vertical (which gravity cannot show) from the GPS track rate. Reanimated's `ACCELEROMETER` differs by platform: on iOS it is the raw accelerometer (gravity included) and is used alone. On Android it is the OS linear acceleration and `GRAVITY` the OS gravity estimate; both are virtual sensors, and on devices without a sensor hub the AOSP fusion behind them runs the gyroscope at 200 Hz for as long as they are registered. Reading the raw accelerometer instead needs a native change (a new store build), so Android uses the sum, never the gravity estimate alone (`useSpecificForce`).
- **Mount yaw from the takeoff run.** Standing still, the filter state keeps the resting specific force; on a straight ground run (2-35 m/s, GPS speed changing by more than 0.8 m/s^2, track rate under 2 deg/s, body rate under 10 deg/s) it sums the body acceleration over that rest sample, signed by the GPS speed change, per continuous segment. Its direction is where the nose really is (`mountYawFromRun`). A segment becomes the verdict only if it passes the checks itself (3 s or more, measured acceleration the size of the GPS speed change): GPS speed noise after rotation (climb, gusts) forms segments the device did not feel, and they must not replace a good roll. The GPS acceleration comes from consecutive fixes up to 6 s apart, timed by the receiver (`GpsPosition.fixTimeMs`), so a busy JS thread does not lose it. Measured against the rest sample, not the filter's estimate, so the filter's slow correction during the run cannot absorb it. 15 deg or more shows MOUNT ANGLED; the pilot applies the correction from the sheet (`yawDeg` on the stored mount turns nose and wing about up); a new level drops it.
- **Not on a knee or lap.** The device source assumes the device is fixed to the airframe. On a leg, a thigh rolled 8 deg and held reads as a steady 8 deg bank (gravity agrees with the new device position, and the GPS cross-check only sees disagreements above 20 deg), so `mountFromGravity` refuses a screen less than 40 deg above horizontal (`MAX_MOUNT_TILT_DEG` 50) and the sheet offers the GPS turn indicator (`components/TurnIndicator.tsx`: track rate from the fixes, `turnIndicatorAngleDeg` / `turnHealth`; no motion sensor, re-rendered at most once per fix). The `instrumentKind` setting picks the instrument; a device without a gyroscope gets the turn indicator unless a simulator sends attitude.
- **No gyroscope, no device source.** `useGyroAvailable` (expo-sensors, asked once): without one the instrument and its tools item are offered only while an external simulator drives the position. While one does, the source is the simulator or nothing (`feed-stale`), never the desk device.
- **Mount from one still sample.** "Set level" stores the still accelerometer vector (`attitudeMount`, settings, never synced). Up is that vector; the nose is out of the back of the device made orthogonal to up, so portrait, landscape and any screen tilt work, a device lying near flat is refused, and one facing sideways is wrong (said at set level). A pitch trim moves the reference like an instrument's adjustment knob.
- **UI thread only.** The sensors run at 50 Hz only while the instrument is mounted and the app is in front (the engine child unmounts otherwise). Each gyroscope sample runs the filter in a worklet; the card moves by view transforms; the SVG parts never change after mount. Each card change repaints the whole window (map included), so drawing is capped at ~15 Hz and changes under 0.2 deg are not drawn: measured on a low-end tablet, an uncapped 20 Hz simulator attitude cost ~14 % of a core on the render thread and ~4 % on the UI thread, and the device source can change at 50 Hz. The JS side wakes for a filter snapshot twice a second, for the health once a second and once per GPS fix (aiding); sensor staleness is judged from when the JS side received the last snapshot, so a JS thread busy for a few seconds (flight start) is not taken for a sensor failure.
- **Slip ball on the turn indicator** (`SlipBall.tsx`, `slipBallStep`): accelerometer and level only, no gyroscope or filter. Off by default (`turnBall`) because that instrument is the one for a knee or lap; turned on by setting a level, and off again for good (`moved`, 25 deg from the level for 2 s) when the device leaves its mount.
- **Checked against known motion.** `attitudeReplay.ts` (tests only) turns a flight with known true attitude into what a phone would measure (bias, noise, vibration, 1 Hz GPS a second late), runs the same filter, aiding (`aidFromFix`) and health functions as the instrument, and reports the error per phase and the seconds with a bank over 10 deg wrong and no warning. A computed flight runs in the test suite; `apps/native/scripts/xplane-record.mjs` records a real X-Plane flight for it. The phone is a model either way: neither replaces a test in a real aircraft. An X-Plane flight with hard manoeuvring led to two rules in the filter: gyro bias is learned in flight only after 3 s flown straight (learned in turns, against a GPS a second behind, it bent the horizon for minutes), and one measurement opposing the estimate no longer restarts it (near weightlessness that turned the picture upside down). Bank errors over 10 deg without a warning remain possible in rapid steep reversals.
- **Integrity before picture** (`attitudeHealth`): no picture without a level, with silent sensors, after a rotation faster than an aircraft turns, when the device is held still with its gravity more than 35 deg from the leveled one (`MOUNT_TURNED_DEG`, total angle: separate pitch and roll limits let a cradle-to-knee move through once a mount-yaw correction split it over both axes), after a minute in flight without GPS, or when the simulator stops sending attitude; amber notes while aligning, with a short GPS gap, while the drawn bank disagrees with the bank the GPS turn rate implies (`updateMiscompare`, an independent check for a device knocked in its mount), and when, parked, the device no longer sits where it was leveled. Aiding only ever comes from the real GPS: a simulator's position says nothing about how the device moves.

### Pre-flight check

The side drawer's "Pre-flight Check" section (`PreflightWarnings.tsx`) renders two groups, both computed by pure functions in `packages/shared` so native can reuse them:

- **Warnings** (`preflightWarnings.ts`, red/yellow): airspace penetration (classes A–F and controlled airspace of unknown class, restricted, zones and glider/model areas, each following the Settings → Alert banners category level: alert = red/yellow, info = blue, ignore = hidden; ignoring surface-level non-restricted airspace the route starts or ends in, such as the departure CTR), departure or landing at night or in civil twilight for a planned takeoff (`daylight.ts`, shared with the server briefing), below minimum safe altitude (one warning per leg, naming it, with a one-tap "Raise to" fix), fuel, plus restricted areas created by NOTAM (Q-code RT/RD/RP/RR, in force in the checked period, not already a charted area; vertical check against the planned level near the area), aerodrome closures by NOTAM (`routeClosures.ts` + `closureInWindow`: departure, fuel stops, destination and alternate; runways closed there: `runwayClosure.ts`, also left out of the runway length and crosswind checks; NOTAMs that did not load give a notice), airfield proximity (within 1 NM of the track and at most 1,500 ft above the field; the route's own waypoints, its two ends and heliports are skipped), plus notices for missing terrain data, a missing aircraft profile, or a data file that failed to load (so "No issues found" never hides a check that did not run). The period (`notamPeriod.ts`) is the planned flight while its takeoff time is ahead (`routeEtas.ts`, shared with the server briefing: an hour before to an hour after, two after the planned arrival, each aerodrome at its own time), else that of a flight leaving within 3 h; `/api/notam` and `/api/notam/regional` take it as `from`/`to` and repeat it as `window` (on a server that does not, "from now on" falls back to the NOTAMs in force now and a planned time counts as not checked). When a refresh fails, closures known from the last good list still warn and the card says how old that list is. NOTAMs that are not in force (Q-code condition CD/CN/CC/AW/TT) are ignored. Both apps share one regional-NOTAM poller per region set (`@open-vfr/shared/sharedPoll`) and wait `ROUTE_SETTLE_MS` after the last route edit before running the heavy checks. On native the check reuses the terrain and MSA of `useLegMsa` and holds its last result while the plan screen is not in front. A card can offer "Show on map" (centres the map on the place along the route) and, for a low leg, "Raise to". Only these decide "No issues found".
- **Prompts** (`preflightPrompts.ts`, blue, informational): wind unavailable on some leg (waits for the forecast), route appears to cross a national border (a flight plan may be needed), a UK-only General Aviation Report reminder for UK ↔ abroad, a route reaching a country the deployment serves no aviation data for (waypoints plus points every 5 km along the legs; needs the served list), and on native route countries whose aviation data is not stored on the device or is stored from an ended AIRAC cycle (`deviceAviationData.ts`), or whose map / terrain is not stored (`offlineReadiness.ts`), and `unverified-strip`: the departure, a fuel stop or the destination is an OpenStreetMap-only strip (aerodromes with `source: "osm"`, added by the data pipeline where no aviation source has the field; `isOsmStrip` in `aerodromeSymbol.ts`, which also picks their dashed symbol `ad-osm`; the same module has the activity symbols beside an aerodrome, `AERODROME_ACTIVITY_LAYERS` for the `parachuting` / `model_flying` flags; needs the aerodromes, also in the server briefing). A waypoint's country comes from its ICAO location indicator, else from the country outline containing it (`countryShapes.ts`); points over the sea are skipped, so a prompt can be missed (a crossing within the outlines' ~3-4 km simplification) but is never invented.

### Which time the NOTAM views are for

`@open-vfr/shared/notamView` holds one value per app: the planned flight's period (set by the map screen through `usePlannedNotamPeriod`; null in flight, without a route or once the takeoff has passed) and whether the pilot switched to "now". The map layers, the regional and aerodrome lists and the printed briefing read it (`useShownRegionalNotams`, `fetchCardNotams`) and always label the period. Alerts read the list for now, which is polled all the time, so it is there when a flight starts without a connection. The list for now holds what starts within 48 h too (`ahead`, `NOTAM_AHEAD_H`): what draws or alerts picks the NOTAMs in force (`notamsInWindow`), lists say when each one starts. A server without time windows gives "unavailable" for the planned period, never the list for now under the planned label.

### Sunrise / Sunset Awareness

`@open-vfr/shared/sunCalc` (NOAA formulas, no external API) gives sunrise, sunset and civil twilight. The aerodrome card shows the sun times. For a planned takeoff the pre-flight check and the server briefing (`daylight.ts`) say when a departure, fuel stop or arrival is at night (after the end of evening or before the start of morning civil twilight, or in polar night), or in twilight.

### Route Planning on the Map

Shared rules for web (`MapView.tsx`) and native (`AviationMap.tsx`), helpers in `@open-vfr/shared/snapChoice` and `@open-vfr/shared/autoCruiseLevel`:

- **Snapping.** A tap or drop within 20 px of map features snaps to them. One feature → taken silently; several → a picker, aerodromes first, the exact tapped position last. While a point is dragged the preview follows the feature it would snap to (ring + name hint), with the nearest aerodrome preferred over any nearer non-aerodrome.
- **Drop onto a neighbour removes.** Dropping a waypoint onto the point before or after it deletes it instead of leaving a zero-length leg; a midpoint dragged back onto either end of its leg inserts nothing.
- **Automatic cruise level.** A newly appended or inserted leg whose planned altitude is below the highest terrain in its corridor + the terrain clearance (or the highest obstacle in the corridor + the obstacle clearance), rounded up to 100 ft, gets its altitude raised to that value; corridor and clearances are the MSA margins (`@open-vfr/shared/msaMargins`, Settings; defaults 5 NM, 800 ft, 1,000 ft) and a notice is shown. Only new legs are touched: a leg the pilot already levelled, or whose endpoints merely moved, is left alone (the pre-flight check still flags it). Off while flying.
- **Drawing.** Direction chevrons along every leg (hidden under the leg label), leg labels (`HDG°  IASkt`) only outside planning/adjust mode, intermediate waypoint names only from zoom 8.

---

## 8. Phased Roadmap Summary

The detailed task list with priority and complexity annotations lives in the maintainers' infrastructure repository (`docs/todo.md` there). This is a high-level phase summary only.

| Phase | Name | Status |
|---|---|---|
| 1 | Map Sandwich MVP | ✅ Complete |
| 1.5 | Aerodrome & Navaid Canvas Icons | ✅ Complete |
| 1.6 | Pluggable Basemap & Satellite Mode | ✅ Complete |
| 1.7 | PostGIS + Martin Backend (Landuse, Dynamic Data & Multi-Region Foundation) | 🔄 In progress — scope revised to dynamic layers only (NOTAM/METAR-TAF, live airspace activation, user-generated content) — bulk OFM aviation data goes to static PMTiles/object storage instead (see `docs/self-hosting.md`) |
| 2 | Flight Planning (routes, waypoints, PLOG) | 🔄 In progress — route creation, editing, PLOG, persistence, export done; map ruler, custom waypoints remaining |
| 2.3 | Aircraft Profiles & Weight and Balance | 🔄 In progress — profiles, climb/descent model, POH AI import done; W&B, checklists, cruise profiles remaining |
| 2.5 | Virtual Radar (Side-Profile Elevation View) | 🔄 In progress — terrain profile, chart, airspace overlay done; chart zoom/pan, map crosshair sync remaining |
| 3 | GPS & Real-Time Navigation | ⬜ Not started |
| 3.5 | Traffic Awareness (ADS-B, FLARM, OpenSky) | ⬜ Not started |
| 4 | Dynamic Aviation Data (NOTAM, METAR, DuckDB pipelines) | ⬜ Not started |
| 5 | Post-Flight, Logbook & Export | ⬜ Not started |
| 5.5 | Airfield Plates & Documents | ⬜ Not started |
| 6 | Cloud Sync & Cross-Device | ⬜ Not started |
