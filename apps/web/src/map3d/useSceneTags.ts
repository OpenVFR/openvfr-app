/** Name tags over the scene: the nearest airspace, aerodromes and aircraft (which and in what order: scene3d/sceneTags). */
import { useEffect, useRef, useState } from 'react'
import { loadCountryGeojson } from '@open-vfr/shared/countryData'
import type { GpsPosition } from '@open-vfr/shared/gpsTypes'
import { SceneLabels } from './glLabels'
import type { Scene3dLayer } from './glLayer'
import type { AirspaceVolume } from '@open-vfr/shared/scene3d/pathAirspace'
import { aerodromeTags, alertVolumes, sceneTags, type AerodromeTag, type AlertLike, type TrafficLike } from '@open-vfr/shared/scene3d/sceneTags'
import labelCss from './Scene3dControls.module.css'
import type { MLMap } from './sceneMap'
import { retryLater } from './watchGround'

/** Tags are chosen again when the followed aircraft has moved to another cell of this many per degree (~2 km). */
const CELLS_PER_DEG = 50

export function useSceneTags(map: MLMap | null, layer: Scene3dLayer, active: boolean, input: {
  volumes: readonly AirspaceVolume[]
  alerts: readonly AlertLike[]
  traffic: readonly TrafficLike[]
  aerodromesOn: boolean
  /** The followed aircraft; null: around the middle of the map. */
  position: GpsPosition | null
  dataTick: number
}): void {
  const { volumes, alerts, traffic, aerodromesOn, position, dataTick } = input

  const [aerodromes, setAerodromes] = useState<AerodromeTag[]>([])
  useEffect(() => {
    if (!active || !aerodromesOn) { setAerodromes([]); return }
    let alive = true, attempt = 0, cancelRetry = () => {}
    const load = () => {
      loadCountryGeojson('aerodromes').then((fc) => { if (alive) setAerodromes(aerodromeTags(fc.features as Parameters<typeof aerodromeTags>[0])) })
        .catch((err) => {
          console.warn('[3d] aerodrome tags failed', err)
          if (alive) cancelRetry = retryLater(attempt++, load)
        })
    }
    load()
    return () => { alive = false; cancelRetry() }
  }, [active, aerodromesOn, dataTick])

  const labelsRef = useRef<SceneLabels | null>(null)
  useEffect(() => {
    if (!map || !active) return
    const l = new SceneLabels(map, layer, {
      labels: labelCss.labels!, tag: labelCss.tag!, tagTitle: labelCss.tagTitle!, tagSub: labelCss.tagSub!, tagHot: labelCss.tagHot!, tagSmall: labelCss.tagSmall!,
    })
    labelsRef.current = l
    return () => { l.remove(); labelsRef.current = null }
  }, [map, layer, active])

  const cellLat = position ? Math.round(position.lat * CELLS_PER_DEG) : null
  const cellLng = position ? Math.round(position.lng * CELLS_PER_DEG) : null
  useEffect(() => {
    if (!map || !active) return
    const hot = new Set(alertVolumes(volumes, alerts).ahead)
    const update = () => {
      const centre = cellLat != null && cellLng != null ? { lat: cellLat / CELLS_PER_DEG, lng: cellLng / CELLS_PER_DEG } : map.getCenter()
      labelsRef.current?.set(sceneTags({ centre, volumes, hot, aerodromes, traffic }))
    }
    update()
    // Following: the camera moves several times a second, but the tags go by the aircraft's cell above.
    if (cellLat != null) return
    map.on('moveend', update)
    return () => { map.off('moveend', update) }
  }, [map, layer, active, volumes, alerts, traffic, aerodromes, cellLat, cellLng])
}
