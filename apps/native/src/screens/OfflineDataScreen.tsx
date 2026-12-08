/**
 * OfflineDataScreen — download, update and clear the offline map / aviation
 * data. Opened from the "Offline data" row in Settings (moved out of the
 * Settings list because it is long and has its own long-running download).
 */

import React, { useState, useCallback, useEffect } from 'react'
import { useFocusEffect, useRoute } from '@react-navigation/native'
import { View, Text, ScrollView, TouchableOpacity, Switch } from 'react-native'
import { useContentInsets } from '../hooks/useContentInsets'

import { TILE_BASE } from '../config'
import { refreshTileManifest } from '@open-vfr/shared/tileManifest'
import { theme, useThemedStyles, type ScaledTheme } from '../styles/theme'
import {
  getCacheStatus, getTotalCacheSizeMb, clearCache,
  OPTIONAL_ASSETS, defaultOptionalSelection,
  deviceAviation, autoSavedCountries, hasAviationOnDevice, lastManifestCheck,
  downloadedCountries, countryStatus, countryLevel, countryDownloadBytes, downloadCountry, clearCountry, DETAIL_LEVELS,
  type DownloadProgress, type OfflineDetailLevel,
} from '../utils/offlineCache'
import { useCountries, useServedCountries } from '../hooks/useCountries'
import { useRouteContext } from '../context/RouteContext'
import { useSettingsContext } from '../context/SettingsContext'
import { activeCountry } from '../config'
import { routeOfflineGaps } from '@open-vfr/shared/countryScope'
import { routeCountriesAlong } from '@open-vfr/shared/preflightPrompts'
import { clearProtomapsStyleCache } from '../components/AviationMap'
import { expiredOnDevice, agoText } from '@open-vfr/shared/deviceAviationData'

/** What the Settings row shows: size on disk and whether the stored aviation data of any country (downloaded or saved
 *  automatically) has a newer version or is from an ended AIRAC cycle. */
export function useOfflineSummary(): { value: string; outdated: boolean } {
  const [, setTick] = useState(0)
  useFocusEffect(useCallback(() => {
    // Re-read the cache (the screen may have changed it) and the server manifest.
    setTick(t => t + 1)
    refreshTileManifest(TILE_BASE).then(() => setTick(t => t + 1))
  }, []))
  const statuses = getCacheStatus()
  const stored = deviceAviation()
  const outdated = stored.some(d => d.updateAvailable) || expiredOnDevice(stored).length > 0
  const any = statuses.some(x => x.cached) || stored.length > 0
  return { value: any ? `${getTotalCacheSizeMb()} MB` : 'None', outdated }
}

export function OfflineDataScreen() {
  const styles = useThemedStyles(makeStyles)
  const insets = useContentInsets()
  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + theme.space5, paddingLeft: insets.left, paddingRight: insets.right }]}
    >
      <View style={styles.card}>
        <OfflineDataBody />
      </View>
    </ScrollView>
  )
}

