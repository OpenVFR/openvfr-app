/** Chart heights of the altitude profile (dp), without React Native so that they can be tested. */
export const DEFAULT_CHART_H = 240
/** Screens shorter than this (dp: iPhone SE, the Duo cover, any phone in landscape) start with a lower chart. */
export const SHORT_SCREEN_H = 720
export const DEFAULT_CHART_H_SHORT = 180
/** The default chart height for a window of this height. */
export const defaultChartHeight = (windowH: number) => windowH < SHORT_SCREEN_H ? DEFAULT_CHART_H_SHORT : DEFAULT_CHART_H
export const MIN_CHART_H = 0
export const MAX_CHART_H = 400
/** Below this the chart counts as closed. */
export const COLLAPSE_THRESHOLD = 24
