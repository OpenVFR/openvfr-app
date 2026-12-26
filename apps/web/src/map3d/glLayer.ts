/**
 * Scene3dLayer — a MapLibre custom layer that draws the 3D scene's own
 * geometry over the terrain: airspace volumes (glass walls, faint caps,
 * outlines), the planned route at its altitudes, drop lines and the own
 * aircraft. Geometry comes ready-made from @open-vfr/shared/scene3d (one
 * vertex layout, VOLUME_STRIDE floats); this file only uploads and draws.
 *
 * Matrix units (MapLibre 6.22, checked against map.project with terrain on):
 * the custom layer's modelViewProjectionMatrix takes x/y in world pixels
 * (mercator × worldSize, worldSize = 512 · 2^zoom) and z in metres. The
 * vertices are mercator offsets from `origin`; worldSize and the origin are
 * folded into the matrix in float64 every frame (relative-to-origin), so
 * float32 stays precise close to the ground.
 *
 * Draws only when MapLibre renders (no own animation loop): idle stays idle.
 */
import type { CustomLayerInterface, Map as MLMap } from 'maplibre-gl'
import { VOLUME_STRIDE } from '@open-vfr/shared/scene3d/airspaceMesh'
import { mercX, mercY, metresPerMercUnit } from '@open-vfr/shared/scene3d/mercator'

/** View depths (m) where airspace starts and has finished fading, then the same for the 1,000 ft wall lines, for a view
 *  centre `centreM` away from the camera. Gone before `builtM` past the centre, where airspace may not have been built (the
 *  caller takes off how far the centre can be from the point it was built around): it must fade there, not end as if there
 *  were none. */
export function fadeDistancesM(centreM: number, builtM = Infinity): [number, number, number, number] {
  const end = Math.min(Math.max(75_000, 4 * centreM), centreM + 0.9 * builtM)
  return [Math.min(Math.max(20_000, 1.3 * centreM), 0.7 * end), end, Math.max(6_000, centreM), Math.max(22_000, 2 * centreM)]
}

/** View depths (m) up to which a path is see-through and from which it is solid, for a followed aircraft at view depth
 *  `aircraftM`: everything nearer than the aircraft clears, and it is solid again a little beyond. From the cockpit the
 *  aircraft is at the camera: the first few hundred metres clear. */
export function clearDepthsM(aircraftM: number): readonly [number, number] {
  const d = Math.max(150, aircraftM)
  return [d * 1.02, d * 1.5]
}

const VS = `#version 300 es
precision highp float;
uniform mat4 u_matrix;
uniform float u_exag;
uniform vec2 u_band;          // only-my-levels band (m); x > y = off
uniform float u_hiVol[8];     // volumes being entered / ahead (index, -1 = unused)
uniform float u_inVol[8];     // volumes the aircraft is in
uniform vec4 u_far;           // view depth where airspace starts / has finished fading, and the same for the 1,000 ft lines
in vec3 a_pos; in vec4 a_col; in float a_t; in float a_vol; in vec2 a_range;
out vec4 v_col; out float v_t; out float v_emph; out float v_z; out vec2 v_near;
void main() {
  v_col = a_col; v_t = a_t; v_z = a_pos.z;
  float emph = 0.0;
  if (a_vol >= 0.0) {
    for (int i = 0; i < 8; i++) {
      if (abs(u_hiVol[i] - a_vol) < 0.5) emph = max(emph, 1.0);
      if (abs(u_inVol[i] - a_vol) < 0.5) emph = max(emph, 0.6);
    }
    // outside the level band: faded (never hidden: it is still airspace)
    if (u_band.x <= u_band.y && (a_range.x > u_band.y || a_range.y < u_band.x) && emph == 0.0) emph = -1.0;
  }
  v_emph = emph;
  gl_Position = u_matrix * vec4(a_pos.xy, a_pos.z * u_exag, 1.0);
  // Far airspace fades out, or it piles up into a solid band at the horizon. Per fragment (a wall can be 50 km long);
  // the route, obstacles and aircraft (a_vol < 0) do not.
  v_near = vec2(gl_Position.w, a_vol >= 0.0 ? 1.0 : 0.0);
}`

