/**
 * SettingsScreen — app preferences.
 */

import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import { useFocusEffect, useNavigation } from '@react-navigation/native'
import {
  View, Text, Switch, ScrollView, TextInput,
  TouchableOpacity, Alert, Modal, Pressable, Linking,
} from 'react-native'
import { MODAL_ORIENTATIONS } from '../utils/modalOrientations'
import { AppIcon } from '../components/AppIcon'
import { SponsorLogo } from '../components/SponsorLogo'
import Slider from '@react-native-community/slider'
import { useContentInsets } from '../hooks/useContentInsets'

import { useSettingsContext } from '../context/SettingsContext'
import { AIRSPACE_CATEGORIES, resolveAirspaceLevels, type AlertLevel } from '@open-vfr/shared/airspaceAlertLevel'
import { useAuthContext }     from '../context/AuthContext'
import { authHeaders } from '../utils/authClient'
import { useAssistantMcpUrl } from '../hooks/useAssistantMcpUrl'
import { AssistantHelpModal } from '../components/AssistantHelpModal'
import { ConnectedAssistantsModal } from '../components/ConnectedAssistantsModal'
import { useSimContext }      from '../context/SimContext'
import { SimConnectSheet }    from '../components/SimConnectSheet'
import { AUTO_FLY_DEFAULT, type AutoFlyMode } from '@open-vfr/shared/autoFlyDetect'
import { PARK_TIMEOUT_OPTIONS, parseParkTimeout, parkTimeoutLabel, type ParkTimeoutOption } from '@open-vfr/shared/parkTimeout'
import { describeGpsAltitudeReference, gpsAltitudeReferenceStatus, subscribeGpsAltitudeReference } from '@open-vfr/shared/gpsAltitudeReference'
import { MSA_CLEARANCE_RANGE_FT, MSA_TERRAIN_CLEARANCE_RANGE_FT } from '@open-vfr/shared/msaMargins'
import { CRUISE_SCALE_DEFAULT, CRUISE_SCALE_OPTIONS } from '@open-vfr/shared/followZoom'
import { formatScaleRatio } from '@open-vfr/shared/mapScale'
import { useInternalBarometer } from '../hooks/useInternalBarometer'
import { useGyroAvailable } from '../hooks/useGyroAvailable'
import { useVarioContext } from '../context/VarioContext'
import type { VarioState } from '@open-vfr/shared/blueflyVario'
import { useNearestQnh } from '../hooks/useNearestQnh'
import { useAerodromeElevation } from '../hooks/useAerodromeElevation'
import { useNearestAerodrome } from '../hooks/useNearestAerodrome'
import { useCountries } from '../hooks/useCountries'
import { CountryCard } from '../components/CountryCard'
import { ClearableTextInput } from '../components/ClearableTextInput'
import { getServedCountries } from '@open-vfr/shared/countryData'
import { loadCountryGeoJson } from '../utils/geoJsonCache'
import { deviceLocaleTag, suggestedCountry } from '@open-vfr/shared/countryList'
import { nameForQuery } from '@open-vfr/shared/airfieldAliases'
import { aerodromeEntriesOfFile, HOME_AIRFIELD_HELP, HOME_AIRFIELD_NONE, HOME_AIRFIELD_SEARCH_PLACEHOLDER, HOME_AIRFIELD_TITLE, searchAerodromes } from '@open-vfr/shared/homeAirfield'
import { SEARCH_INDEX_FILE, loadSearchIndex, searchIndexPublished, type SearchEntry } from '@open-vfr/shared/searchIndex'
import { HOME_COUNTRY_AUTO_NOTE, HOME_COUNTRY_HELP_NATIVE, HOME_COUNTRY_TITLE } from '@open-vfr/shared/homeCountryText'
import { useFlightActive } from '../utils/flightActive'
import { useFlightLogSync } from '../hooks/useFlightLogSync'
import { qnhFromStationPressure } from '@open-vfr/shared/baroAltitude'
import { Location } from 'expo-location/next'
import { API_BASE, TILE_BASE, SITE_BASE, tileFileUrlReady } from '../config'
import { runningUpdate } from '../appUpdates'
import * as Updates from 'expo-updates'
import { refreshTileManifest, getCachedTileManifest, onTileManifestChanged } from '@open-vfr/shared/tileManifest'
import { airacDataStatus, relativeTime, type AiracDataStatus } from '@open-vfr/shared/airac'
import { theme, useThemedStyles, useScaledTheme, type ScaledTheme, type ThemeName } from '../styles/theme'
import { FULL_CREDITS_LINK, OPEN_SOURCE_LICENCES_LINK } from '@open-vfr/shared/attributionSources'
import { SPONSOR } from '@open-vfr/shared/sponsor'
import { COUNTRY_TESTER } from '@open-vfr/shared/countryTester'
import { WEB_APP, SYNC_NOTE } from '@open-vfr/shared/appAvailability'
import { useOfflineSummary } from './OfflineDataScreen'
import type { VoiceInfo } from '../../modules/openvfr-voice'
import { listVoices, setVoiceId, speakSample, voiceAvailable } from '../utils/voicePlayer'
import type { VoiceLevel } from '@open-vfr/shared/voiceAlerts'
import * as Application from 'expo-application'
import { listPasskeys, deletePasskey, renamePasskey, type RegisteredPasskey } from '../utils/passkeyNative'

const UI_SCALE_OPTIONS = [0.85, 0.9, 1.0, 1.1, 1.2, 1.3, 1.45, 1.6]

// The running app update (self-hosted updates), fixed for this process; null = no updates in this build.
const APP_UPDATE = runningUpdate()

import { getSyncLog } from '../utils/syncLog'
import { flushBeforeSignOut } from '../sync/cloudSync'
import { ACTIVE_ENVIRONMENT, appEnvironmentLabel } from '../environment'
import { useEnvironmentSwitch } from '../components/EnvironmentSwitch'

/** A dialog, not a box in the page: on a phone the box opened below the edge of the screen, and the switch seemed to do nothing. */
function confirmFlightInstrument(onAccept: () => void): void {
  Alert.alert(
    'Supplementary only, not for flight in cloud',
    'Not a certified instrument.\n\n'
    + 'The GPS turn indicator shows how fast your track turns, from the positions, a second or two late and without pitch.\n\n'
    + 'The attitude indicator (experimental, not yet validated in real flights) shows pitch and bank from this device\'s gyroscope '
    + 'and accelerometer, corrected with GPS, or the attitude a connected simulator sends. If the device is knocked, moved in its '
    + 'mount, gets hot or loses GPS, it is wrong.\n\n'
    + 'Use either to cross-check, and as a last aid to keep the wings level and turn back toward clear weather, never instead of '
    + 'outside references or the aircraft\'s own instruments.',
    [{ text: 'Cancel', style: 'cancel' }, { text: 'I understand', onPress: onAccept }],
  )
}

