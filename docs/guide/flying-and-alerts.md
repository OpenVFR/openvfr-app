---
title: Flying mode and alerts
description: Follow your GPS position in flight, the in-flight screen, auto start and stop, and how alerts behave.
sidebar:
  order: 11
---

## Starting flying mode

Open the tools menu and choose **Go flying**. You can follow:

- **GPS:** your real position. The screen stays awake while it runs.
- **Simulator:** a built-in simulator to try the app on the ground. On
  native, a connected X-Plane or MSFS stands in for the GPS instead. See
  [Simulators and devices](./simulators-and-devices.md).

On native, **Go flying** first asks which aircraft you fly and whether to use
the GPS (**Fly**) or the built-in simulator (**Simulate**). Without an aircraft
the flight log does not say which one flew, and takeoff and landing are
detected at default speeds.

![Native app: the Flight Mode sheet with aircraft choice, Fly and Simulate](./images/native-flight-mode-start.png)

Choose **Stop flying** to end it. Flying mode can also start and stop by
itself from takeoff and landing (see below).

While flying mode is on:

- Satellite imagery is turned off.
- Route editing is locked unless you tap a leg first.
- Some actions that change data (such as checking for data updates) are
  unavailable.

## The in-flight screen

![Native app in flying mode (simulated flight): airspace alerts, route-ahead profile, simulator controls and the gauges strip](./images/native-flying-simulated.png)