function OfflineDataBody() {
  const styles = useThemedStyles(makeStyles)
  const { settings, update } = useSettingsContext()
  const { available } = useCountries()
  const served = useServedCountries()
  const { waypoints } = useRouteContext()
  const [, setTick] = useState(0)
  const refresh = useCallback(() => setTick(t => t + 1), [])
  const [downloading, setDownloading] = useState(false)
  const [progress, setProgress] = useState<{ country: string; p: DownloadProgress } | null>(null)
  const [confirmDownload, setConfirmDownload] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Countries to keep / download: the downloaded ones + the home country by default. Detail level per country,
  // default Medium (or what is on the device). Optional layers apply to every chosen country.
  const downloaded = downloadedCountries()
  const [chosen, setChosen] = useState<Set<string>>(() => new Set([...downloaded, activeCountry()]))
  const [levels, setLevels] = useState<Record<string, OfflineDetailLevel>>(() =>
    Object.fromEntries([...downloaded, activeCountry()].map(c => [c, countryLevel(c) ?? 'medium'])))
  const levelOf = (c: string): OfflineDetailLevel => levels[c] ?? 'medium'
  const [selectedOptional, setSelectedOptional] = useState<Set<string>>(() => defaultOptionalSelection())
  // Opened from a pre-flight prompt or the map's offline status: tick the countries it named.
  const addParam = (useRoute().params as { add?: string[] } | undefined)?.add
  const addKey = addParam?.join(',') ?? ''
  useEffect(() => {
    if (addParam && addParam.length > 0) setChosen(prev => new Set([...prev, ...addParam]))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addKey])

  useFocusEffect(useCallback(() => { refreshTileManifest(TILE_BASE).then(refresh) }, [refresh]))

  const nameOf = (c: string) => available?.find(a => a.code === c)?.name ?? c.toUpperCase()
  const countries = [...new Set([...served, ...downloaded])].sort((a, b) => nameOf(a).localeCompare(nameOf(b)))
  const statuses = Object.fromEntries(countries.map(c => [c, countryStatus(c)]))
  const totalMb = Math.round(countries.reduce((s, c) => s + (statuses[c]?.sizeMb ?? 0), 0) * 10) / 10
  const anyStale = countries.some(c => statuses[c]?.downloaded && statuses[c]?.stale)
  const autoSaved = autoSavedCountries()
  const expired = expiredOnDevice(deviceAviation())
  const lastCheck = lastManifestCheck()
  // Countries the planned route crosses that will not be on the device: offline, the airspace, obstacle and MSA
  // checks of those legs would have no data.
  // Only the countries the route surely reaches (as the pre-flight prompt and the map's offline status): the rough
  // country boxes put Bornholm in Germany's, and the screen asked for Germany's whole map for a Malmö-Bornholm flight.
  const routeCountries = waypoints.length >= 2 ? routeCountriesAlong(waypoints).filter(c => countries.includes(c)) : []
  // What is stored counts, not what is ticked (the home country is pre-ticked even if never downloaded): shared routeOfflineGaps.
  const { notSelected: routeMissing, notDownloaded: routeNotYet } = routeOfflineGaps(routeCountries, c => !!statuses[c]?.downloaded, chosen)
  const mb = (bytes: number | null) => (bytes == null ? '' : `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`)
  const sizeAt = (c: string) => countryDownloadBytes(c, selectedOptional, levelOf(c))
  const downloadTotal = [...chosen].reduce<number | null>((s, c) => { const b = sizeAt(c); return s == null || b == null ? null : s + b }, 0)

  const toggle = (set: Set<string>, k: string) => { const n = new Set(set); if (n.has(k)) n.delete(k); else n.add(k); return n }

  const handleDownload = useCallback(async () => {
    setConfirmDownload(false)
    setDownloading(true)
    setError(null)
    try {
      for (const c of [...chosen].sort()) {
        await downloadCountry(c, selectedOptional, levels[c] ?? 'medium', (p) => setProgress({ country: c, p }))
      }
      clearProtomapsStyleCache()  // the map picks up the downloaded files
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setDownloading(false)
      setProgress(null)
      refresh()
    }
  }, [chosen, levels, selectedOptional, refresh])

  const handleRemove = useCallback((c: string) => {
    clearCountry(c)
    clearProtomapsStyleCache()
    setChosen(prev => { const n = new Set(prev); n.delete(c); return n })
    refresh()
  }, [refresh])

  const handleClear = useCallback(() => {
    clearCache()
    clearProtomapsStyleCache()
    refresh()
  }, [refresh])

  return (
    <>
      <View style={styles.row}>
        <Text style={styles.rowLabel}>Downloaded for offline use</Text>
        <Text style={styles.infoValue}>{totalMb > 0 ? `${totalMb} MB` : 'None'}</Text>
      </View>
      <Text style={[styles.optionalWithout, { paddingHorizontal: 12 }]}>
        On the ground with a connection the map shows every country in full detail, loaded as needed. In flight (unless
        allowed below) and without a connection, only what is on this device is shown: a country&apos;s map at the level
        downloaded here, else just the coarse overview. Airspace, obstacles and alerts of your route, position and home
        country are kept on the device automatically.
      </Text>

      <View style={styles.row}>
        <Text style={[styles.rowLabel, { flex: 1 }]}>Online map detail during flight</Text>
        <Switch
          value={settings.onlineMapInFlight}
          onValueChange={(v) => { void update({ onlineMapInFlight: v }) }}
          accessibilityLabel="Online map detail during flight"
          testID="offline-online-map-in-flight"
        />
      </View>
      <Text style={[styles.optionalWithout, { paddingHorizontal: 12 }]}>
        {settings.onlineMapInFlight
          ? 'On: in flight the map also loads countries that are not downloaded, while there is a connection. If it drops, their detail is gone.'
          : 'Off: in flight the map shows only what is on this device, so losing the connection changes nothing on screen. Countries not downloaded show only the coarse overview.'}
      </Text>

      {anyStale && (
        <View style={styles.warningBox}>
          <Text style={styles.warningTitle}>⚠️ Offline data outdated</Text>
          <Text style={styles.warningText}>
            Aviation data of a downloaded country has a newer version on the server. It is updated automatically
            when the app is online and not in flight; or download it again below.
          </Text>
        </View>
      )}

      {expired.length > 0 && (
        <View style={styles.warningBox}>
          <Text style={styles.warningTitle}>⚠️ Stored airspace expired</Text>
          <Text style={styles.warningText}>
            {expired.map(e => `${nameOf(e.country)}: AIRAC ${e.cycle}`).join(', ')}. Connect to update before relying on it in
            flight, or verify against the AIP.
          </Text>
        </View>
      )}

      <View style={styles.row}>
        <Text style={styles.rowLabel}>Last checked for new data</Text>
        <Text style={styles.infoValue}>{lastCheck != null ? agoText(lastCheck) : 'Never'}</Text>
      </View>
      {autoSaved.length > 0 && (
        <Text style={[styles.optionalWithout, { paddingHorizontal: 12 }]}>
          Aviation data kept automatically (own position, route, home country; no map): {autoSaved.map(nameOf).join(', ')}.
          Removed again after two months without use.
        </Text>
      )}

      {routeMissing.length > 0 && (
        <TouchableOpacity
          style={[styles.warningBox, styles.pressable]}
          onPress={() => setChosen(prev => new Set([...prev, ...routeMissing]))}
          accessibilityRole="button"
          accessibilityHint="Adds these countries to the download"
        >
          <Text style={styles.warningTitle}>Route leaves the downloaded countries</Text>
          <Text style={styles.warningText}>
            The planned route crosses {routeMissing.map(c => `${nameOf(c)} (${levelOf(c)}: ${mb(sizeAt(c)) || '?'})`).join(', ')}.
            {routeMissing.every(hasAviationOnDevice)
              ? ' Its aviation data is on the device, but in flight and offline the map shows only the overview there (no roads, towns or terrain).'
              : ' Offline, airspace, obstacle and terrain checks there need that country\'s data.'} Tap to add.
          </Text>
        </TouchableOpacity>
      )}

      {routeNotYet.length > 0 && (
        <View style={styles.warningBox}>
          <Text style={styles.warningTitle}>Route countries not downloaded yet</Text>
          <Text style={styles.warningText}>
            The planned route crosses {routeNotYet.map(c => `${nameOf(c)} (${levelOf(c)}: ${mb(sizeAt(c)) || '?'})`).join(', ')}, selected
            below but not on this device. Tap &quot;Download for offline use&quot; before flying:
            {routeNotYet.every(hasAviationOnDevice)
              ? ' their aviation data is on the device, but in flight and offline the map shows only the overview there (no roads, towns or terrain).'
              : ' offline, airspace, obstacle and terrain checks there need that country\'s data.'}
          </Text>
        </View>
      )}

      <Text style={[styles.rowLabel, { color: theme.textMuted, marginTop: 8, paddingHorizontal: 12 }]}>
        Countries (Low: overview flying, Medium: standard, High: all roads and paths; the level is what you have in
        flight and without a connection; on the ground online the map always shows full detail):
      </Text>
      {countries.map(c => {
        const st = statuses[c]
        const on = chosen.has(c)
        return (
          <View key={c} style={styles.optionalRow}>
            <TouchableOpacity
              style={[styles.optionalHead, styles.pressable]}
              onPress={() => setChosen(prev => toggle(prev, c))}
              disabled={downloading}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: on }}
            >
              <Text style={styles.rowLabel}>
                {nameOf(c)}{c === activeCountry() ? ' (home)' : ''}
                {st?.downloaded ? ` — on device, ${st.level ?? 'high'}, ${st.sizeMb} MB` : ''}
              </Text>
              <Text style={styles.infoValue}>{on ? '☑ Keep / download' : '☐ Skip'}</Text>
            </TouchableOpacity>
            {on && (
              <View style={styles.levelRow}>
                {DETAIL_LEVELS.map(l => (
                  <TouchableOpacity
                    key={l}
                    style={[styles.levelChip, levelOf(c) === l && styles.levelChipActive]}
                    onPress={() => setLevels(prev => ({ ...prev, [c]: l }))}
                    disabled={downloading}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: levelOf(c) === l }}
                  >
                    <Text style={styles.levelChipText}>{l[0]!.toUpperCase() + l.slice(1)}</Text>
                  </TouchableOpacity>
                ))}
                <Text style={styles.optionalWithout}>{mb(sizeAt(c))}</Text>
              </View>
            )}
            {st?.downloaded && !downloading && (
              <TouchableOpacity style={styles.pressable} onPress={() => handleRemove(c)}>
                <Text style={[styles.optionalWithout, { color: theme.statusDanger }]}>Remove {nameOf(c)} from this device</Text>
              </TouchableOpacity>
            )}
          </View>
        )
      })}

      <Text style={[styles.rowLabel, { color: theme.textMuted, marginTop: 8, paddingHorizontal: 12 }]}>
        Optional layers (for every country above):
      </Text>
      {OPTIONAL_ASSETS.map(a => {
        const checked = selectedOptional.has(a.key)
        return (
          <TouchableOpacity
            key={a.key}
            style={[styles.optionalRow, styles.pressable]}
            onPress={() => setSelectedOptional(prev => toggle(prev, a.key))}
            disabled={downloading}
          >
            <View style={styles.optionalHead}>
              <Text style={styles.rowLabel}>{a.label}</Text>
              <Text style={styles.infoValue}>{checked ? '☑ Include' : '☐ Skip'}</Text>
            </View>
            {a.without && <Text style={styles.optionalWithout}>Without it: {a.without}</Text>}
          </TouchableOpacity>
        )
      })}

      {downloading && progress && (
        <View style={styles.warningBox}>
          <Text style={styles.warningText}>
            {nameOf(progress.country)}: {progress.p.assetLabel} ({progress.p.assetIndex}/{progress.p.assetCount})
            {progress.p.totalBytes > 0 ? ` — ${Math.round((progress.p.bytesWritten / progress.p.totalBytes) * 100)}%` : ''}
          </Text>
        </View>
      )}
      {error && (
        <View style={styles.warningBox}>
          <Text style={styles.warningTitle}>Download failed</Text>
          <Text style={styles.warningText}>{error}</Text>
        </View>
      )}

      {confirmDownload && (
        <View style={styles.warningBox}>
          <Text style={styles.warningTitle}>⚠️ Large download{downloadTotal != null ? ` (about ${mb(downloadTotal)})` : ''}</Text>
          <Text style={styles.warningText}>
            Use Wi-Fi, not mobile data. Existing offline data of these countries is replaced with the latest version.
          </Text>
          <View style={styles.warningActions}>
            <TouchableOpacity style={styles.warningBtn} onPress={() => setConfirmDownload(false)}>
              <Text style={styles.warningBtnText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.warningBtn, styles.warningBtnPrimary]} onPress={handleDownload}>
              <Text style={[styles.warningBtnText, styles.warningBtnPrimaryText]}>Download</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {!downloading && chosen.size > 0 && (
        <TouchableOpacity style={[styles.row, styles.pressable]} onPress={() => setConfirmDownload(true)}>
          <Text style={styles.rowLabel}>
            {[...chosen].every(c => statuses[c]?.downloaded) ? 'Update offline data' : 'Download for offline use'}
            {downloadTotal != null ? ` (${mb(downloadTotal)})` : ''}
          </Text>
        </TouchableOpacity>
      )}
      {totalMb > 0 && !downloading && (
        <TouchableOpacity style={[styles.row, styles.pressable]} onPress={handleClear}>
          <Text style={[styles.rowLabel, { color: theme.statusDanger }]}>Clear all offline data</Text>
        </TouchableOpacity>
      )}
    </>
  )
}

