/**
 * The 3D view screen (native): a full-screen modal with the WebView scene
 * (Scene3dDom) and native controls laid out for a tablet: one bar at the
 * bottom left with 48 dp touch targets, and a short note at the top. Mounted
 * only while open, so the WebView costs nothing behind the 2D map.
 *
 * - Planning with a route: play a preview of the route at its planned levels
 *   (no alerts, no flight log), its speed, stop.
 * - Flying: the camera follows the aircraft (Behind / Cockpit / High); a hand
 *   gesture pauses it until Follow.
 * - Always: height scale, back to 2D.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Modal, Text, TouchableOpacity, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { routePath3d, pointAlongPath } from '@open-vfr/shared/scene3d/pathMesh'
import type { CameraView3d } from '@open-vfr/shared/scene3d/camera3d'
import { countryArchiveFile, countryDatasetFile, countryDisplayTilesFile, getServedCountries } from '@open-vfr/shared/countryData'
import type { RouteWaypoint } from '@open-vfr/shared/routeCalc'
import type { LegOverride } from '@open-vfr/shared/types'
import type { FeatureCollection } from 'geojson'
import { tileFileUrl } from '../config'
import { useThemedStyles, type ScaledTheme } from '../styles/theme'
import { useStoreValue, type ValueStore } from '../utils/valueStore'
import type { GpsPosition } from '../utils/gpsTypes'
import Scene3dDom, { type Scene3dFiles, type Traffic3d } from './Scene3dDom'

const GLYPHS = 'https://cdn.jsdelivr.net/gh/protomaps/basemaps-assets@main/fonts/{fontstack}/{range}.pbf'
const SPRITE = 'https://cdn.jsdelivr.net/gh/protomaps/basemaps-assets@main/sprites/v4/light'
const VIEW_LABEL: Record<CameraView3d, string> = { chase: 'Behind', pilot: 'Cockpit', overview: 'High' }
const NEXT_VIEW: Record<CameraView3d, CameraView3d> = { chase: 'pilot', pilot: 'overview', overview: 'chase' }
const SPEEDS = [1, 5, 20] as const
/** Preview steps per second (each is one camera move in the WebView). */
const PREVIEW_HZ = 4
const NO_TRAFFIC: Traffic3d[] = []

export interface Scene3dScreenProps {
  visible: boolean
  onClose: () => void
  start: { lng: number; lat: number }
  waypoints: RouteWaypoint[]
  legOverrides: LegOverride[]
  defaultAltFt: number
  cruiseKts: number
  flying: boolean
  position: GpsPosition | null
  alerts: { name: string; lower: string; upper: string; inside: boolean }[]
  qnhHpa: number | null
  ceilingFt: number
  trafficStore: ValueStore<FeatureCollection>
}

/** Largest byte range a 3D read may ask for (PMTiles directories and tiles are far smaller). */
const MAX_RANGE = 4 * 1024 * 1024
/** Largest text file read for the 3D view (per-country airspace / aerodrome GeoJSON). */
const MAX_TEXT = 8 * 1024 * 1024

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/**
 * Byte range of a tile-host file for the WebView, as base64. HTTP Range only: an answer that is not 206 (a host that
 * sent the whole archive) is refused before its body is read, like the map's own HTTP guard (AGENTS.md).
 */
