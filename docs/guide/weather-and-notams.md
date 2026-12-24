---
title: Weather and NOTAMs
description: METAR, TAF, wind, cloud and NOTAMs, and how to read them.
sidebar:
  order: 10
---

## METAR and flight category

Weather for aerodromes uses these colours (the ceiling is the lowest
broken or overcast layer; CAVOK is VFR):

| Category | Colour | Condition |
|---|---|---|
| VFR | green | Ceiling 3,000 ft or higher and visibility 8 km or more |
| MVFR | blue | Ceiling 1,000 to below 3,000 ft, or visibility 4.8 to below 8 km |
| IFR | red | Ceiling 500 to below 1,000 ft, or visibility 1.6 to below 4.8 km |
| LIFR | purple | Ceiling below 500 ft, or visibility below 1.6 km |

Without a METAR, or when its visibility cannot be read, no category is shown.
The ceiling is the lowest broken or overcast layer, or the vertical visibility
(VV, as in fog) when that is lower.

The category is a quick reading, not a weather minimum. Apply your own
limits and the regulations that apply to you.

## TAF

The forecast is shown as an hour-by-hour timeline: flight category, sky,
visibility, ceiling and wind for each hour. The decoded change groups (FM,
BECMG, TEMPO) and the raw text are shown with it.

## Cloud and wind on the card

- **Cloud profile:** the reported layers on an altitude scale, with a cloud
  symbol at each base.
- **Wind gauges:** a compass with the runway across it, and a speed dial.
  Choose the runway to see the head and crosswind.
- **Weather station:** a model-based reading at the aerodrome, an
  alternative to the METAR. It is a model, not an observation.

## Weather along the route

The route's vertical profile shows cloud layers from the stations near the
route and winds aloft at several levels. See
[Virtual Radar and vertical profile](./virtual-radar.md).

## Wind

Model wind is shown as arrows on the map, in the vertical profile and per
leg on a planned route. See [Planning a route](./planning-a-route.md) for
how leg wind is chosen. If the wind service is busy, the last good value is
shown rather than nothing.

## NOTAMs

NOTAMs come from the worldwide NOTAM service. Coverage depends on that
source: it is not a substitute for official national NOTAM and AIP sources.

- **On the map:** regional NOTAMs with a position and radius are drawn as
  circles you can switch on in the layers. When the text itself describes the
  area (a list of corner points, an arc, a circle around a point), that shape
  is drawn instead of the coarse circle from the NOTAM header. A coordinate
  list without a closed outline, such as a list of obstacles, is not an area
  and is not drawn as one. "Excluding" circles are named in the note, not
  drawn as a second area. Where an edge runs along a border or coastline and
  the outline cannot be followed with confidence, the edge is drawn straight
  and the note says it is approximate.
- **For your planned flight:** with a route and a takeoff time that is still
  ahead, the map, the NOTAM lists and the printed briefing show the NOTAMs for
  that flight (from an hour before takeoff to two hours after arrival), not
  for now. A label on the map (when the NOTAM layer is on) and at the top of the lists says which time
  you are looking at, for example "NOTAMs: Fri 25 Dec 09:00–12:40Z". Click or
  tap it to switch to **Now** and back. In flight, and once the takeoff time has
  passed, everything shows now. Alerts always use the NOTAMs in force now.
  The Daily Use Plan highlight and the tower status on the map stay about now.
- **Height limits:** the floor and ceiling (for example `GND – 2000 FT AMSL`)
  are read from the vertical-limit fields or the text and shown in the NOTAM
  list. If a NOTAM has several areas but the text does not give one pair of
  limits per area, the limits from the header (flight levels) are shown.
- **Dashed outline:** a NOTAM area with an edge along a border or coastline
  that could not be followed is outlined dashed: that edge is approximate.
  A route such as banner towing "A along the coast to B" is drawn as a
  narrow corridor (1 NM each side) around the straight line, also dashed.
- **Height filter:** a NOTAM whose floor is more than 500 ft above the airspace
  altitude filter (Layers) is not drawn on the map, and stays in the lists. A NOTAM
  with unknown limits is always drawn.
- **Lists of positions** (obstacles, `LAT … LONG …` lists) are drawn as one
  pin per position, not as an area.
- **Coordinates in the text** are tappable: tap one to mark that point on the
  map.
- **Off schedule:** a NOTAM that is inside its dates but outside its daily or
  weekly schedule (item D) is marked "Off schedule" with the next time it
  applies, such as "Off schedule · next Wed 10:00Z".
- **Per aerodrome:** the NOTAM tab of the aerodrome card.
- **Closed aerodrome:** an aerodrome whose own NOTAM closes it shows a red
  line under its name, such as "Closed now until 14:00Z", or "Closed from 18:00Z"
  up to 24 hours before. With a planned flight a second line says whether it is
  closed then. A closure that only
  applies at scheduled times says "Closed at scheduled times" and is not
  called "closed now" outside them. "Closed except ..." or "closed to ..."
  wording shows as "Restricted". If the schedule cannot be read the card says
  so rather than guessing. Runway closures are not shown there; they are in
  the NOTAM list and in the pre-flight check.
- **Regional list:** notices for the whole FIR that have no useful
  position. Only the FIRs that cover your position, route or aerodrome are
  included, so a country-wide notice from a far-away country does not clutter your
  briefing.
- **Near your route:** lists are narrowed to NOTAMs within about 5 NM of the
  route. The map still shows everything active while you pan.
- **VFR only** (on by default) hides NOTAMs marked as IFR-only. Anything
  with an unknown traffic type is kept. Nothing is dropped silently: lists
  say how many are hidden.
- **Short / Full / Raw:** a decoded summary, the full text with validity
  and schedule, or the ICAO item layout.
- **Expand abbreviations** decodes ICAO shorthand in the text.
- **Newest first:** an aerodrome's NOTAM list shows the most recently
  published NOTAM first. One published less than 12 hours ago is marked NEW.
- **Read and hidden:** opening a NOTAM in an aerodrome's list (own and "other"
  regional NOTAMs) marks it as
  read and dims it. Inside an open NOTAM, "Hide this NOTAM" folds it under
  "N hidden by you" (Show brings it back, Unhide undoes it). The marks are
  stored on your device, belong to that version of the NOTAM (a re-issue
  shows again) and only change the list: the NOTAM still counts in
  briefings, the pre-flight check and alerts. NOTAMs that close the
  aerodrome and warnings or restrictions on airspace cannot be hidden.
- **NOTAMs unavailable:** when the NOTAM service cannot be reached (it is
  down, or you have no connection), the aerodrome card, the NOTAM lists and
  the vicinity brief say "NOTAMs unavailable, try again" with a **Try
  again** button, never "No NOTAMs". If a list was loaded earlier in the
  session, it stays on screen with its age ("Showing the list from 14 min
  ago"); it may be out of date. A printed briefing made from such a list
  says so.

In flying mode, NOTAM circles that you are about to enter can raise alerts.
See [Flying mode and alerts](./flying-and-alerts.md).
