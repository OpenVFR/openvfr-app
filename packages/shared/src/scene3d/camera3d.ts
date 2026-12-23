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
  // a little above the aircraft: at its exact height the planned route's ribbon is seen edge-on, a line across the picture
  pilot: { backM: 0, upM: 15, pitch: 84 },
  overview: { backM: 9000, upM: 4500, pitch: 70 },
}

/** Least height of the camera above the ground under it. */
export const CAMERA_MIN_AGL_M = 60
/** The steepest a camera lifted over terrain looks down. */
const MIN_LIFTED_PITCH = 40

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
  // Lifted over high ground behind the aircraft, the camera looks down by as much as the aircraft sank in the picture,
  // or it would slide out at the bottom.
  const below = (camM: number) => (Math.atan2(camM - aircraft.altM, back) * 180) / Math.PI
  const pitch = back > 0 ? Math.max(MIN_LIFTED_PITCH, p.pitch - (below(altM) - below(aircraft.altM + up))) : p.pitch
  return { lng, lat, altM, bearing: ((aircraft.trackDeg % 360) + 360) % 360, pitch }
}

/** How far ahead (m) the map's view centre is put for a pose: it sets the map zoom, so the detail drawn (buildings and
 *  close labels need about z13). */
const CENTRE_AHEAD_M: Readonly<Record<CameraView3d, number>> = { chase: 4000, pilot: 4000, overview: 11000 }

/** The point on the view axis to hand the map as its centre, with its altitude; `altM` of the pose already exaggerated. */
export function poseCentre(view: CameraView3d, pose: CameraPose): { lng: number; lat: number; altM: number } {
  const d = CENTRE_AHEAD_M[view], a = (pose.pitch * Math.PI) / 180
  const [lng, lat] = offsetLngLat(pose.lng, pose.lat, pose.bearing, d * Math.sin(a))
  return { lng, lat, altM: pose.altM - d * Math.cos(a) }
}

/** Metres per screen pixel at the followed aircraft (MapLibre's camera sits 1.5 screen heights from its centre). */
export function metresPerPxAtAircraft(view: CameraView3d, screenHeightPx: number): number {
  const p = VIEW_PARAMS[view]
  return Math.max(1000, Math.hypot(p.backM, p.upM)) / (1.5 * Math.max(200, screenHeightPx))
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
