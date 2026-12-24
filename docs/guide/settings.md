---
title: Settings reference
description: Every setting, what it does and its default.
sidebar:
  order: 17
---

Settings are on the web app's Settings panel and on native's Settings
screen. Where the platforms differ, it is noted. The web app's settings
sync with your account, so every browser you sign in on gets them; the
native app keeps its settings on the device and does not sync them.

On the web app the Settings panel is grouped under fold-away titles:
**Warnings & margins** (airspace warnings, alert banners, vertical buffer,
MSA margins), **Flying**, **Data** and **App**. Native uses
sections named Units, Display, Flying mode, Airspace Warnings, Alert
banners, Voice alerts, Navigation, Vario, Simulator, Country, Offline Data,
About and Account.

![Web app: the Settings panel](./images/web-settings-panel.png)

![Native app: the Settings screen, Units, Display and Flying mode sections](./images/native-settings.png)

## Units and display

| Setting | Options | Default | Notes |
|---|---|---|---|
| Distance | NM, km | NM | |
| Speed | kt, km/h | kt | |
| Theme | Dark, Light, High contrast (shown as Hi-Con) | Dark | |
| UI scale (native) | multiplier | 1.0 | For kneeboard or dashboard mounts viewed from a distance |
| Home airfield | search by ICAO code or name | None | Also sets the home country to the airfield's country. Same as the *Home* button on an aerodrome card. |
| Home country | one of the available countries (a button that opens a searchable list) | the country of your device's region if we cover it, else Sweden | Where the map opens. The map and aviation data of every country we cover are shown anyway, so there is nothing to switch. On native its aviation data is also always kept on the device. Not asked on first use; Settings says when the value comes from your device region. See [Countries](./offline-and-data.md#countries) |

Altitudes, speeds and other flying numbers always show the same way on every device: a comma between thousands and a dot for decimals (1,300 ft), whatever language or region the phone or browser is set to. Dates and times follow the device.

## Flying mode

| Setting | Options | Default | Notes |
|---|---|---|---|
| Auto flying mode | Off, Ask, Auto | Auto | See [Flying mode and alerts](./flying-and-alerts.md) |
| Auto zoom | on, off | on | Web: toggle in the map tools menu while following |
| Cruise map scale | 1:50k to 1:2M, in 50k steps | 1:350k | Auto zoom's widest view in flight; it zooms in from here to keep your departure or destination on screen. See [Flying mode and alerts](./flying-and-alerts.md) |
| Log split timeout | Per leg, 1, 2, 5, 10, 30 min | 5 min | How long a log stays open after landing. See [Flight logs](./flight-logs.md) |
| Log simulated flights | on, off | off | See [Simulators and devices](./simulators-and-devices.md) |
| Trajectory mode | Time, Distance | Time | Forward ticks on the map and profile |
| Trajectory lookahead | Web: fixed ticks at 2, 5 and 10 (min or NM). Native: ticks at 1 and 3, the last one set here: 2, 3, 5, 8, 10, 15, 20 (min or NM) | Native: 5 | |
| Flown trail | Off, On | On | Line behind the aircraft in flying mode (the flight log's track) |

## Airspace warnings

| Setting | Options | Default |
|---|---|---|
| Horizontal lookahead | Web: 2, 5, 10, 15 min. Native: 1, 2, 3, 5, 8, 10 min | 5 min |
| Vertical buffer | ft (0 = only warn from climb/descent projection) | 500 ft |

## Alert banners

| Setting | Default |
|---|---|
| Obstacles ahead | on |
| Aerodrome nearby | on |
| Airspace entered / left | on |
| Warning level per airspace category (Alert, Info, Ignore) | See [Flying mode and alerts](./flying-and-alerts.md) |
| Mute airspace warnings on planned course | off |

## Voice alerts (native)

| Setting | Default |
|---|---|
| Speak alerts in flight | off |
| Speak (Red, Red+yellow, Tones) | Red+yellow |
| Also advisories (aerodrome nearby, entered / left, waypoint notes) | on |
| Voice | Automatic (best English voice on the device) |
| Test voice | plays a sample |

See [Flying mode and alerts](./flying-and-alerts.md#voice-alerts-native).

## Minimum safe altitude

| Setting | Range | Default |
|---|---|---|
| MSA abeam (corridor half-width) | 1 to 10 NM | 5 NM |
| Terrain clearance | 500 to 2,000 ft | 800 ft |
| Obstacle clearance | 300 to 2,000 ft | 1,000 ft |

See [Virtual Radar and vertical profile](./virtual-radar.md).

## Map

| Setting | Notes |
|---|---|
| Airspace ceiling | Default 9,500 ft. Web: Layers → Altitude Filter. See [Map and layers](./map-and-layers.md) |
| Layer visibility | Remembered per layer |
| Terrain colour reference altitude | Default 2,000 ft |
| Traffic vertical filter | Slider under Air traffic in Layers (web) and Map display (native): 1,000, 1,500, 2,000, 2,500, 3,000, 3,500, 4,000, 4,500, 5,000 (default), 5,500, 6,000, 6,500, 7,000, 7,500, 8,000, 8,500, 9,000, 9,500, 10,000 ft or all (±, 500 ft steps); applies in flying mode only |
| Home airfield | Set from an aerodrome card |

## Sensors (native)

| Setting | Default | Notes |
|---|---|---|
| Internal barometer | off | See [Simulators and devices](./simulators-and-devices.md) |
| QNH source and QNH | automatic, 1013.25 hPa | |
| Show height above ground | off | Instead of above sea level |
| Show QNH on the pressure altitude gauge | off | |
| Show local time | off | Instead of UTC |
| BlueFly vario auto-connect | none | |
| Flight instrument (turn indicator / attitude) | off | Supplementary only. Turned on here, on the ground; then the Flying tools menu shows or hides it. See [Flying mode and alerts](./flying-and-alerts.md#flight-instrument-turn-indicator-and-attitude-indicator-native). |
| Flight instrument: instrument | GPS turn | Attitude (experimental) only with the device fixed to the aircraft, or with a simulator. |
| Flight instrument: slip ball on the turn indicator | off | Only for a device in a fixed mount. Turned on by setting the level in the turn indicator's sheet. See [GPS turn indicator](./flying-and-alerts.md#gps-turn-indicator). |
| Flight instrument: place on the map | bottom left | Hold the instrument in flying mode, then drag. Kept per orientation, on this device only. See [Moving the instrument](./flying-and-alerts.md#moving-the-instrument). |
| Flight instrument: level | not set | Set by tapping the instrument; *Forget level* clears it. Includes the aircraft-symbol adjustment and any mount-angle correction. Kept on this device only. |

## Data and account

The app version is at the bottom of Settings: *About* on the phone app, *App* in the web app. Quote it when reporting a problem. On the phone app, *App update* below it shows the version and date of the app update you are running ("As installed" = no update yet, the app as it came from the store); quote that too.
Data versions, offline data and repair: see [Offline use](./offline-and-data.md).
Profile, passkeys, sign out and delete: see [Account and sync](./account-and-sync.md).
