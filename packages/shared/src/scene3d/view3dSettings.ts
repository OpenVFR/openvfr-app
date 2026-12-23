/**
 * Options of the 3D view (stored as one JSON setting). Parsing is strict: an
 * unknown or broken value falls back to the default, never to something odd
 * in flight.
 */
import type { CameraView3d } from './camera3d'
import { FT_TO_M } from './limits3d'

export type Exaggeration3d = 1 | 1.5 | 2

export interface View3dSettings {
  /** Airspace drawn as volumes. */
  volumes: boolean
  /** Faint ceiling / raised-floor surfaces on the volumes. */
  caps: boolean
  /** Fade airspace wholly above or below the band around your (planned) altitude. */
  levelBand: boolean
  /** Half-height of that band, ft. */
  levelBandFt: number
  /** Vertical exaggeration of terrain and volumes alike (flat countries read better at 1.5–2). */
  exaggeration: Exaggeration3d
  /** Camera while following the aircraft. */
  view: CameraView3d
  /** Smooth camera between GPS fixes (a few extra frames per second; more battery). */
  smooth: boolean
  /** Satellite image on the ground while planning (never in flight, see MapView's satellite lock). */
  satellite: boolean
  /** Quiet picture: flat map symbols hidden, obstacles and landmarks only near the route and the view centre. */
  clean: boolean
  /** Relief shading on the 3D terrain. */
  relief: boolean
  /** Buildings from the basemap, extruded to their height (close in). */
  buildings: boolean
  /** Mountain peaks with their elevation. */
  peaks: boolean
}

export const VIEW3D_DEFAULTS: View3dSettings = {
  volumes: true,
  caps: true,
  levelBand: false,
  levelBandFt: 1500,
  exaggeration: 1,
  view: 'chase',
  smooth: false,
  satellite: true,
  clean: true,
  relief: true,
  buildings: true,
  peaks: true,
}

export const LEVEL_BAND_OPTIONS_FT = [1000, 1500, 2500] as const

export function parseView3dSettings(raw: unknown): View3dSettings {
  let v: Record<string, unknown> = {}
  if (typeof raw === 'string') { try { v = JSON.parse(raw) as Record<string, unknown> } catch { v = {} } }
  else if (raw && typeof raw === 'object') v = raw as Record<string, unknown>
  const d = VIEW3D_DEFAULTS
  const bool = (k: keyof View3dSettings) => (typeof v[k] === 'boolean' ? (v[k] as boolean) : (d[k] as boolean))
  const ex = v.exaggeration === 1.5 || v.exaggeration === 2 ? v.exaggeration : 1
  const view = v.view === 'pilot' || v.view === 'overview' || v.view === 'chase' ? v.view : d.view
  const band = typeof v.levelBandFt === 'number' && (LEVEL_BAND_OPTIONS_FT as readonly number[]).includes(v.levelBandFt) ? v.levelBandFt : d.levelBandFt
  return {
    volumes: bool('volumes'),
    caps: bool('caps'),
    levelBand: bool('levelBand'),
    levelBandFt: band,
    exaggeration: ex,
    view,
    smooth: bool('smooth'),
    satellite: bool('satellite'),
    clean: bool('clean'),
    relief: bool('relief'),
    buildings: bool('buildings'),
    peaks: bool('peaks'),
  }
}

/**
 * The altitude band (m AMSL) for "only my levels": around the own altitude in
 * flight, else around the planned levels of the route; null when there is
 * nothing to centre it on.
 */
export function levelBandM(
  s: Pick<View3dSettings, 'levelBand' | 'levelBandFt'>,
  ownAltFt: number | null,
  plannedFt: readonly number[],
): [number, number] | null {
  if (!s.levelBand) return null
  if (ownAltFt != null && Number.isFinite(ownAltFt)) return [(ownAltFt - s.levelBandFt) * FT_TO_M, (ownAltFt + s.levelBandFt) * FT_TO_M]
  if (plannedFt.length === 0) return null
  return [(Math.min(...plannedFt) - s.levelBandFt) * FT_TO_M, (Math.max(...plannedFt) + s.levelBandFt) * FT_TO_M]
}
