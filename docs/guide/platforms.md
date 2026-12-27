---
title: Web app and native app
description: Which features are on the web app, Android and iOS, and where they differ.
sidebar:
  order: 18
---

OpenVFR comes as a web app (PWA) and as an Android and iOS app. They share
the same data, the same calculations (wind, fuel, terrain, alerts) and the
same account, so a route planned on one shows up on the other. They differ
in how they reach sensors, how they store data offline, and in a few
screens.

Legend: **Yes** = available, **Partial** = available with differences
(see the note), **No** = not available.

> **Maintainers:** this table is the single place to record parity. A change
> that adds, removes or alters a feature on one platform updates its row in
> the same PR. The table was checked against the code, not yet on devices.

## Map and data

| Feature | Web | Native | Note |
|---|---|---|---|
| Airspace, aerodromes, runways, navaids, waypoints, obstacles, landmarks | Yes | Yes | Same layer groups. |
| Terrain: land use, hillshade, contour lines | Yes | Yes | |
| Terrain colour (a gradient relative to a reference altitude) | Yes | Yes | Marked experimental on native. |
| Wind arrows | Yes | Yes | |
| Air traffic (ADS-B and glider/FLARM sources) | Yes | Yes | |
| Traffic vertical filter (hide traffic far above/below you) | Yes | Yes | A slider under Air traffic: Layers on web, Map display on native. Applies in flying mode; all traffic shows otherwise. |
| Altitude ceiling slider for airspace | Yes | Yes | |
| Satellite basemap | Yes | Yes | Not available while flying. |
| Themes: dark, light, high contrast | Yes | Yes | |
| UI scale | No | Yes | Native setting. |
| Home airfield in Settings | Yes | Yes | Search by ICAO code or name; also sets the home country. |
| Home country | Yes | Yes | Settings. Where the map opens; the map shows every country with data, so there is nothing to switch. Not asked on first use. |
| Offline use | App only | Yes | Web: the app starts offline once installed, but map and aviation data need a connection. Native: aviation data of home, position and route kept automatically, countries downloadable under Settings → Offline data. See below. |
| Open a link to an aerodrome or position | Yes | Yes | `?ad=` / `?c=` links open the app on that place. |
| Open a link to a saved route | Yes | Yes | `?route=` links, e.g. from an AI assistant. On the phone only `openvfr://map?route=<id>` opens the app; a web address opens the browser. |

## Planning

| Feature | Web | Native | Note |
|---|---|---|---|
| Build a route by tapping the map, with snapping | Yes | Yes | |
| Type a whole route as text (for example `ESOS ESGG ESSA`) | Yes | No | On native, add points by tapping, searching or Find destination. |
| Undo / redo route changes | Yes | Yes | Web also has [keyboard shortcuts](./keyboard-shortcuts.md). |
| Per-leg heading, wind correction, time | Yes | Yes | |
| Forecast wind per leg, manual wind override | Yes | Yes | |
| Fuel plan for a chosen aircraft | Yes | Yes | |
| Pre-flight warnings (airspace, below MSA, fuel and the other checks) | Yes | Yes | Web has a warnings panel, native a **Pre-flight check** card on the Plan screen. Both use the same check code. Native also marks a leg below its MSA in red in the route table. |
| Alternate destination | Yes | Yes | |
| Fuel stops: mark a point, fuel plan per hop, Suggest fuel stop | Yes | Yes | Web marks a stop in the leg editor; native in the leg's override panel. |
| Aircraft profiles | Yes | Yes | |
| Fill in an aircraft profile from a POH with your own AI assistant | Yes | Yes | Copy or share a prompt, paste the assistant's answer back. |
| Fill in an aircraft profile from a POH PDF uploaded to the server | Yes | No | Web only, where the server has it configured. |
| See and disconnect connected AI assistants | Yes | Yes | Where the server offers the assistant connection: web in the account panel, mobile in Settings. |
| Saved routes, routes sync | Yes | Yes | |
| Saved places (user waypoints) and folders | Yes | Yes | |
| Find destination by fuel, surface and runway length | Yes | Yes | |
| Ruler (distance and bearing) | Yes | Yes | |
| "What's here" popup on a map point | Yes | No | Native shows its own popover with Save / Direct / Route actions. |
| Weather and winds along the route | Yes | Yes | |
| Vertical profile (terrain, airspace, cloud) | Yes | Yes | Web: Virtual Radar, resizable. Native: vertical profile. |
| 3D view (terrain, airspace volumes, route preview, in-flight follow) | Yes | No | Beta. Web only for now. |
| Export route as GPX, import GPX | Yes | Yes | Web downloads a file; native opens the share sheet. |
| Reverse route | Yes | Yes | |

