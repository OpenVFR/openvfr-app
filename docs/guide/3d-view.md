---
title: 3D view
description: Terrain, airspace volumes, your route and other traffic in 3D, for planning and as a look-ahead in flight.
sidebar:
  order: 8.5
---

The 3D view tilts the map and raises the terrain. Airspace appears as
glass volumes between its published floor and ceiling. Your route is drawn
at its planned altitudes, and other traffic at its reported altitude. It
helps you see whether an airspace is above you or in your way, where a
floor steps down, and how high a leg passes over a ridge.

The 3D view is in beta, in the web app only (the mobile app does not have it yet).
Select **3D** in the map buttons at the top right. Select **2D** in the
bar at the bottom, or the 3D button again, to go back to the flat map.

> The 3D view is for orientation, not for navigation. The terrain is a
> generalised model and peaks can read several hundred feet too low.
> Never use it to judge terrain or obstacle clearance; use the vertical
> profile, the MSA and the chart for that.

![Web app: the 3D view of an example flight from Östersund to Åre, with airspace volumes, name tags and the status card (satellite ground off)](./images/web-3d-view.png)

## What you see

- **Terrain** with a satellite image on it while you plan. In flight, or
  with **Satellite ground** off in the options, it carries the normal map.
- **Airspace volumes** for the airspace the 2D map shows. The same layer
  switches and the same altitude filter apply. The walls are glass,
  strongest at the floor and ceiling. A faint line marks every 1,000 ft,
  so you can read heights off a wall.
  - GND or SFC floors meet the ground.
  - AGL limits follow the terrain, and are marked ≈: the terrain drawn is
    generalised.
  - Flight levels are placed with the QNH from the nearest METARs. The note
    at the top shows that QNH. It is renewed every 30 minutes; when that fails,
    the last one is kept for up to 2 hours. Without one, they are placed on 1013 hPa and
    the note says so. A ≈ after a volume's limits means its height is
    approximate.
  - Airspace far away fades out, so the horizon stays readable.
- **Name tags** for the nearest airspace, with its limits, and for the
  nearest aerodromes (not heliports). Restricted areas and control zones
  come first. Farther away a tag shows the name only.
- **Status card** at the top left (not in flight, where the alerts tell
  you this): the airspace over the middle of the map. During a route
  preview or a replay it shows the airspace the aircraft is in and the next
  one on its path, with limits, frequency, distance and time. Select the
  next one to jump to where the path enters it. It covers the airspace
  drawn, so a layer you switched off is not in it.
- **Your route** at its leg levels, with the climb and descent of the
  vertical profile. A curtain stands under it down to the ground, and
  posts mark the turning points.
- **Obstacles** near your route (5 NM) and around the middle of the view
  (about 4 NM, 11 NM in flight), standing at their height
  above the ground, with a marker at the tip. An unknown height is
  estimated, the same way the vertical profile does it. Wind turbines
  have a rotor that always faces you; the tip of the upper blade is
  their height.
- **Landmarks** in the same area (churches, chimneys,
  water towers, lighthouses, windmills, masts), as small 3D models at
  their height instead of flat map symbols. Tap one for its details as
  on the 2D map. Zoomed out, the models are drawn larger than life so
  that they stay visible; their height is not changed.
- **Buildings**, when you are zoomed in close. The basemap holds the
  larger buildings only, and their heights are often estimated.
- **Peaks**, with their elevation.
- **Other traffic** at its reported altitude, with a line down to the
  ground and a tag for the nearest few. This needs the Air traffic layer.

## Moving around

- Drag to move, pinch to zoom, twist with two fingers to turn.
- Drag up or down with two fingers to tilt. You can also use the **up and
  down arrow buttons** in the bottom bar.
- With a mouse, right-drag or Ctrl-drag to turn and tilt.

## Preview a route

With a route of two or more points, select **play** in the bottom bar.
An aircraft flies the route at its planned levels and the camera follows
it.

- The slider moves you along the route.
- The speed button changes the speed: 1×, 5× or 20×.
- Stop ends the preview.

The preview is only a picture: it gives no alerts and writes no flight
log.

## Replay a flight

Open a flight in **Flight logs** (the eye button) and switch to 3D. The
recorded track is drawn at its recorded altitudes, with a curtain down to
the ground, and the view turns to show the whole flight. If a route was
planned for that flight, it is drawn too, at its planned levels, so you
can compare plan and flight.

![Web app: replaying a flight log in 3D, with the slider, speed, camera choice and the altitude profile below](./images/web-3d-replay.png)

Select **play** to replay the flight: an aircraft follows the track in
recorded time, 10×, 30× or 120× faster (the speed button), with the camera
following it. The slider moves to any moment; the time and altitude are
shown next to it. Stop ends the replay. A recording gap (GPS lost, app in
the background) is skipped, not drawn as a line.

## In flight

In flying mode (GPS or the simulator), the 3D view follows your
aircraft. Choose the camera in the bottom bar:

- **Behind:** above and behind the aircraft, looking along your track.
- **Cockpit:** from the aircraft, looking ahead and slightly down.
- **High:** high above and well behind, for an overview of what lies
  ahead.

The camera moves once per position update. Turn on **Smooth motion** in
the options for a few extra frames in between; it uses more battery.

If you move the map by hand, following pauses. It comes back after 20
seconds, or at once when you select **Follow**.

Airspace you are about to enter lights up red, and its tag is outlined.
These are the same warnings as on the 2D map (see
[Flying and alerts](./flying-and-alerts.md)). Use **Fade other levels** in the
options to fade airspace wholly above or below your altitude.

## Options

Select the sliders button in the bottom bar.

![Web app: the 3D view options for airspace, ground and camera](./images/web-3d-options.png)

- **Airspace:**
  - **Volumes:** airspace as volumes.
  - **Ceilings:** faint surfaces at ceilings and raised floors.
  - **Fade other levels:** fade airspace more than ±1,000, ±1,500 or
    ±2,500 ft away from your altitude. On the ground, the band is around
    your route's planned levels instead.
- **Ground:**
  - **Satellite ground:** the satellite image while planning.
  - **Clean view:** hides the flat map symbols (navaids, VFR reporting
    points, power lines, map labels of airspace) and the obstacles and
    landmarks away from your route and the view. Turn it off to see
    everything the 2D map shows. A mandatory reporting point always shows.
  - **Relief shading.**
  - **Buildings.**
  - **Peaks.**
  - **Height scale:** 1×, 1.5× or 2×. It stretches terrain and airspace
    alike, which helps in flat country.
- **Camera:** the in-flight camera, and **Smooth motion**.

The options are kept on this device.

## Battery and devices

The 3D view draws only when something changes. With nothing moving, it
uses no more power than the flat map. In flight it updates once per GPS
fix and draws at a slightly lower resolution on high-density screens.

The 3D view is made for a computer with a recent browser. On an older or
slower device, turn off buildings and ceilings, or go back to 2D.
