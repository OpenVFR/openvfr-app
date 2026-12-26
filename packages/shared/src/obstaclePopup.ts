/**
 * What an obstacle / landmark popup shows, one definition for web and native: the figures (kept in ft, formatted in the pilot's units where
 * they are drawn) and the rows built from them.
 */
import { effectiveHeight, FT_PER_M } from './obstacleHeights'
import { heightLabel, type Units } from './units'

export interface ObstacleFigures {
  /** Tip above sea level: ground elevation + height (known only when the ground elevation is). */
  topFt?: number | null
  heightFt?: number | null
  /** The height is an estimate (shown with "~"). */
  heightEstimated?: boolean
  elevationFt?: number | null
  /** The tapped symbol stands for a group in which another one reaches higher (groupTop in pointSymbolStyle). */
  groupTop?: { ft: number; estimated: boolean }
}

/** An obstacle's figures: the ground elevation (0 / missing = unknown), the height (an unknown one is the marked estimate the MSA and the
 *  alerts use, never "0") and the tip = elevation + height. */
export function obstacleFigures(kind: string, heightM: number | null | undefined, heightEstM: number | null | undefined, elevationFt: number | null | undefined): ObstacleFigures {
  const h = effectiveHeight(kind, heightM, heightEstM)
  const heightFt = h.heightM * FT_PER_M
  const elev = Number(elevationFt)
  const known = Number.isFinite(elev) && elev > 0
  return { elevationFt: known ? elev : null, heightFt, heightEstimated: h.estimated, topFt: known ? Math.round(elev + heightFt) : null }
}

/** A landmark's figures: only a tagged height. */
export function landmarkFigures(heightM: number | null | undefined): ObstacleFigures {
  const h = Number(heightM)
  return { heightFt: Number.isFinite(h) && h > 0 ? h * FT_PER_M : null }
}

/** Rows: the top first (what the airspace layers are compared with), then the height, then the ground elevation; each in the pilot's units. */
export function obstacleFigureRows(fg: ObstacleFigures, units: Pick<Units, 'distance'>): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = []
  if (fg.groupTop) rows.push({ label: 'Highest top in group', value: `${fg.groupTop.estimated ? '~' : ''}${heightLabel(fg.groupTop.ft, units)} AMSL` })
  if (fg.topFt != null) rows.push({ label: 'Top AMSL', value: heightLabel(fg.topFt, units) })
  if (fg.heightFt != null) rows.push({ label: fg.heightEstimated ? 'Height AGL (est.)' : 'Height AGL', value: `${fg.heightEstimated ? '~' : ''}${heightLabel(fg.heightFt, units)}` })
  if (fg.elevationFt != null) rows.push({ label: 'Elevation AMSL', value: heightLabel(fg.elevationFt, units) })
  return rows
}