async function readRange(url: string, offset: number, length: number): Promise<string> {
  if (length > MAX_RANGE) throw new Error('range too large')
  const res = await fetch(url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` } })
  if (res.status !== 206) throw new Error(`range not honoured (${res.status})`)
  return toBase64(await res.arrayBuffer())
}

async function readText(url: string): Promise<string> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const len = Number(res.headers.get('content-length') ?? 0)
  if (len > MAX_TEXT) throw new Error('file too large for the 3D view')
  return res.text()
}

function filesFor(countries: readonly string[]): Scene3dFiles {
  const f: Scene3dFiles = { basemap: {}, hillshade: {}, airspace: {}, aerodromes: {}, obstacles: {}, landmarks: {} }
  for (const cc of countries) {
    f.basemap[cc] = tileFileUrl(countryArchiveFile(cc, 'basemap'))
    f.hillshade[cc] = tileFileUrl(countryArchiveFile(cc, 'hillshade'))
    f.airspace[cc] = tileFileUrl(countryDatasetFile(cc, 'airspace'))
    f.aerodromes[cc] = tileFileUrl(countryDatasetFile(cc, 'aerodromes'))
    f.obstacles[cc] = tileFileUrl(countryDisplayTilesFile(cc, 'obstacles'))
    f.landmarks[cc] = tileFileUrl(countryDisplayTilesFile(cc, 'landmarks'))
  }
  return f
}

export default function Scene3dScreen(p: Scene3dScreenProps) {
  const styles = useThemedStyles(makeStyles)
  const insets = useSafeAreaInsets()
  const [view, setView] = useState<CameraView3d>('chase')
  const [exaggeration, setExaggeration] = useState(1)
  const [status, setStatus] = useState<{ volumes: number; approx: boolean; building: boolean; error?: string }>({ volumes: 0, approx: false, building: true })
  const [paused, setPaused] = useState(false)
  const [followNonce, setFollowNonce] = useState(0)
  const files = useMemo(() => filesFor(getServedCountries()), [p.visible])

  // ── route preview (planning) ─────────────────────────────────────────────
  const path = useMemo(() => (p.flying ? [] : routePath3d(p.waypoints, p.legOverrides, p.defaultAltFt)), [p.flying, p.waypoints, p.legOverrides, p.defaultAltFt])
  const total = path.length ? path[path.length - 1]!.distNm ?? 0 : 0
  const [preview, setPreview] = useState<{ on: boolean; playing: boolean; d: number }>({ on: false, playing: false, d: 0 })
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(5)
  const speedRef = useRef(speed)
  speedRef.current = speed
  useEffect(() => { setPreview({ on: false, playing: false, d: 0 }) }, [path])
  useEffect(() => {
    if (!preview.playing || total <= 0) return
    const id = setInterval(() => setPreview((s) => {
      const d = s.d + (p.cruiseKts * speedRef.current) / 3600 / PREVIEW_HZ
      return d >= total ? { ...s, d: total, playing: false } : { ...s, d }
    }), 1000 / PREVIEW_HZ)
    return () => clearInterval(id)
  }, [preview.playing, total, p.cruiseKts])
  const pv = preview.on ? pointAlongPath(path, preview.d) : null

  const tracked = p.flying && p.position && !p.position.noAlt
    ? { lng: p.position.lng, lat: p.position.lat, altFt: p.position.altFt, trackDeg: p.position.trackDeg, speedKts: p.position.noSpeed ? 0 : p.position.speedKts }
    : pv ? { lng: pv.lng, lat: pv.lat, altFt: pv.altFt, trackDeg: pv.trackDeg, speedKts: p.cruiseKts } : null

  // ── traffic (2 s store) ──────────────────────────────────────────────────
  const fc = useStoreValue(p.trafficStore)
  const traffic = useMemo<Traffic3d[]>(() => {
    if (!p.visible || !fc?.features?.length) return NO_TRAFFIC
    return fc.features.flatMap((f) => {
      const pr = (f.properties ?? {}) as Record<string, unknown>
      if (f.geometry?.type !== 'Point' || pr.onGround || typeof pr.altFt !== 'number') return []
      const [lng, lat] = f.geometry.coordinates as [number, number]
      return [{ id: String(pr.icao24), label: String(pr.callsign ?? pr.icao24 ?? '').toUpperCase(), lng, lat, altFt: pr.altFt, trackDeg: Number(pr.trackDeg ?? 0) }]
    })
  }, [fc, p.visible])

  if (!p.visible) return null
  const note = status.error ? `3D unavailable: ${status.error}`
    : `3D · not for navigation${p.flying ? '' : ` · terrain is generalised · ${p.qnhHpa ? `FL on QNH ${Math.round(p.qnhHpa)}` : 'FL on 1013 hPa (no QNH)'}`}${status.building ? ' · building…' : ''}`

  return (
    <Modal visible animationType="fade" onRequestClose={p.onClose} supportedOrientations={['portrait', 'landscape']} statusBarTranslucent>
      <View style={styles.root}>
        <Scene3dDom
          files={files}
          glyphs={GLYPHS}
          sprite={SPRITE}
          start={{ ...p.start, zoom: 10 }}
          waypoints={p.waypoints}
          legOverrides={p.legOverrides}
          defaultAltFt={p.defaultAltFt}
          tracked={tracked}
          traffic={traffic}
          alerts={p.flying ? p.alerts : []}
          qnhHpa={p.qnhHpa}
          ceilingFt={p.ceilingFt}
          view={view}
          exaggeration={exaggeration}
          followNonce={followNonce}
          readRange={readRange}
          readText={readText}
          onStatus={async (s) => setStatus(s)}
          onGesture={async () => setPaused(true)}
          dom={{ style: { flex: 1 }, scrollEnabled: false, overScrollMode: 'never', containerStyle: { flex: 1 } } as never}
        />
        <View pointerEvents="none" style={[styles.noteWrap, { top: insets.top + 8 }]}>
          <Text style={styles.note} numberOfLines={2}>{note}</Text>
        </View>
        <View style={[styles.bar, { bottom: insets.bottom + 12, left: insets.left + 12 }]}>
          {!p.flying && p.waypoints.length >= 2 && (
            <View style={styles.group}>
              <Btn label={preview.playing ? '❚❚' : '▶'} a11y={preview.playing ? 'Pause route preview' : 'Play route preview'}
                onPress={() => setPreview((s) => s.playing ? { ...s, playing: false } : { on: true, playing: true, d: s.d >= total ? 0 : s.d })} styles={styles} />
              {preview.on && <Btn label="■" a11y="Stop route preview" onPress={() => setPreview({ on: false, playing: false, d: 0 })} styles={styles} />}
              {preview.on && <Btn label={`${speed}×`} a11y="Preview speed" onPress={() => setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]!)} styles={styles} />}
              {preview.on && <Text style={styles.progress}>{`${Math.round(preview.d)} / ${Math.round(total)} NM`}</Text>}
            </View>
          )}
          <View style={styles.group}>
            {tracked && <Btn label={VIEW_LABEL[view]} a11y="Camera, change" wide onPress={() => { setView(NEXT_VIEW[view]); setPaused(false); setFollowNonce((n) => n + 1) }} styles={styles} />}
            {tracked && paused && <Btn label="Follow" a11y="Follow the aircraft again" wide active onPress={() => { setPaused(false); setFollowNonce((n) => n + 1) }} styles={styles} />}
            <Btn label={`${exaggeration}×`} a11y="Height scale" onPress={() => setExaggeration(exaggeration === 1 ? 1.5 : exaggeration === 1.5 ? 2 : 1)} styles={styles} />
            <Btn label="2D" a11y="Back to the 2D map" wide strong onPress={p.onClose} styles={styles} />
          </View>
        </View>
      </View>
    </Modal>
  )
}

function Btn({ label, a11y, onPress, styles, wide, active, strong }: {
  label: string; a11y: string; onPress: () => void; styles: ReturnType<typeof makeStyles>; wide?: boolean; active?: boolean; strong?: boolean
}) {
  return (
    <TouchableOpacity accessibilityRole="button" accessibilityLabel={a11y} onPress={onPress} activeOpacity={0.7}
      style={[styles.btn, wide && styles.btnWide, active && styles.btnActive]}>
      <Text style={[styles.btnText, (active || strong) && styles.btnTextStrong]}>{label}</Text>
    </TouchableOpacity>
  )
}

function makeStyles(t: ScaledTheme) {
  return {
    root: { flex: 1, backgroundColor: t.surfaceBase },
    noteWrap: { position: 'absolute' as const, left: 0, right: 0, alignItems: 'center' as const },
    note: { maxWidth: 560, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, overflow: 'hidden' as const, backgroundColor: t.surfaceOverlay, color: t.textSecondary, fontSize: t.textSm, textAlign: 'center' as const },
    bar: { position: 'absolute' as const, flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: 8, alignItems: 'center' as const, maxWidth: '80%' as const },
    group: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 4, padding: 4, borderRadius: 12, backgroundColor: t.surfaceSheet, borderWidth: 1, borderColor: t.borderDefault },
    btn: { minWidth: 48, height: 48, paddingHorizontal: 8, borderRadius: 9, alignItems: 'center' as const, justifyContent: 'center' as const, borderWidth: 1, borderColor: 'transparent' },
    btnWide: { paddingHorizontal: 14 },
    btnActive: { borderColor: t.accentBlue },
    btnText: { color: t.textPrimary, fontSize: t.textLg },
    btnTextStrong: { fontWeight: '700' as const, color: t.accentBlue },
    progress: { color: t.textSecondary, fontSize: t.textSm, paddingHorizontal: 6, fontVariant: ['tabular-nums' as const] },
  }
}
