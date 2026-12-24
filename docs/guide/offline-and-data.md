---
title: Offline use and data updates
description: How OpenVFR works without a connection, how data is kept up to date, and how countries are handled.
sidebar:
  order: 15
---

## What needs a connection

| Works offline | Needs a connection |
|---|---|
| The app itself (once installed or downloaded) | Weather (METAR, TAF, model wind), NOTAMs, air traffic |
| Native: the map and aviation data on the device (see below) | Web: map and aviation data |
| Planning, routes, aircraft, places, flight logs on the device | Forecast wind for a route (offline: still air) |
| Terrain along the route, when the terrain data is on the device | Sync between devices, signing in |

Live data shows its age. Short connection gaps are tolerated: requests are
retried, and the last good value is kept instead of a blank.

**The web app is for planning with a connection.** It keeps no map or
aviation data of its own for offline use: what is on screen stays, what the
browser still has from earlier may load, anything else does not, and a
notice on the map says *Offline: only map data loaded earlier is
available*. To fly without a connection, use the native app with its
offline data.

## Countries

There is no country to pick. The map shows every country OpenVFR has data
for, and the aviation data (airspace, aerodromes, obstacles, ...) of the
countries you are looking at, flying in or planning through is loaded as
needed. A route across a border shows and checks both sides. (On the
native app in flight, the map itself shows only the countries you
downloaded: see [Offline data on native](#offline-data-on-native).)

In Settings you can choose a **home airfield** and a **home country**.
Choosing a home airfield also sets the home country to its country, so
usually one choice is enough. The home country is where the map opens, and
the country whose aviation data the app always keeps loaded. Nothing asks
you on first start: until you choose, it is the country of your device's
region if OpenVFR covers it, else Sweden (Settings says so). Change it if
you fly elsewhere.

On the native app, obstacles, landmarks and taxiways of a country you are
only looking at are loaded piece by piece for the part of the map on
screen (they need a connection); those of your route, your position and
your home country are kept on the device.

Airspace on the native app is drawn the same way, piece by piece for the
part of the map on screen. Each country's airspace map file (1-3 MB) is
saved together with that country's aviation data, so the airspace of your
route, your position and your home country is on the device when you fly.
It includes everything that country's data lists, also areas just across
a border: Sweden's data, for example, has the airspace around Bornholm.

If a route reaches a country OpenVFR has no data for, the pre-flight check
says so (*No aviation data for ...*): nothing is drawn or checked there, so
use the official charts for that part.

## Aviation data (AIRAC)

Aeronautical data (airspace, aerodromes, navaids, obstacles) is refreshed
on the AIRAC cycle. Settings shows the data version, the period it is
valid for, when it was last updated, and the next AIRAC date. If the data
is out of date, a warning says so.

- **Web:** when the data changes on the server, a small prompt offers to
  reload. A *Data versions* row in Settings lets you check for an update.
  A separate prompt appears when a new version of the app itself is ready.
- **Check before every flight** that the data is current. Out-of-date data
  can show airspace that has changed.

## Offline data on native

On the ground with a connection, the native app works like the web app:
it loads what the map shows, every country in full detail.

**In flight, the map shows only what is on the device**: the countries you
downloaded, at the level you downloaded them, and the coarse overview
elsewhere. So losing the connection in the air changes nothing on screen,
and what the pre-flight check tells you is what you will see. Airspace,
obstacles and the alerts are not affected: they are kept on the device
automatically (below).

If you fly with a reliable connection and want full detail everywhere,
turn on **Online map detail during flight** under Settings → Offline
data. Then the map also loads countries that are not downloaded while
there is a connection, and their detail is gone when it drops.

### Will I have the map in flight?

- **Pre-flight check** (Flight Plan): *Map not on this device: ...* names
  the route countries whose map is not stored (in flight, or without a
  connection, only the coarse overview is shown there), and those without
  terrain when another route country has it. **Download…** opens Offline
  data with them ticked.
- **On the map**, with a route or in flight, a notice says what of the
  flight's countries is not on the device (*Not on this device, so not
  shown in flight: Germany (map)*); on the ground, tap it to download.
- **When the connection is gone**, the map says so (*No connection: using
  the data on this device*, or what is missing now). The app checks every
  30 seconds whether the map server is reachable.
- A country downloaded at Coarse or Standard is not reported: that level was
  your choice, and the map enlarges it past that level.

### Aviation data is kept automatically

While you are online, the aviation data (airspace, aerodromes, navaids,
obstacles and the terrain maximum grid used for the minimum safe altitude;
a few megabytes per country, no map) of your **home country,
the country you are in and every country on your planned route** (and any
country within about 15 NM of your position or route; over the sea, the
nearest country) is saved on the device by itself. If the connection drops in flight, airspace,
obstacles and the alerts keep working there.

- Countries saved this way are listed on the Offline data screen and are
  removed again after two months without use.
- A missing country is saved also during a flight. Updates of data already
  on the device wait until you have landed, so nothing changes under you
  in the air.

### Terrain along your route

Terrain for a whole country is a large download, so it is not saved by
itself. While you are online the app does save the terrain **within 10 NM
of your planned route** (a few megabytes) for countries whose terrain you
have not downloaded. Without a connection the vertical profile then keeps
its ground line, and heights above ground stay right, near the route.
Farther away the app says that terrain is missing. Plan the route while
you are online and leave the app open for a minute, or download the
terrain of the country.

### Downloading countries

Under **Settings → Offline data** you download countries, including the
map, for use without any connection.

![Native app: the Offline data screen listing each dataset and whether it is downloaded](./images/native-offline-data.png)

- The screen has four parts: *In flight and without a connection* (what
  you will have, in one sentence, and the online-map-in-flight switch),
  *Kept automatically*, *Download countries* and *Optional layers*. Each
  country shows whether it is on the device, at what level, its size and
  whether a newer version exists.
- Pick the countries and a detail level per country: **Coarse** (roads and
  towns for overview flying), **Standard** or **Detailed** (all roads and
  paths). Each
  shows its download size. On the ground online, the map still shows full
  detail above the downloaded level (loaded as usual); in flight and
  offline it enlarges what it has past that level.
- Required aviation data is always included.
- Optional layers (land use, terrain, minimum-altitude grid, water) apply
  to every chosen country. Each shows what you lose if you skip it. The
  full set can be several hundred megabytes per country, so use Wi-Fi.
- If your planned route crosses a country that is not on the device, the
  screen says so; tap to add it.
- Offline terrain needs the terrain data of each country the route
  crosses; without it, terrain along the route and the height above ground
  fall back to the online service. On native, the vertical profile warns
  when part of the route has no terrain data (*No terrain for ... NM:
  ground line is a guess*); open sea that the minimum-altitude grid
  confirms does not count as missing.

### Is the stored data current?

On every start and whenever the app comes back to the front, it checks
online for new data. Aviation data on the device is updated by itself when
you are online and on the ground; the map layers are updated when you
download them again.

Without a connection the app still knows the AIRAC cycle of each stored
copy: once that cycle has ended, a notice on the map says *Stored airspace
expired*, with when the app last checked online. The pre-flight check
lists route countries whose data is not on the device or has expired.
The Offline data screen shows **Last checked for new data**.

## Repair

On the web app, **Settings → App → App files → Repair & reload** clears the
cached app and map data and re-downloads it. Your routes, aircraft, places,
logs and settings are kept. Use it if the app starts oddly or the map is
broken. It needs a connection and is not available in flight.
