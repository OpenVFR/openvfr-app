import { describe, expect, it } from 'vitest'
import { VOLUME_STRIDE } from '@open-vfr/shared/scene3d/airspaceMesh'
import { clearDepthsM, fadeDistancesM, Scene3dLayer } from './glLayer'

describe('path in front of the followed aircraft', () => {
  it('is see-through up to the aircraft and solid beyond it', () => {
    for (const d of [1450, 10_000]) { const [a, b] = clearDepthsM(d); expect(a).toBeGreaterThan(d); expect(b).toBeLessThan(2 * d) }
    expect(clearDepthsM(0)[1]).toBeGreaterThan(100) // cockpit
  })
})

describe('far airspace fade', () => {
  it('is gone before the edge of what was built, and never fades the view centre', () => {
    for (const [centre, built] of [[4_000, 120_000], [60_000, 120_000], [235_000, 400_000], [500_000, 400_000]] as const) {
      const [from, to] = fadeDistancesM(centre, built)
      expect(to).toBeLessThan(centre + built)
      expect(from).toBeLessThan(to)
      expect(to).toBeGreaterThan(centre)
    }
  })
  it('never starts before the view centre, however far out the camera is', () => {
    for (const m of [0, 3_000, 50_000, 400_000]) {
      const [a, b, c, d] = fadeDistancesM(m)
      expect(a).toBeGreaterThan(m); expect(b).toBeGreaterThan(a); expect(c).toBeGreaterThanOrEqual(m); expect(d).toBeGreaterThan(c)
    }
  })
})

describe('Scene3dLayer after a lost WebGL context', () => {
  /** A WebGL stand-in: every call works; uploads are recorded. */
  const fakeGl = () => {
    const uploads: number[] = []
    const gl = new Proxy({}, { get: (_t, k) => (k === 'bufferData' ? (_a: unknown, d: Float32Array) => { uploads.push(d.length) } : typeof k === 'string' && k === k.toUpperCase() ? 1 : () => ({})) })
    return { gl: gl as WebGL2RenderingContext, uploads }
  }
  const map = { triggerRepaint: () => {} } as never
  it('uploads all geometry again when the same layer is added to the new context', () => {
    const layer = new Scene3dLayer()
    layer.setGeometry({ route: new Float32Array(VOLUME_STRIDE * 3) }, [0, 0]) // before it is on the map
    const first = fakeGl(), second = fakeGl()
    layer.onAdd(map, first.gl)
    layer.setGeometry({ airspaceTriangles: new Float32Array(VOLUME_STRIDE * 9), wallVertexCount: 6, aircraft: new Float32Array(0) }, [0, 0])
    expect(first.uploads).toEqual([3, 6, 3].map((n) => n * VOLUME_STRIDE))
    layer.onAdd(map, second.gl)
    expect(second.uploads).toEqual([3, 6, 3].map((n) => n * VOLUME_STRIDE))
  })
})
