---
title: Troubleshooting
description: Common problems and what to try.
sidebar:
  order: 20
---

## The map is empty or broken

- Check your connection and reload. If it stays broken on the web app, use
  **Settings → App → App files → Repair & reload**. Your routes, aircraft,
  places, logs and settings are kept.
- On native, check **Settings → Offline data**: a download that was
  interrupted can leave incomplete data. Update the offline data again.
- Check that the correct **country** is active.
- On the web app, a note at the top of the map says "Map data is slow to load, retrying…" while a map file is slow to arrive, or "Some map data could not be loaded" when every attempt failed. The app tries again by itself (and at once when your connection returns); **Retry** in the note does it now. Offline the note says "Offline: only map data loaded earlier is available" instead: the web app keeps no map data of its own for offline use; what the browser still has from earlier is shown.

## Airspace or aerodromes look out of date

See the AIRAC row in Settings. If it says the data is out of date, update
(web: reload when prompted or check the Data versions row; native: update
offline data). Always verify against current official sources.

## No weather, NOTAMs or traffic

These need a connection to the OpenVFR server and a signed-in account.
Check your connection and sign in again. Weather may also be briefly
unavailable when the weather service is busy: the last good value is
shown when there is one. Station weather, METAR and the model-based
*Weather station* are separate sources: if one has nothing, try the other.

## An aircraft I can see is not on the traffic layer

The traffic layer shows aircraft that broadcast their position: ADS-B
(received by the OpenSky Network and by Open Glider Network ground
stations) and FLARM / OGN trackers (Open Glider Network). An aircraft with
only a Mode S or Mode C transponder sends no position, and one low over the
ground can be out of range of every receiver, so it does not appear. Other
traffic services can show such aircraft from their own receiver networks
or by multilateration; this layer cannot. Never rely on it to see traffic:
it is an aid to lookout, not a replacement.

## Forecast wind is missing

The forecast covers about the next 16 days from now. Outside that, or
offline, still air is used. Enter a wind by hand if you need one.

## GPS does not start, or the position jumps

- Allow location access for the app or site, and turn location on. If the
  native app was refused location once, the phone does not ask again: the
  app reminds you at every start, and its **Open settings** button leads
  straight to the page where you allow it.
- On the web app, a browser tab can be suspended with the screen off. For
  reliable tracking use the native app, which runs a background service.
- Indoors or with poor accuracy the position can wander. Alerts use the
  fix accuracy: very poor fixes do not start auto flying mode.

## Flying mode did not start or stop by itself

Check **Settings → Auto flying mode** (it must not be Off) and the
aircraft's **Takeoff speed**. On the web app, location must be on before
takeoff. The start needs you about 200 ft above the highest ground nearby (300 ft of
climb on the web app), so it comes a little after liftoff; a phone that reports no altitude never starts by itself.

In the native app, automatic start only watches while the app is on the
screen: on the ground nothing tracks in the background, to save battery.
If you switch to another app before takeoff, flying mode starts when you
come back. Start flying mode before you switch apps if you need it from the
first minute.

## Tracking stops when I switch to another app

In flying mode the native app keeps running in the background: the GPS
fix, the flight log and the alerts continue while another app is in front
or the screen is off. On Android this needs the "OpenVFR — tracking
flight" notification; if it is missing, return to OpenVFR once and the app
starts it again. Allow notifications for OpenVFR so you can see it.

Some Android phones stop background apps anyway to save battery. If
tracking still stops, set OpenVFR's battery use to **Unrestricted** (or
turn off battery optimisation for it) in the system settings. The name and
place of this setting differ between phone makers.

## I do not hear voice alerts

Voice alerts are native only and off by default: turn on **Settings → Voice
alerts → Speak alerts in flight**, then use **Test voice**.

- They speak only in flying mode (or Simulate), and only red and yellow
  alerts (advisories with **Also advisories**). Near the departure and
  destination only red alerts are spoken, and airspace your planned route
  goes through is not spoken unless it is red.
- An alert is spoken when it appears, not again while it stays on screen.
- Check the mute button at the bottom of the map buttons: a yellow
  crossed-out speaker means muted (10 minutes).
- The volume is the media volume. Speech goes where the device's audio
  goes: check the headset cable or Bluetooth connection.
- If you hear only the tones, no English voice is installed: add one in the
  system's text-to-speech settings (Android) or under Accessibility →
  Spoken Content → Voices (iOS), or **Speak** is set to *Tones*.

## Altitude looks wrong

GPS altitude is converted to height above mean sea level, but it is still
GPS: it can be off by tens of feet and does not track pressure. Airspace
limits are published against pressure, so a few hundred feet of difference
is possible. On native you can use a barometer or vario and set the QNH.
See [Simulators and devices](./simulators-and-devices.md).

## A saved route or aircraft is not on my other device

Sync needs a connection and the same account. A row the server refused
(too large, or an account limit) stays on its device, with a note that
explains. Sign out and in again if sync seems stuck.

## An alert did not show, or shows too often

See [Flying mode and alerts](./flying-and-alerts.md): alerts wait 2 s,
merge, and can be muted by the planned-course option or by a category set
to Info or Ignore. Check **Settings → Alert banners** (web: **Warnings & margins**).

## I cannot change a route, or turn on satellite, in flight

By design. Route editing is locked unless you tap a leg first, and the
satellite basemap is planning-only. Stop flying mode to change them.

## Install, update and reset

- **Web app update:** a prompt appears when a new version is ready. Accept
  it, or reload.
- **Native:** update from the store. When the server no longer supports
  your installed version, the app shows **Update required** and cannot be
  used until you update; **Update** opens the store (on Android, Google
  Play's in-app update when it can). This never starts while you are
  flying, and without a connection the app keeps working.
- **Delete everything:** see [Account and sync](./account-and-sync.md).

Still stuck? Open an issue in the project's GitHub repository.
