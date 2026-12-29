---
title: Map and layers
description: The aviation layers, basemap, airspace ceiling, search and what you can tap.
sidebar:
  order: 4
---

The map combines a basemap with aviation layers. Open the layer panel (the
**Layers** or **Map display** control) to change what you see.

## Basemap

- **Vector:** the standard map. It is drawn like an aviation chart: towns and villages, railways, power lines with pylons,
  roads, water and land use, with place names in the local language.
- **Satellite:** imagery for planning. It is not available while flying
  mode is on (GPS or simulator), and switches back to vector when you start.

## Layers

| Group | Layers |
|---|---|
| Airspace | CTR, TMA / CTA, RMZ / ATZ / TMZ, Restricted / danger / TRA / TSA, Parachute drop zones, Glider areas / sectors, Model flying areas, Nature reserves, Low-flying areas, Regional NOTAMs |
| Aerodromes | Aerodromes, Runways & taxiways, Traffic circuits |
| Navigation | VOR, NDB, Mandatory reporting points, VFR reporting points, Holding points, Obstacles, Landmarks, Summits & passes, Places (web) |
| Terrain | Land use, Power lines, Cableways & lifts, Hillshade, Contour lines, Terrain colour |
| Live | Air traffic, Wind arrows |

Your choices are remembered. On native the layers are in the **Map
display** sheet, on the web in the **Layers** panel, in the same sections
(Basemap, Altitude filter, Airspace, Aerodromes, Navigation, Terrain, Live).

When you first open the app, Glider areas / sectors, Model flying areas,
Nature reserves, Low-flying areas, Hillshade, Contour lines, Terrain colour, Air traffic and Wind arrows are off,
as are VFR reporting points;
everything else listed above is on.

**Model flying areas** in Denmark and Germany, whose aviation data publishes none, are model flying fields mapped in
OpenStreetMap: a small amber circle with an aeroplane, named when zoomed in. Model aircraft fly up to about 400 ft
there. Where a country publishes model flying areas (Sweden, Austria), those are shown instead.

**Glider areas / sectors** shows the glider sites (the small areas around a field where gliders launch) and, where the national gliding federation publishes them, its soaring sectors: Sweden from Svenska Segelflygförbundet's file, Denmark from a volunteer-maintained file, Germany the wave windows and sectors in control zones that the AIP data lacks, from the German gliding federation's (DAeC) airspace file. These are not part of the AIP, so check the current release. In Austria the gliding areas are published TRAs and show as such. **Model flying areas** are a separate layer.

**Parachute drop zones** (Denmark: areas named PARA-<place>, up to 12,000 ft) have their own switch, on by default, and their own alert category (a yellow alert by default, never fully off): parachutists fall and descend under canopy there, so they are not hidden with the glider areas. The data gives no activity times, so check the activity (NOTAM, the club) before entering.

**Nature reserves** (NRA) are protected areas where you are asked to stay above a published minimum height to
spare wildlife and breeding birds (Germany: 2000 ft above ground; Denmark's areas with sensitive fauna, birds and
seals: up to 1000 ft). In Sweden, national parks and bird sanctuaries with flight rules are published as restricted
areas (for example ESR31 Stora och Lilla Karlsö) and are shown and checked as such. They are a request, not a ban: you may
cross them, but not below that height. **Low-flying areas** (LFA) are military low-level training areas where
military aircraft can be flying fast and low (Germany: 250 to 500 ft above ground). You may enter them, but
keep a good lookout. On the web, hover a layer row for the same short explanation; tap an area on the map to see its
name and height limits.

Parachute drop zones, Glider areas / sectors, Model flying areas, Nature reserves and Low-flying areas are only listed when at least one of your
selected countries publishes that kind of area (today Nature reserves: Germany, Austria and Denmark; Low-flying areas: Germany). In a country
without them the switch is hidden, not empty. Your on/off choice is kept for when you select a country that has them.

Nature reserves and low-flying areas are advisory and off by default. Their look-ahead alerts follow the **Nature reserves / low-flying / other** alert
level (a quiet blue chip by default), whether the layer is shown or not.

**Runways & taxiways** also shows the windsocks mapped in OpenStreetMap (an orange and white sock on a pole, from about
1:70,000). Many fields have no windsock mapped there, so a missing symbol does not mean there is none, and a
mapped one can be misplaced.

**Aerodromes** also shows helipads mapped in OpenStreetMap (a small white disc with a purple H, from about
1:140,000; named when zoomed in), for example on hospitals: expect helicopters there. They are not official
heliports and are not listed in the aviation data; none is drawn where an official heliport is.

