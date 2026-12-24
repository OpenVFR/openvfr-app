/**
 * The planned route and a flight log's track as geometry: ribbon, curtain, posts. The terrain under a path is looked up
 * once per path; a change of scale or camera only rebuilds the shapes.
 */
import { useEffect, useRef, useState } from 'react'
import { RETRY_MISSING_MS } from '@open-vfr/shared/countryData'
import { FLOWN_COLOR, PLAN_COLOR } from '@open-vfr/shared/radarStyle'
import { ROUTE_SETTLE_MS } from '@open-vfr/shared/routeSettle'
import type { CameraView3d } from '@open-vfr/shared/scene3d/camera3d'
import type { Scene3dLayer } from './glLayer'
import { densifyPath, dropLines, pathCurtain, pathRibbon, routePosts, type Path3dPoint } from '@open-vfr/shared/scene3d/pathMesh'
import { useSettled } from '../hooks/useSettled'
import type { PlannedRoute } from './plannedRoute'
import { concat, metresPerPx, NOTHING, originAt, type FollowView, type MLMap } from './sceneMap'
import { groundElevationsM } from './terrainDem3d'

/** Curtain under the route: one ground sample every this many metres. */
const CURTAIN_STEP_M = 600
/** Ribbon width in screen pixels (at the map centre) and least width (m); its height is 0.7 of that. */
const ROUTE_PX = 7, ROUTE_MIN_M = 60
const FLOWN_PX = 6, FLOWN_MIN_M = 50
/** Ribbon [width, height] (m) while following: narrower than the wings, wider from the high camera. */
const FOLLOW_RIBBON_M: Readonly<Record<CameraView3d, readonly [number, number]>> = { chase: [26, 14], pilot: [26, 14], overview: [110, 60] }

function ribbonSize(follow: FollowView, mPerPx: number, px: number, minM: number): { widthM: number; heightM: number } {
  if (follow) return { widthM: FOLLOW_RIBBON_M[follow][0], heightM: FOLLOW_RIBBON_M[follow][1] }
  return { widthM: Math.max(minM, mPerPx * px), heightM: Math.max(minM / 2, mPerPx * px * 0.7) }
}

const lngLats = (pts: readonly Path3dPoint[]) => pts.flatMap((p) => [p.lng, p.lat])

/** What sizes the shapes: `zoomStep` only stands for the map's zoom (read when it is built). */
interface Scale { follow: FollowView; zoomStep: number }

/** Runs `build` with the ground under `pts`, again after RETRY_MISSING_MS while some of it could not be read (a path drawn
 *  meanwhile stands at sea level there). Returns the cleanup. */
function withGround(pts: readonly Path3dPoint[], what: string, build: (ground: Float32Array) => void): () => void {
  const ac = new AbortController()
  let retry = 0
  const again = (err: unknown) => {
    console.warn(`[3d] terrain under the ${what} not read, trying again`, err)
    clearTimeout(retry)
    retry = window.setTimeout(run, RETRY_MISSING_MS)
  }
  const run = () => {
    groundElevationsM(lngLats(pts), ac.signal, again)
      .then((g) => { if (!ac.signal.aborted) build(g) })
      .catch((err) => { if (!ac.signal.aborted) again(err) })
  }
  run()
  return () => { ac.abort(); clearTimeout(retry) }
}

export function useRouteGeometry(map: MLMap | null, layer: Scene3dLayer, active: boolean, planned: PlannedRoute, { follow, zoomStep }: Scale): void {
  const route = useSettled(planned, ROUTE_SETTLE_MS)
  const [built, setBuilt] = useState<{
    path: readonly Path3dPoint[]; posts: Path3dPoint[]; postsGround: Float32Array; curtain: Path3dPoint[]; curtainGround: Float32Array
  } | null>(null)

  useEffect(() => {
    const { path, waypoints } = route
    if (!active || path.length < 2) { setBuilt(null); return }
    const posts = routePosts(waypoints, path), curtain = densifyPath(path, CURTAIN_STEP_M)
    return withGround([...posts, ...curtain], 'route', (g) =>
      setBuilt({ path, posts, postsGround: g.subarray(0, posts.length), curtain, curtainGround: g.subarray(posts.length) }))
  }, [active, route])

  useEffect(() => {
    if (!map || !active) return
    if (!built) { layer.setGeometry({ route: NOTHING, drops: NOTHING, curtain: NOTHING }, [0, 0]); return }
    const { path, posts, postsGround, curtain, curtainGround } = built
    const origin = originAt(path[0]!.lng, path[0]!.lat)
    const px = metresPerPx(map, follow)
    layer.setGeometry({
      route: pathRibbon(path, origin, PLAN_COLOR, ribbonSize(follow, px, ROUTE_PX, ROUTE_MIN_M)),
      drops: dropLines(posts, postsGround, origin, PLAN_COLOR, Math.max(12, px * 2)),
      curtain: pathCurtain(curtain, curtainGround, origin, PLAN_COLOR, 0.2),
    }, origin)
  }, [map, layer, active, built, follow, zoomStep])
}

/** `pieces`: the recorded track, split at gaps (flownPath3d); the same array while the same log is shown. */
export function useFlownGeometry(map: MLMap | null, layer: Scene3dLayer, active: boolean, pieces: readonly (readonly Path3dPoint[])[], { follow, zoomStep }: Scale): void {
  // A newly shown log: the whole track in view once, tilted (not while an aircraft is followed).
  const framed = useRef<unknown>(null)
  useEffect(() => {
    if (!map || !active || pieces.length === 0 || follow || framed.current === pieces) return
    framed.current = pieces
    let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity
    for (const p of pieces.flat()) { w = Math.min(w, p.lng); e = Math.max(e, p.lng); s = Math.min(s, p.lat); n = Math.max(n, p.lat) }
    map.fitBounds([[w, s], [e, n]], { padding: 80, pitch: 55, duration: 0, maxZoom: 13 })
  }, [map, active, pieces, follow])

  const [built, setBuilt] = useState<{ pieces: readonly (readonly Path3dPoint[])[]; ground: Float32Array[] } | null>(null)
  useEffect(() => {
    setBuilt(null) // never the previous log's track with this one's
    if (!active || pieces.length === 0) return
    return withGround(pieces.flat(), 'flown track', (all) => {
      let at = 0
      setBuilt({ pieces, ground: pieces.map((p) => all.subarray(at, (at += p.length))) })
    })
  }, [active, pieces])

  useEffect(() => {
    if (!map || !active) return
    if (!built) { layer.setGeometry({ flown: NOTHING, flownCurtain: NOTHING }, [0, 0]); return }
    const first = built.pieces[0]![0]!
    const origin = originAt(first.lng, first.lat)
    const size = ribbonSize(follow, metresPerPx(map, follow), FLOWN_PX, FLOWN_MIN_M)
    layer.setGeometry({
      flown: concat(built.pieces.map((p) => pathRibbon(p, origin, FLOWN_COLOR, size))),
      flownCurtain: concat(built.pieces.map((p, i) => pathCurtain(p, built.ground[i]!, origin, FLOWN_COLOR, 0.18))),
    }, origin)
  }, [map, layer, active, built, follow, zoomStep])
}
