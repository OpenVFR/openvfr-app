/**
 * OfflineDataScreen — download, update and clear the offline map / aviation
 * data. Opened from the "Offline data" row in Settings (moved out of the
 * Settings list because it is long and has its own long-running download).
 */

import React, { useState, useCallback, useEffect, useMemo } from 'react'
import { useFocusEffect, useRoute } from '@react-navigation/native'
import { View, Text, ScrollView, TouchableOpacity, Switch } from 'react-native'
import { useContentInsets } from '../hooks/useContentInsets'

import { TILE_BASE } from '../config'
import { refreshTileManifest } from '@open-vfr/shared/tileManifest'
import { theme, useThemedStyles, type ScaledTheme } from '../styles/theme'
import {
  getCacheStatus, getTotalCacheSizeMb, clearCache,
  OPTIONAL_ASSETS, defaultOptionalSelection,
  deviceAviation, lastManifestCheck, onDeviceDataChange, IncompleteDownloadError,
  downloadedCountries, countryStatus, countryLevel, countryDownloadBytes, downloadCountry, clearCountry, DETAIL_LEVELS,
  type DownloadProgress, type OfflineDetailLevel,
} from '../utils/offlineCache'
import { useFlightActive } from '../utils/flightActive'
import { useCountries, useServedCountries } from '../hooks/useCountries'
import { useRouteContext } from '../context/RouteContext'
import { useSettingsContext } from '../context/SettingsContext'
import { homeCountry } from '../config'
import { routeOfflineGaps } from '@open-vfr/shared/countryScope'
import { routeCountriesAlong } from '@open-vfr/shared/preflightPrompts'
import { clearProtomapsStyleCache } from '../components/AviationMap'
import { expiredOnDevice, agoText } from '@open-vfr/shared/deviceAviationData'

/** What the Settings row shows: whether the map is on the device (what the pilot chose to download), apart from the small
 *  aviation files kept automatically; `warn` when a download is incomplete or stored data is outdated / expired. */