The basemap also draws large motor race circuits (a brown track line, from about 1:280,000), golf courses (light
green with a darker edge, named when zoomed in) and quarries and open-pit mines (a light grey-beige patch, dashed edge
when zoomed in) as landmarks. **Landmarks** include lighthouses (an indigo tower symbol) next to churches, masts,
windmills, water towers, chimneys and floodlights (a grey pole with a lamp panel; a mast that OpenStreetMap does not call a
floodlight keeps the mast symbol). Where a circuit shares a straight with an airfield,
the runway and the aerodrome symbol are drawn on top.

**Crowded obstacles and landmarks** of the same type share one symbol, with a number: how many there are, including the one
drawn. Different types are never merged: a mast beside a wind farm keeps its own symbol, and so does a church beside a mast. Tap it to
zoom in until they separate; in flight the map stays with you and the card opens instead. Zoomed in, every one has its own
symbol: obstacles from about 1:45,000, landmarks from about 1:11,000.

- **Obstacles:** the symbol is the tallest one, never more than 2 NM from the others. From about 1:170,000 the label is the highest top of the whole group above
  sea level, rounded up to the next 100 ft (`~` = estimated). Zoomed out, obstacles known to be lower than about 300 ft
  have no symbol of their own, only a place in the number of a group near them; from about 1:180,000 every obstacle is drawn
  or counted. One of unknown height is always shown.
- **In flight** (from 30 kt) the obstacle's own symbol turns **red** (a wind turbine stays white and gets a red edge) when its top is above you or less than 500 ft below, **amber** when
  less than 1,000 ft below. A group is judged by its highest top. An unknown height counts with its estimate. Where the label
  says `AGL` the ground elevation is not known: the ground under the aircraft is taken instead, and without that the obstacle
  is always amber. No colour is not a clearance: not every
  obstacle is in the data, and low ones only show when you zoom in.
- **Landmarks:** the symbol is the highest one known to be 60 m (200 ft) or higher, else one with a name. Zoomed out only
  lighthouses, water towers and structures known to be that high show; low chimneys and floodlights come last, closer in.

**Power lines** and **Cableways & lifts** are part of the basemap and are wire hazards. Power lines are a thin dark-grey
line with small pylons. Cableways are a near-black line with round dots: cable cars, gondolas, chair lifts, goods
ropeways and zip lines from regional zoom, drag lifts only close in, with their name when zoomed in. Their cables can
span a whole valley with no pylon in between, and the map has no height for them: check the official obstacle charts
in mountain areas. Both are on by default.

