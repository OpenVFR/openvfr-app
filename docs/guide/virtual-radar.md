---
title: Virtual Radar and vertical profile
description: How to read the vertical profile of your route, your flown track or your live position.
sidebar:
  order: 8
---

The vertical profile is a side view of your route. It shows the ground,
your planned levels, airspace, obstacles, the minimum safe altitude, wind
and weather along the way. On the web app it is called **Virtual Radar**;
on native it is the **vertical profile**. They show the same thing.

It works in three situations:

- **Planning:** the profile of your route.
- **Flying:** what lies ahead of your aircraft (see Live view below), with
  the whole route one tap away.
- **Reviewing a flight log:** the flown track, drawn on the same chart. See
  [Flight logs](./flight-logs.md).

## Reading the chart

The horizontal axis is distance along the route. The vertical axis is
altitude above mean sea level, in feet.

- **Ground.** The terrain under the route, drawn as a filled area. Water
  is not marked on the chart; the pre-flight check warns about stretches
  over water beyond gliding distance from land.
- **Your level.** The planned altitude of each leg, as a line stepping
  between legs. The drawn line is what the aircraft can actually reach: it
  climbs from the departure and descends to the destination using the
  performance of the selected aircraft. See [Aircraft and fuel](./aircraft-and-fuel.md).
- **TOC and TOD.** Top of climb and top of descent. When a leg is too short
  to reach the level you asked for, the TOC shows the altitude reached and
  the level you set, for example `TOC 2,800 ft (3,500 ft set)`. A note on
  the chart tells you which legs do not reach their level.
- **Minimum safe altitude (MSA).** A line over the highest terrain and
  obstacles in a corridor along the route, plus a clearance. A planned
  level below it is drawn in red. Near the departure and destination
  (within 5 NM of an aerodrome) being low is normal, so the warning is
  suppressed there. The margins are set in Settings. See [MSA](#msa-and-margins).
- **Airspace.** Boxes and chips for each airspace the route crosses, with
  its name and limits, coloured by class. A CTR, TMA or CTA whose class the
  data does not give is grey with the chip "CTR?" ("TMA?", "CTA?").
  Floors and ceilings are as published; AGL limits are converted using the terrain.
- **Obstacles.** Masts, towers and similar, drawn at their position along
  the route and at their height. Those that limit your level are shown
  more strongly. A toggle shows height labels for the obstacles near your
  level. As many are drawn as fit beside each other, the highest first, so
  what is left out is never higher than what you see there. One that limits
  your level always goes first. Tap a symbol for the list of everything at
  that spot, landmarks included: the top of each one, how far left or
  right of the route it is, and where along the route. Zooming in shows more.
- **Aerodromes and landmarks** along the route.
- **Weather.** Cloud layers from METAR stations along the route, drawn as
  cloud glyphs at their reported altitude. The label says which station
  and how far off the route it is.
- **Winds aloft.** Wind barbs at several levels, with direction and speed.

## Changing your level on the chart

Press a leg on the chart and drag up or down to change its level. The level
follows your finger and snaps to 100 ft. Dragging below the lowest step
clears the leg's own level, so it falls back to the route's default.

While you are flying, levels are locked. Tap a leg (on the chart or on the
map) to unlock it for a short time.

## Controls

- **Zoom** in and out along the route (Ctrl and mouse wheel on the web, or
  pinch). A long route does not shrink to fit: the chart scrolls
  horizontally instead.
- **MSA** on and off.
- **Obstacle labels** on and off.
- **Winds aloft** on and off.
- **Collapse** the chart to give the map more room, or resize it (web).

## Live view

In flying mode the chart shows the path ahead of your aircraft, about the
next 12 minutes at your ground speed (at least 10 NM), with your aircraft
near the left edge at its altitude:

- **On your route** (within about 1 NM of it): the rest of the route from
  where you are, round its turns, so the ground, airspace and obstacles after
  the next waypoint are already on the chart. The title says **Route ahead**
  and the planned levels are drawn.
- **Off your route, past its end, or without a route:** a straight line
  along your track. The title says **Look-ahead** (**Off route** when you
  have a route but have left it by more than about 2 NM).

**Whole route** in the chart's header shows the full route from start to
destination with your aircraft on it, as when planning; **Ahead** goes back.
In that view, if you wander more than 3 NM off the route the chart says so,
because it is then showing a route you are no longer on.

A forward trajectory shows ticks a few minutes or miles ahead (set the
interval in Settings: time or distance).

## MSA and margins

The MSA for a leg is the highest of:

- the highest terrain in a corridor around the leg, plus the **terrain
  clearance**;
- the highest obstacle in the corridor, plus the **obstacle clearance**.

Defaults: corridor half-width 5 NM, terrain clearance 800 ft, obstacle
clearance 1,000 ft. You can change all three in Settings (corridor 1 to 10
NM, terrain clearance 500 to 2,000 ft, obstacle clearance 300 to 2,000 ft). Both the chart, the pre-flight check and
the automatic cruise level for new legs use the same numbers.

Where the terrain service has no height for a point on the route, that
point counts as unknown ground, never as sea level: the MSA there uses the
higher of the known heights either side of it, or the highest terrain the
minimum-altitude grid has for that spot when it is loaded. Where the grid
shows open sea, the point is sea level and is not reported as missing.

An airspace whose top is given above ground is drawn open upwards where
nothing is known about the ground, because its real top cannot be worked
out. The pre-flight check then warns at any altitude above its floor and
says that the top is unknown.

## How accurate is it?

The terrain is a satellite elevation model with one height per 30 m. It
reads sharp summits and ridges low, in the Alps by up to several hundred
feet. For the MSA, mapped summits therefore count with their surveyed
height, but an unmapped ridge can still be higher than shown, and new
masts or cranes may be missing. The ground line rises to the
highest terrain the grid has under your track, not beside it. Keep your
own margin, above all in the mountains.

If ground heights are missing for part of the route, for example without
a connection, the chart says so. The MSA then uses the stored grid of
highest terrain.


Airspace limits are published as flight levels or heights above a
pressure reference, but the chart compares them against GPS altitude
(corrected to mean sea level). That is a good approximation, not exact:
the difference can be a few hundred feet in unusual temperatures or
pressures. Use the chart for awareness, never to prove you stayed clear of
airspace. Set your altimeter and follow the published limits.

## Web and native

The content is the same. On the web the chart is resizable; on native
gestures are touch-first. See [Web app and native app](./platforms.md).
