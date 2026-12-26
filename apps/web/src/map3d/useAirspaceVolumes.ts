/** The airspace around the focus point as volumes: loads the data, builds the mesh, hands it to the layer. */
import { useEffect, useRef, useState } from 'react'
import { loadCountryGeojson, missingCountriesOf } from '@open-vfr/shared/countryData'
import { buildAirspaceMesh, featureNear, planAirspaceMesh, type VolumeFeature } from '@open-vfr/shared/scene3d/airspaceMesh'
import type { Scene3dLayer } from './glLayer'
import { airspaceVolumes, type AirspaceVolume } from '@open-vfr/shared/scene3d/pathAirspace'
import { airspaceInclude3d } from './airspaceFilter3d'
import { DEM_SAMPLE_ZOOM } from './glDem'
import { NOTHING, originAt } from './sceneMap'
import type { QnhNear } from './useQnhNear'
import { retryLater, watchGround } from './watchGround'

/** How far (m) around the focus point airspace is built. More is in view zoomed out; what lies past it fades out. */
interface Reach { radiusM: number; /** Zoom of the ground read under it: about 30 terrain tiles at every radius. */ groundZoom: number }
/** While an aircraft is followed, and zoomed in. */
export const NEAR_REACH: Reach = { radiusM: 120_000, groundZoom: DEM_SAMPLE_ZOOM }
const MIDDLE_REACH: Reach = { radiusM: 220_000, groundZoom: DEM_SAMPLE_ZOOM - 1 }
const FAR_REACH: Reach = { radiusM: 400_000, groundZoom: DEM_SAMPLE_ZOOM - 2 }

const reachAt = (zoom: number): Reach => (zoom >= 10 ? NEAR_REACH : zoom >= 9 ? MIDDLE_REACH : FAR_REACH)

/** The reach for a map zoom. A smaller one than the `last` only from half a zoom level further in, so that zooming to and fro
 *  at a threshold does not build everything again each time. */
export function airspaceReach(zoom: number, last: Reach | null = null): Reach {
  const now = reachAt(zoom)
  return last && last.radiusM > now.radiusM ? reachAt(zoom - 0.5) : now
}

/** The focus point moves in steps of this (m): a quarter of what is built, so a small pan never builds it again. */
export const refocusM = (radiusM: number): number => radiusM / 4

/** The first build waits this long for the QNH, so that it is not built twice on entering. */
const QNH_WAIT_MS = 2_500

/** Countries whose airspace could not be loaded, 'all' when nothing could. */
export type MissingAirspace = readonly string[] | 'all'

const NONE: AirspaceVolume[] = []

export function useAirspaceVolumes(layer: Scene3dLayer, input: {
  /** 3D is on and volumes are wanted. */
  on: boolean
  focus: { lng: number; lat: number } | null
  reach: Reach
  visibility: Readonly<Record<string, boolean>>
  ceilingFt: number
  qnh: QnhNear | null
  /** The first QNH request has been answered (or failed). */
  qnhSettled: boolean
  /** Changes when the data should be loaded again; `reload` asks for that. */
  dataTick: number
  reload: () => void
}): { volumes: readonly AirspaceVolume[]; building: boolean; missing: MissingAirspace } {
  const { on, focus, reach: { radiusM, groundZoom }, visibility, ceilingFt, qnhSettled, dataTick, reload } = input
  const qnhHpa = input.qnh?.qnhHpa ?? null
  const [volumes, setVolumes] = useState<AirspaceVolume[]>(NONE)
  const [building, setBuilding] = useState(false)
  const [missing, setMissing] = useState<MissingAirspace>([])

  const [waited, setWaited] = useState(false)
  useEffect(() => {
    if (!on) return
    const t = setTimeout(() => setWaited(true), QNH_WAIT_MS)
    return () => clearTimeout(t)
  }, [on])
  const ready = on && (qnhSettled || waited)

  /** Builds that failed in a row. */
  const failures = useRef(0)
  useEffect(() => {
    if (!ready || !focus) return
    let alive = true
    let stopGround = () => {}, stopRetry = () => {}
    const fail = (err: unknown) => {
      console.warn('[3d] airspace volumes failed', err)
      setMissing('all')
      setBuilding(false)
      stopGround()
      stopRetry()
      stopRetry = retryLater(failures.current++, reload)
    }
    setBuilding(true)
    void (async () => {
      const fc = await loadCountryGeojson('airspace')
      if (!alive) return
      const include = airspaceInclude3d(visibility, ceilingFt)
      const feats = (fc.features as VolumeFeature[]).filter((f) => f.geometry && featureNear(f, focus.lng, focus.lat, radiusM))
      const plan = planAirspaceMesh(feats, { qnhHpa, include })
      // Again when more of the ground could be read: until then limits above ground stand at sea level there (marked approximate).
      const build = (ground: Float32Array | null) => {
        try {
          const origin = originAt(focus.lng, focus.lat)
          const mesh = buildAirspaceMesh(plan, ground, origin)
          layer.setGeometry({ airspaceTriangles: mesh.triangles, wallVertexCount: mesh.wallVertexCount, airspaceLines: mesh.lines }, origin)
          layer.setStyle({ airspaceRadiusM: radiusM - refocusM(radiusM) }) // the view centre can be a step away from the focus
          setVolumes(airspaceVolumes(mesh.volumes, feats))
          setMissing(missingCountriesOf(fc)) // these are retried through onCountryDataRetry
          setBuilding(false)
          failures.current = 0
        } catch (err) { fail(err) }
      }
      if (plan.groundPoints.length) stopGround = watchGround(plan.groundPoints, 'airspace', build, groundZoom)
      else build(null)
    })().catch((err) => { if (alive) fail(err) })
    return () => { alive = false; stopGround(); stopRetry(); setBuilding(false) }
  }, [layer, ready, focus, radiusM, groundZoom, qnhHpa, visibility, ceilingFt, dataTick, reload])

  useEffect(() => {
    if (on) return
    layer.setGeometry({ airspaceTriangles: NOTHING, wallVertexCount: 0, airspaceLines: NOTHING }, [0, 0])
    setVolumes(NONE)
    setMissing([])
  }, [on, layer])

  return { volumes, building, missing }
}
