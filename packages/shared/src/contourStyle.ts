/**
 * How contour lines are drawn and labelled, web and native. The archives have lines in feet (`elev_ft`: every 500 ft, every
 * 250 ft below 1,000 ft); older ones every 50 m (`elev_m`), of which each 250 m line is the thick, labelled one.
 *
 * Zoomed out a mountain slope has room for few lines: all of them together covered the map in brown. So the coarse ones come
 * first, and the lines get thicker with the zoom.
 */
/** Height with 1,000 for the thick lines of either archive (250 m x 4). */
const KEY = ['coalesce', ['get', 'elev_ft'], ['*', 4, ['round', ['get', 'elev_m']]]]
const IS_INDEX = ['==', ['%', KEY, 1000], 0]
/** Every second thick line, and in the lowland, which has none of those, 500 ft (older archives: 100 and 200 m). */
const IS_COARSE = ['any', ['==', ['%', KEY, 2000], 0], ['==', KEY, 500], ['==', KEY, 400], ['==', KEY, 800]]
const IS_LOWLAND = ['<', KEY, 1000]

export const CONTOUR_LINE_WIDTH = ['interpolate', ['linear'], ['zoom'],
  8, ['case', IS_INDEX, 0.7, 0.5],
  10, ['case', IS_INDEX, 1.1, 0.5],
  12, ['case', IS_INDEX, 1.8, 0.8],
  14, ['case', IS_INDEX, 2.2, 1.1]]

/** 0 = not drawn yet at this zoom. The 50 m lines of older archives come last, they are the closest together. */
export const CONTOUR_LINE_OPACITY = ['step', ['zoom'],
  ['case', IS_COARSE, 0.65, 0],
  9.5, ['case', ['any', IS_INDEX, IS_COARSE], 0.75, 0],
  10, ['case', ['any', IS_INDEX, IS_LOWLAND], 0.8, 0],
  11, ['case', IS_INDEX, 0.9, ['case', ['any', ['has', 'elev_ft'], IS_LOWLAND], 0.75, 0]], // nested: iosSafeExpression.ts
  12, ['case', IS_INDEX, 1, 0.8]]

export const CONTOUR_LABEL_FILTER = ['any', ['has', 'elev_ft'], IS_INDEX]
const LABEL = ['case', ['has', 'elev_ft'], ['concat', ['to-string', ['get', 'elev_ft']], ' ft'], ['concat', ['to-string', ['round', ['get', 'elev_m']]], ' m']]
/** The thick lines from zoom 10, the others from 11. */
export const CONTOUR_LABEL_TEXT = ['step', ['zoom'], ['case', IS_INDEX, LABEL, ''], 11, LABEL]