- **Instrument bar:** ground speed, track, altitude, and the next waypoint
  with its time and distance. Tap the next-waypoint value to cycle between
  ETE and ETA. A course correction indicator shows how far you are off the
  planned leg. On native the bar is a gauges strip: GPS altitude or height
  above ground (tap to switch), barometric altitude on QNH (tap to show the
  QNH instead), vertical speed, ground speed, true track, UTC (tap for local
  time) and wind. Which gauges appear depends on your sensors: see
  [The gauges strip](#the-gauges-strip-native).
- **Auto zoom:** when you start flying mode at an airfield, or once you
  have stopped there after landing, the map zooms in to a taxi view (about
  1:7k). After takeoff it zooms out to your **cruise map scale** (Settings,
  default 1:350k). Near your departure or destination it zooms in as far as
  it can while you and the airfield both stay on screen, but in the air
  never closer than about 1:35k, so the circuit's surroundings stay in view. Zooming yourself pauses
  auto zoom until the next takeoff or landing; **Resume** in the map tools
  brings it back. Panning stops following, and the map returns to your
  aircraft after a short countdown.
- **Look ahead:** in the air the map keeps most of the screen ahead of you.
  In track up and course up your aircraft sits at the bottom edge of the map;
  in north up it sits towards the side you come from.
- **Orientation:** north up, track up, or course up (tap the compass). The
  app remembers your choice.
- **Flown trail:** a line behind the aircraft showing where you have flown
  since takeoff, the same track the flight log records. A stretch where the
  GPS was lost is drawn dashed. It stays after landing until you stop
  flying mode. Turn it off under **Settings → Flown trail**. With the
  simulator it only shows when simulated flights are logged.
- **Pilot log:** the route table with live ETA and actual arrival times, a
  progress bar on the current leg, upcoming frequencies (looking ahead
  about 10 minutes) and nearby VOR and NDB frequencies. See
  [Aerodromes and briefing](./aerodromes-and-briefing.md).
- **Direct to**, **Drop point**, **Brief**, the vertical profile with your
  aircraft on it, and the alert stack. See the other pages.
- **Notepad** (native): see [Notepad](#notepad-native) below.

### Notepad (native)

A full-screen page to write on with your finger or a stylus: a clearance,
the ATIS, QNH, a squawk or a frequency. Open it from **Map tools →
Notepad** (a dot on the tile means there are notes), or in flight with the
notepad button in the vertical profile's header. It works on the ground and in flight, and the
screen stays on while it is open.

![Native app: the notepad with a clearance form filled in by hand](./images/native-notepad.png)

- **Write** anywhere on the page. Only one finger writes: a second touch,
  such as a hand resting on the screen, cancels the line being drawn. Once
  you write with a stylus, finger touches stop writing so your hand leaves
  no marks (switch back under the page menu, **Finger**). On Android the
  page keeps clear of the screen edges, where a swipe means "back".
- **Pen / eraser:** the pencil button switches to the eraser, which removes
  every line you wipe over.
- **Undo** takes back the last change: a line, an erase, a cleared or a
  deleted page.
- **Clear** (bin) erases the page. Long-press it to clear all pages.
- **Backgrounds:** writing lines (each line shows, at its right end, the
  UTC time you started writing on it, so frequency changes or fuel tank
  switches carry their time), blank, an **ATIS** form (aerodrome / letter,
  time, runway, transition level, wind, visibility, weather, cloud,
  temperature / dew point, QNH, remarks: the order of a broadcast) or a
  **Clearance** form for entering or leaving a control zone (via / to,
  altitude, QNH, squawk, runway, report at, frequency, notes).
- **Pages:** the arrows move between pages; on the last page **+** starts
  a new one. The header shows the UTC time the page was started and how
  old it is (for example `10:22Z · 25m`), so you can tell how old an ATIS
  is. Empty pages are dropped when you close the notepad.
- **Page menu** (tap the title): every page with its age, tap one to open
  it or **×** to delete it; the background of the page (writing lines,
  blank, an **ATIS** form or a **Clearance** form, also offered on every
  empty page; the form rows share the page's height out, and on a wide
  screen such as a tablet in landscape the form uses two or three columns
  so the rows stay big enough to write in with a finger); **Night red** ink for night flying; a thick (default) or
  thin pen; finger or stylus input; clear all pages.
- Notes are kept on this device only (not synced) until you clear them,
  also after the app restarts: every line is saved as soon as you lift
  your finger. Signing out, or signing in with another account, erases them.
- **Rotating:** the page on screen is laid out again for the new shape. On
  an ATIS or clearance form your writing moves with its row (an ATIS
  written in portrait reads the same in two columns in landscape, and
  rotating back puts everything where it was). On a lines or blank page
  the writing stays where it is; if some of it would fall off the screen,
  the page is shown a little smaller instead of being cut off, and
  **New page** starts one that uses the whole screen.

### Altitude

GPS reports height above the ellipsoid on Android and in browsers; OpenVFR
converts it to height above mean sea level (using a geoid model) so
airspace, terrain and obstacle margins are not too high. On native, if a
barometer or vario is connected, altitude can come from there. See
[Simulators and devices](./simulators-and-devices.md).

### The gauges strip (native)

The strip along the bottom of the map in flying mode shows only the gauges
your setup can supply. GPS is always the base; a barometer or vario adds
altitude on QNH and vertical speed (the variometer reading).

| Gauge | Label | GPS only | Phone barometer on | BlueFly vario connected |
|---|---|---|---|---|
| GPS altitude, or height above ground (tap to switch) | **GPS ALT** / **GPS HGT** | Yes | Yes | Yes |
| Barometric altitude on QNH (tap to show the QNH in hPa) | **ALT** / **QNH** | No | Yes | Yes |
| Vertical speed, ft/min, with a sign (the variometer) | **VS fpm** | No | Yes | Yes |
| Ground speed | **GS** | Yes | Yes | Yes |
| True track | **TT** | Yes | Yes | Yes |
| Time, UTC (tap for local time) | **UTC** / **LT** | Yes | Yes | Yes |
| Wind, with headwind or tailwind and crosswind | **HW** or **TW** and **XW** | Yes | Yes | Yes |

- **A dash instead of a number:** when the GPS fix carries no altitude or no
  speed, **GPS ALT** / **GPS HGT** or **GS** shows "–" (never 0). **GPS HGT**
  also shows "–" while the terrain under the aircraft is unknown. Over steep
  ground it is measured from the highest ground close by, so it reads low rather than high.
- **Vertical speed has no GPS-only value:** it needs a pressure source, so
  with GPS alone the **VS fpm** gauge is not shown. The vertical profile and
  alerts still work from GPS altitude.
- **Which source wins:** the BlueFly vario, then the phone barometer (if
  switched on in Settings → Vario), then GPS. See
  [Simulators and devices](./simulators-and-devices.md).
- **Source marker on ALT:** a filled dot means the BlueFly, an outline dot
  the phone sensor. Green means QNH is known (from nearby METARs, field
  calibration or your own setting). Amber and a **?** after the label mean
  QNH is only a guess, so treat the altitude with care. A grey dot means a
  barometric source is enabled but is not delivering data; ALT then shows
  a dash. A ⚠ in front of **ALT** means the BlueFly battery is very low.
- **A vario that goes quiet:** if the BlueFly stops sending for a few
  seconds, OpenVFR stops using it instead of showing a frozen altitude.

What each way of flying shows:

| Mode | Gauges and altitude used |
|---|---|
| **GPS** (Fly) on native | The table above. Alerts and the profile use the barometric altitude when a barometer or vario is active, otherwise GPS altitude. |
| **Built-in simulator** | Ground speed, track, UTC, wind and **GPS ALT** from the simulated position, plus the simulator controls (heading, speed and altitude). Alerts and the profile always use the simulated altitude, never a barometer. Leave the barometer off while you practise: **ALT** and **VS** would show your phone's real, unmoving reading. |
| **X-Plane / MSFS** (native) | The simulator's position is used like GPS. A barometer or vario that is switched on still takes priority for altitude, so switch them off when flying a simulator. |
| **Web app** | The instrument bar shows ground speed, true track, **GPS ALT**, wind with headwind or tailwind and crosswind, and the next waypoint. The web app has no barometer, vario, QNH or **VS** gauge. |

### Flight instrument: turn indicator and attitude indicator (native)

An optional instrument (beta) over the map in flying mode, in the bottom left corner
unless you [move it](#moving-the-instrument):

- the **GPS turn indicator** (the default): how fast your track turns, from
  the positions only, so it works anywhere, a knee or lap included; see
  [GPS turn indicator](#gps-turn-indicator) below;
- the **attitude indicator** (artificial horizon), **experimental**: not yet
  validated in real flights. Blue sky over brown ground, pitch lines every
  5°, a bank scale at 10, 20, 30, 45 and 60° that turns with the horizon and
  is read against the fixed arrow at the top, and a fixed aircraft symbol.
  Below it a slip/skid **ball** (from the accelerometer; not with a
  simulator, and hidden when the device faces 10° or more to the side) and a
  **turn rate bar** that grows toward the turn, from the positions, a second
  or two late; its marks are a standard-rate turn (3° per second).

**Supplementary only, not for flight in cloud.** Neither is a certified
instrument. Use them to cross-check, and as a last aid to keep the wings
level and turn back toward clear weather, never instead of outside
references or the aircraft's own instruments.

Turn it on **on the ground** in Settings → Flight instrument, where OpenVFR
explains once what it is and is not, and choose the instrument there. From
then on the Flying tools menu has a **Turn** (or **Attitude**) tile that
shows or hides it in flight with one tap, without any dialog. Hiding lasts for
that flight: the next one starts with the instrument shown. While it is hidden,
Settings says **Hidden for this flight**; tap there to show it. Until it is
turned on in Settings, the tile does not appear: nothing to read or accept
can ever open in flight, where a pilot reaching for it may be entering cloud.

#### Moving the instrument

1. Hold the instrument for a moment, or tap it and choose **Move on the map**.
   It gets a dashed border: it is unlocked. Holding alone moves nothing.
2. Lift your finger, then drag it where you want it. The picture stays live.
3. Tap it to lock it. It also locks by itself 10 seconds after the last touch.

A plain drag never moves it, so a knock or a resting hand cannot. It stays
clear of the map buttons, the compass and the bar at the bottom, and below
the room the usual alerts need (beside them on a phone in landscape). When
many alerts show at once, or a notice above them, the stack can still reach
over it on a phone: close the notice, or move the instrument. While following, the map keeps
your aircraft out from under it.

Portrait and landscape each remember their own place, on this device.
**Back to the bottom left corner** in the instrument's sheet undoes it.

#### Attitude indicator (experimental)

Where the picture comes from (the word at the bottom of the instrument):

- **SIM:** a connected X-Plane or MSFS sends its attitude with its position;
  it is shown as sent.
- **EXP** (experimental): this phone's or tablet's gyroscope and accelerometer,
  corrected with GPS. The phone's own "which way is down" cannot be used: in
  a coordinated turn it feels straight down through the seat, just like
  level flight, and slowly shows wings level in a bank. OpenVFR integrates
  the gyroscope and removes the turn and speed changes your GPS shows before
  it trusts the accelerometer.

For a usable picture from the device:

1. Fix the device to the aircraft (a cradle or panel mount), screen facing
   you, roughly upright and facing straight back from the nose. **Not on a
   knee or lap:** there it moves with your leg, and every leg movement shows
   as bank or pitch. A leg rolled a few degrees and held there reads as a
   steady bank that nothing can tell from a real one. OpenVFR refuses to set
   level with the screen less than 40° above horizontal; use the GPS turn
   indicator (below) on a knee or lap.
2. Tap the instrument and **Set level now** with the aircraft level: parked
   on level ground for a nosewheel aircraft, or in steady straight-and-level
   cruise for a tailwheel aircraft (it sits nose-high on the ground). Tap
   once and take your hand away: the level is set by itself once the device
   has been steady for two seconds. If that does not happen within 15
   seconds, OpenVFR says so and you can try again. The level is kept on this
   device until you set it again or forget it in Settings.
3. **Pitch adjustment − / +** moves the aircraft symbol by a degree, like the
   adjustment knob on a real instrument. In level cruise, adjust until the
   horizon meets the symbol: **+** when the horizon is below it, **−** when it
   is above. 0° is no adjustment.
4. The device should face straight back from the nose. On every takeoff
   run OpenVFR measures which way the device really faces, from the
   direction of the acceleration. If it is turned 15° or more (a device on a
   side panel), the instrument shows **MOUNT ANGLED**; the instrument's sheet
   says by how much and offers **Correct for …°**. Setting level again drops
   the correction, and the next takeoff measures again.

A picture from the device needs a gyroscope. Many low-cost tablets have none (their
"rotation" sensors are estimates from the accelerometer and compass, which
cannot follow a turn): there the slot shows the GPS turn indicator, and the
attitude only while a flight simulator sends it. Settings → Flight instrument
says so.

#### GPS turn indicator

![Native app: the GPS turn indicator over the map in a gentle right turn (simulated flight)](./images/native-turn-indicator.png)

The default instrument, and the one for a device on a knee or lap or without
a gyroscope (Settings → Flight instrument → Instrument → GPS turn; from the
attitude indicator's sheet, **On a knee or lap? Use the GPS turn
indicator**). A miniature aircraft seen from
behind tilts with how fast your track turns; on the **2 MIN** marks it is a
standard-rate turn (a full circle in two minutes), and the bank that turn
needs at your ground speed is written underneath (**WINGS LEVEL**,
**15° R BANK**). The turn uses only the positions (GPS, or the simulator's), so
no movement of the device can affect it. It lags your aircraft by a second or
two, shows no pitch, and shows nothing below 30 kt (**TOO SLOW**); a lost
position shows a red cross (**TURN · NO GPS**).

With the device **in a fixed mount** it can also show a slip/skid ball. Tap the
instrument with the wings level and choose **Device in a fixed mount? Set
level and show the slip ball**. The ball needs only the accelerometer, so it
works on tablets without a gyroscope. The screen must face straight back:
turned to the side, speed changes push the ball off centre. On a knee or lap
leave it off, because it would show your leg. It goes off by itself when the
device is moved out of its mount, and it is not shown while a simulator
drives your position.


While X-Plane or MSFS drives your position, the instrument shows only the
simulator's attitude, never this device's (it sits on a desk). A simulator
or bridge that sends only its position shows **ATT FAIL · NO SIM DATA**.

What it shows when something is wrong:

| On the instrument | Meaning |
|---|---|
| **SET LEVEL** (grey, no picture) | The mount was never leveled on this device. |
| Red cross, **ATT FAIL** | No picture: the motion sensors stopped, the device was turned faster than its sensors may follow (dropped), or the simulator stopped sending attitude or sends none (**NO SIM DATA**). |
| Red cross, **TURNED · SET LEVEL** | The device is held far from where it was leveled: turned between portrait and landscape, flipped or re-mounted. Set level again. |
| Red cross, **ATT FAIL · NO GPS** | In flight with no GPS for over a minute: turns can no longer be corrected. |
| **ALIGNING** (amber) | Settling for a few seconds after a start, a new level, a return to the app or a hard knock. |
| **NO GPS AID** (amber) | In flight without a GPS fix for a few seconds: turns slowly read too level. |
| **ROLL ≠ GPS TURN** (amber) | The bank shown has disagreed with the bank your GPS turn rate implies for about 12 seconds. The device may have moved in its mount (or you are slipping). Do not rely on it until it clears. |
| **MOUNT MOVED** (amber) | Parked in a GPS flight, the device no longer sits where it was leveled. Set level again. |
| **MOUNT ANGLED** (amber) | The takeoff run showed the device facing 15° or more to the side of the nose. Correct for the angle in the instrument's sheet, or turn the device and set level again. |

The sensors only run while the instrument is shown and the app is in front;
the picture is drawn on the display thread, so it does not slow the map.

## Auto start and stop

Flying mode can start and stop itself from takeoff and landing. Under
**Settings → Auto flying mode**, choose:

- **Off**: never.
- **Ask**: a prompt suggests starting or stopping.
- **Auto** (default): acts immediately.

| | Rule |
|---|---|
| Start suggestion | Ground speed at or above the start speed on 5 fixes in a row (accuracy 100 m or better), while not flying, and at least 200 ft above the highest ground within about 500 m. Speed alone is not enough, so driving (also over a bridge) or a train ride does not start a flight. Where the app has no terrain data (the web app on the ground) it needs a 300 ft climb within a few minutes instead. It fires once and re-arms after speed falls below the landed speed. |
| Stop suggestion | After the aircraft was seen at takeoff speed and 60 s have passed: ground speed below the landed speed on 10 fixes in a row. A slow spell right after takeoff does not trigger it, and neither does slow flight (a hover, or a descent into the wind): while the altitude keeps changing, or the aircraft is 200 ft or more above the highest ground around, it still counts as flying. |
| After a manual stop | No new start suggestion until speed drops below the landed speed. |

The three speeds come from the aircraft's **Takeoff speed** `V`: takeoff
= V, start = V + 10 kt, landed = two thirds of V (at least 10 kt). With the
default 30 kt that is 40, 30 and 20 kt. See [Aircraft and fuel](./aircraft-and-fuel.md).

The start comes some 20 to 60 seconds after liftoff, once you are clear
of the ground around you. The flight log still starts at the takeoff roll: the app
keeps the last few minutes of positions and puts the roll in front of it.

Only GPS flying mode is started or stopped this way, not the built-in
simulator. On native, a connected X-Plane or MSFS stands in for the GPS:
its takeoff and landing start and stop flying mode the same way (see
[Simulators and devices](./simulators-and-devices.md)). On the web app the pre-flight position comes from the
location dot, so detection only works while location is on. Native's GPS
runs from launch, so opening the app already in the air prompts on the
first fast fix.

### When the GPS is not good

- **GPS signal lost:** if no fix arrives for 10 seconds, the first line of the
  alert stack says so; the cards below it stay fully readable. The aircraft
  and the alerts then show the last known position, not the current one. In the web app a single failed or slow fix no longer ends
  flying mode or closes the flight log; only refusing the location
  permission does.
- **No GPS altitude:** some devices give a position without a height. A
  line at the top of the alert stack says so, and airspace, obstacle and airfield alerts are then judged
  on position alone: they may show areas above or below you, and they never
  stay silent for want of a height.

## Alerts

All in-flight alerts appear in one stack at the top of the map. It is
designed to stay quiet:

- Red alerts always show as a full card. Yellow alerts and notes share two
  card slots; everything else becomes a one-line chip, with "+N more"
  beyond four. On a short map area (under about 420 px high) only one
  yellow card fits, and under about 260 px only red alerts are cards: the
  map is the instrument, alerts must not cover it.
- The state of the position source (GPS signal lost, no GPS altitude) is
  always the first line of the stack, never a card of its own.
- A condition must hold for 2 seconds before its card shows, and a card
  stays at least 5 seconds. Red alerts show at once.
- **Obstacles** alert only when they are ahead on your track (within about
  0.5 NM either side, 1 to 5 NM ahead) or within 0.25 NM. Your altitude is
  compared with the tip plus 500 ft. A sustained descent is projected to
  the obstacle and the card suggests an altitude that clears it. There are
  no obstacle alerts below 30 kt ground speed. All obstacles are one
  merged card.
- **Airspace** warnings look ahead (web: 2, 5, 10 or 15 minutes; native:
  1, 2, 3, 5, 8 or 10 minutes; default 5)
  and use a vertical buffer (default 500 ft; set 0 to warn only on
  climb/descent projections). Each category has a level: **Alert** (a red or
  yellow card), **Info** (a quiet blue chip) or **Ignore**. Defaults:
  restricted, class A, B/C/D (and a CTR / TMA / CTA whose class is unknown) and parachute drop zones Alert; E/F Ignore; zones, glider areas, model
  flying areas and nature reserves / low-flying / other areas Info; **gliding sectors** (the federation's large
  soaring sectors) Ignore, so they neither warn nor give entered/left notices
  unless you raise them. The route profile and the route check never include
  gliding sectors, whatever the level. Restricted areas, class A and parachute drop zones can be set to Info but never Ignore.
  The restricted category covers restricted, prohibited and danger areas, TRAs and TSAs (red cards; a TSA is called
  "segregated area" when spoken).
  Several yellow airspaces at once merge into one "N airspaces" card.
- **Entered and left** notices for airspace have their own switch.
- **Aerodrome nearby** (within 1 NM and 1,500 ft, not on the route) only
  alerts while a route with two or more waypoints is planned.
- **NOTAM areas** you are about to enter alert on the web app only; on native
  they are on the map and in the pre-flight check, without an in-flight alert.
- **"Data not loaded: alerts are incomplete"** above the cards means a
  country's airspace or obstacle file is missing. The app keeps trying.
- **Planned course:** with *Mute airspace warnings on planned course* on,
  yellow and blue airspace warnings are hidden while you move within 1 NM
  of a route leg and track within 30° of it. Red hazards always show.
- **Dismissal:** a dismissed alert stays muted while the hazard is still
  detected, and can alert again after it has been absent for 60 s. Entering a
  restricted area always alerts, also when its "ahead" card was closed. A closed
  obstacle card comes back for a new obstacle at your level or a clearly higher one.
- **Recent alerts:** a "↺ N recent" pill under the stack lists everything
  from the last 30 minutes (time in UTC, newest first).

On native, **Settings → Alert banners** (on the web, **Settings → Warnings & margins**) lets you switch banner types off and set
the warning level per airspace category.

### Voice alerts (native)

With **Settings → Voice alerts → Speak alerts in flight** on, the native app
also speaks alerts in flying mode: a short tone, then a short phrase. You
hear them with the screen off or another app in front, through whatever the
device's audio is connected to (a headset cable to the intercom, or
Bluetooth). Music or another app's audio is turned down while a phrase
plays.

- **GPS signal lost:** in flying mode with the GPS, "GPS signal lost" is
  spoken when no position has arrived for 10 seconds (the same moment the
  status line appears), also with another app in front. Once per loss; it can
  be said again after the signal has come back and gone again.
- **What is spoken:** red and yellow alerts, for example "Restricted area
  ahead", "Inside control zone", "Terminal area, 300 feet above",
  "Obstacles 1.5 miles ahead, climb above 1500 feet". With **Also
  advisories** on, also aerodrome nearby, entering and leaving a red or
  yellow airspace, and waypoint notes. Blue alerts are not spoken.
- **Short on purpose:** the phrase says what kind of hazard it is, not its
  name (the name is on the screen). Distances are rounded to half a mile
  ("close" when near) and heights to 100 ft.
- **Once, not over and over:** an alert is spoken when it appears. It is
  spoken again only after it has been gone for 3 minutes, or at once when
  it gets worse (yellow to red). Red alerts go first; a phrase that waited
  too long (30 s, 60 s for red) is dropped.
- **Tones:** three quick beeps for red, two falling notes for yellow, one
  soft note for advisories. With no English voice on the device only the
  tones play.
- **Voice:** *Automatic* picks the best English voice installed. Better
  voices can be downloaded in the system settings (Android: text-to-speech
  output, Google speech engine voice data; iOS: Accessibility → Spoken
  Content → Voices, an "Enhanced" or "Premium" English voice). Use **Test
  voice** to check the volume in your headset before departure.
- Volume follows the media volume.

**Keeping the radio clear.** The app cannot hear your radio, so it stays
quiet where calls are most likely and lets you silence it quickly:

- **Mute:** the speaker button at the bottom of the map buttons (under
  Locate, shown while voice alerts are on in flying mode) mutes voice alerts
  (tones too) for 10 minutes, for example before a long exchange with ATC.
  It turns yellow with a crossed-out speaker while muted; tap it again to
  unmute. The banners still show. Alerts that appear while
  muted are not read out afterwards. The mute ends with the flight.
- **Dismissing** an alert card also stops its phrase, or drops it if it was
  still waiting.
- **Near the departure and destination** (within 5 NM of the route's first
  and last point: departure, circuit, approach) only red alerts are spoken.
- **Airspace on your planned route** (the route flies through it at the
  planned level) is not spoken unless it is red: you planned it and are
  presumably talking to that unit. Climbing into an airspace above your
  planned level is still spoken.
- **Speak** in Settings: *Red* (only restricted, danger and prohibited areas
  and class A), *Red+yellow* (default) or *Tones* (the tone without words).

> Alerts are an aid to awareness. They can be late, missing or wrong (for
> example when GPS accuracy is poor or data is out of date). They do not
> replace looking out, your charts and your own judgment.
