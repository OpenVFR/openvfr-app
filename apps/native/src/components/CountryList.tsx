/**
 * CountryList -- the list inside every country picker (first-run card and the
 * Settings dialog): alphabetical, a search field once there are more than
 * COUNTRY_SEARCH_MIN countries, the chosen row scrolled into view, and a
 * "Suggested" tag on the country matching the device's region.
 *
 * The selection is a list picked through toggleCountry, so it follows
 * MAX_SELECTED_COUNTRIES: radio rows replacing the selection while the limit
 * is one, checkboxes that toggle once it is raised.
 */
import React, { useMemo, useRef, useState } from 'react'
import { View, Text, TouchableOpacity, ScrollView } from 'react-native'
import { MAX_SELECTED_COUNTRIES, toggleCountry, type AvailableCountry } from '@open-vfr/shared/countries'
import { COUNTRY_SEARCH_MIN, filterCountries, sortCountries } from '@open-vfr/shared/countryList'
import { AppIcon } from './AppIcon'
import { ClearableTextInput } from './ClearableTextInput'
import { theme, useThemedStyles, type ScaledTheme } from '../styles/theme'

interface Props {
  countries: AvailableCountry[]
  selected: readonly string[]
  suggested?: string | null
  onChange: (codes: string[]) => void
}

export function CountryList({ countries, selected, suggested, onChange }: Props) {
  const styles = useThemedStyles(makeStyles)
  const [query, setQuery] = useState('')
  const sorted = useMemo(() => sortCountries(countries), [countries])
  const shown = useMemo(() => filterCountries(sorted, query), [sorted, query])
  const multiple = MAX_SELECTED_COUNTRIES > 1
  const firstOn = sorted.find(c => selected.includes(c.code))?.code
  const scroll = useRef<React.ElementRef<typeof ScrollView>>(null)
  const scrolled = useRef(false)
  const geo = useRef({ listH: 0, contentH: 0, rowY: null as number | null })
  // Once, on open: bring the chosen row into view, but only when the list actually overflows.
  const maybeScroll = () => {
    const g = geo.current
    if (scrolled.current || g.rowY == null || g.listH <= 0 || g.contentH <= g.listH) return
    scrolled.current = true
    scroll.current?.scrollTo({ y: Math.max(0, g.rowY - 48), animated: false })
  }

  return (
    <>
      {countries.length > COUNTRY_SEARCH_MIN && (
        <View style={styles.searchWrap}>
          <ClearableTextInput
            style={styles.search}
            value={query}
            onChangeText={setQuery}
            placeholder="Search country"
            placeholderTextColor={theme.textMuted}
            autoCorrect={false}
            accessibilityLabel="Search country"
          />
        </View>
      )}
      <ScrollView ref={scroll} style={styles.list} contentContainerStyle={styles.listContent} keyboardShouldPersistTaps="handled"
        onLayout={e => { geo.current.listH = e.nativeEvent.layout.height; maybeScroll() }}
        onContentSizeChange={(_w, h) => { geo.current.contentH = h; maybeScroll() }}>
        {shown.map(c => {
          const on = selected.includes(c.code)
          return (
            <TouchableOpacity
              key={c.code}
              style={[styles.item, on && styles.itemOn]}
              onPress={() => onChange(toggleCountry(selected, c.code))}
              onLayout={c.code === firstOn ? (e) => { geo.current.rowY = e.nativeEvent.layout.y; maybeScroll() } : undefined}
              accessibilityRole={multiple ? 'checkbox' : 'radio'}
              accessibilityState={{ checked: on }}
              testID={`country-option-${c.code}`}
            >
              <Text style={[styles.itemText, on && styles.itemTextOn]}>
                {c.name}
                {c.code === suggested && <Text style={styles.tag}>{'   Suggested'}</Text>}
              </Text>
              {on && <AppIcon name="checkCircleFilled" size={20} color={theme.accentBlue} />}
            </TouchableOpacity>
          )
        })}
        {shown.length === 0 && <Text style={styles.empty}>{`No country matches “${query.trim()}”.`}</Text>}
      </ScrollView>
    </>
  )
}

function makeStyles(theme: ScaledTheme) {
  return {
    searchWrap: { alignSelf: 'stretch' as const },
    search: {
      minHeight: 44, paddingHorizontal: theme.space3, borderRadius: theme.radiusMd,
      borderWidth: 1, borderColor: theme.borderDefault, color: theme.textPrimary, fontSize: theme.textMd,
    },
    list: { alignSelf: 'stretch' as const, flexGrow: 0 },
    // Vertical padding: the ScrollView clips its content, which cut off the bottom border of the last row (and the top of the first).
    listContent: { gap: theme.space2, paddingVertical: 2 },
    item: {
      flexDirection: 'row' as const, alignItems: 'center' as const, justifyContent: 'space-between' as const,
      minHeight: 48, paddingHorizontal: theme.space3, borderRadius: theme.radiusMd,
      borderWidth: 1, borderColor: theme.borderDefault,
    },
    itemOn: { borderColor: theme.accentBlue },
    itemText: { color: theme.textPrimary, fontSize: theme.textMd, fontWeight: '600' as const },
    itemTextOn: { color: theme.accentBlue },
    tag: { color: theme.textMuted, fontSize: theme.textXs, fontWeight: '400' as const },
    empty: { color: theme.textMuted, fontSize: theme.textSm, textAlign: 'center' as const, padding: theme.space3 },
  } as const
}
