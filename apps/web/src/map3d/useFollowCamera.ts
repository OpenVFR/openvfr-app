/**
 * The followed aircraft (own, preview or replay) and the camera that follows it. The camera moves once per position, or
 * with smooth motion a few in-between frames; never in a free-running loop.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import * as maplibregl from 'maplibre-gl'
import type { GpsPosition } from '@open-vfr/shared/gpsTypes'
import { cameraAtHeldZoom, cameraPose, cameraTrack, lerpPose, type CameraPose } from '@open-vfr/shared/scene3d/camera3d'
import type { Scene3dLayer } from './glLayer'
import { FT_TO_M } from '@open-vfr/shared/scene3d/limits3d'
import { localDistanceM } from '@open-vfr/shared/scene3d/mercator'
import { aircraftSymbol } from '@open-vfr/shared/scene3d/pathMesh'
import type { View3dSettings } from '@open-vfr/shared/scene3d/view3dSettings'
import { metresPerPx, NOTHING, originAt, terrainHeightM, type MLMap } from './sceneMap'
import { fixSlack } from './standing'
import { MAX_PITCH } from './useSceneLifecycle'

/** A pan / tilt / zoom by hand pauses following for this long. */
const FOLLOW_PAUSE_MS = 20_000
/** In-between camera frames per second with smooth motion on. */
const SMOOTH_FPS = 4
/** Own-aircraft symbol: least span (m), and its size on screen (px). */
const AIRCRAFT_SPAN_M = 110
const AIRCRAFT_PX = 26
/** Own aircraft: white like the 2D own-ship symbol. */
const OWN_COLOR = '#ffffff'

export interface FollowCamera {
  /** Set while a gesture by hand pauses following. */
  followPausedUntil: number | null
  resumeFollow: () => void
  /** Tilt / turn helpers for the on-screen controls. */
  tilt: (deltaDeg: number) => void
}

