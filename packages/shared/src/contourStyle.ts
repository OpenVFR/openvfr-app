/**
 * How contour lines are drawn and labelled, web and native. The archives have lines in feet (`elev_ft`: every 500 ft, every
 * 250 ft below 1,000 ft); older ones every 50 m (`elev_m`), of which each 250 m line is the thick, labelled one.
 */
/** Divisible by 1000 on the thick lines of either archive (250 m x 4). */
const INDEX_KEY = ['coalesce', ['get', 'elev_ft'], ['*', 4, ['round', ['get', 'elev_m']]]]
const IS_INDEX = ['==', ['%', INDEX_KEY, 1000], 0]

export const CONTOUR_LINE_WIDTH = ['case', IS_INDEX, 2.2, 1.1]
export const CONTOUR_LABEL_FILTER = ['any', ['has', 'elev_ft'], IS_INDEX]
const LABEL = ['case', ['has', 'elev_ft'], ['concat', ['to-string', ['get', 'elev_ft']], ' ft'], ['concat', ['to-string', ['round', ['get', 'elev_m']]], ' m']]
/** The thick lines from zoom 10, the others from 11. */
export const CONTOUR_LABEL_TEXT = ['step', ['zoom'], ['case', IS_INDEX, LABEL, ''], 11, LABEL]
