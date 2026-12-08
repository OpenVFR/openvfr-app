/**
 * RouteLibrarySheet — save, load, rename, delete named routes.
 *
 * Integrates with useRouteSync for two-way cloud sync (PostgREST).
 * Local-first: all operations work offline; sync happens in background.
 */

import { suggestRouteName } from '@open-vfr/shared/suggestRouteName'
import React, { useState, useEffect, useCallback, useMemo } from 'react'
import {
  View, Text, TouchableOpacity, StyleSheet, TextInput,
  FlatList, ActivityIndicator, RefreshControl, Alert,
} from 'react-native'
import { AppIcon } from './AppIcon'
import * as Crypto from 'expo-crypto'
import * as FileSystem from 'expo-file-system'
import * as DocumentPicker from 'expo-document-picker'
import * as Sharing from 'expo-sharing'
import { routeToGpx, gpxToRoute } from '@open-vfr/shared/gpx'
import { isRouteDirty } from '@open-vfr/shared/routeDirty'
import { resolveSaveRouteId } from '@open-vfr/shared/resolveSaveRouteId'
import { routes as routeDb } from '../db'
import type { RouteDocType, LegOverride, AircraftProfileDocType } from '../types/db'
import type { RouteWaypoint } from '../utils/routeCalc'
import type { SyncStatus } from '@open-vfr/shared/cloudSync'
import { useSyncRejected } from '../sync/cloudSync'
import { SyncRefusedNote } from './SyncRefusedNote'
import { theme, useScaledTheme, useThemedStyles, type ScaledTheme } from '../styles/theme'
import { NativeSheet, useSheetMaxHeight } from './NativeSheet'
import { distanceNm } from '../utils/routeCalc'
import { assistantReviewLabel } from '@open-vfr/shared/types'
import { foldForSearch } from '@open-vfr/shared/searchFold'

interface Props {
  /** Current active route waypoints */
  waypoints:    RouteWaypoint[]
  legOverrides: LegOverride[]
  /** aircraft_profile id currently selected — saved with the route */
  aircraftId:   string
  /** All saved aircraft profiles — used only to resolve each saved route's
   *  stored aircraftId into a display badge (name/registration or
   *  "missing" if the profile has since been deleted). */
  aircraftProfiles?: AircraftProfileDocType[]
  /** Id of the saved route the working route was loaded from, or '' if untitled. */
  activeRouteId: string
  onActiveRouteIdChange: (id: string) => void
  syncState:    SyncStatus
  onLoad:       (route: RouteDocType) => void
  /** A route was created or edited locally (already saved). */
  onPush:       () => void
  onDelete:     (id: string) => void
  /** Pull-to-refresh — re-fetches from cloud (routes added/edited on another
   *  device or the web app while this session is already running), then
   *  reloads the local list. Optional — sheet still works standalone/offline
   *  without it. */
  onRefreshCloud?: () => Promise<void>
  /**
   * Controlled open state — when supplied (with onOpenChange), an external
   * trigger (e.g. PlanScreen's "⋯" overflow menu) drives visibility instead
   * of the sheet's own built-in folder-icon button. Falls back to internal
   * state when omitted, so existing standalone usage is unaffected.
   */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** Hide the built-in folder-icon trigger — set when an external trigger
   *  (overflow menu row) opens this sheet instead. */
  hideTrigger?: boolean
}

function totalNm(wps: RouteWaypoint[]): number {
  return wps.slice(0, -1).reduce((s, wp, i) => s + distanceNm(wp, wps[i + 1]), 0)
}

function fmtDate(ts: number): string {
  const d = new Date(ts)
  return `${d.getDate()} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getMonth()]} ${d.getFullYear()}`
}

