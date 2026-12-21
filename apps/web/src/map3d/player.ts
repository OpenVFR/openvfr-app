import type { GpsPosition } from '@open-vfr/shared/gpsTypes'

/** A virtual aircraft the 3D view can follow: the route preview or a flight-log replay. */
export interface Player3d {
  kind: 'route' | 'log'
  position: GpsPosition | null
  playing: boolean
  /** Started (a position exists), playing or paused. */
  active: boolean
  value: number
  max: number
  step: number
  valueLabel: string
  speedLabel: string
  playLabel: string
  play: () => void
  pause: () => void
  stop: () => void
  seek: (v: number) => void
  nextSpeed: () => void
}