function makeStyles(theme: ScaledTheme) {
 return {
  container: { flex: 1, backgroundColor: theme.surfaceBase },
  content: { padding: theme.space4, gap: theme.space4 },
  card: {
    backgroundColor: theme.surfacePanel,
    borderRadius:    theme.radiusMd,
    borderWidth:     1,
    borderColor:     theme.borderSubtle,
    overflow:        'hidden' as const,
  },
  row: {
    flexDirection:   'row',
    alignItems:      'center',
    justifyContent:  'space-between',
    paddingVertical: theme.space3,
    paddingHorizontal: theme.space3,
    minHeight:       44,
  },
  pressable: {
    borderRadius: theme.radiusSm,
  },
  rowLabel: {
    color:    theme.textSecondary,
    fontSize: theme.textXs,
    flex:     1,
  },
  optionalRow: {
    paddingVertical:   theme.space3,
    paddingHorizontal: theme.space3,
    gap:               theme.space1,
  },
  optionalHead: {
    flexDirection:  'row',
    alignItems:     'center',
    justifyContent: 'space-between',
  },
  levelRow: {
    flexDirection: 'row',
    alignItems:    'center',
    gap:           theme.space2,
    marginTop:     theme.space1,
  },
  levelChip: {
    paddingHorizontal: theme.space3,
    paddingVertical:   theme.space1,
    borderRadius:      theme.radiusSm,
    borderWidth:       1,
    borderColor:       theme.borderSubtle,
    minHeight:         32,
    justifyContent:    'center',
  },
  levelChipActive: {
    borderColor:     theme.accentBlue,
    backgroundColor: theme.surfaceOverlay,
  },
  levelChipText: {
    color:    theme.textSecondary,
    fontSize: theme.textXs,
  },
  optionalWithout: {
    color:      theme.textMuted,
    fontSize:   theme.textXs,
    lineHeight: 16,
  },
  infoValue: {
    color:    theme.textMuted,
    fontWeight: '400',
    maxWidth:   200,
    textAlign:  'right',
  },
  warningBox: {
    marginHorizontal: theme.space3,
    marginBottom:     theme.space2,
    padding:          theme.space3,
    borderRadius:     theme.radiusSm,
    borderWidth:      1,
    borderColor:      theme.statusWarn,
    backgroundColor:  'rgba(245, 158, 11, 0.08)',
    gap:              theme.space2,
  },
  warningTitle: {
    color:      theme.statusWarn,
    fontSize:   theme.textXs,
    fontWeight: '700',
  },
  warningText: {
    color:    theme.textSecondary,
    fontSize: theme.textXs,
    lineHeight: 16,
  },
  warningActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: theme.space2,
  },
  warningBtn: {
    paddingHorizontal: theme.space3,
    paddingVertical:   theme.space1,
    borderRadius:      theme.radiusSm,
    backgroundColor:   theme.surfaceOverlay,
  },
  warningBtnPrimary: {
    backgroundColor: theme.statusWarn,
  },
  warningBtnText: {
    color:      theme.textSecondary,
    fontSize:   theme.textXs,
    fontWeight: '600',
  },
  warningBtnPrimaryText: {
    color: '#fff',
  },
 } as const
}