export function RouteLibrarySheet({
  waypoints, legOverrides, aircraftId, aircraftProfiles = [],
  activeRouteId, onActiveRouteIdChange,
  syncState, onLoad, onPush, onDelete, onRefreshCloud,
  open: controlledOpen, onOpenChange, hideTrigger,
}: Props) {
  const scaledTheme = useScaledTheme()
  const styles = useThemedStyles(makeStyles)
  const sheetMaxH = useSheetMaxHeight()
  const refusedRoutes = useSyncRejected('user_routes')
  const [internalOpen, setInternalOpen] = useState(false)
  const open    = controlledOpen ?? internalOpen
  const setOpen = onOpenChange ?? setInternalOpen
  const [routes,   setRoutes]   = useState<RouteDocType[]>([])
  const [search,   setSearch]   = useState('')
  const [saving,   setSaving]   = useState(false)
  const [saveName, setSaveName] = useState('')
  const [saveAsOpen, setSaveAsOpen] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)  // route id
  const [renameTxt, setRenameTxt] = useState('')
  const [refreshing, setRefreshing] = useState(false)

  // The saved-route row the working route is currently linked to, if any —
  // undefined both for "never linked" and for "was linked but that row is
  // gone" (e.g. deleted from another device). Mirrors web's RouteLibrary.tsx.
  const linkedRoute = activeRouteId ? routes.find(r => r.id === activeRouteId) : undefined
  const dirty = isRouteDirty(
    { waypoints, legOverrides, aircraftId },
    linkedRoute ? { waypoints: linkedRoute.waypoints, legOverrides: linkedRoute.legOverrides ?? [], aircraftId: linkedRoute.aircraftId ?? '' } : undefined,
  )
  // A route an assistant wrote can be saved unchanged: that is the pilot's review.
  const canSave = dirty || !!linkedRoute?.assistantReview

  // Transient "switched aircraft" confirmation — mirrors web's
  // RouteLibrary.tsx. Loading a route whose stored aircraft differs from
  // the one currently in use silently swaps the active profile and
  // recalculates fuel/W&B; this one-line confirmation makes that swap
  // visible instead of leaving it to happen unannounced.
  const [switchMsg, setSwitchMsg] = useState<string | null>(null)
  useEffect(() => {
    if (!switchMsg) return
    const id = setTimeout(() => setSwitchMsg(null), 5000)
    return () => clearTimeout(id)
  }, [switchMsg])

  const handleRefresh = useCallback(async () => {
    if (!onRefreshCloud) return
    setRefreshing(true)
    try { await onRefreshCloud() } finally { setRefreshing(false) }
  }, [onRefreshCloud])

  const loadRoutes = useCallback(() => {
    routeDb.getAll()
      .then(all => setRoutes(all.filter(r => r.id !== 'current').sort((a, b) => b.updatedAt - a.updatedAt)))
      .catch(() => {})
  }, [])

  // The search box shows with more than 5 routes; the filter applies only while it shows.
  const searchVisible = routes.length > 5
  const shownRoutes = useMemo(() => {
    const q = searchVisible ? foldForSearch(search.trim()) : ''
    return q ? routes.filter(r => foldForSearch(r.name).includes(q)) : routes
  }, [routes, search, searchVisible])
  // A fresh sheet starts unfiltered.
  useEffect(() => { if (!open) setSearch('') }, [open])

  useEffect(() => {
    if (open) loadRoutes()
  }, [open, loadRoutes])

  // Pull fresh data from the cloud the moment the sheet opens — don't make
  // the user discover the pull-to-refresh gesture to see a route saved
  // elsewhere (web app or another device) since this session started.
  useEffect(() => {
    if (open) void onRefreshCloud?.()
  }, [open, onRefreshCloud])

  // Reload when sync finishes
  useEffect(() => {
    if (syncState === 'idle' && open) loadRoutes()
  }, [syncState, open, loadRoutes])

  // ── Save current route (untitled route — creates or overwrites by name) ──
  // Suggested name: "<first waypoint> – <last waypoint>" (shared with web).
  const suggestedName = suggestRouteName(waypoints)

  const handleSave = async () => {
    const name = saveName.trim() || suggestedName || `Route ${new Date().toLocaleDateString()}`
    // Id-resolution decision shared with web (see @open-vfr/shared/resolveSaveRouteId)
    // -- matches an existing row by exact name, otherwise a fresh uuid.
    // Without this, every Save with an unchanged name inserted a brand new
    // UUID-keyed row instead of updating the one the user is looking at.
    // Confirmed live 2026-09-13: repeated Save clicks created multiple
    // synced duplicates visible on both native and web.
    const id = resolveSaveRouteId(undefined, name, routes, 'current') ?? Crypto.randomUUID()
    // Saving over a route an assistant wrote is the pilot's review of it: clear its mark (null is synced),
    // or other devices would keep showing "check before use".
    const matched = routes.find(r => r.id === id)
    const doc: RouteDocType = {
      id, name,
      waypoints:    waypoints,
      legOverrides: legOverrides,
      aircraftId,
      ...(matched?.assistantReview ? { assistantReview: null } : {}),
      updatedAt:    Date.now(),
    }
    await routeDb.upsert(doc)
    onPush()
    onActiveRouteIdChange(id)
    setSaveName('')
    setSaving(false)
    loadRoutes()
  }

  // ── Save current route in place (linked route — updates the same row) ────
  const handleSaveInPlace = async () => {
    if (!linkedRoute) return
    const doc: RouteDocType = {
      id: linkedRoute.id,
      name: linkedRoute.name,
      waypoints, legOverrides, aircraftId,
      // Saving is the pilot's review of a route an assistant wrote: clear the mark (null is synced).
      ...(linkedRoute.assistantReview ? { assistantReview: null } : {}),
      updatedAt: Date.now(),
    }
    await routeDb.upsert(doc)
    onPush()
    loadRoutes()
  }

  // ── Save As… (linked route — always creates a distinct new row, even if
  // the typed name happens to match the one being copied from) ─────────────
  const openSaveAs = () => {
    setSaveName(linkedRoute ? `${linkedRoute.name} (copy)` : `Route ${new Date().toLocaleDateString()}`)
    setSaveAsOpen(true)
  }

  const handleSaveAs = async () => {
    const name = saveName.trim() || suggestedName || `Route ${new Date().toLocaleDateString()}`
    const id = Crypto.randomUUID()
    const doc: RouteDocType = {
      id, name, waypoints, legOverrides, aircraftId,
      updatedAt: Date.now(),
    }
    await routeDb.upsert(doc)
    onPush()
    onActiveRouteIdChange(id)
    setSaveAsOpen(false)
    loadRoutes()
  }

  const handleLoad = (route: RouteDocType) => {
    onLoad(route)
    onActiveRouteIdChange(route.id)
    if (route.aircraftId && route.aircraftId !== aircraftId) {
      const p = aircraftProfiles.find(p => p.id === route.aircraftId)
      setSwitchMsg(p ? `Switched to ${p.registration.trim() || p.name}` : null)
    }
    setOpen(false)
  }

  const handleRename = async (id: string) => {
    const name = renameTxt.trim()
    if (!name) return
    const route = routes.find(r => r.id === id)
    if (!route) return
    const updated = { ...route, name, updatedAt: Date.now() }
    await routeDb.upsert(updated)
    onPush()
    setRenaming(null)
    loadRoutes()
  }

  const handleDelete = async (route: RouteDocType) => {
    await routeDb.delete(route.id)
    onDelete(route.id)
    // Unlink the working route if it was pointing at the row just deleted —
    // otherwise "Editing: <name>" would keep showing a name that no longer
    // resolves to anything, with no way to Save in place.
    if (route.id === activeRouteId) onActiveRouteIdChange('')
    loadRoutes()
  }

  const handleExportGpx = async (route: RouteDocType) => {
    try {
      const xml = routeToGpx(route.waypoints, route.name)
      const file = new FileSystem.File(FileSystem.Paths.cache, `${route.name.replace(/[^\w\- ]/g, '_')}.gpx`)
      if (file.exists) file.delete()
      file.create()
      file.writeSync(xml)
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(file.uri, { mimeType: 'application/gpx+xml', dialogTitle: 'Export route as GPX' })
      }
    } catch (e) {
      Alert.alert('Export failed', e instanceof Error ? e.message : String(e))
    }
  }

  const handleImportGpx = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({ type: ['application/gpx+xml', '*/*'], copyToCacheDirectory: true })
      if (res.canceled || !res.assets?.[0]) return
      const text = await new FileSystem.File(res.assets[0].uri).text()
      const { name, waypoints } = gpxToRoute(text)
      if (waypoints.length === 0) throw new Error('No waypoints found in GPX file')
      const doc: RouteDocType = {
        id: Crypto.randomUUID(),
        name,
        waypoints,
        legOverrides: waypoints.map(() => ({})),
        updatedAt: Date.now(),
      }
      await routeDb.upsert(doc)
      onPush()
      loadRoutes()
    } catch (e) {
      Alert.alert('Import failed', e instanceof Error ? e.message : String(e))
    }
  }

  const syncIcon = syncState === 'syncing' ? (
    <ActivityIndicator size={12} color={theme.accentBlue} />
  ) : syncState === 'error' ? (
    <AppIcon name="cloudOff" size={14} color={theme.statusDanger} />
  ) : syncState === 'offline' ? (
    <AppIcon name="cloudOff" size={14} color={theme.textFaint} />
  ) : (
    <AppIcon name="cloudDone" size={14} color={theme.statusOk} />
  )

  return (
    <>
      {!hideTrigger && (
        <TouchableOpacity style={styles.trigger} onPress={() => setOpen(true)}>
          <AppIcon name="folder" size={18} color={theme.textSecondary} />
        </TouchableOpacity>
      )}

      <NativeSheet
        isPresented={open}
        onDismiss={() => setOpen(false)}
        testID="route-library-sheet"
        scroll={false}
        header={(
          <View style={styles.header}>
            <Text style={styles.title}>Route Library</Text>
            <TouchableOpacity onPress={handleImportGpx} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }} style={{ marginRight: scaledTheme.space2 }}>
              <AppIcon name="download" size={16} color={theme.textSecondary} />
            </TouchableOpacity>
            <View style={styles.syncBadge}>
              {syncIcon}
              <Text style={styles.syncTxt}>
                {syncState === 'syncing' ? 'Syncing…'
                 : syncState === 'error'   ? 'Sync error'
                 : syncState === 'offline' ? 'Offline'
                 : 'Synced'}
              </Text>
            </View>
            <TouchableOpacity onPress={() => setOpen(false)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <AppIcon name="close" size={18} color={theme.textMuted} />
            </TouchableOpacity>
          </View>
        )}
      >

        {/* Save current route */}
        {waypoints.length >= 2 && (
          <View style={styles.saveSection}>
            {linkedRoute ? (
              <>
                <View style={styles.editingRow}>
                  <Text style={styles.editingLabel} numberOfLines={1}>
                    Editing: <Text style={styles.editingName}>{linkedRoute.name}</Text>
                    {dirty ? <Text style={styles.dirtyDot}> ●</Text> : null}
                  </Text>
                  <View style={styles.editingActions}>
                    <TouchableOpacity
                      style={[styles.editBtn, !canSave && styles.editBtnDisabled]}
                      onPress={handleSaveInPlace}
                      disabled={!canSave}
                    >
                      <Text style={[styles.editBtnTxt, !canSave && styles.editBtnTxtDisabled]}>Save</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.editBtn} onPress={openSaveAs}>
                      <Text style={styles.editBtnTxt}>Save As…</Text>
                    </TouchableOpacity>
                  </View>
                </View>
                {linkedRoute.assistantReview ? (
                  <Text style={styles.reviewNote}>
                    Check before use · {assistantReviewLabel(linkedRoute.assistantReview)}.{' '}
                    {dirty ? 'The map shows another version: load the saved route from the list to see it.' : 'Check every point, level and fuel stop, then Save.'}
                  </Text>
                ) : null}
                {saveAsOpen && (
                  <View style={styles.saveRow}>
                    <TextInput
                      style={styles.saveInput}
                      value={saveName}
                      onChangeText={setSaveName}
                      placeholder="New route name"
                      placeholderTextColor={theme.textFaint}
                      autoFocus
                      returnKeyType="done"
                      onSubmitEditing={handleSaveAs}
                    />
                    <TouchableOpacity style={styles.saveConfirm} onPress={handleSaveAs}>
                      <Text style={styles.saveConfirmTxt}>Save</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => setSaveAsOpen(false)}>
                      <AppIcon name="close" size={16} color={theme.textMuted} />
                    </TouchableOpacity>
                  </View>
                )}
              </>
            ) : !saving ? (
              <TouchableOpacity style={styles.saveBtn} onPress={() => { setSaveName(suggestedName); setSaving(true) }}>
                <AppIcon name="save" size={14} color={theme.accentBlue} />
                <Text style={styles.saveBtnTxt}>Save current route…</Text>
              </TouchableOpacity>
            ) : (
              <View style={styles.saveRow}>
                <TextInput
                  style={styles.saveInput}
                  value={saveName}
                  onChangeText={setSaveName}
                  placeholder="Route name"
                  placeholderTextColor={theme.textFaint}
                  autoFocus
                  returnKeyType="done"
                  onSubmitEditing={handleSave}
                />
                <TouchableOpacity style={styles.saveConfirm} onPress={handleSave}>
                  <Text style={styles.saveConfirmTxt}>Save</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => setSaving(false)}>
                  <AppIcon name="close" size={16} color={theme.textMuted} />
                </TouchableOpacity>
              </View>
            )}
          </View>
        )}

        {/* Transient "switched aircraft" confirmation */}
        {switchMsg && (
          <View style={styles.switchNote}>
            <AppIcon name="checkCircle" size={13} color={theme.accentBlue} />
            <Text style={styles.switchNoteTxt}>{switchMsg}</Text>
          </View>
        )}

        {/* Search (a long library) */}
        {searchVisible && (
          <TextInput
            style={styles.searchInput}
            value={search}
            onChangeText={setSearch}
            placeholder="Search routes"
            placeholderTextColor={theme.textFaint}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            accessibilityLabel="Search routes"
          />
        )}

        {/* Route list */}
        {routes.length === 0 ? (
          <View style={styles.empty}>
            <AppIcon name="map" size={32} color={theme.textFaint} />
            <Text style={styles.emptyTxt}>No saved routes</Text>
            <Text style={styles.emptyHint}>Save the current route to build your library.</Text>
          </View>
        ) : (
          <FlatList
            style={{ maxHeight: sheetMaxH - 260 }}
            data={shownRoutes}
            initialNumToRender={15}
            windowSize={7}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={<Text style={styles.emptyTxt}>No matches</Text>}
            keyExtractor={r => r.id}
            renderItem={({ item: route }) => {
              const dist = totalNm(route.waypoints)
              const isRenaming = renaming === route.id
              return (
                <View style={styles.routeRow}>
                  <TouchableOpacity style={styles.routeInfo} onPress={() => handleLoad(route)} testID="route-library-item">
                    {isRenaming ? (
                      <View style={styles.renameRow}>
                        <TextInput
                          style={styles.renameInput}
                          value={renameTxt}
                          onChangeText={setRenameTxt}
                          autoFocus
                          returnKeyType="done"
                          onSubmitEditing={() => handleRename(route.id)}
                        />
                        <TouchableOpacity onPress={() => handleRename(route.id)}>
                          <Text style={styles.renameSave}>Save</Text>
                        </TouchableOpacity>
                        <TouchableOpacity onPress={() => setRenaming(null)}>
                          <AppIcon name="close" size={14} color={theme.textMuted} />
                        </TouchableOpacity>
                      </View>
                    ) : (
                      <>
                        <Text style={styles.routeName} numberOfLines={1}>{route.name}</Text>
                        {route.assistantReview ? <Text style={styles.reviewNote}>Check before use · {assistantReviewLabel(route.assistantReview)}</Text> : null}
                        <Text style={styles.routeMeta}>
                          {route.waypoints.length} WP · {dist.toFixed(0)} NM · {fmtDate(route.updatedAt)}
                          {route.aircraftId ? (() => {
                            const p = aircraftProfiles.find(p => p.id === route.aircraftId)
                            // Not in this account or on this device: deleted, or made on another
                            // device and never synced there (that device's list says why).
                            return p
                              ? ` · ${p.registration.trim() || p.name}`
                              : ' · ⚠ aircraft not found'
                          })() : ''}
                        </Text>
                        <SyncRefusedNote row={refusedRoutes.get(route.id)} />
                      </>
                    )}
                  </TouchableOpacity>
                  {!isRenaming && (
                    <View style={styles.routeActions}>
                      <TouchableOpacity style={styles.actionBtn} onPress={() => handleExportGpx(route)}>
                        <AppIcon name="share" size={14} color={theme.textMuted} />
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={styles.actionBtn}
                        onPress={() => { setRenaming(route.id); setRenameTxt(route.name) }}
                      >
                        <AppIcon name="edit" size={14} color={theme.textMuted} />
                      </TouchableOpacity>
                      <TouchableOpacity style={styles.actionBtn} onPress={() => handleDelete(route)}>
                        <AppIcon name="trash" size={14} color={theme.statusDanger} />
                      </TouchableOpacity>
                    </View>
                  )}
                </View>
              )
            }}
            ItemSeparatorComponent={() => <View style={styles.sep} />}
            contentContainerStyle={{ paddingBottom: 24 }}
            refreshControl={onRefreshCloud ? (
              <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={theme.accentBlue} />
            ) : undefined}
          />
        )}
      </NativeSheet>
    </>
  )
}

