/**
 * CountryCard -- the card both country dialogs show (first-run question and
 * Settings -> Country), so they look and behave the same: globe, title,
 * one line of explanation, the CountryList, a primary button, optional
 * secondary button, and the "become a tester" link.
 */
import React from 'react'
import { View, Text, TouchableOpacity, Linking, Alert, useWindowDimensions } from 'react-native'
import { COUNTRY_TESTER } from '@open-vfr/shared/countryTester'
import type { AvailableCountry } from '@open-vfr/shared/countries'
import { AppIcon } from './AppIcon'
import { CountryList } from './CountryList'
import { theme, useThemedStyles, type ScaledTheme } from '../styles/theme'

interface Props {
  title: string
  body: string
  countries: AvailableCountry[]
  selected: readonly string[]
  suggested?: string | null
  onChange: (codes: string[]) => void
  primaryLabel: string
  onPrimary: () => void
  secondaryLabel?: string
  onSecondary?: () => void
  /** Extra muted line under the tester link. */
  footnote?: string
  testID?: string
}

export function CountryCard({
  title, body, countries, selected, suggested, onChange,
  primaryLabel, onPrimary, secondaryLabel, onSecondary, footnote, testID,
}: Props) {
  const styles = useThemedStyles(makeStyles)
  // Pixels, not '90%': inside a wrapper without a fixed height a percentage resolves against the content and squeezes the list.
  const { height } = useWindowDimensions()
  return (
    <View style={[styles.card, { maxHeight: Math.round(height * 0.9) }]} testID={testID}>
      <View style={styles.iconWrap}><AppIcon name="globe" size={28} color={theme.accentBlue} /></View>
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.body}>{body}</Text>
      <CountryList countries={countries} selected={selected} suggested={suggested} onChange={onChange} />
      <TouchableOpacity style={styles.primary} onPress={onPrimary} testID={testID ? `${testID}-primary` : undefined}>
        <Text style={styles.primaryText}>{primaryLabel}</Text>
      </TouchableOpacity>
      {!!secondaryLabel && (
        <TouchableOpacity style={styles.secondary} onPress={onSecondary}>
          <Text style={styles.secondaryText}>{secondaryLabel}</Text>
        </TouchableOpacity>
      )}
      <TouchableOpacity
        onPress={() => { Linking.openURL(COUNTRY_TESTER.mailto).catch(() => Alert.alert('Become a tester', COUNTRY_TESTER.fallback)) }}
        accessibilityRole="link"
      >
        <Text style={styles.hint}>{COUNTRY_TESTER.question} <Text style={styles.link}>{COUNTRY_TESTER.action}</Text>.</Text>
      </TouchableOpacity>
      {!!footnote && <Text style={styles.hint}>{footnote}</Text>}
    </View>
  )
}

function makeStyles(theme: ScaledTheme) {
  return {
    card: {
      width: '100%' as const, maxWidth: 420,
      padding: theme.space4, gap: theme.space3, borderRadius: theme.radiusLg, alignItems: 'center' as const,
      backgroundColor: theme.surfacePanel, borderWidth: 1, borderColor: theme.borderDefault,
    },
    iconWrap: {
      width: 52, height: 52, borderRadius: 26, alignItems: 'center' as const, justifyContent: 'center' as const,
      borderWidth: 1, borderColor: theme.borderDefault,
    },
    title: { color: theme.textPrimary, fontSize: theme.textXl, fontWeight: '700' as const, textAlign: 'center' as const },
    body:  { color: theme.textSecondary, fontSize: theme.textSm, lineHeight: 20, textAlign: 'center' as const },
    primary: {
      alignSelf: 'stretch' as const, alignItems: 'center' as const, justifyContent: 'center' as const, minHeight: 44,
      borderRadius: theme.radiusMd, backgroundColor: theme.accentBlue,
    },
    primaryText: { color: '#fff', fontSize: theme.textMd, fontWeight: '600' as const },
    secondary: {
      alignSelf: 'stretch' as const, alignItems: 'center' as const, justifyContent: 'center' as const, minHeight: 44,
      borderRadius: theme.radiusMd, borderWidth: 1, borderColor: theme.borderDefault,
    },
    secondaryText: { color: theme.textPrimary, fontSize: theme.textMd, fontWeight: '600' as const },
    hint: { color: theme.textMuted, fontSize: theme.textXs, textAlign: 'center' as const },
    link: { color: theme.accentBlue },
  } as const
}
