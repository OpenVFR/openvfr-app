# OpenVFR

OpenVFR is a free, open-source Electronic Flight Bag (EFB) for VFR pilots —
real-time airspace awareness, terrain and obstacle profiles, and aviation
charts, built entirely on open data. No paywalls and no lock-in. A free
account is required: sign in with a passkey or an email code.

[![CI](https://github.com/OpenVFR/openvfr-app/actions/workflows/ci.yml/badge.svg)](https://github.com/OpenVFR/openvfr-app/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

**Status: beta.** Data coverage: Sweden and Denmark; APIs, data formats, and UI
are still changing. Released under the [MIT License](./LICENSE).

## ⚠️ Situational awareness only

OpenVFR is **not certified by any civil aviation authority** (FAA, EASA, or
otherwise) and must not be used as a primary means of navigation or
airspace compliance. It is intended strictly for pre-flight planning and
secondary, in-flight situational awareness.

The **pilot in command (PIC)** holds sole responsibility for flight safety,
airspace compliance, and the use of approved primary navigation sources.
Always cross-check against official, certified charts and NOTAMs (e.g. AIP,
eAIP, or your national aviation authority's published sources).

## Repository layout

```
apps/
  web/       React PWA (Vite, TypeScript, CSS Modules) — the primary EFB UI
  native/    React Native (Expo) app — in-cockpit build, shares apps/web's
             aviation data format and most business logic via packages/shared
  api/       Hono API server — auth, POH-extraction proxy, weather/NOTAM
             privacy proxy, live traffic polling
packages/
  shared/    Code shared between apps/web and apps/native (calculations,
             colour palettes, fetch helpers, types)
db/
  migrations/  PostgreSQL + PostGIS schema (applied via dbmate)
docker/      Dockerfiles + nginx config for self-hosting
docs/        Architecture reference, self-hosting guide, conventions (index: docs/README.md)
  guide/     Pilot-facing user guide (markdown, published on the project website)
```

Map/aviation data (basemap, airspace, aerodromes, navaids, obstacles,
landmarks, terrain) is **not included in this repository** — it's large,
regenerated on an AIRAC/refresh cadence, and produced by a separate data
pipeline. See [`docs/self-hosting.md`](docs/self-hosting.md) for how to
generate it yourself.

## Documentation

- **Using the app:** the user guide at [openvfr.org/docs](https://openvfr.org/docs)
  (sources in [`docs/guide/`](docs/guide/README.md)).
- **Contributing and running it yourself:** see [`docs/README.md`](docs/README.md).

## Getting started

```sh
pnpm install
docker compose up -d db api postgrest   # backend services
pnpm dev                                        # web app on :5173
```

The map will render with an empty basemap/aviation layers until you've
generated tile data — see [`docs/self-hosting.md`](docs/self-hosting.md).

For native app development, see [`apps/native/README.md`](apps/native/README.md).

Full architecture reference: [`docs/architecture.md`](docs/architecture.md).

## Rollout

- **Web app** is live in beta at [app.openvfr.org](https://app.openvfr.org),
  in **Sweden** and **Denmark**, before expanding to the rest of the Nordics
  (Finland, perhaps Norway) and other major European countries.
- **iOS and Android** apps:
  [App Store](https://apps.apple.com/app/id6808581880) (iOS),
  [Google Play](https://play.google.com/store/apps/details?id=org.openvfr.app)
  (Android).

## Data & attribution

OpenVFR is built on the following data and map sources. The app's map
information (i) dialog credits the same list (`packages/shared/src/attributionSources.ts`)
and links to the website's full credits page,
[openvfr.org/credits](https://openvfr.org/credits).

* **[aviationweather.gov](https://aviationweather.gov/)** (NOAA Aviation
  Weather Center) — METAR and TAF data. US government, public domain.
* **[FAA NOTAM Management Service (NMS-API)](https://www.faa.gov/air_traffic/publications/atpubs/notam_html/)** —
  worldwide NOTAM lookup. Requires credentials manually issued by the FAA's
  NOTAM Service Center (no self-service signup — email
  `7-AWA-NAIMES@faa.gov` or call 866-466-1336; see `docs/self-hosting.md`).
  NOTAMs are exchanged internationally via ICAO's global distribution
  system and FAA's system carries international series including European
  airspace — there is no free/public equivalent on the European side
  (Eurocontrol EAD requires a paid service agreement for real access). Do
  not treat as a complete substitute for official national NOTAM/AIP
  sources.
* **[Open-Meteo](https://open-meteo.com/)** — *Weather data by
  Open-Meteo.com*: model wind for the map's wind arrows, the vertical
  profile's winds aloft, per-leg forecast wind, the in-flight wind gauge and
  the aerodrome "weather station" reading. Data licensed
  **[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)**. The free
  open-meteo.com API is for **non-commercial use only** (open-meteo.com/en/terms);
  a commercial deployment needs an Open-Meteo API subscription or a
  self-hosted Open-Meteo server (see `docs/self-hosting.md`).
* **[OpenTopoData](https://www.opentopodata.org/)** (`eudem25m` dataset,
  public API) — terrain elevation along routes for the vertical profile, MSA
  and the live ground-elevation readout. Elevation data: **EU-DEM v1.1**
  from the Copernicus Land Monitoring Service, produced with funding by the
  European Union. Adapted: sampled along the route, converted to feet, and
  the minimum safe altitude (MSA) is derived from it. Its use here is not
  endorsed by the EU. Public API limits: 100 locations per request,
  1 call/s, 1 000 calls/day (the api's relay stays under them).
* **[Natural Earth](https://www.naturalearthdata.com/)** — country outlines
  (1:10m Admin 0, simplified; `apps/api/src/country-outlines.json`) used to
  decide which cross-border NOTAMs reach a country. Public domain.
* **EGM96 geoid** (NGA / NASA) — geoid heights (0.5° European grid,
  `packages/shared/src/geoidGrid.ts`) used to turn GPS heights above the
  WGS-84 ellipsoid (Android, browsers) into altitudes above mean sea level.
  Public domain.
* **[OpenSky Network](https://opensky-network.org/)** — live ADS-B air
  traffic data, via a registered OpenSky account (rate/credit limited).
* **[Open Glider Network (OGN)](https://www.glidernet.org/)** — live
  FLARM/glider-network traffic (gliders, tow planes, many ultralights
  without ADS-B), via an unauthenticated read-only APRS-IS connection to
  `aprs.glidernet.org:14580` — no account, credentials, or credit limit,
  unioned with OpenSky rather than replacing it (see
  `apps/api/src/ognTraffic.ts`). Data licensed
  **[ODbL](https://opendatacommons.org/licenses/odbl/summary/)**; usage
  requires honoring [OGN's data usage rules](https://www.glidernet.org/ogn-data-usage/) —
  no redistribution of data older than 24 h (this app only ever shows a
  live feed, positions pruned after 120 s of silence) and respecting each
  device's tracking opt-out choice recorded in the
  [OGN Devices Database](https://ddb.glidernet.org) (`apps/api/src/ognDdbPrivacy.ts`
  periodically fetches the DDB's `tracked=N` list and filters those
  devices out of the live feed, on top of APRS-IS's own network-level
  no-tracking-flag rejection).
* **[OpenAIP](https://www.openaip.net/)** — obstacles, plus airspace and aerodromes where OpenFlightMaps has gaps.
  Licensed **CC BY-NC 4.0 — non-commercial use only.** This restricts
  commercial use of the combined app; see § License note below.
* **[Länsstyrelserna – Vindbrukskollen](https://vbk.lansstyrelsen.se/)** — wind turbine heights and positions in Sweden (CC0 1.0; named as the source).
* **[Energistyrelsen – Stamdataregister for vindkraftanlæg](https://ens.dk/analyser-og-statistik/data-oversigt-over-energisektoren)** — wind turbine heights and positions in Denmark (public register of the Danish Energy Agency; no explicit licence is published, credited as the source).
* **[LFV](https://daim.lfv.se/echarts/dronechart/API/)** — en-route obstacle data in Sweden (masts, towers, chimneys) and the temporary restricted/danger areas set up by AIP supplements (CC BY 4.0 as published for LFV's open geodata services), the Daily Use Plan of planned activity in restricted and danger areas, and the aerodrome and airspace information of eAIP Sweden (© LFV).
* **[Austro Control](https://www.austrocontrol.at/)** — the AIP Austria (aerodrome information, frequencies, circuits, routes) and the obstacle data set (© Austro Control GmbH, CC BY 4.0).
* **[Naviair](https://aim.naviair.dk/)** and **[DFS](https://aip.dfs.de/basicVFR/)** — aerodrome information, frequencies, circuits and routes of Denmark (VFR Flight Guide) and Germany (AIP VFR and its visual charts); © Naviair / Trafikstyrelsen and © DFS, the source is shown with each value.
* **[Bundesnetzagentur – Marktstammdatenregister](https://www.marktstammdatenregister.de/)**, **[DFS obstacle data set](https://aip.dfs.de/datasets/)**, **Land Niederösterreich**, **Land Steiermark**, **Land Vorarlberg** — wind turbine and obstacle data of Germany and Austria (dl-de/by-2-0, CC BY 4.0).
* **[National Geographic Institute Belgium (NGI/IGN)](https://www.geo.be/catalog/details/94bc04de-a424-11eb-a0b2-24418cae2e72?l=en)** — obstacle data of Belgium: wind turbines, masts, chimneys, buildings (CC BY 4.0).
* **[OpenFlightMaps](https://www.openflightmaps.org/)** — airspace, aerodromes,
  navaids, waypoints and runways. Licensed ODbL.
* **[Copernicus DEM GLO-30](https://registry.opendata.aws/copernicus-dem/)**
  (ESA / European Union) — 30 m digital elevation model used for the
  optional map hillshade (relief shading) and elevation contour line
  layers, and as the offline terrain model. Free & open licence, commercial
  use permitted. The data is adapted (smoothed, extended past coastlines and
  borders, re-encoded), so the licence's notice for adapted data applies:
  *produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and
  © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by
  the European Union and ESA; all rights reserved* (shown in the app's map
  credits; `COPERNICUS_GLO30_NOTICE` in `packages/shared/src/attributionSources.ts`).
  Citation for publications: DOI
  [10.5270/ESA-c5d3d65](https://doi.org/10.5270/ESA-c5d3d65).
* **[OpenStreetMap](https://www.openstreetmap.org/copyright)** (via
  Overpass API / Geofabrik extracts) — supplementary obstacles (masts,
  chimneys, water towers). Licensed ODbL.
* **[Protomaps](https://protomaps.com/)** (`@protomaps/basemaps`) —
  vector basemap tiles, fonts, and sprites. Licensed BSD-3-Clause.
* **ESRI** — satellite imagery basemap toggle. Proprietary / subject to
  ESRI's own terms of use — not open data; usage must comply with ESRI's
  licensing terms independently of this project's open-source status.

Each dataset carries its own license and attribution terms — see
individual source licenses before reuse.

Code dependencies: every npm package that ships in the apps, with its licence
text, is listed in [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md).

> **License note:** OpenAIP's CC BY-NC 4.0 term applies to a component of
> this app's data, not its code. It restricts *commercial use of that
> data*, independent of the MIT-licensed source code. If OpenVFR or any
> fork is monetized, OpenAIP-derived layers may need to be replaced or
> licensed separately. This does not affect the code's MIT license, but
> does affect what a commercial deployment can legally display.

### Map icon sources (`apps/web/public/poi_icons/*.svg`)

Used by `apps/web/src/utils/{obstacle,landmark,navaid,aerodrome}Icons.ts` (web)
and `apps/native/scripts/gen-poi-icons.mjs` (native, rasterized to PNG via
`@resvg/resvg-js`). Colour recolouring applied at load time — source files
are plain black-fill SVGs.

| Registered ID | Source | Source repo | License |
|---|---|---|---|
| `obs-wind-turbine` | Temaki `wind_turbine.svg` | https://github.com/rapideditor/temaki | CC0 1.0 |
| `obs-tower` | Temaki `tower.svg` | https://github.com/rapideditor/temaki | CC0 1.0 |
| `obs-chimney`, `lmk-chimney` | Temaki `chimney.svg` | https://github.com/rapideditor/temaki | CC0 1.0 |
| `obs-building` | Maki `building.svg` | https://github.com/mapbox/maki | CC0 1.0 |
| `obs-other` | Maki `triangle-stroked.svg` | https://github.com/mapbox/maki | CC0 1.0 |
| `lmk-church` | Maki `place-of-worship.svg` | https://github.com/mapbox/maki | CC0 1.0 |
| `lmk-mast` | Temaki `mast.svg` | https://github.com/rapideditor/temaki | CC0 1.0 |
| `lmk-windmill` | Temaki `windmill.svg` | https://github.com/rapideditor/temaki | CC0 1.0 |
| `lmk-water-tower` | Temaki `water_tower.svg` | https://github.com/rapideditor/temaki | CC0 1.0 |
| `nav-vor`, `nav-ndb`, `wp-mrp`, `wp-rp`, `ad-airport`, `ad-heliport` | Hand-written (original) | — | N/A — not sourced externally |

Raw file listing (for finding more icons later):
- Temaki full icon list: https://github.com/rapideditor/temaki/tree/main/icons
- Temaki icon preview/search: https://rapideditor.github.io/temaki/
- Maki full icon list: https://github.com/mapbox/maki/tree/main/icons
- Maki icon preview/search: https://labs.mapbox.com/maki-icons/
- Both repos: raw SVG via `https://raw.githubusercontent.com/<org>/<repo>/main/icons/<name>.svg`

When adding new icons, verify the license file at the root of whichever repo
is used (`LICENSE` / `LICENSE.md`) before pulling — not all icon sets on
GitHub are CC0; some (e.g. Font Awesome Free) are CC BY 4.0 and require
attribution.

## Stay in the loop

- Website: [openvfr.org](https://openvfr.org)
- Try the web app: [app.openvfr.org](https://app.openvfr.org)
- Get news, or ask for your country (beta testers in Sweden and Denmark
  especially welcome): [openvfr.org/#waitlist](https://openvfr.org/#waitlist)

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) — changes affecting flight-critical
calculations (fuel burn, weight & balance, true airspeed, magnetic
variation, great-circle/geodesic math) require test coverage before merge.
Community norms: [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md). Security or
safety-relevant defects: [SECURITY.md](./SECURITY.md) (private reporting,
please).

## License

Released under the [MIT License](./LICENSE). See the disclaimer above —
the license's standard "AS IS" warranty disclaimer applies in full; this
software carries no certification or guarantee of accuracy for flight use.