function makeStyles(theme: ScaledTheme) {
 return {
  trigger: {
    width:           36,
    height:          36,
    borderRadius:    theme.radiusMd,
    backgroundColor: theme.surfacePanel,
    borderWidth:     1,
    borderColor:     theme.borderDefault,
    alignItems:      'center',
    justifyContent:  'center',
  },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: {
    backgroundColor:    theme.surfaceSheet,
    borderTopLeftRadius: 20, borderTopRightRadius: 20,
    borderTopWidth: 1, borderColor: theme.borderDefault,
    maxHeight: '75%',
  },
  handle: {
    width: 40, height: 4, borderRadius: 2,
    backgroundColor: theme.borderDefault,
    alignSelf: 'center', marginTop: 10, marginBottom: 4,
  },
  header: {
    flexDirection: 'row', alignItems: 'center', gap: theme.space2,
    paddingHorizontal: theme.space4, paddingVertical: theme.space2,
    borderBottomWidth: 1, borderBottomColor: theme.borderSubtle,
  },
  title:     { flex: 1, color: theme.textPrimary, fontSize: theme.textMd, fontWeight: '700' },
  syncBadge: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  syncTxt:   { color: theme.textFaint, fontSize: 10 },
  saveSection: {
    paddingHorizontal: theme.space4, paddingVertical: theme.space2,
    borderBottomWidth: 1, borderBottomColor: theme.borderSubtle,
  },
  saveBtn: { flexDirection: 'row', alignItems: 'center', gap: theme.space1, paddingVertical: 4 },
  saveBtnTxt: { color: theme.accentBlue, fontSize: theme.textSm },
  editingRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.space2,
  },
  editingLabel: { flex: 1, color: theme.textFaint, fontSize: theme.textXs },
  editingName: { color: theme.textPrimary, fontWeight: '500' },
  dirtyDot: { color: theme.accentBlue },
  editingActions: { flexDirection: 'row', gap: theme.space2, flexShrink: 0 },
  editBtn: {
    backgroundColor: theme.surfaceOverlay, borderWidth: 1, borderColor: theme.borderDefault,
    borderRadius: theme.radiusSm, paddingHorizontal: theme.space2, paddingVertical: 4,
  },
  editBtnDisabled: { opacity: 0.4 },
  editBtnTxt: { color: theme.accentBlue, fontSize: theme.textXs, fontWeight: '600' },
  editBtnTxtDisabled: { color: theme.textMuted },
  saveRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space2 },
  saveInput: {
    flex: 1, backgroundColor: theme.surfaceOverlay, borderWidth: 1,
    borderColor: theme.borderDefault, borderRadius: theme.radiusSm,
    paddingHorizontal: theme.space2, paddingVertical: 5,
    color: theme.textPrimary, fontSize: theme.textSm,
  },
  saveConfirm: {
    backgroundColor: theme.accentBlue, borderRadius: theme.radiusSm,
    paddingHorizontal: theme.space2, paddingVertical: 5,
  },
  saveConfirmTxt: { color: '#fff', fontSize: theme.textSm, fontWeight: '600' },
  searchInput: {
    color: theme.textPrimary, fontSize: theme.textSm,
    borderWidth: 1, borderColor: theme.borderDefault, borderRadius: theme.radiusSm,
    paddingHorizontal: theme.space2, paddingVertical: theme.space1, marginBottom: theme.space2,
  },
  empty: { padding: theme.space5, alignItems: 'center', gap: theme.space2 },
  emptyTxt:  { color: theme.textSecondary, fontSize: theme.textMd, fontWeight: '500' },
  emptyHint: { color: theme.textFaint, fontSize: theme.textXs, textAlign: 'center' },
  routeRow: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: theme.space4, paddingVertical: theme.space2,
  },
  routeInfo: { flex: 1 },
  routeName: { color: theme.textPrimary, fontSize: theme.textSm, fontWeight: '500' },
  routeMeta: { color: theme.textFaint, fontSize: theme.textXs, marginTop: 1 },
  switchNote: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    paddingHorizontal: theme.space4, paddingVertical: 5,
  },
  switchNoteTxt: { color: theme.accentBlue, fontSize: theme.textXs },
  routeActions: { flexDirection: 'row', gap: theme.space1 },
  actionBtn: { padding: theme.space2 },
  sep: { height: 1, backgroundColor: theme.borderSubtle, marginHorizontal: theme.space4 },
  renameRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space2 },
  reviewNote: { color: theme.statusWarn, fontSize: theme.textXs, fontWeight: '600', marginTop: 2 },
  renameInput: {
    flex: 1, backgroundColor: theme.surfaceOverlay, borderWidth: 1,
    borderColor: theme.accentBlue, borderRadius: theme.radiusSm,
    paddingHorizontal: theme.space2, paddingVertical: 4,
    color: theme.textPrimary, fontSize: theme.textSm,
  },
  renameSave: { color: theme.accentBlue, fontSize: theme.textXs, fontWeight: '600' },
} as const
}
