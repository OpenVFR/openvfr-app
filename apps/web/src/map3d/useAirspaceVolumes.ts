/** The airspace around the focus point as volumes: loads the data, builds the mesh, hands it to the layer. */
import { useEffect, useState } from 'react'
import { loadCountryGeojson, missingCountriesOf, RETRY_MISSING_MS } from '@open-vfr/shared/countryData'
import { buildAirspaceMesh, featureNear, planAirspaceMesh, type VolumeFeature } from '@open-vfr/shared/scene3d/airspaceMesh'
import type { Scene3dLayer } from '@open-vfr/shared/scene3d/glLayer'
import { airspaceVolumes, type AirspaceVolume } from '@open-vfr/shared/scene3d/pathAirspace'
import { airspaceInclude3d } from './airspaceFilter3d'
import { groundElevationsM } from './terrainDem3d'
import { NOTHING, originAt } from './sceneMap'
import type { QnhNear } from './useQnhNear'

/** Built this far (m) around the focus point: past where it has faded plus the focus step (30 km). Zoomed out more is in
 *  view; what lies past it fades out (fadeDistancesM). */
export function volumeRadiusM(zoom: number): number {
  return zoom >= 10 ? 120_000 : zoom >= 9 ? 220_000 : 400_000
}
/** The first build waits this long for the QNH, so that it is not built twice on entering. */
const QNH_WAIT_MS = 2_500

/** Countries whose airspace could not be loaded, 'all' when nothing could. */
export type MissingAirspace = readonly string[] | 'all'

const NONE: AirspaceVolume[] = []

export function useAirspaceVolumes(layer: Scene3dLayer, input: {
  /** 3D is on and volumes are wanted. */
  on: boolean
  focus: { lng: number; lat: number } | null
  /** volumeRadiusM() of the view. */
  radiusM: number
  visibility: Readonly<Record<string, boolean>>
  ceilingFt: number
  qnh: QnhNear | null
  /** The first QNH request has been answered (or failed). */
  qnhSettled: boolean
  /** Changes when the data should be loaded again; `reload` asks for that. */
  dataTick: number
  reload: () => void
}): { volumes: readonly AirspaceVolume[]; building: boolean; missing: MissingAirspace } {
  const { on, focus, radiusM, visibility, ceilingFt, qnhSettled, dataTick, reload } = input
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

  useEffect(() => {
    if (!ready || !focus) return
    const ac = new AbortController()
    let retry = 0
    setBuilding(true)
    void (async () => {
      try {
        const fc = await loadCountryGeojson('airspace')
        if (ac.signal.aborted) return
        const include = airspaceInclude3d(visibility, ceilingFt)
        const feats = (fc.features as VolumeFeature[]).filter((f) => f.geometry && featureNear(f, focus.lng, focus.lat, radiusM))
        const plan = planAirspaceMesh(feats, { qnhHpa, include })
        const ground = plan.groundPoints.length ? await groundElevationsM(plan.groundPoints, ac.signal, (err) => {
          // Limits above ground stand at sea level there: drawn (marked approximate), and built again soon.
          console.warn('[3d] terrain under airspace not read, trying again', err)
          retry = window.setTimeout(reload, RETRY_MISSING_MS)
        }) : null
        if (ac.signal.aborted) return
        const origin = originAt(focus.lng, focus.lat)
        const mesh = buildAirspaceMesh(plan, ground, origin)
        layer.setGeometry({ airspaceTriangles: mesh.triangles, wallVertexCount: mesh.wallVertexCount, airspaceLines: mesh.lines }, origin)
        layer.setStyle({ airspaceRadiusM: radiusM })
        setVolumes(airspaceVolumes(mesh.volumes, feats))
        setMissing(missingCountriesOf(fc)) // these are retried through onCountryDataRetry
        setBuilding(false)
      } catch (err) {
        if (ac.signal.aborted) return
        console.warn('[3d] airspace volumes failed', err)
        setMissing('all')
        setBuilding(false)
        retry = window.setTimeout(reload, RETRY_MISSING_MS)
      }
    })()
    return () => { ac.abort(); clearTimeout(retry); setBuilding(false) }
  }, [layer, ready, focus, radiusM, qnhHpa, visibility, ceilingFt, dataTick, reload])

  useEffect(() => {
    if (on) return
    layer.setGeometry({ airspaceTriangles: NOTHING, wallVertexCount: 0, airspaceLines: NOTHING }, [0, 0])
    setVolumes(NONE)
    setMissing([])
  }, [on, layer])

  return { volumes, building, missing }
}
