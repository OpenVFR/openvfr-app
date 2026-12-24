/**
 * Where the banners across the top of the map go beside the map buttons, and how far down they push the alerts.
 *
 * The buttons are a column on the right or, in landscape and on a short map, a row along the top. The banners kept only the
 * column's width free, so the row covered their end, with the button that closes them.
 */

/** Narrower than this (dp) a banner beside the button row is not readable: it goes below the row. */
export const BANNER_MIN_W = 280

export interface BannerPlacement {
  /** Distance from the screen's right edge (dp). */
  right: number
  /** Extra distance from the top: the button row's height when the banners go below it. */
  top: number
}

export function bannerPlacement(o: {
  windowW: number; edgeLeft: number; edgeRight: number; gap: number
  row: boolean; columnW: number
  /** Measured width of the button row, 0 = not measured yet. */
  rowW: number
  rowH: number
}): BannerPlacement {
  if (!o.row) return { right: o.edgeRight + o.columnW + o.gap, top: 0 }
  const right = o.edgeRight + Math.max(o.rowW, o.columnW) + o.gap
  if (o.windowW - o.edgeLeft - right >= BANNER_MIN_W) return { right, top: 0 }
  return { right: o.edgeRight, top: o.rowH + o.gap }
}

/**
 * How far the banners push the alerts down. `stackH`: height of the banners with the gap below them.
 * Alerts already start `alertsBelowRow` down when the buttons are a row; banners beside that row use the same height.
 */
export function bannerAlertInset(stackH: number, row: boolean, below: boolean, alertsBelowRow: number, gap: number): number {
  if (stackH <= 0) return 0
  return row && !below ? Math.max(0, gap + stackH - alertsBelowRow) : stackH
}