export function SettingsScreen() {
  const scaledTheme          = useScaledTheme()
  const styles                = useThemedStyles(makeStyles)
  const insets               = useContentInsets()
  const navigation           = useNavigation()
  const offline              = useOfflineSummary()
  const { settings, update } = useSettingsContext()
  const { checkError: updateCheckError, lastCheckForUpdateTimeSinceRestart: lastUpdateCheck } = Updates.useUpdates()
  const airspaceLevels = resolveAirspaceLevels(settings.alertAirspaceLevels)
  const { state, signOut, registerPasskey, requestAccountDeletion } = useAuthContext()
  const { logs: flightLogs, deleteSimulatedLogs } = useFlightLogSync()
  const simulatedLogCount = flightLogs.filter(l => l.simulated === true && l.endedAt > 0).length
  const confirmDeleteSimulated = useCallback(() => {
    Alert.alert(
      'Delete simulated flight logs',
      `Remove ${simulatedLogCount} simulated log${simulatedLogCount === 1 ? '' : 's'} from this device? Real flights are not affected.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: () => { void deleteSimulatedLogs() } },
      ],
    )
  }, [simulatedLogCount, deleteSimulatedLogs])
  const [deleteBusy, setDeleteBusy] = useState(false)
  // Hidden diagnostics: tap the Version row 5 times to reveal the sync log
  // and (builds with a staging server) the production/staging picker.
  const versionTaps = useRef(0)
  const envSwitch = useEnvironmentSwitch()
  const [showDiag, setShowDiag] = useState(false)
  const [deleteSent, setDeleteSent] = useState(false)
  // Shared app-tester account can't have passkeys; server says so. Default
  // true (also when offline) -- the server enforces it regardless.
  const [passkeyAllowed, setPasskeyAllowed] = useState(true)
  const signedIn = state.status === 'authenticated'
  const assistantUrl = useAssistantMcpUrl(signedIn)
  const [assistantHelpOpen, setAssistantHelpOpen] = useState(false)
  const [assistantsOpen, setAssistantsOpen] = useState(false)
  useEffect(() => {
    if (!signedIn) return
    let cancelled = false
    void (async () => {
      try {
        const res = await fetch(`${API_BASE}/api/auth/account-flags`, { headers: await authHeaders() })
        if (!res.ok) return
        const j = await res.json() as { passkeyAllowed?: boolean }
        if (!cancelled && j.passkeyAllowed === false) setPasskeyAllowed(false)
      } catch { /* offline: keep default */ }
    })()
    return () => { cancelled = true }
  }, [signedIn])

  // Registered passkeys (which devices can sign in with one), newest first.
  const [passkeys, setPasskeys] = useState<RegisteredPasskey[]>([])
  const refreshPasskeys = useCallback(async () => { setPasskeys(await listPasskeys()) }, [])
  useEffect(() => { if (signedIn && passkeyAllowed) void refreshPasskeys() }, [signedIn, passkeyAllowed, refreshPasskeys])

  const handleRegisterPasskey = useCallback(async () => {
    const res = await registerPasskey()
    if (res.ok) {
      Alert.alert('Passkey added', 'You can now sign in with a passkey on this device.')
      void refreshPasskeys()
    } else if (!res.cancelled) Alert.alert('Could not add passkey', res.message ?? 'Unknown error')
  }, [registerPasskey, refreshPasskeys])

  // Tap a passkey: rename it or remove it (Alert.prompt is iOS-only, hence a modal).
  const [editingPk, setEditingPk] = useState<RegisteredPasskey | null>(null)
  const [pkNameDraft, setPkNameDraft] = useState('')
  const openPasskey = useCallback((pk: RegisteredPasskey) => { setEditingPk(pk); setPkNameDraft(pk.name ?? '') }, [])
  const savePasskeyName = useCallback(async () => {
    const pk = editingPk
    const name = pkNameDraft.trim()
    if (!pk || !name) return  // empty: keep the modal open (Save is disabled too)
    setEditingPk(null)
    if (name === pk.name) return
    if (await renamePasskey(pk.id, name)) void refreshPasskeys()
    else Alert.alert('Could not rename passkey', 'Check your connection and try again.')
  }, [editingPk, pkNameDraft, refreshPasskeys])

  const handleDeletePasskey = useCallback((pk: RegisteredPasskey) => {
    Alert.alert(
      'Remove passkey?',
      `${pk.name || 'This passkey'} will no longer sign in to OpenVFR. You can add it again later.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Remove', style: 'destructive', onPress: () => { void deletePasskey(pk.id).then(refreshPasskeys) } },
      ],
    )
  }, [refreshPasskeys])

  // Sign-out wipes this device's copy of routes, aircraft, waypoints and
  // flight logs. Send what has not reached the server first, and ask before
  // throwing away anything that still could not be sent (e.g. offline).
  // Sending unsynced data first can take a few seconds: show it, and ignore
  // repeated taps meanwhile (each used to start its own sign-out).
  const [signingOut, setSigningOut] = useState(false)
  const handleSignOut = useCallback(async () => {
    if (signingOut) return
    setSigningOut(true)
    let flushed = false
    try { flushed = await flushBeforeSignOut() } finally { setSigningOut(false) }
    if (flushed) { void signOut(); return }
    Alert.alert(
      'Unsynced changes',
      'Some routes, aircraft, waypoints or flight logs on this device have not reached the cloud yet (no connection?). Signing out deletes them from this device.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Sign out anyway', style: 'destructive', onPress: () => { void signOut() } },
      ],
    )
  }, [signOut, signingOut])

  const handleDeleteAccount = useCallback(() => {
    Alert.alert(
      'Delete account?',
      "This permanently deletes your account and all associated data (routes, aircraft profiles, waypoints, settings, flight logs). We'll email a confirmation link \u2014 nothing is deleted until you click it.",
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Send deletion email',
          style: 'destructive',
          onPress: () => {
            setDeleteBusy(true)
            requestAccountDeletion()
              .then((ok: boolean) => { if (ok) setDeleteSent(true) })
              .finally(() => setDeleteBusy(false))
          },
        },
      ],
    )
  }, [requestAccountDeletion])
  const { simStatus, simPosition, startUdp, startWs, stopSim } = useSimContext()
  const internalBaro = useInternalBarometer(settings.useInternalBarometer)
  const vario = useVarioContext()
  const [showBaroWarning, setShowBaroWarning] = useState(false)
  const gyroAvailable = useGyroAvailable()
  const [showBleScan, setShowBleScan] = useState(false)
  // Raw pressure for manual QNH calibration: BlueFly if connected, else the phone barometer.
  const calibratePressurePa: number | null =
    vario.status === 'connected' && vario.state ? vario.state.pressurePa
    : settings.useInternalBarometer && internalBaro.pressureHpa != null ? internalBaro.pressureHpa * 100
    : null
  const hasBarometricSource =
    (settings.useInternalBarometer && internalBaro.availability === 'available') ||
    vario.status === 'connected'

  // QNH self-calibration target — any aerodrome with a known elevation, not
  // just the home-airfield setting. Defaults to whichever aerodrome is
  // currently closest (via GPS), since that's almost certainly where the
  // pilot is actually parked; editable in case that guess is wrong or GPS
  // isn't available (e.g. indoors), or the pilot is testing from a
  // different field's known elevation entirely.
  const [calibrateIcao, setCalibrateIcao] = useState('')
  const [calibrateIcaoTouched, setCalibrateIcaoTouched] = useState(false)

  // One-shot last-known position (not a continuous watch — avoids a second
  // GPS subscription instance alongside MapScreen's) purely to show the
  // *actual* live auto-derived QNH here, refreshed each time Settings is
  // opened — same "re-fetch on focus" pattern as the AIRAC cycle check below.
  const [settingsPos, setSettingsPos] = useState<{ lat: number; lng: number } | null>(null)
  useFocusEffect(useCallback(() => {
    // Always fetch — used both for auto-QNH (when enabled) and to suggest
    // the nearest aerodrome for QNH self-calibration below.
    Location.getPosition({ timeout: 0 }).then((loc) => {
      if (loc) setSettingsPos({ lat: loc.coordinates.latitude, lng: loc.coordinates.longitude })
    }).catch(() => {})
  }, []))
  // Prefer a live simulator fix over the device's real GPS — otherwise, while
  // simulating a flight elsewhere (e.g. X-Plane over Sweden), this screen
  // keeps suggesting the nearest ICAO/METAR to the *device's* real location
  // instead of the simulated one.
  const activeSettingsPos = simPosition ?? settingsPos
  // Memoized on primitives, not rebuilt as a new object every render: an
  // unmemoized `{ ...activeSettingsPos, altFt: 0, ... }` literal here fed
  // useNearestQnh/useNearestAerodrome's effect dependency arrays, which
  // fired on every render and unconditionally set new result objects,
  // feeding back into another render — the same 'Maximum update depth
  // exceeded' infinite loop fixed in MapScreen.tsx's positionForAlerts.
  const qnhPos = React.useMemo(
    () => activeSettingsPos ? { ...activeSettingsPos, altFt: 0, speedKts: 0, trackDeg: 0, accuracy: 0 } : null,
    [activeSettingsPos?.lat, activeSettingsPos?.lng],
  )
  const liveAutoQnh = useNearestQnh(qnhPos, settings.qnhAuto)
  const nearestAerodrome = useNearestAerodrome(qnhPos)
  useEffect(() => {
    if (!calibrateIcaoTouched && nearestAerodrome && calibrateIcao !== nearestAerodrome.icao) {
      setCalibrateIcao(nearestAerodrome.icao)
    }
  }, [calibrateIcaoTouched, nearestAerodrome, calibrateIcao])
  const calibrateElevationFt = useAerodromeElevation(calibrateIcao)

  // Aviation-data freshness from the shared manifest cache (versionedTileUrl's
  // root of trust). The old ad-hoc fetch used `${TILE_BASE}/tiles/manifest.json`,
  // which 404s against production (bucket root, no /tiles/) and left the row
  // on "OFM (loading…)" forever. Re-checked each time Settings gains focus.
  const [manifestTick, setManifestTick] = useState(0)
  useEffect(() => onTileManifestChanged(() => setManifestTick(t => t + 1)), [])
  useFocusEffect(useCallback(() => {
    refreshTileManifest(TILE_BASE).then(() => setManifestTick(t => t + 1)).catch(() => {})
  }, []))
  const { selected: selectedCountries } = useCountries()
  const dataStatus = React.useMemo(() => {
    void manifestTick
    const m = getCachedTileManifest()
    if (!m) return null
    // Airspace is the AIRAC-governed dataset that matters for a go/no-go.
    // Follow the pilot's selected country; fall back to any country with airspace
    // only when the selection is not (yet) in the manifest.
    const entries = Object.entries(m.countries ?? {})
    const wanted = selectedCountries[0]?.toLowerCase()
    const [country, ds] = entries.find(([cc, d]) => cc.toLowerCase() === wanted && d?.airspace)
      ?? entries.find(([, d]) => d?.airspace) ?? entries[0] ?? []
    const airspace = ds?.airspace as { airac_cycle?: string; loaded_at?: string } | undefined
    const loadedAt = airspace?.loaded_at ? Date.parse(airspace.loaded_at) : null
    return {
      country: country ?? null,
      status: airacDataStatus(airspace?.airac_cycle),
      updatedMs: loadedAt ?? (m.generated_at ? Date.parse(m.generated_at) : null),
      updatedIsPublish: loadedAt == null,
    }
  }, [manifestTick, selectedCountries])


  return (
    <>
    <ScrollView
      style={styles.container}
      contentContainerStyle={[styles.content, { paddingTop: scaledTheme.space4, paddingBottom: insets.bottom + scaledTheme.space5, paddingLeft: insets.left, paddingRight: insets.right }]}
    >

      {/* ── Units ─────────────────────────────────────────────────── */}
      <Section title="Units">
        <RowToggle
          label="Distance"
          left="NM"
          right="km"
          value={settings.units.distance === 'km'}
          onToggle={v => update({ units: { ...settings.units, distance: v ? 'km' : 'nm' } })}
        />
        <RowToggle
          label="Speed"
          left="kts"
          right="km/h"
          value={settings.units.speed === 'kmh'}
          onToggle={v => update({ units: { ...settings.units, speed: v ? 'kmh' : 'kts' } })}
        />
      </Section>

      {/* ── Display ───────────────────────────────────────────────── */}
      <Section title="Display">
        <RowStep
          label="UI scale"
          value={settings.uiScale}
          options={UI_SCALE_OPTIONS}
          format={(v) => `${Math.round(v * 100)}%`}
          onChange={(v) => update({ uiScale: v })}
        />
        <RowTheme
          value={settings.theme}
          onChange={(v) => update({ theme: v })}
        />
      </Section>

      <Section title="Flying mode">
        <RowAutoFly
          value={settings.autoFlyMode ?? AUTO_FLY_DEFAULT}
          onChange={(v) => update({ autoFlyMode: v })}
        />
        {/* Auto zoom's widest view in flight; it zooms in from here to keep
            the departure / destination on screen. */}
        <RowStep
          label="Cruise map scale"
          value={settings.cruiseMapScale ?? CRUISE_SCALE_DEFAULT}
          options={[...CRUISE_SCALE_OPTIONS]}
          format={formatScaleRatio}
          onChange={(v) => update({ cruiseMapScale: v })}
        />
        <RowParkTimeout
          value={parseParkTimeout(settings.parkTimeoutSec)}
          onChange={(v) => update({ parkTimeoutSec: v })}
        />
        {/* For testing: simulated flights are tagged SIM, stay on this device
            (never synced) and are left out of the flight totals. */}
        <RowToggle
          label="Log simulated flights"
          left="Off"
          right="On"
          value={settings.recordSimulatedFlights === true}
          onToggle={v => update({ recordSimulatedFlights: v })}
        />
        {simulatedLogCount > 0 && (
          <TouchableOpacity onPress={confirmDeleteSimulated} accessibilityLabel="Delete simulated flight logs">
            <InfoRow label="Simulated logs" value={`Delete ${simulatedLogCount} ›`} />
          </TouchableOpacity>
        )}
      </Section>


      {/* ── Navigation ────────────────────────────────────────────── */}
            {/* ── Airspace Warnings ─────────────────────────────── */}
      <Section title="Airspace Warnings" collapsible>
        <RowStep
          label="Horizontal lookahead"
          value={settings.airspaceWarnLookaheadMin}
          options={[1, 2, 3, 5, 8, 10]}
          format={(v) => `${v} min`}
          onChange={(v) => update({ airspaceWarnLookaheadMin: v })}
        />
        <RowSlider
          label="Vertical buffer"
          value={settings.airspaceWarnVerticalFt}
          min={0} max={2000} step={100}
          format={(v) => v === 0 ? 'Off' : `${v} ft`}
          onChange={(v) => update({ airspaceWarnVerticalFt: v })}
        />
        <RowSlider
          label="MSA abeam"
          value={settings.msaMargins.abeamNm}
          min={1} max={10} step={0.5}
          format={(v) => `${v} NM`}
          onChange={(v) => update({ msaMargins: { ...settings.msaMargins, abeamNm: v } })}
        />
        <RowSlider
          label="Terrain clearance"
          value={settings.msaMargins.terrainClearanceFt}
          min={MSA_TERRAIN_CLEARANCE_RANGE_FT[0]} max={MSA_TERRAIN_CLEARANCE_RANGE_FT[1]} step={100}
          format={(v) => `${v} ft`}
          onChange={(v) => update({ msaMargins: { ...settings.msaMargins, terrainClearanceFt: v } })}
        />
        <RowSlider
          label="Obstacle clearance"
          value={settings.msaMargins.obstacleClearanceFt}
          min={MSA_CLEARANCE_RANGE_FT[0]} max={MSA_CLEARANCE_RANGE_FT[1]} step={100}
          format={(v) => `${v} ft`}
          onChange={(v) => update({ msaMargins: { ...settings.msaMargins, obstacleClearanceFt: v } })}
        />
      </Section>

      <Section title="Alert banners" collapsible>
        <RowToggle
          label="Obstacles ahead"
          left="Off" right="On"
          value={settings.alertObstacles}
          onToggle={v => update({ alertObstacles: v })}
        />
        <RowToggle
          label="Aerodrome nearby"
          left="Off" right="On"
          value={settings.alertAerodromes}
          onToggle={v => update({ alertAerodromes: v })}
        />
        <RowToggle
          label="Airspace entered / left"
          left="Off" right="On"
          value={settings.alertAirspaceEvents}
          onToggle={v => update({ alertAirspaceEvents: v })}
        />
        {AIRSPACE_CATEGORIES.map(c => (
          <RowLevel
            key={c.key}
            label={c.label}
            canIgnore={c.canIgnore}
            value={airspaceLevels[c.key]}
            onChange={l => update({ alertAirspaceLevels: { ...settings.alertAirspaceLevels, [c.key]: l } })}
          />
        ))}
        <RowToggle
          label="Mute airspace warnings on planned course"
          left="Off" right="On"
          value={settings.alertSuppressOnCourse}
          onToggle={v => update({ alertSuppressOnCourse: v })}
        />
      </Section>

      <VoiceAlertsSection
        enabled={settings.voiceAlerts}
        advisories={settings.voiceAdvisories}
        voiceId={settings.voiceId}
        level={settings.voiceLevel}
        update={update}
      />

      <Section title="Navigation">
        <RowStep
          label="Trajectory lookahead"
          value={settings.trajectoryNm}
          options={[2, 3, 5, 8, 10, 15, 20]}
          format={(v) => `${v} ${(settings.trajectoryMode ?? 'time') === 'time' ? 'min' : 'NM'}`}
          onChange={(v) => update({ trajectoryNm: v })}
        />
        <RowToggle
          label="Trajectory mode"
          left="Time"
          right="NM"
          value={(settings.trajectoryMode ?? 'time') === 'nm'}
          onToggle={(v) => update({ trajectoryMode: v ? 'nm' : 'time' })}
        />
        <RowToggle
          label="Flown trail"
          left="Off" right="On"
          value={settings.showFlownTrail ?? true}
          onToggle={v => update({ showFlownTrail: v })}
        />
        <GpsAltitudeReferenceRow />
      </Section>

      {/* ── Vario / Barometric Altitude ──────────────────────────── */}
      <Section title="Vario" collapsible>
        <View style={styles.row}>
          <Text style={styles.rowLabel}>Internal barometer</Text>
          {internalBaro.availability === 'unavailable' ? (
            <Text style={styles.infoValue}>Not available on this device</Text>
          ) : (
            <Switch
              value={settings.useInternalBarometer}
              disabled={internalBaro.availability === 'checking'}
              onValueChange={(v) => {
                if (v) { setShowBaroWarning(true) } else { update({ useInternalBarometer: false, baroPromptSeen: true }) }
              }}
            />
          )}
        </View>

        {showBaroWarning && (
          <View style={styles.warningBox}>
            <Text style={styles.warningTitle}>⚠️ Flight Safety Warning</Text>
            <Text style={styles.warningText}>
              Your phone's internal barometer measures pocket/cabin pressure, not true
              outside static pressure, and can be inaccurate depending on how the device is
              mounted or carried. Only enable this if you understand the limitation.
              A connected BlueFly Vario (external, vented sensor) is always preferred over
              this when available.
            </Text>
            <View style={styles.warningActions}>
              <TouchableOpacity style={styles.warningBtn} onPress={() => setShowBaroWarning(false)}>
                <Text style={styles.warningBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.warningBtn, styles.warningBtnPrimary]}
                onPress={() => { update({ useInternalBarometer: true, baroPromptSeen: true }); setShowBaroWarning(false) }}
              >
                <Text style={[styles.warningBtnText, styles.warningBtnPrimaryText]}>Enable</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}

        <View style={styles.row}>
          <Text style={styles.rowLabel}>BlueFly Vario (BLE)</Text>
          <Text style={styles.infoValue}>{varioStatusLabel(vario.status)}</Text>
        </View>

        {vario.status === 'connected' && vario.state && (
          <View style={styles.row}>
            <Text style={styles.rowLabel}>Device</Text>
            <Text
              style={[
                styles.infoValue,
                styles.deviceStatusValue,
                vario.state.batteryPercent < 20 && { color: theme.statusDanger },
              ]}
              numberOfLines={1}
              adjustsFontSizeToFit
            >
              {formatVarioDeviceStatus(vario.state)}
            </Text>
          </View>
        )}

        {vario.status === 'connected' ? (
          <TouchableOpacity style={[styles.row, styles.pressable]} onPress={vario.disconnect}>
            <Text style={[styles.rowLabel, { color: theme.statusDanger }]}>Disconnect</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            style={[styles.row, styles.pressable]}
            onPress={() => {
              setShowBleScan(true)
              vario.scan()
            }}
          >
            <Text style={styles.rowLabel}>Scan for BlueFly Vario…</Text>
          </TouchableOpacity>
        )}

        {settings.varioAutoConnectId !== '' && (
          <TouchableOpacity style={[styles.row, styles.pressable]} onPress={vario.forget}>
            <Text style={[styles.rowLabel, { color: theme.textMuted }]}>Forget remembered device</Text>
          </TouchableOpacity>
        )}

        {showBleScan && vario.status !== 'connected' && (
          <View style={styles.bleScanBox}>
            {vario.status === 'scanning' && vario.found.length === 0 && (
              <Text style={styles.warningText}>Scanning…</Text>
            )}
            {vario.status === 'idle' && vario.found.length === 0 && (
              <Text style={styles.warningText}>No BlueFly Vario found. Check that it is switched on, then scan again.</Text>
            )}
            {vario.found.map(d => (
              <TouchableOpacity
                key={d.id}
                style={styles.bleDeviceRow}
                onPress={() => { vario.connect(d.id); setShowBleScan(false) }}
              >
                <Text style={styles.rowLabel}>{d.name ?? d.id}</Text>
                <Text style={styles.infoValue}>{d.rssi != null ? `${d.rssi} dBm` : ''}</Text>
              </TouchableOpacity>
            ))}
            <TouchableOpacity onPress={() => { vario.stopScan(); setShowBleScan(false) }}>
              <Text style={[styles.warningBtnText, { textAlign: 'center', marginTop: scaledTheme.space1 }]}>Close</Text>
            </TouchableOpacity>
          </View>
        )}

        {hasBarometricSource ? (
          <>
            <RowToggle
              label="QNH source"
              left="Auto"
              right="Manual"
              value={!settings.qnhAuto}
              onToggle={(v) => update({ qnhAuto: !v })}
            />
            <RowStep
              label="QNH"
              value={settings.qnhAuto ? Math.round(liveAutoQnh.qnhHpa ?? settings.qnhHpa) : settings.qnhHpa}
              options={QNH_OPTIONS}
              format={(v) => settings.qnhAuto
                ? (liveAutoQnh.stations.length > 0
                  ? `${v} hPa (auto, ${liveAutoQnh.stations.length} stn${liveAutoQnh.stations.length > 1 ? 's' : ''}: ${liveAutoQnh.stations.slice(0, 3).join('/')})`
                  : `${v} hPa (auto — no METAR signal, ISA default until parked at a known field or a METAR is found)`)
                : `${v} hPa (manual)`}
              onChange={(v) => update({ qnhHpa: v })}
              disabled={settings.qnhAuto}
            />
            {calibratePressurePa != null && (
              <>
                <View style={styles.row}>
                  <Text style={styles.rowLabel}>Calibrate at ICAO</Text>
                  <TextInput
                    style={[styles.textInput, { textAlign: 'right' }]}
                    value={calibrateIcao}
                    onChangeText={(v) => { setCalibrateIcaoTouched(true); setCalibrateIcao(v.toUpperCase()) }}
                    placeholder={nearestAerodrome?.icao ?? 'ICAO'}
                    autoCapitalize="characters"
                    maxLength={4}
                  />
                </View>
                {nearestAerodrome && (
                  <View style={styles.row}>
                    <Text style={[styles.infoValue, { maxWidth: undefined, textAlign: 'left' }]}>
                      Nearest: {nearestAerodrome.icao} ({nearestAerodrome.distanceNm.toFixed(1)} nm away)
                    </Text>
                  </View>
                )}
                {calibrateElevationFt != null && (
                  <TouchableOpacity
                    style={[styles.row, styles.pressable]}
                    onPress={() => {
                      const elevationM = calibrateElevationFt / 3.28084
                      const qnh = qnhFromStationPressure(calibratePressurePa, elevationM)
                      update({ qnhAuto: false, qnhHpa: Math.round(qnh) })
                    }}
                  >
                    <Text style={styles.rowLabel}>
                      Calibrate QNH from {calibrateIcao} field elevation ({calibrateElevationFt} ft) — only valid when parked there
                    </Text>
                    <Text style={styles.infoValue}>
                      {Math.round(qnhFromStationPressure(calibratePressurePa, calibrateElevationFt / 3.28084))} hPa
                    </Text>
                  </TouchableOpacity>
                )}
              </>
            )}
          </>
        ) : (
          <View style={styles.row}>
            <Text style={[styles.infoValue, { maxWidth: undefined, textAlign: 'left' }]}>
              QNH settings appear once an internal barometer or BlueFly Vario is enabled/connected
            </Text>
          </View>
        )}
      </Section>

      {/* ── Flight instrument ──────────────────────────────────── */}
      {/* Turned on here, on the ground, with its explanation: in flight the tools tile only shows or hides it. */}
      <Section title="Flight instrument" collapsible>
        <View style={styles.row}>
          <Text style={styles.rowLabel}>Turn indicator / attitude</Text>
          <Switch
            value={settings.instrumentEnabled}
            onValueChange={(v) => {
              if (!v) { update({ instrumentEnabled: false, instrumentShown: false }); return }
              if (settings.instrumentAcknowledged) update({ instrumentEnabled: true, instrumentShown: true })
              else confirmFlightInstrument(() => update({ instrumentEnabled: true, instrumentShown: true, instrumentAcknowledged: true }))
            }}
          />
        </View>
        {settings.instrumentEnabled && !settings.instrumentShown && (
          <TouchableOpacity onPress={() => update({ instrumentShown: true })} accessibilityRole="button" accessibilityLabel="Hidden for this flight. Show the flight instrument">
            <InfoRow label="Hidden for this flight" value="Show ›" />
          </TouchableOpacity>
        )}
        <RowToggle
          label="Instrument"
          left="GPS turn"
          right="Attitude (exp.)"
          value={settings.instrumentKind === 'attitude'}
          onToggle={(v) => update({ instrumentKind: v ? 'attitude' : 'turn' })}
        />
        <Text style={styles.sectionHint}>
          GPS turn: from the positions only, works anywhere, on a knee or lap too. Attitude: experimental, not yet
          validated in real flights; only with the device fixed to the aircraft (cradle or panel mount), or with a
          simulator. When on, the Flying tools menu shows or hides it in flight.
        </Text>
        {gyroAvailable === false && (
          <Text style={styles.sectionHint}>
            This device has no gyroscope: it shows the GPS turn indicator, and attitude only from a simulator.
          </Text>
        )}
        {/* The ball needs a level taken in the mount, so it is turned on at the instrument; here it can be found. */}
        {(settings.instrumentKind === 'turn' || gyroAvailable === false) && (<>
          <InfoRow label="Slip ball" value={settings.turnBall && settings.attitudeMount ? 'On' : 'Off'} />
          <Text style={styles.sectionHint}>
            {settings.turnBall && settings.attitudeMount
              ? 'Shown on the turn indicator. On a knee or lap turn it off: it would show your leg.'
              : 'Only for a device in a fixed mount. To turn it on, start flying, tap the instrument and set the level.'}
          </Text>
          {settings.turnBall && settings.attitudeMount && (
            <TouchableOpacity onPress={() => update({ turnBall: false })} accessibilityRole="button" accessibilityLabel="Turn the slip ball off">
              <InfoRow label="" value="Turn off ›" />
            </TouchableOpacity>
          )}
        </>)}
        {/* The turn indicator's ball uses the same level, but is turned on and off above. */}
        {settings.instrumentKind === 'attitude' && (<>
          <InfoRow
            label="Level"
            value={settings.attitudeMount
              ? `Set ${new Date(settings.attitudeMount.at).toISOString().slice(0, 10)}`
                + (settings.attitudeMount.pitchTrimDeg ? `, pitch ${settings.attitudeMount.pitchTrimDeg > 0 ? '+' : ''}${settings.attitudeMount.pitchTrimDeg}°` : '')
                + (settings.attitudeMount.yawDeg ? `, angled ${Math.abs(Math.round(settings.attitudeMount.yawDeg))}° ${settings.attitudeMount.yawDeg > 0 ? 'L' : 'R'}` : '')
              : 'Not set (tap the instrument)'}
          />
          {settings.attitudeMount && (
            <TouchableOpacity onPress={() => update({ attitudeMount: null })} accessibilityRole="button" accessibilityLabel="Forget the level">
              <InfoRow label="" value="Forget level ›" />
            </TouchableOpacity>
          )}
        </>)}
      </Section>

      {/* ── Simulator ───────────────────────────────── */}
      <Section title="Simulator" collapsible>
        <View style={styles.row}>
          <Text style={styles.rowLabel}>X-Plane / MSFS</Text>
          <SimConnectSheet
            simStatus={simStatus}
            onStartUdp={startUdp}
            onStartWs={startWs}
            onStop={stopSim}
          />
        </View>
      </Section>

      <Section title="Country">
        <CountriesSection />
        <HomeAirfieldSection />
        <AiracStatusRows data={dataStatus} />
      </Section>

      <Section title="Offline Data">
        <TouchableOpacity
          style={[styles.row, styles.pressable]}
          onPress={() => navigation.navigate('OfflineData' as never)}
          accessibilityRole="button"
          testID="settings-offline-data"
        >
          <Text style={styles.rowLabel}>Offline data</Text>
          <View style={{ alignItems: 'flex-end', flexShrink: 1 }}>
            <Text style={[styles.infoValue, offline.warn ? { color: theme.statusDanger } : undefined]}>
              {offline.warn ? '⚠️ ' : ''}{offline.value}  ›
            </Text>
            <Text style={[styles.infoValue, { fontSize: 12, opacity: 0.7 }]}>{offline.detail}</Text>
          </View>
        </TouchableOpacity>
      </Section>

      <Section title="About">
        <TouchableOpacity
          activeOpacity={1}
          onPress={() => {
            versionTaps.current += 1
            if (versionTaps.current >= 5) setShowDiag(true)
          }}
        >
          <InfoRow
            label="Version"
            value={Application.nativeApplicationVersion ?? '?'}
          />
        </TouchableOpacity>
        {APP_UPDATE !== null && <InfoRow label="Updates" value={APP_UPDATE.label} />}
        {showDiag && Application.nativeBuildVersion ? <InfoRow label="Build number" value={Application.nativeBuildVersion} /> : null}
        {/* Every source and licence: the map's (i) list, plus the full page. */}
        <TouchableOpacity style={[styles.row, styles.pressable]} onPress={() => Linking.openURL(FULL_CREDITS_LINK.url)}>
          <Text style={styles.rowLabel}>Data sources &amp; licences</Text>
          <Text style={styles.infoValue}>{'\u203a'}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.row, styles.pressable]} onPress={() => Linking.openURL(OPEN_SOURCE_LICENCES_LINK.url)}>
          <Text style={styles.rowLabel}>{OPEN_SOURCE_LICENCES_LINK.name}</Text>
          <Text style={styles.infoValue}>{'\u203a'}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.row, styles.pressable]} onPress={() => Linking.openURL(SPONSOR.url)}>
          <SponsorLogo size={36} />
          <View style={styles.sponsorText}>
            <Text style={styles.rowLabel}>Supported by</Text>
            <Text style={styles.sponsorName} numberOfLines={1}>{SPONSOR.name}</Text>
          </View>
          <Text style={styles.infoValue}>{'\u203a'}</Text>
        </TouchableOpacity>
        {!!SITE_BASE && (
          <>
            <TouchableOpacity style={[styles.row, styles.pressable]} onPress={() => Linking.openURL(`${SITE_BASE}/privacy`)}>
              <Text style={styles.rowLabel}>Privacy policy</Text>
              <Text style={styles.infoValue}>{'\u203a'}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.row, styles.pressable]} onPress={() => Linking.openURL(`${SITE_BASE}/terms`)}>
              <Text style={styles.rowLabel}>Terms & disclaimer</Text>
              <Text style={styles.infoValue}>{'\u203a'}</Text>
            </TouchableOpacity>
          </>
        )}
        {/* Tap Version 5 times: for testers and bug reports, not for pilots. */}
        {showDiag && (envSwitch.available ? (
          <TouchableOpacity onPress={envSwitch.openPicker} testID="settings-server">
            <InfoRow label="Server" value={`${appEnvironmentLabel(ACTIVE_ENVIRONMENT)} \u00b7 ${API_BASE} \u203a`} wrap />
          </TouchableOpacity>
        ) : (
          <InfoRow label="Server" value={API_BASE} wrap />
        ))}
        {showDiag && APP_UPDATE !== null && <InfoRow label="Update details" value={APP_UPDATE.detail} wrap />}
        {/* The last update check since the app started: when it ran and how it ended (an HTTP status or network error says why no update arrived). */}
        {showDiag && APP_UPDATE !== null && (
          <InfoRow
            label="Update check"
            wrap
            value={updateCheckError
              ? `Failed: ${String(updateCheckError.message).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').slice(0, 120)}`
              : lastUpdateCheck ? `OK at ${lastUpdateCheck.toLocaleTimeString()}` : 'Not checked yet (the check runs shortly after the app starts)'}
          />
        )}
        {showDiag && (
          <TouchableOpacity onPress={() => Alert.alert('Sync log', getSyncLog())}>
            <InfoRow label="Diagnostics" value={'Sync log \u203a'} />
          </TouchableOpacity>
        )}
      </Section>

      {/* ── Account ───────────────────────────────────────────── */}
      {state.status === 'authenticated' && (
        <Section title="Account">
          <InfoRow label="Signed in as" value={state.user.email} />
          <TouchableOpacity style={[styles.row, styles.pressable]} onPress={() => Linking.openURL(WEB_APP.url)} accessibilityRole="link" accessibilityLabel={`Web app, ${WEB_APP.host}`}>
            <Text style={styles.rowLabel}>Also on the web</Text>
            <Text style={styles.infoValue}>{WEB_APP.host}  {'\u203a'}</Text>
          </TouchableOpacity>
          <View style={styles.row}>
            <Text style={styles.noteText}>{SYNC_NOTE}</Text>
          </View>
          {passkeyAllowed && passkeys.map(pk => (
            <TouchableOpacity key={pk.id} style={[styles.row, styles.pressable]} onPress={() => openPasskey(pk)}
              accessibilityLabel={`Passkey ${pk.name || ''}, tap to rename or remove`}>
              <Text style={styles.rowLabel} numberOfLines={1}>
                {'\u{1F511} '}{pk.name || 'Passkey'}
              </Text>
              <Text style={styles.infoValue}>
                {pk.createdAt ? new Date(pk.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : ''}  {'\u270E'}
              </Text>
            </TouchableOpacity>
          ))}
          <Modal supportedOrientations={MODAL_ORIENTATIONS} visible={editingPk != null} transparent animationType="fade" onRequestClose={() => setEditingPk(null)}>
            <Pressable style={styles.dropdownBackdrop} onPress={() => setEditingPk(null)} accessibilityLabel="Close">
              <Pressable style={styles.dropdownMenu} onPress={() => {}}>
                <TextInput
                  style={styles.textInput}
                  value={pkNameDraft}
                  onChangeText={setPkNameDraft}
                  placeholder="Passkey name"
                  maxLength={60}
                  autoFocus
                  returnKeyType="done"
                  onSubmitEditing={() => void savePasskeyName()}
                  accessibilityLabel="Passkey name"
                />
                <TouchableOpacity
                  style={[styles.dropdownItem, !pkNameDraft.trim() && { opacity: 0.4 }]}
                  onPress={() => void savePasskeyName()}
                  disabled={!pkNameDraft.trim()}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: !pkNameDraft.trim() }}
                >
                  <Text style={styles.dropdownItemText}>Save name</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.dropdownItem}
                  onPress={() => { const pk = editingPk; setEditingPk(null); if (pk) handleDeletePasskey(pk) }}
                  accessibilityRole="button"
                >
                  <Text style={[styles.dropdownItemText, { color: theme.statusDanger }]}>Remove passkey</Text>
                </TouchableOpacity>
              </Pressable>
            </Pressable>
          </Modal>
          {passkeyAllowed && (
            <TouchableOpacity style={[styles.row, styles.pressable]} onPress={handleRegisterPasskey}>
              <Text style={styles.rowLabel}>Add a passkey for this device</Text>
            </TouchableOpacity>
          )}
          {assistantUrl && (
            <>
              <TouchableOpacity style={[styles.row, styles.pressable]} onPress={() => setAssistantHelpOpen(true)}>
                <Text style={styles.rowLabel}>Use your AI assistant</Text>
                <Text style={styles.infoValue}>{'\u203a'}</Text>
              </TouchableOpacity>
              <AssistantHelpModal visible={assistantHelpOpen} topic="general" mcpUrl={assistantUrl} onClose={() => setAssistantHelpOpen(false)} />
              <TouchableOpacity style={[styles.row, styles.pressable]} onPress={() => setAssistantsOpen(true)} accessibilityRole="button">
                <Text style={styles.rowLabel}>Connected AI assistants</Text>
                <Text style={styles.infoValue}>{'\u203a'}</Text>
              </TouchableOpacity>
              <ConnectedAssistantsModal visible={assistantsOpen} onClose={() => setAssistantsOpen(false)} />
            </>
          )}
          <TouchableOpacity style={[styles.row, styles.pressable]} onPress={handleSignOut} disabled={signingOut}>
            <Text style={[styles.rowLabel, { color: theme.statusDanger }]}>{signingOut ? 'Signing out\u2026' : 'Sign out'}</Text>
          </TouchableOpacity>
          {deleteSent ? (
            <View style={styles.row}>
              <Text style={[styles.rowLabel, { color: theme.textMuted, flex: 1 }]}>
                Check {state.user.email} for a link to confirm deletion. Expires in 24 hours.
              </Text>
            </View>
          ) : (
            <TouchableOpacity
              style={[styles.row, styles.pressable]}
              onPress={handleDeleteAccount}
              disabled={deleteBusy}
            >
              <Text style={[styles.rowLabel, { color: theme.statusDanger }]}>
                {deleteBusy ? 'Sending\u2026' : 'Delete account and all data'}
              </Text>
            </TouchableOpacity>
          )}
        </Section>
      )}

    </ScrollView>
    </>
  )
}

