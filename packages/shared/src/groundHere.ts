/** The ground at a tapped point, in words: its height, and the highest terrain around where that is clearly higher. */
import { corridorMaxFt, type MefGrid } from './mefGrid'
import { heightLabel, type Units } from './units'

/** Around the point: about what a pilot crossing there has to clear. */
const AROUND_NM = 1
/** The grid is rounded up to 100 ft and takes a whole cell: less than this above the ground says nothing. */
const CLEARLY_FT = 200

export function groundHere(groundFt: number | null, grids: readonly MefGrid[], lat: number, lng: number, units: Pick<Units, 'distance'>): { ground: string | null; around: string | null } {
  const max = corridorMaxFt(grids, lat, lng, AROUND_NM)
  return {
    ground: groundFt == null ? null : `Ground ${heightLabel(groundFt, units)}`,
    around: max != null && max >= (groundFt ?? 0) + CLEARLY_FT ? `Highest within ${AROUND_NM} NM ${heightLabel(max, units)}` : null,
  }
}
