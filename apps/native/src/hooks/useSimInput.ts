/**
 * useSimInput — connects to a flight simulator and streams GpsPosition.
 *
 * ── Direct UDP ───────────────────────────────────────────────────────────────
 * Native listens directly on UDP 49002, so the common case needs no bridge
 * (browsers cannot open UDP sockets; the web app has no simulator input).
 *
 * ── Supported input sources ──────────────────────────────────────────────────
 *
 * Mode A — UDP broadcast (PRIMARY, no setup on PC required):
 *   X-Plane 11/12:   Settings → Network → "Broadcast to all mapping apps"
 *                    Broadcasts XGPS packets on UDP 49002 to the whole LAN.
 *   MSFS 2024:       Install a free XGPS-broadcast bridge add-on.
 *                    Broadcasts XGPS on UDP 49002 automatically.
 *   Packet format:   XGPSXPlane,<lon>,<lat>,<alt_m_msl>,<track_true_deg>,<speed_mps>
 *   The same broadcast carries the attitude, XATT<name>,<heading>,<pitch>,<roll>,...
 *   (@open-vfr/shared/attitude parseXatt), published as `simAttitude` for the
 *   attitude indicator.
 *   Just start the sim and tap "Connect via UDP" — no IP, no config.
 *
 * Mode B — WebSocket bridge (FALLBACK, for TCP NMEA sources):
 *   Run scripts/nmea-ws-bridge.mjs on the simulator PC.
 *   Enter the PC's LAN IP in the app: ws://192.168.1.xxx:5104
 *   Accepts both XGPS and NMEA ($GPRMC/$GPGGA) sentences.
 *   Use this when UDP broadcast is blocked by the router or when the
 *   only available source outputs TCP NMEA and needs the bridge as a relay.
 *
 * ── Future improvements ────────────────────────────────────────────────────
 * 1. SSE/WebSocket: see traffic polling note in useTraffic.ts.
 *
 * 2. GDL90 protocol (UDP 4000) — SkyEcho 2, iLevil, Sentry:
 *    These devices are common in European GA and broadcast real aircraft
 *    traffic + GPS position in GDL90 format on UDP 4000 via their own Wi-Fi.
 *    A Mode C could decode GDL90 messages (MSG ID 11 = ownship, ID 20 = traffic)
 *    to provide both GPS position and traffic without the OpenSky server.
 *
 * 3. FLARM (PowerFLARM, Air Connect dongle):
 *    Widely used in EU gliding and GA. FLARM broadcasts on its own network
 *    and sends NMEA + PFLAA/PFLAU sentences. A Bluetooth FLARM receiver would
 *    be mode D — React Native supports Bluetooth serial via react-native-bluetooth-serial.
 *
 * 4. Direct TCP NMEA (no bridge):
 *    react-native-tcp-socket can connect directly to X-Plane 12's built-in
 *    GPS TCP output or any other app exposing a TCP NMEA port, without any
 *    bridge script. Zero-setup alternative to Mode B for users who prefer
 *    TCP over WebSocket.
 *
 * 5. Dynon SkyView / Avidyne IFD:
 *    Both expose a Wi-Fi network and accept TCP connections for GPS + route sync.
 *    Would be Mode E/F in a future Connectivity settings screen.
 */

import { useState, useRef, useCallback, useEffect } from 'react'
import UdpSockets from 'react-native-udp'
import type { GpsPosition } from '../utils/gpsTypes'
import { createNmeaParser, parseXgps } from '../utils/simSentences'
import { parseXatt, ATTITUDE_DRAW_MIN_MS } from '@open-vfr/shared/attitude'
import { isValidWsUrl } from '../utils/wsUrl'
import { createValueStore, type ValueStore } from '../utils/valueStore'

/** Latest attitude from the simulator (null until it sends one, and again once the feed stops). */
export type SimAttitudeSample = { pitchDeg: number; rollDeg: number; atMs: number }

// ── Types ─────────────────────────────────────────────────────────────────────

export type SimMode = 'off' | 'udp' | 'ws'

export type SimStatus =
  | { mode: 'off'  }
  | { mode: 'udp';  port: number; receiving: boolean }
  | { mode: 'ws';   url: string  }
  | { mode: 'error'; message: string }

export type UseSimInputResult = {
  simStatus:   SimStatus
  simPosition: GpsPosition | null
  /** Simulator attitude, updated at most every ATTITUDE_DRAW_MIN_MS without a React render (only the instrument reads it). */
  simAttitude: ValueStore<SimAttitudeSample | null>
  /** Listen on UDP 49002 for X-Plane / MSFS XGPS broadcast. */
  startUdp:    () => void
  /** Connect to nmea-ws-bridge WebSocket. */
  startWs:     (url: string) => void
  stopSim:     () => void
}