const FS = `#version 300 es
precision highp float;
uniform float u_alpha;
uniform vec4 u_far;
uniform vec2 u_clear;         // view depth up to which a path is see-through / from which it is solid
uniform int u_mode;           // 0 glass wall, 1 flat (caps, lines, obstacles), 2 path, 3 path: solid parts only, 4 path: see-through parts only
in vec4 v_col; in float v_t; in float v_emph; in float v_z; in vec2 v_near; out vec4 fragColor;
void main() {
  float a = u_alpha * v_col.a;
  if (u_mode == 0) {
    a *= 0.30 + 0.70 * pow(abs(v_t * 2.0 - 1.0), 5.0);  // limits read stronger than the middle
    // a faint line every 1,000 ft on the walls: heights can be read off the glass
    float zz = v_z / 304.8;
    float d = 0.5 - abs(fract(zz) - 0.5);
    float line = 1.0 - smoothstep(0.0, fwidth(zz) * 1.2, d);
    a += line * 0.22 * u_alpha * (1.0 - smoothstep(u_far.z, u_far.w, v_near.x));
  }
  if (u_mode >= 2) {
    float solid = smoothstep(u_clear.x, u_clear.y, v_near.x);
    if ((u_mode == 3 && solid < 1.0) || (u_mode == 4 && solid >= 1.0)) discard;
    a *= mix(0.16, 1.0, solid);
  }
  if (v_emph > 0.0) a = min(1.0, a * (1.0 + 2.5 * v_emph) + 0.12 * v_emph);
  if (v_emph < 0.0) a *= 0.18;
  if (v_near.y > 0.0 && v_emph <= 0.0) a *= 1.0 - 0.96 * smoothstep(u_far.x, u_far.y, v_near.x);
  vec3 c = v_col.rgb;
  if (v_emph >= 1.0) c = mix(c, vec3(1.0, 0.25, 0.2), 0.35);
  fragColor = vec4(c * a, a);
}`

type Part = 'walls' | 'caps' | 'lines' | 'route' | 'drops' | 'aircraft' | 'masts' | 'traffic' | 'curtain' | 'landmarks' | 'flown' | 'flownCurtain'
type Gpu = { vao: WebGLVertexArrayObject; buf: WebGLBuffer; count: number; origin: [number, number] }

export interface SceneGeometry {
  /** Airspace walls+caps triangles; walls first (wallVertexCount). */
  airspaceTriangles?: Float32Array
  wallVertexCount?: number
  airspaceLines?: Float32Array
  route?: Float32Array
  drops?: Float32Array
  aircraft?: Float32Array
  masts?: Float32Array
  traffic?: Float32Array
  curtain?: Float32Array
  landmarks?: Float32Array
  /** A flown track (ribbon + curtain), drawn like the route. */
  flown?: Float32Array
  flownCurtain?: Float32Array
}

export interface SceneStyle {
  exaggeration: number
  showCaps: boolean
  /** [lowM, highM] only-my-levels band, or null. */
  band: [number, number] | null
  highlight: number[]
  inside: number[]
  /** The followed aircraft: a path between it and the camera is drawn see-through, so that it never hides the aircraft. */
  aircraft: { lng: number; lat: number; altM: number } | null
  /** Airspace is built this far (m) around the focus point. */
  airspaceRadiusM: number
  /** Overall airspace opacity factor (0..1). */
  opacity: number
}

const DEFAULT_STYLE: SceneStyle = { exaggeration: 1, showCaps: true, band: null, highlight: [], inside: [], aircraft: null, airspaceRadiusM: Infinity, opacity: 1 }

export class Scene3dLayer implements CustomLayerInterface {
  readonly id: string
  readonly type = 'custom' as const
  readonly renderingMode = '3d' as const
  private map: MLMap | null = null
  private gl: WebGL2RenderingContext | null = null
  private prog: WebGLProgram | null = null
  private loc: Record<string, WebGLUniformLocation | null> = {}
  private gpu: Partial<Record<Part, Gpu>> = {}
  /** What is drawn, kept so that the layer can be added again after a lost WebGL context (onAdd uploads it). */
  private data: Partial<Record<Part, { a: Float32Array; origin: [number, number] }>> = {}
  private style: SceneStyle = { ...DEFAULT_STYLE }

  /** Volume indices for the shader, -1 = unused; filled by setStyle. */
  private readonly hi = new Float32Array(8).fill(-1)
  private readonly inside = new Float32Array(8).fill(-1)
  private readonly matrix = new Float32Array(16)

  constructor(id = 'scene3d') { this.id = id }

  /** Camera of the last frame drawn, for placing screen labels at a 3D point (see project()). */
  private readonly lastFrame = { drawn: false, M: new Float64Array(16), ws: 1, exag: 1 }

