/**
 * RunwayWindPanel — headwind / tailwind and crosswind components for each end
 * of one runway, big enough to read in the cockpit: the favoured end first,
 * the crosswind side, the gust components, and the crosswind against the
 * selected aircraft's maximum demonstrated crosswind when one is set
 * (else coloured by the general crosswind severity). Same content as web's
 * RunwayWindPanel.
 */

import React from 'react'
import { View, Text } from 'react-native'
import {
  computeRunwayWind, crosswindLimitStatus, runwayEndsFavoredFirst,
  type RunwayThresholdInput, type RunwayWindEnd, type CrosswindLimitStatus,
} from '@open-vfr/shared/runwayWind'
import type { ParsedWind } from '@open-vfr/shared/fetchWx'
import { theme, useThemedStyles, type ScaledTheme } from '../styles/theme'

interface Props {
  thresholds: RunwayThresholdInput[]
  wind: ParsedWind | null
  /** Selected aircraft's maximum demonstrated crosswind (kt); 0 / undefined = not set. */
  maxCrosswindKts?: number
}

function crossColor(e: RunwayWindEnd, status: CrosswindLimitStatus | null): string {
  if (status === 'over') return theme.statusDanger
  if (status === 'near') return theme.statusWarn
  if (status === 'ok') return theme.statusOk
  if (e.crosswindSeverity === 'strong') return theme.statusDanger
  if (e.crosswindSeverity === 'moderate') return theme.statusWarn
  return theme.statusOk
}

const LIMIT_TEXT: Record<CrosswindLimitStatus, string> = { ok: 'within', near: 'near', over: 'over' }

export function RunwayWindPanel({ thresholds, wind, maxCrosswindKts }: Props) {
  const styles = useThemedStyles(makeStyles)
  const ends = runwayEndsFavoredFirst(computeRunwayWind(thresholds, wind)).filter((e) => e.headwindKt != null)
  if (ends.length === 0) return null
  return (
    <View style={styles.wrap} testID="runway-wind-panel">
      {ends.map((e) => {
        const hw = e.headwindKt!
        const status = crosswindLimitStatus(e, maxCrosswindKts)
        const xColor = crossColor(e, status)
        return (
          <View key={e.designator} style={[styles.row, e.favored && styles.rowFavored]}>
            <View style={[styles.desig, e.favored && styles.desigFavored]}>
              <Text style={[styles.desigTxt, e.favored && styles.desigTxtFavored]}>{e.designator}</Text>
            </View>
            <View style={styles.cols}>
              <View style={styles.col}>
                <Text style={[styles.value, { color: hw < 0 ? theme.statusWarn : theme.textPrimary }]}>
                  {Math.abs(hw)}<Text style={styles.unit}> kt</Text>
                </Text>
                <Text style={styles.label}>{hw < 0 ? 'TAILWIND' : 'HEADWIND'}</Text>
              </View>
              <View style={styles.col}>
                <Text style={[styles.value, { color: xColor }]}>
                  {e.crosswindKt}<Text style={styles.unit}> kt</Text>
                </Text>
                <Text style={styles.label}>
                  {e.crossFrom ? `CROSS FROM ${e.crossFrom.toUpperCase()}` : 'CROSSWIND'}
                </Text>
              </View>
            </View>
            {(e.gustCrosswindKt != null || status) && (
              <Text style={styles.sub}>
                {e.gustCrosswindKt != null && e.gustHeadwindKt != null
                  ? `Gusts: ${Math.abs(e.gustHeadwindKt)} kt ${e.gustHeadwindKt < 0 ? 'tail' : 'head'} · ${e.gustCrosswindKt} kt cross`
                  : ''}
                {e.gustCrosswindKt != null && status ? '  ·  ' : ''}
                {status && (
                  <Text style={{ color: xColor, fontWeight: '700' }}>
                    {LIMIT_TEXT[status]} aircraft limit {maxCrosswindKts} kt
                  </Text>
                )}
              </Text>
            )}
          </View>
        )
      })}
    </View>
  )
}

function makeStyles(t: ScaledTheme) {
  return {
    wrap: { gap: t.space2, marginVertical: t.space2 },
    row: {
      flexDirection: 'row' as const, flexWrap: 'wrap' as const, alignItems: 'center' as const,
      gap: t.space3, padding: t.space2, borderRadius: t.radiusSm,
      borderWidth: 1, borderColor: t.borderSubtle,
    },
    rowFavored: { borderColor: t.accentGreen },
    desig: {
      minWidth: t.scale(48), paddingHorizontal: t.space2, paddingVertical: t.space1,
      borderRadius: t.radiusSm, borderWidth: 1, borderColor: t.borderDefault, alignItems: 'center' as const,
    },
    desigFavored: { backgroundColor: t.accentGreen, borderColor: t.accentGreen },
    desigTxt: { color: t.textPrimary, fontSize: t.textLg, fontWeight: '800' as const },
    desigTxtFavored: { color: '#08210f' },
    cols: { flexDirection: 'row' as const, gap: t.space4, flex: 1 },
    col: { minWidth: t.scale(96) },
    value: { fontSize: t.textXl, fontWeight: '800' as const, fontVariant: ['tabular-nums' as const] },
    unit: { fontSize: t.textSm, fontWeight: '600' as const },
    label: { color: t.textSecondary, fontSize: t.textXs, fontWeight: '700' as const, letterSpacing: 0.5 },
    sub: { width: '100%' as const, color: t.textSecondary, fontSize: t.textSm },
  }
}
