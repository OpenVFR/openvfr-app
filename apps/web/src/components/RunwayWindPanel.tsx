/**
 * RunwayWindPanel — headwind / tailwind and crosswind components for each end
 * of one runway: the favoured end first, the crosswind side, the gust
 * components, and the crosswind against the selected aircraft's maximum
 * demonstrated crosswind when one is set (else coloured by the general
 * crosswind severity). Same content as native's RunwayWindPanel.
 */

import {
  computeRunwayWind, crosswindLimitStatus, crosswindLimitText, crosswindTone, runwayEndsFavoredFirst,
  type RunwayThresholdInput,
} from '@open-vfr/shared/runwayWind'
import type { ParsedWind } from '@open-vfr/shared/fetchWx'
import css from './RunwayWindPanel.module.css'

interface Props {
  thresholds: RunwayThresholdInput[]
  wind: ParsedWind | null
  /** Selected aircraft's maximum demonstrated crosswind (kt); 0 / undefined = not set. */
  maxCrosswindKts?: number
}

export default function RunwayWindPanel({ thresholds, wind, maxCrosswindKts }: Props) {
  const ends = runwayEndsFavoredFirst(computeRunwayWind(thresholds, wind)).filter((e) => e.headwindKt != null)
  if (ends.length === 0) return null
  return (
    <div className={css.wrap} data-testid="runway-wind-panel">
      {ends.map((e) => {
        const hw = e.headwindKt!
        const status = crosswindLimitStatus(e, maxCrosswindKts)
        const tone = crosswindTone(e, status)
        return (
          <div key={e.designator} className={`${css.row} ${e.favored ? css.rowFavored : ''}`}>
            <span className={`${css.desig} ${e.favored ? css.desigFavored : ''}`}>{e.designator}</span>
            <div className={css.col}>
              <span className={`${css.value} ${hw < 0 ? css.warn : ''}`}>{Math.abs(hw)}<span className={css.unit}> kt</span></span>
              <span className={css.label}>{hw < 0 ? 'Tailwind' : 'Headwind'}</span>
            </div>
            <div className={css.col}>
              <span className={`${css.value} ${css[tone]}`}>{e.crosswindKt}<span className={css.unit}> kt</span></span>
              <span className={css.label}>{e.crossFrom ? `Cross from ${e.crossFrom}` : 'Crosswind'}</span>
            </div>
            {(e.gustCrosswindKt != null || status) && (
              <div className={css.sub}>
                {e.gustCrosswindKt != null && e.gustHeadwindKt != null && (
                  <span>Gusts: {Math.abs(e.gustHeadwindKt)} kt {e.gustHeadwindKt < 0 ? 'tail' : 'head'} · {e.gustCrosswindKt} kt cross</span>
                )}
                {status && (
                  <span className={`${css.limit} ${css[tone]}`}>{crosswindLimitText(status, maxCrosswindKts!)}</span>
                )}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