export function useFollowCamera(
  map: MLMap | null, layer: Scene3dLayer, active: boolean, position: GpsPosition | null,
  { view, exaggeration, smooth }: Pick<View3dSettings, 'view' | 'exaggeration' | 'smooth'>,
  { flying, zoomByCamera }: { flying: boolean; /** Kept here: the map's zoom was last set by this camera. */ zoomByCamera: RefObject<boolean> },
): FollowCamera {
  const tracking = !!position
  /** In flight without an altitude the 2D follow (MapView) moves the map, seen from above. */
  const flat = flying && !!position?.noAlt
  const [followPausedUntil, setFollowPausedUntil] = useState<number | null>(null)
  const following = active && tracking && followPausedUntil == null
  const programmatic = useRef(false)
  const lastTrack = useRef<number | null>(null)
  const lastPose = useRef<CameraPose | null>(null)
  const lastPoseKey = useRef('')
  /** Where the aircraft was drawn last. */
  const drawn = useRef<{ lng: number; lat: number; altFt: number } | null>(null)
  const smoothTimer = useRef(0)
  const heldZoom = useRef<number | null>(null)

  // MapLibre keeps the view centre on the ground and corrects its height as terrain tiles arrive, which moves the camera
  // away from the pose set below (the aircraft slid out of the picture over mountains). Off while a camera is set by pose.
  useEffect(() => {
    if (!map || !active || !tracking || flat) return
    map.setCenterClampedToGround(false)
    return () => { map.setCenterClampedToGround(true) }
  }, [map, active, tracking, flat])

  // The altitude is lost in flight: the tilt and the height of the last pose go, the 2D follow only sets centre, bearing and zoom.
  const posed = useRef(false)
  useEffect(() => {
    if (!active) posed.current = false
    if (!map || !active || !flat || !position || !posed.current) return
    posed.current = false
    const center: [number, number] = [position.lng, position.lat]
    programmatic.current = true
    try { map.jumpTo({ center, pitch: 0, elevation: map.queryTerrainElevation(center) ?? 0 }) } finally { programmatic.current = false }
  }, [map, active, flat, position])

  // Any other zoom (the pilot's, a log brought into view, the 2D follow) is no longer this camera's.
  useEffect(() => {
    if (!map || !active) return
    const onZoom = () => { if (!programmatic.current) zoomByCamera.current = false }
    map.on('zoomstart', onZoom)
    return () => { map.off('zoomstart', onZoom) }
  }, [map, active, zoomByCamera])

  // No cleanup here on purpose: this runs on every render that brings a new position object, and one that changes nothing
  // must not cut a smooth move short. The timer is stopped where a new move starts, and by the effect below.
  useEffect(() => {
    if (!map || !active) return
    if (!position || position.noAlt) {
      clearInterval(smoothTimer.current)
      layer.setGeometry({ aircraft: NOTHING }, [0, 0])
      layer.setStyle({ aircraft: null })
      lastPose.current = null
      lastPoseKey.current = ''
      return
    }
    const speedKts = position.noSpeed ? 0 : position.speedKts
    const track = cameraTrack(speedKts, position.trackDeg, lastTrack.current)
    lastTrack.current = track
    // A position that did not change draws nothing new: idle stays idle. Standing, a real receiver still wanders by a few
    // metres with every fix.
    const poseKey = `${Math.round(track * 2)},${following},${view},${exaggeration}`
    const d = drawn.current
    const slack = fixSlack(position)
    if (d && poseKey === lastPoseKey.current && Math.abs(position.altFt - d.altFt) < slack.ft
      && localDistanceM(d.lng, d.lat, position.lng, position.lat) < slack.m) return
    lastPoseKey.current = poseKey
    drawn.current = { lng: position.lng, lat: position.lat, altFt: position.altFt }
    const groundAt = (lng: number, lat: number) => terrainHeightM(map, lng, lat, exaggeration)
    // Never drawn inside the terrain model: on the ground, or where the generalised terrain is higher than the real
    // ground, the aircraft sits on the model's surface (the altitude shown elsewhere is unchanged).
    const ground = groundAt(position.lng, position.lat)
    const altM = Math.max(position.altFt * FT_TO_M, ground != null ? ground + AIRCRAFT_SPAN_M * 0.12 : -Infinity)
    const origin = originAt(position.lng, position.lat)
    // pilot view: the camera is the aircraft, so no symbol in front of the lens
    layer.setGeometry({
      aircraft: view === 'pilot' ? NOTHING
        : aircraftSymbol(position.lng, position.lat, altM, track, origin, OWN_COLOR, Math.max(AIRCRAFT_SPAN_M, metresPerPx(map, view) * AIRCRAFT_PX), ground),
    }, origin)

    layer.setStyle({ aircraft: { lng: position.lng, lat: position.lat, altM } })

    clearInterval(smoothTimer.current)
    if (!following) return
    const aircraft = { lng: position.lng, lat: position.lat, altM, trackDeg: track }
    const free = cameraPose(view, aircraft)
    const pose = cameraPose(view, aircraft, { groundAtCameraM: groundAt(free.lng, free.lat) })
    const apply = (p: CameraPose) => {
      programmatic.current = true
      try {
        const from = { ...p, altM: p.altM * exaggeration }
        const cam = cameraAtHeldZoom(view, from, heldZoom.current, (to) =>
          map.calculateCameraOptionsFromTo(new maplibregl.LngLat(from.lng, from.lat), from.altM, new maplibregl.LngLat(to.lng, to.lat), to.altM))
        heldZoom.current = cam.zoom
        map.jumpTo(cam)
        posed.current = true
        zoomByCamera.current = true
      } finally {
        programmatic.current = false
      }
    }
    const prev = lastPose.current
    lastPose.current = pose
    if (!smooth || !prev || localDistanceM(prev.lng, prev.lat, pose.lng, pose.lat) >= 2000) { apply(pose); return }
    // a few in-between frames over the next second, then stop
    let k = 1
    apply(lerpPose(prev, pose, k / SMOOTH_FPS))
    smoothTimer.current = window.setInterval(() => {
      k++
      apply(lerpPose(prev, pose, k / SMOOTH_FPS))
      if (k >= SMOOTH_FPS) clearInterval(smoothTimer.current)
    }, 1000 / SMOOTH_FPS)
  }, [map, layer, active, position, following, view, exaggeration, smooth, zoomByCamera])
  // Leaving 3D, or a gesture by hand: no frame of an old move after it.
  useEffect(() => () => clearInterval(smoothTimer.current), [map, active, following])

  // ── a gesture by hand pauses following; it resumes after FOLLOW_PAUSE_MS or on Resume ──
  useEffect(() => {
    if (!map || !active || !tracking) return
    const onStart = (e: { originalEvent?: unknown }) => {
      if (!e.originalEvent || programmatic.current) return
      setFollowPausedUntil(Date.now() + FOLLOW_PAUSE_MS)
    }
    map.on('movestart', onStart)
    map.on('pitchstart', onStart)
    map.on('rotatestart', onStart)
    return () => { map.off('movestart', onStart); map.off('pitchstart', onStart); map.off('rotatestart', onStart) }
  }, [map, active, tracking])
  useEffect(() => {
    if (followPausedUntil == null) return
    const t = window.setTimeout(() => setFollowPausedUntil(null), Math.max(0, followPausedUntil - Date.now()))
    return () => clearTimeout(t)
  }, [followPausedUntil])
  useEffect(() => { if (!tracking) setFollowPausedUntil(null) }, [tracking])

  const resumeFollow = useCallback(() => { lastPose.current = null; lastPoseKey.current = ''; setFollowPausedUntil(null) }, [])
  const tilt = useCallback((d: number) => {
    if (!map) return
    if (tracking) setFollowPausedUntil(Date.now() + FOLLOW_PAUSE_MS)
    map.easeTo({ pitch: Math.max(0, Math.min(MAX_PITCH, map.getPitch() + d)), duration: 250 })
  }, [map, tracking])
  return { followPausedUntil, resumeFollow, tilt }
}
