import type { GpsPosition } from '@open-vfr/shared/gpsTypes'

/** A virtual aircraft the 3D view can follow: the route preview or a flight-log replay. */
export interface Player3d {
  /** The same object while the aircraft has not moved. */
  position: GpsPosition | null
  playing: boolean
  /** Started (a position exists), playing or paused. */
  active: boolean
  /** Where it is, in the unit of its path (Path3dPoint.at): NM for the route, ms for a recording. */
  value: number
  max: number
  step: number
  valueLabel: string
  speedLabel: string
  /** Names of the controls for screen readers; `hint` is the play button's tooltip. */
  labels: { play: string; hint: string; pause: string; stop: string; position: string }
  /** From here to `at` in words: "3.2 NM · 2 min", "in 1:05". */
  aheadLabel: (at: number) => string
  play: () => void
  pause: () => void
  stop: () => void
  seek: (v: number) => void
  nextSpeed: () => void
}