export function useOfflineSummary(): { value: string; detail: string; warn: boolean } {
  const [, setTick] = useState(0)
  useFocusEffect(useCallback(() => {
    // Re-read the cache (the screen may have changed it) and the server manifest.
    setTick(t => t + 1)
    refreshTileManifest(TILE_BASE).then(() => setTick(t => t + 1))
  }, []))
  const stored = deviceAviation()
  const downloaded = downloadedCountries()
  const statuses = downloaded.map(c => countryStatus(c))
  const incomplete = statuses.some(s => s.incomplete)
  const outdated = stored.some(d => d.updateAvailable) || expiredOnDevice(stored).length > 0
  const mb = Math.round(statuses.reduce((n, s) => n + s.sizeMb, 0))
  const auto = stored.length > 0 ? `${getTotalCacheSizeMb()} MB aviation data kept automatically` : 'Nothing stored'
  if (downloaded.length === 0) return { value: 'Map: online only', detail: auto, warn: outdated }
  const where = downloaded.map(c => c.toUpperCase()).join(', ')
  if (incomplete) return { value: 'Incomplete', detail: `${where}: tap to finish the download`, warn: true }
  if (outdated) return { value: 'Update available', detail: `${where} · ${mb} MB`, warn: true }
  return { value: where, detail: `${mb} MB`, warn: false }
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

const LEVEL_NAME: Record<OfflineDetailLevel, string> = { low: 'Coarse', medium: 'Standard', high: 'Detailed' }
const LEVEL_HELP: Record<OfflineDetailLevel, string> = {
  low: 'Coarse: roads and towns for overview flying; the smallest download.',
  medium: 'Standard: the usual detail for VFR navigation.',
  high: 'Detailed: all roads and paths; the largest download.',
}

/** What happens to a country on "Download / Update": state-specific, so unticking a stored one does not read like removal. */
function countryChoiceLabel(onDevice: boolean, chosen: boolean): string {
  if (onDevice) return chosen ? 'On device, will update' : 'On device, not updated'
  return chosen ? 'Download' : 'Skip'
}

function OfflineDataBody() {
  const styles = useThemedStyles(makeStyles)
  const { settings, update } = useSettingsContext()
  const { available } = useCountries()
  const served = useServedCountries()
  const { waypoints } = useRouteContext()
  const [tick, setTick] = useState(0)
  const refresh = useCallback(() => setTick(t => t + 1), [])
  const [downloading, setDownloading] = useState(false)
  const [progress, setProgress] = useState<{ country: string; p: DownloadProgress } | null>(null)
  const [confirmDownload, setConfirmDownload] = useState(false)
  // Removing a country / everything asks first (hundreds of MB to fetch again; in flight the stored map is all there is).
  const [confirmRemove, setConfirmRemove] = useState<string | 'all' | null>(null)
  const flying = useFlightActive()
  const [error, setError] = useState<string | null>(null)
  // Stored files changed (a download, an automatic save, a removal): what is on the device is read again.
  const [deviceTick, setDeviceTick] = useState(0)
  useEffect(() => onDeviceDataChange(() => setDeviceTick(t => t + 1)), [])

  // Countries to keep / download: the downloaded ones + the home country by default. Detail level per country,
  // default Medium (or what is on the device). Optional layers apply to every chosen country.
  const downloaded = useMemo(() => downloadedCountries(),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [tick, deviceTick])
  const [chosen, setChosen] = useState<Set<string>>(() => new Set([...downloaded, homeCountry()]))
  const [levels, setLevels] = useState<Record<string, OfflineDetailLevel>>(() =>
    Object.fromEntries([...downloaded, homeCountry()].map(c => [c, countryLevel(c) ?? 'medium'])))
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
  const countriesKey = countries.join(',')
  // File checks (stats, sidecars, a directory listing): once per change of the stored files, the list or a refresh --
  // not on every download progress event (the screen re-renders for each).
  const device = useMemo(() => {
    const statuses = Object.fromEntries(countries.map(c => [c, countryStatus(c)]))
    const aviation = deviceAviation()
    const user = new Set(downloaded)
    return {
      statuses,
      autoSaved: aviation.map(d => d.country).filter(c => !user.has(c)),
      expired: expiredOnDevice(aviation),
      aviationOn: new Set(aviation.filter(d => d.onDevice).map(d => d.country)),
      lastCheck: lastManifestCheck(),
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [countriesKey, tick, deviceTick])
  const { statuses, autoSaved, expired, lastCheck, aviationOn } = device
  const hasAviationOnDevice = (c: string) => aviationOn.has(c)
  // One line per country: what is on the device (the state), apart from the tick on the right (what the next download does).
  const statusLine = (c: string): string => {
    const st = statuses[c]
    if (!st?.downloaded) return hasAviationOnDevice(c) ? 'Aviation data on device, no map' : 'Not on this device'
    return ['On device', LEVEL_NAME[st.level ?? 'high'], `${st.sizeMb} MB`, st.incomplete ? 'incomplete: tap Update to finish the download' : null, st.stale ? 'newer version available' : null].filter(Boolean).join(' · ')
  }
  const totalMb = Math.round(countries.reduce((s, c) => s + (statuses[c]?.sizeMb ?? 0), 0) * 10) / 10
  // What the pilot has in flight, in one sentence: the downloaded countries at their level, the overview elsewhere.
  const onDevice = countries.filter(c => statuses[c]?.downloaded)
  const inFlightSummary = onDevice.length > 0
    ? `Only what is on this device is shown: ${onDevice.map(c => `${nameOf(c)} (${LEVEL_NAME[statuses[c]?.level ?? 'high']})`).join(', ')}, and the coarse overview everywhere else.`
    : 'Only what is on this device is shown, and nothing is downloaded yet: just the coarse overview. Download the countries you fly in below.'
  const anyIncomplete = countries.some(c => statuses[c]?.downloaded && statuses[c]?.incomplete)
  const anyStale = countries.some(c => statuses[c]?.downloaded && statuses[c]?.stale)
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
    let current: string | null = null
    const incomplete: string[] = []       // stored, but some optional layers missing: the other countries still go on
    try {
      for (const c of [...chosen].sort()) {
        current = c
        try {
          await downloadCountry(c, selectedOptional, levels[c] ?? 'medium', (p) => setProgress({ country: c, p }))
        } catch (err) {
          if (!(err instanceof IncompleteDownloadError)) throw err
          console.warn(`[offlineData] ${c}: optional layers missing:`, err.files)
          incomplete.push(c)
        }
      }
      clearProtomapsStyleCache()  // the map picks up the downloaded files
      if (incomplete.length > 0) {
        setError(`${incomplete.map(nameOf).join(', ')} ${incomplete.length > 1 ? 'are' : 'is'} on the device, but some optional layers could not be downloaded. Check the connection and tap Update to try them again.`)
      }
    } catch (err) {
      // the detail goes to the log; the pilot gets what happened and what to do
      console.warn(`[offlineData] download of ${current ?? '?'} failed:`, err)
      const name = current ? nameOf(current) : 'a country'
      setError(`Download of ${name} failed. Check the connection and try again; countries already finished are kept.`)
      clearProtomapsStyleCache()
    } finally {
      setDownloading(false)
      setProgress(null)
      refresh()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosen, levels, selectedOptional, refresh])

  const handleRemove = useCallback((c: string) => {
    setConfirmRemove(null)
    clearCountry(c)
    clearProtomapsStyleCache()
    setChosen(prev => { const n = new Set(prev); n.delete(c); return n })
    refresh()
  }, [refresh])

  const handleClear = useCallback(() => {
    setConfirmRemove(null)
    clearCache()
    clearProtomapsStyleCache()
    refresh()
  }, [refresh])

  return (
    <>
      <Text style={styles.blockTitle}>In flight and without a connection</Text>
      <Text style={[styles.optionalWithout, { paddingHorizontal: 12 }]}>
        {inFlightSummary}
      </Text>
      <Text style={[styles.optionalWithout, { paddingHorizontal: 12 }]}>
        On the ground with a connection the map always shows every country in full detail.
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

      {anyIncomplete && (
        <View style={styles.warningBox}>
          <Text style={styles.warningTitle}>⚠️ Download incomplete</Text>
          <Text style={styles.warningText}>
            {countries.filter(c => statuses[c]?.downloaded && statuses[c]?.incomplete).map(nameOf).join(', ')}: the map or other
            layers you chose are missing (the download was interrupted). Tick the country and tap Update to finish it.
          </Text>
        </View>
      )}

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

      <Text style={styles.blockTitle}>Kept automatically</Text>
      <Text style={[styles.optionalWithout, { paddingHorizontal: 12 }]}>
        Airspace, aerodromes, obstacles and alerts (a few MB per country, no map) of your home country, your position and
        your route are saved by themselves while you are online
        {autoSaved.length > 0 ? `: now ${autoSaved.map(nameOf).join(', ')}` : ''}. Removed again after two months without use.
      </Text>
      <View style={styles.row}>
        <Text style={styles.rowLabel}>Last checked for new data</Text>
        <Text style={styles.infoValue}>{lastCheck != null ? agoText(lastCheck) : 'Never'}</Text>
      </View>
      <View style={styles.row}>
        <Text style={styles.rowLabel}>Stored on this device</Text>
        <Text style={styles.infoValue}>{totalMb > 0 ? `${totalMb} MB` : 'None'}</Text>
      </View>

      {routeMissing.length > 0 && (
        <TouchableOpacity
          style={[styles.warningBox, styles.pressable]}
          onPress={() => setChosen(prev => new Set([...prev, ...routeMissing]))}
          accessibilityRole="button"
          accessibilityHint="Adds these countries to the download"
        >
          <Text style={styles.warningTitle}>Route leaves the downloaded countries</Text>
          <Text style={styles.warningText}>
            The planned route crosses {routeMissing.map(c => `${nameOf(c)} (${LEVEL_NAME[levelOf(c)]}: ${mb(sizeAt(c)) || '?'})`).join(', ')}.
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
            The planned route crosses {routeNotYet.map(c => `${nameOf(c)} (${LEVEL_NAME[levelOf(c)]}: ${mb(sizeAt(c)) || '?'})`).join(', ')}, selected
            below but not on this device. Tap &quot;Download for offline use&quot; before flying:
            {routeNotYet.every(hasAviationOnDevice)
              ? ' their aviation data is on the device, but in flight and offline the map shows only the overview there (no roads, towns or terrain).'
              : ' offline, airspace, obstacle and terrain checks there need that country\'s data.'}
          </Text>
        </View>
      )}

      <Text style={styles.blockTitle}>Download countries</Text>
      <Text style={[styles.optionalWithout, { paddingHorizontal: 12 }]}>
        Tick the countries you want on this device and how much map detail. The size shows before you download.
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
              accessibilityLabel={`${nameOf(c)}${c === homeCountry() ? ' (home)' : ''}${st?.downloaded ? ', on device' : ''}: ${countryChoiceLabel(!!st?.downloaded, on)}`}
            >
              <View style={{ flex: 1 }}>
                <Text style={styles.rowLabel}>{nameOf(c)}{c === homeCountry() ? ' (home)' : ''}</Text>
                <Text style={[styles.optionalWithout, st?.downloaded && st.stale ? { color: theme.statusWarn } : null]}>
                  {statusLine(c)}
                </Text>
              </View>
              <Text style={styles.infoValue}>
                {/* the box is drawn, not read: the checkbox state is announced */}
                <Text accessibilityElementsHidden importantForAccessibility="no">{on ? '☑ ' : '☐ '}</Text>
                {countryChoiceLabel(!!st?.downloaded, on)}
              </Text>
            </TouchableOpacity>
            {on && (
              <View style={styles.levelRow} accessibilityRole="radiogroup" accessibilityLabel={`${nameOf(c)} detail level`}>
                {DETAIL_LEVELS.map(l => (
                  <TouchableOpacity
                    key={l}
                    style={[styles.levelChip, levelOf(c) === l && styles.levelChipActive]}
                    onPress={() => setLevels(prev => ({ ...prev, [c]: l }))}
                    disabled={downloading}
                    hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: levelOf(c) === l }}
                    accessibilityLabel={`${nameOf(c)} detail ${l}`}
                  >
                    <Text style={styles.levelChipText}>{LEVEL_NAME[l]}</Text>
                  </TouchableOpacity>
                ))}
                <Text style={styles.optionalWithout}>{mb(sizeAt(c))}</Text>
              </View>
            )}
            {on && (
              <Text style={[styles.optionalWithout, { paddingHorizontal: 12 }]}>{LEVEL_HELP[levelOf(c)]}</Text>
            )}
            {st?.downloaded && !downloading && confirmRemove !== c && (
              <TouchableOpacity style={styles.pressable} onPress={() => setConfirmRemove(c)} accessibilityRole="button">
                <Text style={[styles.optionalWithout, { color: theme.statusDanger }]}>Remove {nameOf(c)} from this device</Text>
              </TouchableOpacity>
            )}
            {confirmRemove === c && (
              <View style={styles.warningBox}>
                <Text style={styles.warningTitle}>Remove {nameOf(c)}?</Text>
                <Text style={styles.warningText}>
                  {flying
                    ? `You are flying: in flight the map shows only what is on this device, so ${nameOf(c)}'s map would be gone now. `
                    : ''}
                  Its map, terrain and other layers ({st?.sizeMb} MB) are deleted and have to be downloaded again.
                </Text>
                <View style={styles.warningActions}>
                  <TouchableOpacity style={styles.warningBtn} onPress={() => setConfirmRemove(null)} accessibilityRole="button">
                    <Text style={styles.warningBtnText}>Cancel</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={[styles.warningBtn, styles.warningBtnPrimary]} onPress={() => handleRemove(c)} accessibilityRole="button">
                    <Text style={[styles.warningBtnText, styles.warningBtnPrimaryText]}>Remove</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </View>
        )
      })}

      <Text style={styles.blockTitle}>Optional layers</Text>
      <Text style={[styles.optionalWithout, { paddingHorizontal: 12 }]}>Included for every country you download.</Text>
      {OPTIONAL_ASSETS.map(a => {
        const checked = selectedOptional.has(a.key)
        return (
          <TouchableOpacity
            key={a.key}
            style={[styles.optionalRow, styles.pressable]}
            onPress={() => setSelectedOptional(prev => toggle(prev, a.key))}
            disabled={downloading}
            accessibilityRole="checkbox"
            accessibilityState={{ checked }}
          >
            <View style={styles.optionalHead}>
              <Text style={styles.rowLabel}>{a.label}</Text>
              <Text style={styles.infoValue}>
                <Text accessibilityElementsHidden importantForAccessibility="no">{checked ? '☑ ' : '☐ '}</Text>
                {checked ? 'Include' : 'Skip'}
              </Text>
            </View>
            {a.without && <Text style={styles.optionalWithout}>Without it: {a.without}</Text>}
          </TouchableOpacity>
        )
      })}

      {downloading && progress && (
        <View style={styles.warningBox} accessibilityLiveRegion="polite">
          <Text style={styles.warningText}>
            {nameOf(progress.country)}: {progress.p.assetLabel} ({progress.p.assetIndex}/{progress.p.assetCount})
            {progress.p.totalBytes > 0 ? ` — ${Math.round((progress.p.bytesWritten / progress.p.totalBytes) * 100)}%` : ''}
          </Text>
        </View>
      )}
      {error && (
        <View style={styles.warningBox} accessibilityLiveRegion="assertive">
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
      {totalMb > 0 && !downloading && confirmRemove !== 'all' && (
        <TouchableOpacity style={[styles.row, styles.pressable]} onPress={() => setConfirmRemove('all')} accessibilityRole="button">
          <Text style={[styles.rowLabel, { color: theme.statusDanger }]}>Clear all offline data</Text>
        </TouchableOpacity>
      )}
      {confirmRemove === 'all' && (
        <View style={styles.warningBox}>
          <Text style={styles.warningTitle}>Clear all offline data?</Text>
          <Text style={styles.warningText}>
            {flying ? 'You are flying: without a connection there would be no map, airspace or obstacles at all. ' : ''}
            Every downloaded country and the automatically kept aviation data ({totalMb} MB) are deleted.
          </Text>
          <View style={styles.warningActions}>
            <TouchableOpacity style={styles.warningBtn} onPress={() => setConfirmRemove(null)} accessibilityRole="button">
              <Text style={styles.warningBtnText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.warningBtn, styles.warningBtnPrimary]} onPress={handleClear} accessibilityRole="button">
              <Text style={[styles.warningBtnText, styles.warningBtnPrimaryText]}>Clear all</Text>
            </TouchableOpacity>
          </View>
        </View>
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
    minHeight:         44,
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
  blockTitle: {
    color:      theme.textPrimary,
    fontSize:   theme.textSm,
    fontWeight: '700',
    marginTop:  theme.space3,
    paddingHorizontal: 12,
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
