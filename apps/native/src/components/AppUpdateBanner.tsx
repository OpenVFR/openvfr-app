/**
 * "Update ready" banner: a downloaded app update (expo-updates) that is not in use yet. The pilot restarts into it
 * ("Restart") or leaves it ("Later").
 *
 *  - Not for an urgent update: AppUpdateGate restarts into it by itself (a card would flash and vanish).
 *  - Android (canRestartInPlace false): no Restart button, the card asks to close and reopen the app, also for an urgent update.
 *  - Not for an update with the same version as the running code (appUpdates.isSameCodeAsRunning).
 *  - Never in flight (isFlightActive): nothing here may ask for attention while flying, and a restart then is refused anyway.
 *  - "Later" hides it until the next real return from the background (at least MIN_BACKGROUND_MS away: a dialog or picker is not a
 *    return, same rule as AppUpdateGate). The update is used from the next cold start whatever the pilot chooses.
 *  - It sits at the bottom, left of the map's control column (pointerEvents box-none), and covers nothing else.
 *  - A restart keeps the route in progress (saved on the device); its undo history is lost.
 * Mount only when updates are enabled (Updates.isEnabled).
 */
import React, { useEffect, useState } from 'react'
import { AppState, Text, TouchableOpacity, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import * as Updates from 'expo-updates'
import { useFlightActive } from '../utils/flightActive'
import { isSameCodeAsRunning, isUrgentUpdate } from '../appUpdates'
import { canRestartInPlace, REOPEN_TEXT } from '../utils/updateRestart'
import { theme } from '../styles/theme'

const MIN_BACKGROUND_MS = 5 * 1000

export function AppUpdateBanner() {
  const insets = useSafeAreaInsets()
  const { isUpdatePending, downloadedUpdate, isUpdateAvailable, availableUpdate } = Updates.useUpdates()
  const canRestart = canRestartInPlace()
  const flying = useFlightActive()
  const [later, setLater] = useState(false)
  const [restarting, setRestarting] = useState(false)

  // "Later" lasts until the next real return from the background.
  useEffect(() => {
    let backgroundSince: number | null = null
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'background') { backgroundSince ??= Date.now(); return }
      if (next !== 'active' || backgroundSince === null) return
      const away = Date.now() - backgroundSince
      backgroundSince = null
      if (away >= MIN_BACKGROUND_MS) setLater(false)
    })
    return () => sub.remove()
  }, [])

  // Not for an update with the code that already runs (a store build and its seeded update differ only in id).
  // An urgent update (and a roll back to the built-in bundle) is restarted into by AppUpdateGate at the next safe moment: no card, it would flash and vanish.
  // Where the app does not restart itself, the card shows for those too. A roll back is only reported as available, see AppUpdateGate.
  const rollbackFound = !canRestart && isUpdateAvailable && availableUpdate?.type === Updates.UpdateInfoType.ROLLBACK
  if (later || flying) return null
  if (!rollbackFound && (!isUpdatePending || isSameCodeAsRunning(downloadedUpdate) || (canRestart && isUrgentUpdate(downloadedUpdate)))) return null

  const restart = () => {
    setRestarting(true)
    Updates.reloadAsync().catch((e) => {
      setRestarting(false)
      console.warn('[appUpdates] restart failed:', e)
    })
  }

  return (
    <View
      pointerEvents="box-none"
      style={{ position: 'absolute', bottom: insets.bottom + 12, left: insets.left + 10, right: insets.right + 64, zIndex: 980, elevation: 980 }}
    >
      <View
        testID="app-update-banner"
        accessibilityRole="summary"
        style={{
          backgroundColor: theme.surfaceSheet, borderColor: theme.borderDefault, borderWidth: 1, borderLeftWidth: 4, borderLeftColor: '#38bdf8',
          borderRadius: 10, paddingVertical: 8, paddingHorizontal: 12, gap: 8,
        }}
      >
        <View>
          <Text style={{ color: theme.textPrimary, fontSize: 14, fontWeight: '600' }}>Update ready</Text>
          <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 2 }}>
            {canRestart ? 'Restart OpenVFR to use it.' : REOPEN_TEXT} Your route is kept.
          </Text>
        </View>
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
          <TouchableOpacity
            onPress={() => setLater(true)}
            disabled={restarting}
            accessibilityRole="button"
            accessibilityLabel="Later"
            style={{ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: theme.borderDefault }}
          >
            <Text style={{ color: theme.textSecondary, fontSize: 14, fontWeight: '600' }}>Later</Text>
          </TouchableOpacity>
          {canRestart && <TouchableOpacity
            onPress={restart}
            disabled={restarting}
            accessibilityRole="button"
            accessibilityLabel="Restart now"
            style={{ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8, backgroundColor: '#2563eb', opacity: restarting ? 0.6 : 1 }}
          >
            <Text style={{ color: '#ffffff', fontSize: 14, fontWeight: '700' }}>{restarting ? 'Restarting…' : 'Restart'}</Text>
          </TouchableOpacity>}
        </View>
      </View>
    </View>
  )
}