  /**
   * Screen position (CSS px) of a point at altitude `altM` (m AMSL) in the last
   * frame drawn, or null when it is behind the camera / off screen.
   */
  project(lng: number, lat: number, altM: number): { x: number; y: number; depth: number } | null {
    const f = this.lastFrame, map = this.map
    if (!f.drawn || !map) return null
    const v = [mercX(lng) * f.ws, mercY(lat) * f.ws, altM * f.exag, 1]
    const c = [0, 1, 2, 3].map((r) => f.M[r]! * v[0]! + f.M[4 + r]! * v[1]! + f.M[8 + r]! * v[2]! + f.M[12 + r]! * v[3]!)
    if (c[3]! <= 0) return null
    const nx = c[0]! / c[3]!, ny = c[1]! / c[3]!
    if (nx < -1.1 || nx > 1.1 || ny < -1.1 || ny > 1.1) return null
    const el = map.getCanvas()
    return { x: ((nx + 1) / 2) * el.clientWidth, y: ((1 - ny) / 2) * el.clientHeight, depth: c[3]! }
  }

  onAdd(map: MLMap, gl: WebGL2RenderingContext): void {
    this.map = map
    this.gl = gl
    const sh = (t: number, s: string) => {
      const o = gl.createShader(t)!
      gl.shaderSource(o, s); gl.compileShader(o)
      if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(`scene3d shader: ${gl.getShaderInfoLog(o) ?? ''}`)
      return o
    }
    const p = gl.createProgram()!
    const shaders = [sh(gl.VERTEX_SHADER, VS), sh(gl.FRAGMENT_SHADER, FS)]
    for (const o of shaders) gl.attachShader(p, o)
    gl.linkProgram(p)
    for (const o of shaders) gl.deleteShader(o) // freed with the program
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`scene3d program: ${gl.getProgramInfoLog(p) ?? ''}`)
    this.prog = p
    for (const n of ['u_matrix', 'u_exag', 'u_band', 'u_hiVol', 'u_inVol', 'u_far', 'u_clear', 'u_alpha', 'u_mode']) this.loc[n] = gl.getUniformLocation(p, n)
    // Everything set so far: before the layer was added, or in a context that was lost (its buffers are gone with it).
    this.gpu = {}
    for (const k of Object.keys(this.data) as Part[]) this.upload(k)
  }

  onRemove(_map: MLMap, gl: WebGL2RenderingContext): void {
    for (const k of Object.keys(this.gpu) as Part[]) this.free(gl, this.gpu[k])
    this.gpu = {}
    if (this.prog) gl.deleteProgram(this.prog)
    this.prog = null
    this.gl = null
    this.map = null
    this.lastFrame.drawn = false
  }

  private free(gl: WebGL2RenderingContext, g: Gpu | undefined) {
    if (!g) return
    gl.deleteBuffer(g.buf)
    gl.deleteVertexArray(g.vao)
  }

  private upload(part: Part): void {
    const gl = this.gl, p = this.prog, d = this.data[part]
    if (!gl || !p) return
    this.free(gl, this.gpu[part])
    delete this.gpu[part]
    if (!d || d.a.length === 0) return
    const vao = gl.createVertexArray()!
    gl.bindVertexArray(vao)
    const buf = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, d.a, gl.STATIC_DRAW)
    const S = VOLUME_STRIDE * 4
    const attr = (name: string, size: number, offset: number) => {
      const l = gl.getAttribLocation(p, name)
      if (l < 0) return
      gl.enableVertexAttribArray(l)
      gl.vertexAttribPointer(l, size, gl.FLOAT, false, S, offset * 4)
    }
    attr('a_pos', 3, 0); attr('a_col', 4, 3); attr('a_t', 1, 7); attr('a_vol', 1, 8); attr('a_range', 2, 9)
    gl.bindVertexArray(null)
    this.gpu[part] = { vao, buf, count: d.a.length / VOLUME_STRIDE, origin: d.origin }
  }

  /**
   * Replace geometry (positions relative to `origin`, mercator). Only the parts given are replaced (undefined keeps,
   * an empty array clears), so a 1 Hz aircraft update does not re-upload the
   * airspace.
   */
  setGeometry(geom: SceneGeometry, origin: [number, number]): void {
    const { airspaceTriangles: tris, wallVertexCount, airspaceLines, ...rest } = geom
    const parts: Partial<Record<Part, Float32Array>> = { ...rest }
    if (tris) {
      const walls = (wallVertexCount ?? tris.length / VOLUME_STRIDE) * VOLUME_STRIDE
      parts.walls = tris.subarray(0, walls)
      parts.caps = tris.subarray(walls)
    }
    if (airspaceLines) parts.lines = airspaceLines
    for (const k of Object.keys(parts) as Part[]) {
      const a = parts[k]
      if (!a) continue
      // Each part keeps the origin it was built around, so parts rebuilt at different times never shift.
      this.data[k] = { a, origin: [origin[0], origin[1]] }
      this.upload(k)
    }
    this.map?.triggerRepaint()
  }

  setStyle(s: Partial<SceneStyle>): void {
    this.style = { ...this.style, ...s }
    for (let i = 0; i < 8; i++) {
      this.hi[i] = this.style.highlight[i] ?? -1
      this.inside[i] = this.style.inside[i] ?? -1
    }
    this.map?.triggerRepaint()
  }

  render(gl: WebGL2RenderingContext, options: { modelViewProjectionMatrix: ArrayLike<number> }): void {
    const p = this.prog, map = this.map
    if (!p || !map) return
    const M = options.modelViewProjectionMatrix
    const ws = 512 * Math.pow(2, map.getZoom())
    const frame = this.lastFrame
    frame.M.set(M); frame.ws = ws; frame.exag = this.style.exaggeration; frame.drawn = true
    const m = this.matrix
    let mo: [number, number] | null = null
    const setOrigin = (o: [number, number]) => {
      if (mo && mo[0] === o[0] && mo[1] === o[1]) return
      mo = o
      const [ox, oy] = o
      for (let r = 0; r < 4; r++) {
        m[r] = M[r]! * ws
        m[4 + r] = M[4 + r]! * ws
        m[8 + r] = M[8 + r]!
        m[12 + r] = M[r]! * ox * ws + M[4 + r]! * oy * ws + M[12 + r]!
      }
      gl.uniformMatrix4fv(this.loc.u_matrix!, false, m)
    }
    const st = this.style
    gl.useProgram(p)
    gl.uniform1f(this.loc.u_exag!, st.exaggeration)
    gl.uniform2f(this.loc.u_band!, st.band ? st.band[0] : 1, st.band ? st.band[1] : 0)
    gl.uniform1fv(this.loc.u_hiVol!, this.hi)
    gl.uniform1fv(this.loc.u_inVol!, this.inside)
    // Clip-space w is the view depth in world pixels. Zoomed out, the camera itself is far away: the distances grow
    // with the depth of the view centre, so what the user looks at never fades.
    const c = map.getCenter()
    const mPerPx = metresPerMercUnit(c.lat) / ws
    const centreM = Math.max(0, M[3]! * mercX(c.lng) * ws + M[7]! * mercY(c.lat) * ws + M[15]!) * mPerPx
    const f = fadeDistancesM(centreM, st.airspaceRadiusM)
    gl.uniform4f(this.loc.u_far!, f[0] / mPerPx, f[1] / mPerPx, f[2] / mPerPx, f[3] / mPerPx)
    const near = st.aircraft
      ? clearDepthsM((M[3]! * mercX(st.aircraft.lng) * ws + M[7]! * mercY(st.aircraft.lat) * ws + M[11]! * st.aircraft.altM * st.exaggeration + M[15]!) * mPerPx)
      : [-2, -1] as const
    gl.uniform2f(this.loc.u_clear!, near[0] / mPerPx, near[1] / mPerPx)
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LEQUAL)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.disable(gl.CULL_FACE)
    const draw = (g: Gpu | undefined, mode: number, alpha: number, prim: number, depthWrite: boolean) => {
      if (!g || alpha <= 0) return
      setOrigin(g.origin)
      gl.depthMask(depthWrite)
      gl.uniform1f(this.loc.u_alpha!, alpha)
      gl.uniform1i(this.loc.u_mode!, mode)
      gl.bindVertexArray(g.vao)
      gl.drawArrays(prim, 0, g.count)
    }
    // Solid things first (they write depth), glass after.
    draw(this.gpu.aircraft, 1, 1, gl.TRIANGLES, true)
    draw(this.gpu.route, 3, 0.95, gl.TRIANGLES, true)
    draw(this.gpu.flown, 3, 0.95, gl.TRIANGLES, true)
    draw(this.gpu.drops, 1, 0.75, gl.TRIANGLES, true)
    draw(this.gpu.masts, 1, 0.95, gl.TRIANGLES, true)
    draw(this.gpu.landmarks, 1, 1, gl.TRIANGLES, true)
    draw(this.gpu.traffic, 1, 1, gl.TRIANGLES, true)
    // The part of a path in front of the aircraft: glass, or it would hide the obstacles behind it.
    if (st.aircraft) {
      draw(this.gpu.route, 4, 0.95, gl.TRIANGLES, false)
      draw(this.gpu.flown, 4, 0.95, gl.TRIANGLES, false)
    }
    draw(this.gpu.curtain, 2, 1, gl.TRIANGLES, false)
    draw(this.gpu.flownCurtain, 2, 1, gl.TRIANGLES, false)
    if (st.showCaps) draw(this.gpu.caps, 1, 0.06 * st.opacity, gl.TRIANGLES, false)
    draw(this.gpu.walls, 0, 0.40 * st.opacity, gl.TRIANGLES, false)
    draw(this.gpu.lines, 1, 1 * st.opacity, gl.LINES, false)
    gl.bindVertexArray(null)
    gl.depthMask(true)
  }
}
