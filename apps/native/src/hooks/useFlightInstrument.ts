/**
 * useFlightInstrument -- everything MapScreen needs for the flight instrument over the map: which one the slot shows,
 * its size, allowed area and place, the box the follow camera keeps clear of, and the callbacks. The geometry itself
 * is in utils/instrumentPlacement (pure, tested).
 *
 * Turned on in Settings (on the ground, with its explanation); in flight the tile only shows or hides it, with no
 * dialog: a pilot reaching for it may be entering cloud. Hiding lasts for that flight only.
 */
import { useCallback, useEffect, useMemo } from 'react'
import type { StoredAttitudeMount } from '@open-vfr/shared/attitude'
import type { AppSettings } from './useSettings'
import { useGyroAvailable } from './useGyroAvailable'
import {
  alertExtent, instrumentArea, instrumentSizeFor, isDefaultPlace, placeToPosition, INSTRUMENT_MIN_SIZE, type InstrumentPlace,
} from '../utils/instrumentPlacement'

type Inputs = {
  settings: AppSettings
  update: (patch: Partial<AppSettings>) => Promise<void>
  /** Flying mode (GPS or a simulator) is on. */
  flying: boolean
  /** An external simulator drives the position. */
  extConnected: boolean
  windowW: number
  windowH: number
  /** The map container, dp; null until measured. It starts inside the safe-area insets. */
  mapW: number | null
  mapH: number | null
  insets: { left: number; right: number; railRight: number }
  /** Gap to edges and controls, and the margin at the sides of the alert cards. */
  gap: number
  alertMargin: number
  alertMaxW: number
  /** Kept free at the map's bottom, on top of the gap (the alert-history pill). */
  bottomClearance: number
  controls: {
    columnW: number
    row: boolean
    /** Bottom of the row, from the map's top. */
    rowBottom: number
    /** Measured width of the row's buttons (0 = not yet) and the most it may take. */
    rowContentW: number
    rowMaxW: number
  }
}

export function useFlightInstrument(i: Inputs) {
  const { settings, update, extConnected, gap, controls, insets } = i
  // No gyroscope (common on cheap tablets): the device source cannot work, only a simulator feed can. Unknown
  // (still checking) counts as possible, so the instrument does not flicker in.
  const attitudePossible = useGyroAvailable() !== false || extConnected
  // The slot shows the attitude indicator when chosen and possible, otherwise the GPS turn indicator (a device on a
  // knee or lap, or one without a gyroscope): its turn needs no motion sensor, so it is always possible.
  const kind: 'attitude' | 'turn' = settings.instrumentKind === 'attitude' && attitudePossible ? 'attitude' : 'turn'

  const shown = settings.instrumentShown
  // Hidden is for one flight: kept, it looked like a broken instrument on the next one (Settings still said on). Reset
  // while not flying instead of at takeoff, so it does not depend on the settings being loaded when a flight starts.
  const resetHidden = !i.flying && settings.instrumentEnabled && !shown
  useEffect(() => { if (resetHidden) void update({ instrumentShown: true }) }, [resetHidden, update])
  const toggle = useCallback(() => { void update({ instrumentShown: !shown }) }, [shown, update])
  const hide = useCallback(() => { void update({ instrumentShown: false }) }, [update])
  const setMount = useCallback((m: StoredAttitudeMount | null) => { void update({ attitudeMount: m }) }, [update])
  // From the attitude indicator's "on a knee or lap?": no ball there.
  const chooseTurn = useCallback(() => { void update({ instrumentKind: 'turn', turnBall: false }) }, [update])
  const chooseAttitude = useCallback(() => { void update({ instrumentKind: 'attitude' }) }, [update])
  const setBall = useCallback((on: boolean, mount?: StoredAttitudeMount) => {
    void update(mount ? { turnBall: on, attitudeMount: mount } : { turnBall: on })
  }, [update])
  const ball = useMemo(
    () => (extConnected ? null : { on: settings.turnBall, mount: settings.attitudeMount }),
    [extConnected, settings.turnBall, settings.attitudeMount],
  )

  // ── Layout ──
  const mapH = i.mapH ?? i.windowH
  const mapW = i.mapW ?? i.windowW - insets.left - insets.right
  const size = instrumentSizeFor({ mapH, windowW: i.windowW, gap, bottomClearance: i.bottomClearance })
  const visible = settings.instrumentEnabled && shown && i.flying && size >= INSTRUMENT_MIN_SIZE
  const alerts = alertExtent({ mapW, railRight: insets.railRight, margin: i.alertMargin, maxW: i.alertMaxW })
  const bottom = gap + i.bottomClearance
  const columnW = insets.railRight + gap + controls.columnW
  const rowW = controls.rowContentW > 0 ? insets.railRight + gap + Math.min(controls.rowContentW, controls.rowMaxW) : 0
  const area = useMemo(() => instrumentArea({
    mapW, mapH, size, gap, bottom, columnW, controlsRow: controls.row, rowBottom: controls.rowBottom, rowW,
    alerts: { x0: alerts.x0, x1: alerts.x1 },
  }), [mapW, mapH, size, gap, bottom, columnW, controls.row, controls.rowBottom, rowW, alerts.x0, alerts.x1])

  const layoutKey: 'portrait' | 'landscape' = i.windowW > i.windowH ? 'landscape' : 'portrait'
  const places = settings.instrumentPlaces
  const place = places?.[layoutKey] ?? null
  const setPlace = useCallback(
    (p: InstrumentPlace | null) => { void update({ instrumentPlaces: { ...places, [layoutKey]: p && isDefaultPlace(p) ? null : p } }) },
    [places, layoutKey, update],
  )
  const clearPlace = useCallback(() => setPlace(null), [setPlace])
  const at = placeToPosition(place, area)
  // The followed aircraft never sits under the instrument, wherever the pilot put it (updated on the drop, not
  // during a drag).
  const box = useMemo(
    () => (visible ? { left: at.x, bottom: mapH - at.y - size, width: size, height: size } : null),
    [visible, at.x, at.y, mapH, size],
  )

  return {
    visible, kind, attitudePossible, size, area, layoutKey, place, box, ball,
    toggle, hide, setMount, chooseTurn, chooseAttitude, setBall, setPlace,
    /** Absent while the instrument is at its default place. */
    resetPlace: place ? clearPlace : undefined,
  }
}