**Traffic circuits** shows the circuits (and the fly-in and fly-out routes) drawn on the map and **Holding points** the orbit at each holding point; both are described under
[Local information](./aerodromes-and-briefing.md#local-information). The reporting points of an airfield's own chart or club map
(shown as the VFR reporting point triangle) follow the **VFR reporting points** switch.

Differences on native: VOR and NDB are one **Navaids** toggle, and
there is no separate toggle for your places.

![Web app: the Layers panel with basemap, altitude filter and layer toggles](./images/web-layers-panel.png)

On native the same switches are in the **Map display** sheet:

![Native app: the Map display sheet with basemap, altitude filter and airspace toggles](./images/native-layers-panel.png)

## Airspace

- Coloured by class, with a shaded band along the inside of the boundary so
  you can tell which side is the airspace. The inside is only faintly tinted,
  so the map stays readable where several areas lie on top of each other. Tap
  the map to see which airspace a point is in.
- Restricted, prohibited and danger areas are red; TRAs (temporary reserved
  areas) are orange. A TSA (temporary segregated area, for example the
  Danish military areas from FL125) is drawn and alerted exactly like a TRA,
  under the same Restricted / danger / TRA / TSA switch, and its label and
  card say "TSA". Check the NOTAMs or the daily airspace use plan for when it
  is active.
- A CTR, TMA or CTA whose published data gives no airspace class is still
  drawn, under the CTR or TMA / CTA switch, in a neutral grey with the
  label "unknown class" (for example "CTR unknown class SFC-2000"). Treat it
  as controlled airspace that needs a clearance until you have checked the
  class in the AIP; alerts, the route profile and the pre-flight check do.
- Areas that only restrict drones and model aircraft are marked **Drones
  only** on their card. They do not apply to manned aircraft, so there is
  no warning for them and they are not in the route profile.
- Limits are shown as published. A limit given as AGL or GND is a height
  above ground, not an altitude, so compare it with your height above
  ground, not your altitude above sea level.
- **Ceiling slider:** hides airspace that starts above the altitude you
  set (snap points include 500, 1,000, 2,000, 3,000, 5,000 ft, FL065,
  FL095, FL125, FL195 and Unlimited; default FL095). It keeps the map
  readable. When your GPS altitude climbs within 500 ft of the ceiling in
  flying mode, the ceiling is raised by 2,000 ft and you are told, so the
  airspace you are about to enter is not hidden.
- The info bar at the bottom right shows the airspace band that is
  currently shown, the scale bar, and the (i) button for map data credits.
- Tap an airspace for its name, class, type and limits. For a Swedish
  restricted or danger area the text starts with its entry in LFV's Daily
  Use Plan: the planned times today and tomorrow (all UTC), with the plan's version and
  creation time (UTC), or "not listed". It is planned activity only, not a
  clearance, and the plan changes several times a day: check the NOTAMs.
  With the restricted / danger layer on, a Swedish area that today's plan has
  active right now is outlined in amber on the map (areas listed for months,
  and the standing ones, are not).

## Summits, passes and contour lines

**Summits & passes** shows summits (a brown dot) and mountain passes (the
chart sign `)(`) with their height in feet, or in metres with the metric
units. Zoomed out only the highest summits are there and only their
heights; names and lower ones come as you zoom in. A summit appears only
once no higher one is close to it on the screen.

The heights are the surveyed ones from OpenStreetMap. **~** marks a height
taken from the elevation model because the map data has none: the model
reads sharp summits low, by up to several hundred feet. Not every summit
is mapped, so do not read the map as "nothing higher here".

**Contour lines** are drawn every 500 ft, and every 250 ft below 1,000 ft;
each 1,000 ft line is thicker. Zoomed out only the coarse lines are there
(every 2,000 ft in the mountains); the others come as you zoom in. A country
whose contour file has not been renewed yet still has lines every 50 m,
labelled in metres.

## Hillshade

**Hillshade** shades mountains and valleys. It fades as you zoom in and ends
at about 1:27,000, where the elevation model has no more detail.

Hillshade, contour lines, terrain colour and the 3D view need much memory. The
mobile app does not offer them on devices with too little of it. In the web
app a phone's browser may end the page and load it again; what was on is then
switched off, and a note says so. You can switch it on again.

## Terrain colour

An experimental overlay that colours the terrain by how far it is below a
reference altitude (default 2,000 ft), as a smooth gradient rather than
fixed bands: green where the ground is 1,500 ft below the reference,
yellow at 1,000 ft below, orange at 500 ft below and red at the reference
altitude and above, with the colours blending in between. Lower ground
fades out towards sea level. Once you are flying the reference follows
your GPS altitude. Use it as a hint, not as a clearance tool.

## What you can tap

- **Aerodromes:** the aerodrome card. See
  [Aerodromes and briefing](./aerodromes-and-briefing.md).
- **Navaids, waypoints, obstacles, landmarks, your places:** a card with
  its details and a button to add it to the route.
- **Airspace:** the limits and class, and above them the height of the
  ground where you tapped.
- **Air traffic:** callsign, altitude (and height relative to you when
  you have a GPS fix), speed, track, vertical rate, category and the data
  source. The details are a snapshot taken at the tap; they do not update
  while the card is open.
- **Anywhere else:** on the web app the **What's here** popup lists
  everything under the point; on native a small popover offers to save the
  spot as a place, fly direct to it, or start or extend a route there. Both
  show the height of the ground at that point.

The ground height comes with the **highest terrain within 1 NM** where
that is clearly higher and the country's minimum-altitude grid is loaded
(your route, position and home).

## Search

Use search to find aerodromes, navaids, reporting points, waypoints,
landmarks and your places by name or code. You can also type a coordinate
(in common formats), or a bearing and distance from a point, and jump
there.

Accents and capitals do not matter when you search by name: "Vasteras" finds "Västerås", "Kobenhavn" finds "København" and "Dusseldorf" finds "Düsseldorf". The same goes for the lists of your places and routes and for direct to.

## Map tools

![Web app: the map tools menu](./images/web-map-tools-menu.png)

The tools menu groups:

- **Flying:** go flying or stop, auto zoom, direct to, pilot log.
- **Find and look up:** find a destination, home airfield.
- **Map tools:** ruler, drop point, notepad (native).
- **Go to** (native): flight plan and settings.
- **Brief:** one tap away on the map. See
  [Aerodromes and briefing](./aerodromes-and-briefing.md).

The **ruler** measures distance and bearing between two points you tap.
Tap the tool again to clear it.

## Orientation

The compass button shows where north is. In flying mode, tapping it cycles
**North up**, **Track up**, and **Course up** (when the route has a leg).
The choice is kept for the next flight. Off flying mode, it re-aligns a
rotated map to north.

## Open a link

A link can open the app on an aerodrome (`?ad=ESSB`) or at a position
(`?c=5939N01756E&z=11`). `?route=` followed by a saved route's id opens that
route of your account (assistants give such links); if the route on the map
has unsaved changes you are asked first. In the mobile app the same parts
work in an `openvfr://map?route=<id>` link, and the route opens on the Plan
tab. A web address in a message opens in the browser, not the app: on a
phone with the app, open the route from the route list instead (it shows
**Check before use**). Malformed parts of a link are ignored.
