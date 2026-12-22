---
title: Simulators and devices
description: Practise with the built-in simulator, connect X-Plane or MSFS (native), and use a barometer or vario (native).
sidebar:
  order: 14
---

## Built-in simulator

Choose **Go flying** and then the simulator instead of GPS. It moves an
aircraft on the map so you can try planning, alerts and the profile on the
ground.

- **Web:** steer with the keyboard. Arrow left and right turn, arrow up and
  down change speed, **+** and **−** change altitude, and **Q** jumps 1 NM
  ahead along your heading. You can also drag the aircraft to a new place.
  Keys are ignored while you type in a field.
- **Native:** touch controls. Heading, speed and altitude **+/−** buttons
  apply one step per tap, and holding a button repeats at an increasing
  rate. **ADV +1NM** jumps ahead.

### Simulated flights and the logbook

Simulated positions never enter your real logbook. A flight log is only
created from simulator positions if **Log simulated flights**
is on in Settings, and then it is marked as simulated: it is never synced,
and is left out of your totals. On native you can delete all simulated logs
from Settings.

## X-Plane and MSFS (native)

The native app can take its position from a desktop simulator. In
Settings → Simulator, choose one of:

- **UDP auto-detect:** tap *Listen on UDP 49002*. In X-Plane enable
  *Settings → Network → Broadcast to all mapping apps*. For MSFS use an
  add-on that broadcasts the same format. No IP address is needed on the
  same network.
  With FS2FF (the edition for MSFS 2024, version 1.8 or later) turn off *Use
  GDL90 Protocol*, enter this device's IP address as *Device IP*, and connect
  again after changing either. The computer must use a decimal **point**: with
  a decimal comma (Windows region settings of many countries) FS2FF's attitude
  lines cannot be read, and the attitude indicator shows **ATT FAIL · NO SIM
  DATA**. Position still works.
- **WebSocket bridge:** run the bridge script on the simulator PC and enter
  its address (`ws://<pc-address>:5104`). Use it when UDP is blocked or the
  source only sends TCP NMEA. It accepts the X-Plane format and NMEA
  (`$GPRMC` and `$GPGGA`), and passes X-Plane's attitude through for the
  attitude indicator. The script is `nmea-ws-bridge.mjs` in the
  `openvfr-app` repository (`apps/native/scripts`).

The app listens to the first sender it hears and ignores packets from any
other computer on the network. When the simulator also sends its attitude
(X-Plane's broadcast does), the optional attitude indicator shows it (marked
**SIM**); see [Flying mode and alerts](./flying-and-alerts.md#flight-instrument-turn-indicator-and-attitude-indicator-native). If the packets stop for 5 seconds the
simulator position is dropped and your own GPS is used again.

Connecting is not flying: the simulator's aircraft shows as your position,
and it stands in for the GPS. Takeoff and landing are detected from it the
same way (Settings → Flying mode → *Auto flying mode*), or choose
**Go flying → Fly** yourself. Disconnecting during a flight flown on the
simulator ends it.

The web app has no simulator input (browsers cannot receive UDP); use its
keyboard simulator, or the native app.

External simulator flights are not logged unless *Log simulated flights* is
on.

## External GPS and receivers

Portable ADS-B or FLARM receivers (GDL90 over Wi-Fi, FLARM dongles) are
not supported as a position or traffic source yet. Traffic comes from the
OpenVFR server. See [Air traffic](./air-traffic.md).

## Barometer and vario (native)

By default altitude comes from GPS. Two optional sources can improve it:

- **Internal barometer** (Settings → Vario): uses the phone's pressure
  sensor, off by default. Phone barometers measure the pressure where the
  phone is (a pocket or a cabin), which can differ from the outside
  pressure, so a warning explains this before you turn it on. A first-run
  prompt offers it once, when a sensor is detected. On iOS the system asks
  for Motion and Fitness permission.
- **BlueFly vario** over Bluetooth: connects to the external instrument and
  its reading takes priority. You can set it to reconnect automatically. The
  search for the vario (Settings, **Scan for BlueFly Vario**) stops by itself
  after 30 seconds; switch the vario on and scan again if it was not found.

The order of priority is: BlueFly vario, then the internal barometer (if
enabled), then GPS.

### QNH

Barometric altitude needs a QNH. In Settings you can choose **QNH source**
and **QNH**:

- **Automatic:** QNH worked out from the METARs of nearby aerodromes, with
  closer stations counting more.
- **Field calibration:** while parked at a known aerodrome, the phone
  barometer can calibrate QNH. It is only a fallback, kept for about an
  hour after takeoff, and a live METAR-derived value always wins.
- **Manual:** set it yourself. The default is 1013.25 hPa.

Other altitude settings: show height above ground instead of above sea
level, show QNH on the pressure altitude gauge, and show local time.
