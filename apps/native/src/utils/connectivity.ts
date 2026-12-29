/**
 * Is the tile host reachable right now? For the map's offline status: in flight the connection comes and goes, and the
 * pilot must see when the map falls back to what is on the device.
 *
 * A HEAD of the tile manifest (no body) every PROBE_MS while the app is in the front and something listens (one shared
 * probe for all listeners). Two failures in a row before "offline", one success for "online", so a single slow answer
 * does not flicker the status. No native module (NetInfo would change the native fingerprint and the OTA updates):
 * reaching the tile host is also exactly what the map needs, which a "network connected" flag would not tell.
 */
import { AppState } from 'react-native'
import { useEffect, useState } from 'react'
import { TILE_BASE } from '../config'

const PROBE_MS = 30_000
const TIMEOUT_MS = 6_000
const FAILS_FOR_OFFLINE = 2

let _online: boolean | null = null
let _fails = 0
let _timer: ReturnType<typeof setTimeout> | null = null
let _appState: string | null | undefined = AppState.currentState
let _inFlight = false
const _listeners = new Set<(v: boolean | null) => void>()
const _onlineListeners = new Set<() => void>()

function set(v: boolean) {
  if (v === _online) return
  _online = v
  if (v) for (const l of _onlineListeners) l()
  for (const l of _listeners) l(v)
}

async function probe(): Promise<void> {
  if (_inFlight) return
  _inFlight = true
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    // Any HTTP answer means the host is reachable (a 404 of a self-hoster without a manifest included).
    await fetch(`${TILE_BASE}/manifest.json`, { method: 'HEAD', cache: 'no-store', signal: ctrl.signal })
    _fails = 0
    set(true)
  } catch {
    _fails++
    if (_fails >= FAILS_FOR_OFFLINE) set(false)
  } finally {
    clearTimeout(t)
    _inFlight = false
  }
}

function schedule() {
  if (_timer) clearTimeout(_timer)
  _timer = null
  if (_listeners.size === 0 || (_appState != null && _appState !== 'active')) return
  _timer = setTimeout(async () => { await probe(); schedule() }, _fails > 0 && _fails < FAILS_FOR_OFFLINE ? 5_000 : PROBE_MS)
}

AppState.addEventListener('change', (s) => {
  _appState = s
  if (s === 'active' && _listeners.size > 0) void probe().then(schedule)
  else schedule()
})

/** Called when the tile host can be reached (again). Starts no probing of its own: only while a component does. */
export function onTileHostOnline(listener: () => void): () => void {
  _onlineListeners.add(listener)
  return () => { _onlineListeners.delete(listener) }
}

/** True / false once known (null before the first answer, and while not enabled). Probes only while a component uses
 *  it with `enabled`. */
export function useTileHostOnline(enabled = true): boolean | null {
  const [v, setV] = useState(_online)
  useEffect(() => {
    if (!enabled) return
    _listeners.add(setV)
    setV(_online)
    if (_listeners.size === 1) void probe().then(schedule)
    return () => { _listeners.delete(setV); if (_listeners.size === 0) schedule() }
  }, [enabled])
  return enabled ? v : null
}