// QNH stepper range, 1 hPa steps, covers extreme-low to extreme-high real-world settings.
const QNH_OPTIONS: number[] = Array.from({ length: 101 }, (_, i) => 950 + i)

function varioStatusLabel(status: string): string {
  switch (status) {
    case 'connected':    return 'Connected'
    case 'connecting':   return 'Connecting\u2026'
    case 'scanning':     return 'Scanning\u2026'
    case 'disconnected': return 'Disconnected'
    case 'error':        return 'Connection error'
    case 'permission-denied': return 'Bluetooth permission denied'
    default:             return 'Not connected'
  }
}

function formatVarioDeviceStatus(state: VarioState): string {
  const parts = [`\u{1f50b}${Math.round(state.batteryPercent)}%`]
  if (state.batteryVolts != null) parts.push(`${state.batteryVolts.toFixed(1)}V`)
  parts.push(`${Math.round(state.temperatureC)}\u00b0C`)
  parts.push(`${(state.pressurePa / 100).toFixed(1)}hPa`)
  return parts.join('  ')
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

// Countries the server serves (useCountries), as a dropdown: one active
// country at a time (MAX_SELECTED_COUNTRIES). Scopes all per-country data
// (map, lookups, offline download, regional NOTAMs).
function CountriesSection() {
  const styles = useThemedStyles(makeStyles)
  const scaledTheme = useScaledTheme()
  const { available, selected, setSelected, chosen } = useCountries()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<string[]>([])
  // Changing country reloads the map screen and its data: never in flight.
  const inFlight = useFlightActive()
  // A flight started while the card was open: close it, Done must not reload the map in flight.
  useEffect(() => { if (open && inFlight) setOpen(false) }, [open, inFlight])
  if (!available || available.length === 0) {
    return (
      <View style={styles.row}>
        <Text style={styles.infoValue}>{available ? 'No countries available' : 'Country list not loaded yet'}</Text>
      </View>
    )
  }
  // Picks are collected in `draft` and applied on Done, so the map reloads once, not on every tick.
  const names = selected.map(code => available.find(c => c.code === code)?.name ?? code.toUpperCase()).join(', ')
  // Always saved, even when unchanged: Done is the explicit choice that ends the first-run question.
  const apply = (codes: string[]) => { setOpen(false); if (!inFlight && codes.length > 0) setSelected(codes) }
  return (
    <>
      <TouchableOpacity
        style={[styles.row, inFlight && { opacity: 0.4 }]}
        disabled={inFlight}
        onPress={() => { setDraft(selected); setOpen(true) }}
        accessibilityRole="button"
        accessibilityLabel={`${HOME_COUNTRY_TITLE}: ${names || 'none'}`}
        accessibilityHint={inFlight ? 'Not available during flight' : 'Opens the country list'}
      >
        <Text style={styles.rowLabel}>{HOME_COUNTRY_TITLE}</Text>
        <Text style={styles.dropdownValue}>{names || 'Select'}{'  \u25BE'}</Text>
      </TouchableOpacity>
      <Text style={[styles.optionalWithout, { paddingHorizontal: 12 }]}>{HOME_COUNTRY_HELP_NATIVE}{chosen ? '' : ` ${HOME_COUNTRY_AUTO_NOTE}`}</Text>
      {inFlight && <Text style={styles.infoValue}>Not available during flight</Text>}
      <TouchableOpacity
        style={styles.row}
        onPress={() => { Linking.openURL(COUNTRY_TESTER.mailto).catch(() => Alert.alert('Become a tester', COUNTRY_TESTER.fallback)) }}
        accessibilityRole="link"
        accessibilityLabel={`${COUNTRY_TESTER.question} ${COUNTRY_TESTER.action}`}
      >
        <Text style={styles.noteText}>{COUNTRY_TESTER.question}{'\n'}<Text style={{ color: scaledTheme.accentBlue }}>{COUNTRY_TESTER.action}</Text>.</Text>
      </TouchableOpacity>
      <Modal supportedOrientations={MODAL_ORIENTATIONS} visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        {/* Same card as the first-run question. Tapping outside cancels; Done applies. */}
        <Pressable style={styles.countryBackdrop} onPress={() => setOpen(false)} accessible={false}>
          {/* Neither wrapper is an accessibility element: the rows and buttons inside stay reachable one by one. */}
          <Pressable style={styles.countryCardWrap} onPress={() => {}} accessible={false}>
            <CountryCard
              testID="country-settings"
              title={HOME_COUNTRY_TITLE}
              body={HOME_COUNTRY_HELP_NATIVE}
              countries={available}
              selected={draft}
              suggested={suggestedCountry(available, deviceLocaleTag())}
              onChange={setDraft}
              primaryLabel="Done"
              onPrimary={() => apply(draft)}
              secondaryLabel="Cancel"
              onSecondary={() => setOpen(false)}
            />
          </Pressable>
        </Pressable>
      </Modal>
    </>
  )
}

/**
 * Home airfield: a row that opens a search of the published aerodrome index. Choosing one also makes its country the
 * home country (the setting above); Clear removes the airfield only. Not in flight (the country change reloads the map).
 */
function HomeAirfieldSection() {
  const styles = useThemedStyles(makeStyles)
  const { settings, update } = useSettingsContext()
  const { available, selected, setSelected } = useCountries()
  const inFlight = useFlightActive()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState<SearchEntry[] | null>(null)
  const [loading, setLoading] = useState(false)
  useEffect(() => { if (open && inFlight) setOpen(false) }, [open, inFlight])
  const requested = useRef(false)
  useEffect(() => {
    if (!open || requested.current) return
    requested.current = true
    setLoading(true)
    ;(async () => {
      try {
        // the published search index, else the aerodromes files of the served countries (a deployment without the index)
        const url = await tileFileUrlReady(SEARCH_INDEX_FILE)
        let entries = searchIndexPublished() ? await loadSearchIndex(url) : null
        if (!entries) {
          const lists = await Promise.all(getServedCountries().map(cc =>
            loadCountryGeoJson(cc, 'aerodromes').then(fc => aerodromeEntriesOfFile(cc, fc as never)).catch(() => [] as SearchEntry[])))
          const all = lists.flat()
          entries = all.length > 0 ? all : null
        }
        setIndex(entries)
        if (!entries) requested.current = false
      } catch { requested.current = false } finally { setLoading(false) }
    })()
  }, [open])
  const results = useMemo(() => (index ? searchAerodromes(index, query) : []), [index, query])
  const home = settings.homeAirfield
  const choose = (e: SearchEntry) => {
    setOpen(false); setQuery('')
    void update({ homeAirfield: e.id.toUpperCase() })
    // the airfield's country is where the pilot flies: the home country follows (changed on its own afterwards if wanted)
    if (available?.some(c => c.code === e.cc) && !selected.includes(e.cc)) setSelected([e.cc])
  }
  return (
    <>
      <TouchableOpacity
        style={[styles.row, inFlight && { opacity: 0.4 }]}
        disabled={inFlight}
        onPress={() => { setQuery(''); setOpen(true) }}
        accessibilityRole="button"
        accessibilityLabel={`${HOME_AIRFIELD_TITLE}: ${home || HOME_AIRFIELD_NONE}`}
        accessibilityHint={inFlight ? 'Not available during flight' : 'Opens the airfield search'}
        testID="home-airfield-row"
      >
        <Text style={styles.rowLabel}>{HOME_AIRFIELD_TITLE}</Text>
        <Text style={styles.dropdownValue}>{home || HOME_AIRFIELD_NONE}{'  \u25BE'}</Text>
      </TouchableOpacity>
      <Text style={[styles.optionalWithout, { paddingHorizontal: 12 }]}>{HOME_AIRFIELD_HELP}</Text>
      <Modal supportedOrientations={MODAL_ORIENTATIONS} visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        {/* near the top: the results stay above the on-screen keyboard */}
        <Pressable style={[styles.countryBackdrop, { justifyContent: 'flex-start', paddingTop: theme.space6 }]} onPress={() => setOpen(false)} accessible={false}>
          <Pressable style={[styles.countryCardWrap, { alignItems: 'stretch' }]} onPress={() => {}} accessible={false}>
            <View style={styles.airfieldCard}>
              <Text style={styles.airfieldTitle}>{HOME_AIRFIELD_TITLE}</Text>
              <ClearableTextInput
                style={styles.airfieldInput}
                value={query}
                onChangeText={setQuery}
                placeholder={HOME_AIRFIELD_SEARCH_PLACEHOLDER}
                placeholderTextColor={theme.textMuted}
                autoFocus
                autoCapitalize="characters"
                autoCorrect={false}
                testID="home-airfield-search"
              />
              {loading && <Text style={styles.optionalWithout}>Loading the airfield list…</Text>}
              {!loading && !index && <Text style={styles.optionalWithout}>The airfield list is not available now (needs a connection once).</Text>}
              {/* handled taps: a tap on a result works while the keyboard is open (else the first tap only closes it) */}
              <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 320 }}>
                {results.map(e => (
                  <TouchableOpacity key={`${e.cc}-${e.id}`} style={styles.dropdownItem} onPress={() => choose(e)} accessibilityRole="button" accessibilityLabel={`${e.id}, ${nameForQuery(e.id, e.name, query)}`}>
                    <Text style={styles.dropdownItemText}>{e.id}  {nameForQuery(e.id, e.name, query)}  ·  {e.cc.toUpperCase()}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
              {!!query && index && results.length === 0 && <Text style={styles.optionalWithout}>No aerodrome matches.</Text>}
              <View style={styles.airfieldActions}>
                {!!home && (
                  <TouchableOpacity onPress={() => { setOpen(false); void update({ homeAirfield: '' }) }} accessibilityRole="button">
                    <Text style={[styles.dropdownItemText, { color: theme.statusDanger }]}>Clear home airfield</Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity onPress={() => setOpen(false)} accessibilityRole="button">
                  <Text style={styles.dropdownItemText}>Cancel</Text>
                </TouchableOpacity>
              </View>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  )
}

/**
 * Settings group. `collapsible` ones start closed and look like a tappable row
 * (card with the title and a chevron), the same pattern as the other rows that
 * open something; opened, the chevron points down and the content follows
 * inside the same card. (React Native has no accordion component.)
 */
function Section({ title, children, collapsible = false }: { title: string; children: React.ReactNode; collapsible?: boolean }) {
  const sectionStyles = useThemedStyles(makeSectionStyles)
  const [open, setOpen] = useState(!collapsible)
  if (!collapsible) {
    return (
      <View style={sectionStyles.container}>
        <Text style={sectionStyles.title}>{title.toUpperCase()}</Text>
        <View style={sectionStyles.card}>{children}</View>
      </View>
    )
  }
  return (
    <View style={sectionStyles.container}>
      <View style={sectionStyles.card}>
        <TouchableOpacity
          style={[sectionStyles.headerRow, open && sectionStyles.headerRowOpen]}
          onPress={() => setOpen(o => !o)}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={title}
        >
          <Text style={sectionStyles.headerTitle}>{title}</Text>
          <AppIcon name={open ? 'chevronDown' : 'chevronRight'} size={18} color={theme.textMuted} />
        </TouchableOpacity>
        {open && children}
      </View>
    </View>
  )
}

/** Alert / Info / Ignore picker for one airspace category. */
function RowLevel({
  label, canIgnore, value, onChange,
}: { label: string; canIgnore: boolean; value: AlertLevel; onChange: (v: AlertLevel) => void }) {
  const styles = useThemedStyles(makeStyles)
  const options: { value: AlertLevel; label: string }[] = [
    { value: 'alert', label: 'Alert' },
    { value: 'info', label: 'Info' },
    ...(canIgnore ? [{ value: 'ignore' as AlertLevel, label: 'Ignore' }] : []),
  ]
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <View style={styles.segmented}>
        {options.map(o => (
          <TouchableOpacity
            key={o.value}
            style={[styles.seg, value === o.value && styles.segActive]}
            onPress={() => onChange(o.value)}
          >
            <Text style={[styles.segText, value === o.value && styles.segTextActive]}>{o.label}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  )
}

function RowToggle({
  label, left, right, value, onToggle,
}: { label: string; left: string; right: string; value: boolean; onToggle: (v: boolean) => void }) {
  const styles = useThemedStyles(makeStyles)
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <View style={styles.segmented}>
        <TouchableOpacity
          style={[styles.seg, !value && styles.segActive]}
          onPress={() => onToggle(false)}
        >
          <Text style={[styles.segText, !value && styles.segTextActive]}>{left}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.seg, value && styles.segActive]}
          onPress={() => onToggle(true)}
        >
          <Text style={[styles.segText, value && styles.segTextActive]}>{right}</Text>
        </TouchableOpacity>
      </View>
    </View>
  )
}

const THEME_OPTIONS: { value: ThemeName; label: string }[] = [
  { value: 'dark',          label: 'Dark'   },
  { value: 'light',         label: 'Light'  },
  { value: 'high-contrast', label: 'Hi-Con' },
]

const AUTO_FLY_OPTIONS: { value: AutoFlyMode; label: string }[] = [
  { value: 'off',  label: 'Off'  },
  { value: 'ask',  label: 'Ask'  },
  { value: 'auto', label: 'Auto' },
]

function RowAutoFly({
  value, onChange,
}: { value: AutoFlyMode; onChange: (v: AutoFlyMode) => void }) {
  const styles = useThemedStyles(makeStyles)
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>Auto flying mode</Text>
      <View style={styles.segmented}>
        {AUTO_FLY_OPTIONS.map(({ value: v, label }) => (
          <TouchableOpacity
            key={v}
            style={[styles.seg, value === v && styles.segActive]}
            onPress={() => onChange(v)}
            accessibilityLabel={`Auto flying mode ${label}`}
          >
            <Text style={[styles.segText, value === v && styles.segTextActive]}>{label}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  )
}

function RowParkTimeout({
  value, onChange,
}: { value: ParkTimeoutOption; onChange: (v: ParkTimeoutOption) => void }) {
  const styles = useThemedStyles(makeStyles)
  return (
    <View style={[styles.row, styles.rowStacked]}>
      <Text style={[styles.rowLabel, { flex: 0 }]}>Log split timeout</Text>
      <View style={[styles.segmented, styles.segmentedFull]}>
        {PARK_TIMEOUT_OPTIONS.map((v) => (
          <TouchableOpacity
            key={v}
            style={[styles.seg, styles.segFlex, value === v && styles.segActive]}
            onPress={() => onChange(v)}
            accessibilityLabel={`Log split timeout ${parkTimeoutLabel(v)}`}
          >
            <Text style={[styles.segText, value === v && styles.segTextActive]}>
              {v === 0 ? 'Leg' : `${v / 60}m`}
            </Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  )
}

function RowTheme({
  value, onChange,
}: { value: ThemeName; onChange: (v: ThemeName) => void }) {
  const styles = useThemedStyles(makeStyles)
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>Theme</Text>
      <View style={styles.segmented}>
        {THEME_OPTIONS.map(({ value: v, label }) => (
          <TouchableOpacity
            key={v}
            style={[styles.seg, value === v && styles.segActive]}
            onPress={() => onChange(v)}
          >
            <Text style={[styles.segText, value === v && styles.segTextActive]}>{label}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  )
}

function RowSlider({
  label, value, min, max, step, format, onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  format: (v: number) => string
  onChange: (v: number) => void
}) {
  const styles = useThemedStyles(makeStyles)
  const [live, setLive] = useState(value)
  useEffect(() => { setLive(value) }, [value])
  return (
    <View style={[styles.row, { flexDirection: 'column', alignItems: 'stretch' }]}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Text style={styles.rowLabel}>{label}</Text>
        <Text style={styles.rowLabel}>{format(live)}</Text>
      </View>
      <Slider
        minimumValue={min}
        maximumValue={max}
        step={step}
        value={value}
        onValueChange={setLive}
        onSlidingComplete={onChange}
        minimumTrackTintColor={theme.accentBlue}
        maximumTrackTintColor={theme.borderDefault}
        thumbTintColor={theme.accentBlue}
      />
    </View>
  )
}

function RowStep<T extends number>({
  label, value, options, format, onChange, disabled,
}: {
  label: string
  value: T
  options: T[]
  format: (v: T) => string
  onChange: (v: T) => void
  disabled?: boolean
}) {
  const styles     = useThemedStyles(makeStyles)
  const stepStyles = useThemedStyles(makeStepStyles)
  // Find the nearest option rather than assuming `value` is exactly present
  // in `options` (e.g. qnhHpa's non-integer 1013.25 default isn't in the
  // integer 950–1050 QNH_OPTIONS list) — indexOf(-1) previously made the
  // "prev" button jump straight to options[0] (950) on first tap.
  const idx = options.reduce(
    (best, opt, i) => Math.abs(opt - value) < Math.abs(options[best] - value) ? i : best,
    0,
  )
  const prev = () => onChange(options[Math.max(0, idx - 1)])
  const next = () => onChange(options[Math.min(options.length - 1, idx + 1)])
  return (
    <View style={[styles.row, disabled && stepStyles.rowDisabled]}>
      <Text style={styles.rowLabel}>{label}</Text>
      <View style={stepStyles.control}>
        <TouchableOpacity
          style={[stepStyles.btn, (idx === 0 || disabled) && stepStyles.btnDisabled]}
          onPress={prev} disabled={idx === 0 || disabled}
        >
          <Text style={stepStyles.arrow}>{'<'}</Text>
        </TouchableOpacity>
        <Text style={stepStyles.value}>{format(value)}</Text>
        <TouchableOpacity
          style={[stepStyles.btn, (idx === options.length - 1 || disabled) && stepStyles.btnDisabled]}
          onPress={next} disabled={idx === options.length - 1 || disabled}
        >
          <Text style={stepStyles.arrow}>{'>'}</Text>
        </TouchableOpacity>
      </View>
    </View>
  )
}

function makeStepStyles(theme: ScaledTheme) {
  return {
    rowDisabled: { opacity: 0.5 },
    control: {
      flexDirection: 'row' as const,
      alignItems:    'center' as const,
      gap:           theme.space1,
      borderWidth:   1,
      borderColor:   theme.borderDefault,
      borderRadius:  theme.radiusSm,
      overflow:      'hidden' as const,
    },
    btn: {
      paddingHorizontal: theme.space2,
      paddingVertical:   theme.space1,
      backgroundColor:   theme.surfaceOverlay,
    },
    btnDisabled: { opacity: 0.35 },
    arrow: {
      color:      theme.textSecondary,
      fontWeight: '700' as const,
      fontSize:   theme.textXs,
    },
    value: {
      color:      theme.textPrimary,
      fontSize:   theme.textXs,
      fontWeight: '600' as const,
      minWidth:   52,
      textAlign:  'center' as const,
    },
  }
}

const fmtDay = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' })

/** Aviation-data freshness: cycle + badge, validity window, last update,
 *  next cycle, and a plain-language note when it is not current. */
function AiracStatusRows({ data }: {
  data: { country: string | null; status: AiracDataStatus; updatedMs: number | null; updatedIsPublish: boolean } | null
}) {
  const styles = useThemedStyles(makeStyles)
  if (!data) return <InfoRow label="Aviation data" value="OFM (checking…)" />
  const { status: st } = data
  const badge = st.state === 'current' ? { text: 'Current', color: theme.statusOk }
    : st.state === 'outdated' ? { text: 'Outdated', color: theme.statusDanger }
    : { text: 'Unknown', color: theme.statusWarn }
  return (
    <>
      <View style={styles.row}>
        <Text style={styles.rowLabel}>Aviation data{data.country ? ` (${data.country.toUpperCase()})` : ''}</Text>
        <Text style={[styles.rowValue, styles.infoValue]}>{st.cycle ? `OFM AIRAC ${st.cycle}` : 'OFM'}</Text>
        <Text style={[styles.statusBadge, { color: badge.color, borderColor: badge.color }]}>{badge.text}</Text>
      </View>
      {st.validFromMs != null && st.validToMs != null && (
        <InfoRow label="Valid" value={`${fmtDay(st.validFromMs)} – ${fmtDay(st.validToMs - 86_400_000)}`} />
      )}
      {data.updatedMs != null && (
        <InfoRow label={data.updatedIsPublish ? 'Last published' : 'Last update'} value={relativeTime(data.updatedMs)} />
      )}
      <InfoRow label="Next AIRAC" value={`${st.nextCycle} · ${fmtDay(st.nextEffectiveMs)} (${relativeTime(st.nextEffectiveMs)})`} />
      {st.state !== 'current' && (
        <View style={styles.warningBox}>
          <Text style={styles.warningText}>
            {st.state === 'outdated'
              ? `AIRAC ${st.inForceCycle} has been in force since ${fmtDay(st.inForceSinceMs)}. Airspace shown may be superseded; check current AIP/NOTAM before flight.`
              : 'The data server does not report an AIRAC cycle for this airspace data, so its currency cannot be confirmed. Check current AIP/NOTAM before flight.'}
          </Text>
        </View>
      )}
    </>
  )
}

/** Whether GPS altitudes are geoid-corrected, and whether that was verified
 *  on the ground (@open-vfr/shared/gpsAltitudeReference). Tap for details. */
function GpsAltitudeReferenceRow() {
  const [st, setSt] = useState(gpsAltitudeReferenceStatus)
  useEffect(() => subscribeGpsAltitudeReference(() => setSt(gpsAltitudeReferenceStatus())), [])
  const d = describeGpsAltitudeReference(st, (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }), 'device')
  return (
    <TouchableOpacity onPress={() => Alert.alert('GPS altitude', d.detail)}>
      <InfoRow label="GPS altitude" value={`${d.mismatch ? '\u26a0 ' : ''}${d.value} \u203a`} wrap />
    </TouchableOpacity>
  )
}

const VOICE_LEVELS: { value: VoiceLevel; label: string }[] = [
  { value: 'red', label: 'Red' },
  { value: 'red-yellow', label: 'Red+yellow' },
  { value: 'tones', label: 'Tones' },
]

/**
 * Voice alerts: opt-in, spoken while flying (see hooks/useVoiceAlerts.ts).
 * The voice list is read only once voice alerts are on or "Test voice" was
 * pressed: reading it starts the speech engine, which a Settings visit with
 * voice alerts off should not do. "Test voice" plays a sample in the current
 * voice so the pilot can check the headset before departure.
 */
function VoiceAlertsSection({
  enabled, advisories, voiceId, level, update,
}: {
  enabled: boolean
  advisories: boolean
  voiceId: string
  level: VoiceLevel
  update: (patch: { voiceAlerts?: boolean; voiceAdvisories?: boolean; voiceId?: string; voiceLevel?: VoiceLevel }) => void
}) {
  const styles = useThemedStyles(makeStyles)
  const [voices, setVoices] = useState<VoiceInfo[] | null>(null)
  const [tested, setTested] = useState(false)
  const wantVoices = enabled || tested
  useEffect(() => {
    if (!wantVoices || voices != null) return
    let alive = true
    listVoices().then(v => { if (alive) setVoices(v) })
    return () => { alive = false }
  }, [wantVoices, voices])
  if (!voiceAvailable) {
    return (
      <Section title="Voice alerts" collapsible>
        <InfoRow label="Voice alerts" value="Needs an app update" />
      </Section>
    )
  }
  // Index 0 = automatic (the best English voice), then the device's voices.
  const list = voices ?? []
  const idx = Math.max(0, list.findIndex(v => v.id === voiceId) + 1)
  const options = Array.from({ length: list.length + 1 }, (_, i) => i)
  // Android engine ids ("en-us-x-tpd-local") are codes, not names: show "English (US) voice 2" instead.
  const REGIONS: Record<string, string> = { US: 'US', GB: 'UK', AU: 'Australia', IN: 'India', CA: 'Canada', IE: 'Ireland', ZA: 'South Africa', NZ: 'New Zealand' }
  const label = (i: number) => {
    const v = list[i - 1]
    if (!v) return 'Automatic'
    const hq = v.quality === 'high' ? ' HQ' : ''
    if (/^[a-z]{2,3}[-_][a-z]{2}-x-/i.test(v.name) || v.name === v.id) {
      const region = v.language.split(/[-_]/)[1]?.toUpperCase() ?? ''
      const n = list.slice(0, i).filter(x => x.language === v.language).length
      return `English${region ? ` (${REGIONS[region] ?? region})` : ''} voice ${n}${hq}`
    }
    return `${v.name.length > 22 ? `${v.name.slice(0, 21)}\u2026` : v.name} (${v.language}${hq})`
  }
  return (
    <Section title="Voice alerts" collapsible>
      <RowToggle
        label="Speak alerts in flight"
        left="Off" right="On"
        value={enabled}
        onToggle={v => update({ voiceAlerts: v })}
      />
      <View style={styles.row}>
        <Text style={styles.rowLabel}>Speak</Text>
        <View style={styles.segmented}>
          {VOICE_LEVELS.map(({ value: v, label: l }) => (
            <TouchableOpacity key={v} style={[styles.seg, level === v && styles.segActive]} onPress={() => update({ voiceLevel: v })}>
              <Text style={[styles.segText, level === v && styles.segTextActive]}>{l}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>
      <RowToggle
        label="Also advisories"
        left="Off" right="On"
        value={advisories}
        onToggle={v => update({ voiceAdvisories: v })}
      />
      {voices != null && voices.length === 0 ? (
        <InfoRow label="Voice" value="No English voice installed: tones only" wrap />
      ) : (
        <RowStep
          label="Voice"
          value={idx}
          options={options}
          format={label}
          onChange={i => update({ voiceId: list[i - 1]?.id ?? '' })}
        />
      )}
      <TouchableOpacity
        onPress={() => { setTested(true); setVoiceId(voiceId); speakSample('Restricted area ahead. Terrain, 300 feet below.') }}
        accessibilityLabel="Test voice"
      >
        <InfoRow label="Test voice" value={'Play \u203a'} />
      </TouchableOpacity>
    </Section>
  )
}

function InfoRow({ label, value, wrap }: { label: string; value: string; wrap?: boolean }) {
  const styles = useThemedStyles(makeStyles)
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, styles.infoValue, wrap && styles.infoValueWrap]} numberOfLines={wrap ? undefined : 1}>{value}</Text>
    </View>
  )
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------
function makeStyles(theme: ScaledTheme) {
 return {
  container: {
    flex:            1,
    backgroundColor: theme.surfaceBase,
  },
  content: {
    padding:       theme.space4,
    paddingBottom: theme.space5,
    gap:           theme.space4,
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
  dropdownValue: {
    color:    theme.textPrimary,
    fontSize: theme.textSm,
  },
  dropdownBackdrop: {
    flex:            1,
    justifyContent:  'center',
    alignItems:      'center',
    backgroundColor: 'rgba(0,0,0,0.4)',
    padding:         theme.space4,
  },
  dropdownMenu: {
    backgroundColor: theme.surfaceSheet,
    borderRadius:    theme.radiusLg,
    borderWidth:     1,
    borderColor:     theme.borderDefault,
    paddingVertical: theme.space2,
    minWidth:        220,
    maxHeight:       '70%',
  },
  countryBackdrop: {
    flex:            1,
    justifyContent:  'center',
    alignItems:      'center',
    backgroundColor: 'rgba(0,0,0,0.6)',
    padding:         theme.space4,
  },
  airfieldCard: {
    backgroundColor: theme.surfacePanel,
    borderRadius:    theme.radiusMd,
    borderWidth:     1,
    borderColor:     theme.borderSubtle,
    padding:         theme.space4,
    gap:             theme.space2,
  },
  airfieldTitle: { color: theme.textPrimary, fontSize: theme.textMd, fontWeight: '700' },
  airfieldInput: {
    color:             theme.textPrimary,
    backgroundColor:   theme.surfaceBase,
    borderRadius:      theme.radiusSm,
    paddingHorizontal: theme.space3,
    paddingVertical:   theme.space2,
    minHeight:         44,
    fontSize:          theme.textSm,
  },
  airfieldActions: { flexDirection: 'row', justifyContent: 'space-between', paddingTop: theme.space2 },
  countryCardWrap: {
    width:    '100%',
    maxWidth: 420,
    alignItems: 'center',
  },
  dropdownItem: {
    paddingVertical:   theme.space3,
    paddingHorizontal: theme.space4,
    minHeight:         44,
    justifyContent:    'center',
  },
  dropdownItemText: {
    color:    theme.textPrimary,
    fontSize: theme.textSm,
  },
  sectionHint: {
    color: theme.textMuted,
    fontSize: theme.textXs,
    paddingHorizontal: theme.space4,
    paddingBottom: theme.space2,
  },
  rowLabel: {
    color:    theme.textSecondary,
    fontSize: theme.textXs,
    flex:     1,
  },
  statusBadge: {
    marginLeft:        8,
    fontSize:          11,
    fontWeight:        '600',
    borderWidth:       1,
    borderRadius:      4,
    paddingHorizontal: 6,
    paddingVertical:   1,
    overflow:          'hidden',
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
  optionalWithout: {
    color:      theme.textMuted,
    fontSize:   theme.textXs,
    lineHeight: 16,
  },
  rowValue: {
    color:    theme.textPrimary,
    fontSize: theme.textXs,
    fontWeight: '500',
  },
  sponsorText: {
    flex:             1,
    gap:              1,
    marginHorizontal: theme.space3,
  },
  sponsorName: {
    color:      SPONSOR.color,
    fontSize:   theme.textSm,
    fontWeight: '600',
  },
  // Small explanatory line inside a card ("Become a tester" under the country picker, the sync note in Account): full width, left aligned.
  noteText: {
    color:    theme.textMuted,
    fontSize: theme.textXs,
    flex:     1,
  },
  infoValue: {
    color:    theme.textMuted,
    fontWeight: '400',
    maxWidth:   200,
    textAlign:  'right',
  },
  // Long values (the GPS altitude status) wrap onto several lines instead of
  // being cut off, and never take more than ~60% of the row on a small screen.
  infoValueWrap: {
    flexShrink: 1,
    maxWidth:   '60%',
  },
  deviceStatusValue: {
    fontSize: theme.textXs,
    maxWidth: 230,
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
  bleScanBox: {
    marginHorizontal: theme.space3,
    marginBottom:     theme.space2,
    padding:          theme.space2,
    borderRadius:     theme.radiusSm,
    borderWidth:      1,
    borderColor:      theme.borderDefault,
    backgroundColor:  theme.surfaceOverlay,
    gap:              theme.space1,
  },
  bleDeviceRow: {
    flexDirection:   'row',
    justifyContent:  'space-between',
    alignItems:      'center',
    paddingVertical: theme.space1,
    paddingHorizontal: theme.space1,
  },
  checkmark: {
    color:    theme.accentGreen,
    fontSize: theme.textSm,
  },
  textInput: {
    color:           theme.textPrimary,
    fontSize:        theme.textXs,
    borderWidth:     1,
    borderColor:     theme.borderDefault,
    borderRadius:    theme.radiusSm,
    paddingHorizontal: theme.space2,
    paddingVertical: theme.space1,
    minWidth:        80,
    textAlign:       'center',
    backgroundColor: theme.surfaceOverlay,
  },
  segmented: {
    flexDirection: 'row',
    borderWidth:   1,
    borderColor:   theme.borderDefault,
    borderRadius:  theme.radiusSm,
    overflow:      'hidden',
  },
  seg: {
    paddingHorizontal: theme.space2,
    paddingVertical:   theme.space1,
    backgroundColor:   theme.surfacePanel,
  },
  segActive: {
    backgroundColor: theme.accentBlue,
  },
  // Six options do not fit beside the label on a small phone: label on its own
  // line, the control full width below it with equal-width segments.
  rowStacked: {
    flexDirection:  'column',
    alignItems:     'stretch',
    justifyContent: 'center',
    gap:            theme.space2,
  },
  segmentedFull: {
    alignSelf: 'stretch',
  },
  segFlex: {
    flex:       1,
    alignItems: 'center',
  },
  segText: {
    color:    theme.textMuted,
    fontSize: theme.textXs,
    fontWeight: '600',
  },
  segTextActive: {
    color: '#fff',
  },
 } as const
}

function makeSectionStyles(theme: ScaledTheme) {
 return {
  container: {
    gap: theme.space1,
  },
  title: {
    color:     theme.textFaint,
    fontSize:  theme.textXs,
    fontWeight: '600' as const,
    letterSpacing: 0.8,
    paddingHorizontal: theme.space1,
    marginBottom: theme.space1,
  },
  headerRow: {
    flexDirection:     'row' as const,
    alignItems:        'center' as const,
    justifyContent:    'space-between' as const,
    paddingVertical:   theme.space3,
    paddingHorizontal: theme.space3,
    minHeight:         48,
  },
  headerRowOpen: {
    borderBottomWidth: 1,
    borderBottomColor: theme.borderSubtle,
  },
  headerTitle: {
    color:      theme.textPrimary,
    fontSize:   theme.textSm,
    fontWeight: '600' as const,
  },
  card: {
    backgroundColor: theme.surfacePanel,
    borderRadius:    theme.radiusMd,
    borderWidth:     1,
    borderColor:     theme.borderSubtle,
    overflow:        'hidden' as const,
  },
 }
}
