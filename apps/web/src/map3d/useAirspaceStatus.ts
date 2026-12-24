/**
 * What the 3D view's status card says: along a route preview or flight replay, the airspace the virtual aircraft is in and
 * the next one on its path; otherwise the stack of airspace over the middle of the map. Nothing in flight: the alerts say
 * that, and a second source could contradict them.
 */
import { useEffect, useMemo, useState } from 'react'
import type * as maplibregl from 'maplibre-gl'
import { RETRY_MISSING_MS } from '@open-vfr/shared/countryData'
import { crossingsAt, pathCrossings, volumeStack, type AirspaceCrossing, type AirspaceVolume } from '@open-vfr/shared/scene3d/pathAirspace'
import { densifyPath, type Path3dPoint } from '@open-vfr/shared/scene3d/pathMesh'
import { terrainHeightM } from './sceneMap'
import { groundElevationsM } from './terrainDem3d'

/** Path sample spacing (m): an entry is found to within this distance. */
const STEP_M = 300

export interface AirspaceStatus {
  /** 'path': `list` is what the aircraft is in; 'centre': what lies over the middle of the map. Highest floor first. */
  kind: 'path' | 'centre'
  list: AirspaceVolume[]
  next: AirspaceCrossing | null
  /** The airspace along the path could not be worked out (terrain not readable); it is tried again. `list` says nothing then. */
  unavailable?: true
}

export function useAirspaceStatus(
  map: maplibregl.Map | null,
  enabled: boolean,
  volumes: readonly AirspaceVolume[],
  /** The path in pieces (a recording has gaps), `at` in the player's unit; stable while unchanged. */
  path: readonly (readonly Path3dPoint[])[],
  /** Where the player is on it, null when it is not started. */
  at: number | null,
  /** Height scale of the terrain drawn. */
  exaggeration: number,
): AirspaceStatus | null {
  const onPath = at != null
  const [crossings, setCrossings] = useState<AirspaceCrossing[] | null>([])   // null: not available
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!enabled || !onPath || volumes.length === 0) { setCrossings([]); return }
    const ac = new AbortController()
    let retry = 0
    const unavailable = (err: unknown) => {
      console.warn('[3d] airspace along the path not available, trying again', err)
      setCrossings(null)
      retry = window.setTimeout(() => setAttempt((n) => n + 1), RETRY_MISSING_MS)
    }
    void (async () => {
      const pts = path.map((p) => densifyPath(p, STEP_M))
      const agl = volumes.some((v) => v.lower.kind === 'agl' || v.upper.kind === 'agl')
      const out: AirspaceCrossing[] = []
      let unread: unknown = null
      for (const p of pts) {
        const g = agl ? await groundElevationsM(p.flatMap((q) => [q.lng, q.lat]), ac.signal, (err) => { unread ??= err }) : []
        if (ac.signal.aborted) return
        // limits above ground would stand on sea level: the card would name the wrong airspace
        if (unread) { unavailable(unread); return }
        out.push(...pathCrossings(p, g, volumes))
      }
      setCrossings(out.sort((a, b) => a.enterAt - b.enterAt))
    })().catch((err) => { if (!ac.signal.aborted) unavailable(err) })
    return () => { ac.abort(); clearTimeout(retry) }
  }, [enabled, onPath, volumes, path, attempt])

  const [centre, setCentre] = useState<AirspaceVolume[]>([])
  useEffect(() => {
    if (!map || !enabled || onPath) { setCentre([]); return }
    const update = () => {
      const c = map.getCenter()
      const next = volumeStack(volumes, c.lng, c.lat, terrainHeightM(map, c.lng, c.lat, exaggeration))
      setCentre((old) => (old.length === next.length && old.every((v, i) => v === next[i]) ? old : next))
    }
    update()
    map.on('moveend', update)
    map.on('idle', update) // the terrain there may load after the move
    return () => { map.off('moveend', update); map.off('idle', update) }
  }, [map, enabled, onPath, volumes, exaggeration])

  return useMemo(() => {
    if (!enabled || volumes.length === 0) return null
    if (at == null) return { kind: 'centre', list: centre, next: null }
    if (!crossings) return { kind: 'path', list: [], next: null, unavailable: true }
    const { inside, next } = crossingsAt(crossings, at)
    return { kind: 'path', list: inside, next }
  }, [enabled, volumes, at, centre, crossings])
}
