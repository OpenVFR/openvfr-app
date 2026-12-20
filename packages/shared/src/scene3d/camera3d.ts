/**
 * camera3d — where the 3D camera sits for each view, as plain numbers
 * (position, altitude, heading, pitch) that a renderer turns into its own
 * camera (MapLibre: calculateCameraOptionsFromCameraLngLatAltRotation).
 *
 *   chase    behind and above the aircraft, looking along the track
 *   pilot    at the aircraft, looking ahead and slightly down
 *   overview well behind and high above, a wide look ahead
 *
 * The camera is kept above the terrain under it (`groundM`), so a chase view
 * low over a ridge never ends up inside the hill.
 */
import { offsetLngLat } from './mercator'

export type CameraView3d = 'chase' | 'pilot' | 'overview'

export interface CameraPose {
  lng: number
  lat: number
  /** Camera altitude, metres AMSL. */
  altM: number
  /** Heading the camera looks along, degrees true. */
  bearing: number
  /** MapLibre pitch: 0 = straight down, 90 = horizontal. */
  pitch: number
}

interface ViewParams { backM: number; upM: number; pitch: number }

/**
 * Per view: distance behind, height above the aircraft and the camera pitch. `zoom` (0.5..2) scales distance.
 * The pitch looks a few degrees above the aircraft, so it sits in the lower part of the picture with the
 * terrain ahead above it (where in-flight panels and alerts cover least).
 */
export const VIEW_PARAMS: Readonly<Record<CameraView3d, ViewParams>> = {
  chase: { backM: 1400, upM: 380, pitch: 80 },
  pilot: { backM: 0, upM: 0, pitch: 84 },
  overview: { backM: 9000, upM: 4500, pitch: 70 },
}

/** Least height of the camera above the ground under it. */
export const CAMERA_MIN_AGL_M = 60

export function cameraPose(
  view: CameraView3d,
  aircraft: { lng: number; lat: number; altM: number; trackDeg: number },
  opts: { zoom?: number; groundAtCameraM?: number | null } = {},
): CameraPose {
  const p = VIEW_PARAMS[view]
  const z = Math.min(2, Math.max(0.5, opts.zoom ?? 1))
  const back = p.backM * z, up = p.upM * z
  const [lng, lat] = back > 0 ? offsetLngLat(aircraft.lng, aircraft.lat, aircraft.trackDeg + 180, back) : [aircraft.lng, aircraft.lat]
  let altM = aircraft.altM + up
  const g = opts.groundAtCameraM
  if (g != null && Number.isFinite(g)) altM = Math.max(altM, g + CAMERA_MIN_AGL_M)
  return { lng, lat, altM, bearing: ((aircraft.trackDeg % 360) + 360) % 360, pitch: p.pitch }
}

/** Shortest signed difference b - a between two headings, in -180..180. */
export function headingDelta(a: number, b: number): number {
  return ((((b - a) % 360) + 540) % 360) - 180
}

/**
 * Pose between two poses (f in 0..1), for a few in-between frames between GPS
 * fixes when smooth motion is on. Heading takes the short way round.
 */
export function lerpPose(a: CameraPose, b: CameraPose, f: number): CameraPose {
  const t = Math.min(1, Math.max(0, f))
  return {
    lng: a.lng + (b.lng - a.lng) * t,
    lat: a.lat + (b.lat - a.lat) * t,
    altM: a.altM + (b.altM - a.altM) * t,
    bearing: (a.bearing + headingDelta(a.bearing, b.bearing) * t + 360) % 360,
    pitch: a.pitch + (b.pitch - a.pitch) * t,
  }
}

/**
 * Track for the camera: the GPS track while moving, else the last one (a
 * stopped aircraft's track is noise), else the route course.
 */
export function cameraTrack(speedKts: number, trackDeg: number, lastTrackDeg: number | null, fallbackDeg = 0): number {
  if (speedKts >= 5 && Number.isFinite(trackDeg)) return trackDeg
  return lastTrackDeg ?? fallbackDeg
}