const UDP_PORT = 49002
/** No packet for this long: the feed is gone (simulator stopped, Wi-Fi dropped) and the real GPS takes over again. */
const SIM_SILENCE_MS = 5_000
/** At most one published position per this many ms (bridges can send 10-20 Hz; a real fix is 1 Hz). */
const SIM_PUBLISH_MIN_MS = 500

// ── Hook ──────────────────────────────────────────────────────────────────────

export function useSimInput(): UseSimInputResult {
  const [simStatus,   setSimStatus]   = useState<SimStatus>({ mode: 'off' })
  const [simPosition, setSimPosition] = useState<GpsPosition | null>(null)
  const [simAttitude] = useState(() => createValueStore<SimAttitudeSample | null>(null))
  const lastAttitudeAtRef = useRef(0)

  const udpRef = useRef<ReturnType<typeof UdpSockets.createSocket> | null>(null)
  const wsRef  = useRef<WebSocket | null>(null)
  const modeRef = useRef<SimMode>('off')
  const lastPacketAtRef = useRef(0)
  const lastPublishAtRef = useRef(0)
  /** UDP: the first sender is the simulator; packets from any other host are ignored until the feed has been silent. */
  const udpSenderRef = useRef<string | null>(null)

  /** A position is published only when every number is finite (NaN would reach alerts, gauges and the log). */
  const publish = useCallback((pos: GpsPosition) => {
    if (![pos.lat, pos.lng, pos.altFt, pos.speedKts, pos.trackDeg].every(Number.isFinite)) return
    if (Math.abs(pos.lat) > 90 || Math.abs(pos.lng) > 180) return
    const now = Date.now()
    lastPacketAtRef.current = now
    if (now - lastPublishAtRef.current < SIM_PUBLISH_MIN_MS) return
    lastPublishAtRef.current = now
    setSimPosition(pos)
  }, [])

  // Silence watchdog, only while a feed is on: drop the stale position so real GPS is used again.
  const feedOn = simStatus.mode === 'udp' || simStatus.mode === 'ws'
  useEffect(() => {
    if (!feedOn) return
    const t = setInterval(() => {
      if (lastPacketAtRef.current === 0 || Date.now() - lastPacketAtRef.current < SIM_SILENCE_MS) return
      lastPacketAtRef.current = 0
      udpSenderRef.current = null
      setSimPosition(null)
      simAttitude.set(null)
      setSimStatus(prev => (prev.mode === 'udp' && prev.receiving) ? { ...prev, receiving: false } : prev)
    }, 1000)
    return () => clearInterval(t)
  }, [feedOn, simAttitude])

  // ── Cleanup ────────────────────────────────────────────────────────────────
  const stopSim = useCallback(() => {
    modeRef.current = 'off'
    lastPacketAtRef.current = 0
    udpSenderRef.current = null

    if (udpRef.current) {
      try { udpRef.current.close() } catch { /* ignore */ }
      udpRef.current = null
    }
    if (wsRef.current) {
      wsRef.current.onclose = null
      wsRef.current.close()
      wsRef.current = null
    }

    setSimStatus({ mode: 'off' })
    setSimPosition(null)
    simAttitude.set(null)
  }, [simAttitude])

  useEffect(() => () => { stopSim() }, [stopSim])

  // ── Sentence parsers (utils/simSentences): XGPS is stateless, NMEA keeps state per connection ──
  const parseNmeaRef = useRef(createNmeaParser())
  const parseNmea = useCallback((line: string) => parseNmeaRef.current(line), [])

  /** XATT line: true when it was one (handled, even if throttled). */
  // Simulators send attitude at frame rate: the throttle comes before parsing, so dropped packets cost nothing. Passed
  // on at the instrument's own redraw rate (faster ones would only be dropped there).
  const handleAttitude = useCallback((line: string): boolean => {
    if (!line.startsWith('XATT')) return false
    const now = Date.now()
    if (now - lastAttitudeAtRef.current < ATTITUDE_DRAW_MIN_MS) return true
    const att = parseXatt(line)
    if (!att) return true  // an attitude line, but unreadable: not a position either
    lastAttitudeAtRef.current = now
    simAttitude.set({ pitchDeg: att.pitchDeg, rollDeg: att.rollDeg, atMs: now })
    return true
  }, [simAttitude])

  // ── Mode A: UDP broadcast ─────────────────────────────────────────────────
  const startUdp = useCallback(() => {
    stopSim()
    modeRef.current = 'udp'
    parseNmeaRef.current = createNmeaParser()

    const socket = UdpSockets.createSocket({ type: 'udp4', reusePort: true })
    udpRef.current = socket

    // Flag: suppress async errors from addMembership (multicast join may fail
    // on some Android devices but broadcast reception still works once the
    // WifiManager.MulticastLock is acquired before the join attempt).
    let suppressNextError = false

    let pktCount = 0
    socket.on('message', (msg: Buffer, rinfo?: { address?: string; port?: number }) => {
      const text = msg.toString('utf8')
      // Pin to the first sender: any other host on the network must not be able to move the aircraft.
      const from = rinfo?.address ?? ''
      if (udpSenderRef.current !== null && from !== udpSenderRef.current) return
      pktCount++
      const verbose = pktCount === 1 || pktCount % 50 === 0
      if (verbose) console.log(`[sim/udp] #${pktCount} from ${rinfo?.address}:${rinfo?.port}, ${msg.length}B:`, text.slice(0, 120))

      if (modeRef.current === 'udp') {
        setSimStatus(prev => (prev.mode === 'udp' && !prev.receiving)
          ? { mode: 'udp', port: UDP_PORT, receiving: true }
          : prev)
      }

      for (const line of text.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed) continue
        // Attitude only from the pinned simulator (the first sender of a position).
        if (udpSenderRef.current === from && handleAttitude(trimmed)) continue

        const pos = parseXgps(trimmed) ?? parseNmea(trimmed)
        if (pos) {
          // The first sender that sends a position we can read is the simulator (a stray packet that never
          // parses cannot take the lock).
          if (udpSenderRef.current === null) udpSenderRef.current = from
          publish(pos)
          if (verbose) console.log('[sim/udp] parsed pos:', pos.lat, pos.lng)
        } else if (verbose) {
          console.log('[sim/udp] unparsed:', trimmed.slice(0, 60))
        }
      }
    })

    socket.on('error', (err: Error) => {
      if (suppressNextError) {
        suppressNextError = false
        console.warn('[sim/udp] multicast join error (ignored, broadcast still works):', err.message)
        return
      }
      console.warn('[sim/udp] error:', err.message)
      stopSim()
      setSimStatus({ mode: 'error', message: `UDP error: ${err.message}` })
    })

    socket.bind(UDP_PORT, '0.0.0.0', () => {
      try { socket.setBroadcast(true) } catch { /* ignore */ }
      // addMembership acquires Android WifiManager.MulticastLock — required for
      // the Wi-Fi driver to pass broadcast packets to the app (not just multicast).
      // 224.0.0.1 = All Systems group; the join itself may fail but the lock
      // acquisition is the side-effect we need.
      suppressNextError = true
      try { socket.addMembership('224.0.0.1') } catch { suppressNextError = false }
      console.log('[sim/udp] bound on 0.0.0.0:' + UDP_PORT)
      setSimStatus({ mode: 'udp', port: UDP_PORT, receiving: false })
    })
  }, [stopSim, parseNmea, publish, handleAttitude])

  // ── Mode B: WebSocket bridge ──────────────────────────────────────────────
  const startWs = useCallback((url: string) => {
    stopSim()
    modeRef.current = 'ws'
    parseNmeaRef.current = createNmeaParser()

    // React Native's Android WebSocket throws on an address it cannot parse, on a native thread (the app closes):
    // refuse it here, whatever the caller checked.
    if (!isValidWsUrl(url)) {
      modeRef.current = 'off'
      setSimStatus({ mode: 'error', message: `Invalid address: ${url}` })
      return
    }
    let ws: WebSocket
    try {
      ws = new WebSocket(url)
    } catch {
      setSimStatus({ mode: 'error', message: `Invalid URL: ${url}` })
      return
    }
    wsRef.current = ws

    ws.onopen  = () => setSimStatus({ mode: 'ws', url })

    ws.onmessage = (e) => {
      const text = typeof e.data === 'string' ? e.data : ''
      for (const line of text.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed) continue
        if (handleAttitude(trimmed)) continue
        const pos = parseXgps(trimmed) ?? parseNmea(trimmed)
        if (pos) publish(pos)
      }
    }

    ws.onerror = () => {
      if (modeRef.current !== 'ws') return
      stopSim()
      setSimStatus({ mode: 'error', message: `Could not connect to ${url}` })
    }

    ws.onclose = () => {
      if (modeRef.current !== 'ws') return
      stopSim()
      setSimStatus({ mode: 'error', message: `Disconnected from ${url}` })
    }
  }, [stopSim, parseNmea, publish, handleAttitude])

  return { simStatus, simPosition, simAttitude, startUdp, startWs, stopSim }
}