## Weather and NOTAMs

| Feature | Web | Native | Note |
|---|---|---|---|
| METAR and TAF, TAF timeline | Yes | Yes | |
| Aerodrome brief: frequencies, weather, NOTAMs | Yes | Yes | |
| Brief for aerodromes near you or the map centre | Yes | Yes | |
| Regional NOTAMs on the map | Yes | Yes | |
| Cloud profile | Yes | Yes | |
| Wind gauges | Yes | Yes | |

## Flying

| Feature | Web | Native | Note |
|---|---|---|---|
| Flying mode with GPS | Yes | Yes | |
| Keeps tracking with the screen off or the app in the background | No | Yes | In flying mode, including when you switch to another app. Native uses a background location service with a persistent notification. A browser tab can be suspended. |
| Auto start and stop from takeoff and landing | Yes | Yes | |
| Direct to | Yes | Yes | |
| Auto zoom while flying | Yes | Yes | |
| Flown trail behind the aircraft | Yes | Yes | |
| Alert stack: airspace, obstacles, aerodrome nearby | Yes | Yes | Same rules and settings. |
| Recent-alerts list | Yes | Yes | |
| Voice alerts (tone + short phrase, also in the background) | No | Yes | Native only. |
| Drop a point at your position | Yes | Yes | Saved in the "Dropped in Flight" folder. |
| Pilot log (live) | Yes | Yes | |
| Notepad (finger or stylus, pages, ATIS and clearance forms) | No | Yes | Kept on the device, not synced; erased on sign-out. |
| Flight logs: list, review on profile, GPX export and import | Yes | Yes | |
| Flight logs sync between devices | Yes | Yes | |
| Instrument readouts and gauges bar | No | Yes | Native only. |
| Attitude indicator (beta: experimental, supplementary; from the device's motion sensors or the simulator) | No | Yes | Native only, opt-in. |
| GPS turn indicator (beta, supplementary; for a device on a knee or lap, or without a gyroscope) | No | Yes | Native only, opt-in. |
| Internal barometer (phone pressure sensor) | No | Yes | Used for altitude on devices that have one. |
| External vario (BlueFly) and phone vario | No | Yes | |
| QNH from nearby stations, field QNH, baro prompt | No | Yes | Altitude reference handling is native only. |
| Simulator: keyboard or touch | Yes | Yes | Web: keyboard simulator. Native: touch simulator. |
| Simulator: X-Plane / MSFS | No | Yes | Native connects over UDP, or through the WebSocket bridge. Browsers cannot receive UDP. |
| GDL90 receivers (portable ADS-B receivers) | No | No | Not supported yet. |

## Account

| Feature | Web | Native | Note |
|---|---|---|---|
| Passkey sign-in | Yes | Yes | |
| Email one-time code sign-in | Yes | Yes | |
| Local data kept on the device | Yes | Yes | Routes, aircraft and settings are stored locally; routes and aircraft are synced (settings only on the web). |
| Sync of routes, aircraft, places, logs | Yes | Yes | |
| Sync of settings | Yes | No | Native keeps its settings on the device. |

## Where the platforms differ in how they work

- **Location in the background.** A web page can only track you while it
  is open and allowed to run. The native app keeps a background service
  running in flying mode.
- **Storage and offline.** The web app keeps your data (routes, aircraft,
  places, logs) in the browser and caches the app itself, so it also starts
  offline once installed; map and aviation data need a connection. The
  native app stores data on the device, keeps the aviation data of your
  home, position and route countries automatically, and manages downloaded
  countries under Settings → Offline data.
- **Sensors.** Phone barometer, vario hardware and receiver inputs are
  native only.
- **Files.** The web app downloads files (GPX). Native opens the system
  share sheet.
- **Updates.** The web app updates itself when you reload. Native updates
  come through the app store. Small fixes can also arrive as an app update
  without the store: it downloads in the background while the app is open
  and is used the next time you start the app. An important fix restarts
  the app instead, within a second, when you have just opened it or come
  back to it; never while a flight is running. On Android the app does
  not restart itself: a card asks you to close it and open it again.
  Your current route is kept. A version the server no longer supports asks
  you to update before it can be used (see
  [Troubleshooting](./troubleshooting.md#install-update-and-reset)).

See [Flying mode and alerts](./flying-and-alerts.md),
[Planning a route](./planning-a-route.md) and
[Simulators and devices](./simulators-and-devices.md) for how the features
work, and the [feature index](./features.md) for the full list.
