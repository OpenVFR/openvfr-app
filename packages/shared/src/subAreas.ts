/**
 * subAreas — drop sub-areas that are fully covered by their parent airspace.
 *
 * Danger/restricted areas are often published as a parent plus lettered
 * sub-areas that tile it (ESR121 REVINGE = ESR121A + ESR121B, same limits).
 * Warning on both the parent and the child shows the same hazard twice, so the
 * alert hooks drop the child when a same-limits parent covers it.
 *
 * Often there is no parent at all: Revinge is published only as ESR121A and
 * ESR121B, two adjoining areas with the same limits. Flying across them gave
 * one red card per sub-area (plus entered/left toasts at the shared border),
 * so adjoining same-limits siblings are merged into one airspace
 * ("ESR121 REVINGE (A, B)") with a MultiPolygon geometry.
 */

import { pointInPolygon } from './airspaceGeometry'

type Geom = { type: 'Polygon'; coordinates: number[][][] } | { type: 'MultiPolygon'; coordinates: number[][][][] }
export type SubAreaCandidate = {
  name: string; cls: string; type: string; lower_ft: number; upper_ft: number; geometry: Geom
}

/** "ESR121B REVINGE" -> { base: "ESR121 REVINGE", sub: "B" }; sub '' when not a sub-area. */
function split(name: string): { base: string; sub: string } {
  const m = /^([A-Z]+\d+)([A-Z]?)(\s.*)?$/.exec(name)
  return m ? { base: m[1] + (m[3] ?? ''), sub: m[2] } : { base: name, sub: '' }
}

function outerRings(g: Geom): number[][][] {
  return g.type === 'Polygon' ? [g.coordinates[0]] : g.coordinates.map((p) => p[0])
}

/** Every vertex of the child, nudged 5% toward the child's mean vertex (so
 *  shared boundary edges don't fail the test), lies inside the parent. */
function covers(parent: Geom, child: Geom): boolean {
  for (const ring of outerRings(child)) {
    const pts = ring.slice(0, -1)
    if (pts.length === 0) return false
    const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length
    const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length
    for (const [x, y] of pts) {
      if (!pointInPolygon(y + (cy - y) * 0.05, x + (cx - x) * 0.05, parent)) return false
    }
  }
  return true
}

export function dropCoveredSubAreas<T extends SubAreaCandidate>(features: T[]): T[] {
  const parents = new Map<string, T[]>()
  for (const f of features) {
    const { base, sub } = split(f.name)
    if (sub !== '') continue
    const k = `${base}::${f.cls}::${f.type}::${f.lower_ft}-${f.upper_ft}`
    const list = parents.get(k)
    if (list) list.push(f); else parents.set(k, [f])
  }
  return features.filter((f) => {
    const { base, sub } = split(f.name)
    if (sub === '') return true
    const ps = parents.get(`${base}::${f.cls}::${f.type}::${f.lower_ft}-${f.upper_ft}`)
    return !ps?.some((p) => covers(p.geometry, f.geometry))
  })
}

/** Vertices closer than this (degrees, ~10 m) count as shared. */
const TOUCH_EPS = 1e-4

function vertices(g: Geom): number[][] {
  return outerRings(g).flatMap((r) => r.slice(0, -1))
}

/** The areas share a vertex, or a vertex of one lies inside the other. */
function touches(a: Geom, b: Geom): boolean {
  const va = vertices(a), vb = vertices(b)
  for (const p of va) {
    for (const q of vb) {
      if (Math.abs(p[0] - q[0]) < TOUCH_EPS && Math.abs(p[1] - q[1]) < TOUCH_EPS) return true
    }
  }
  return va.some(([x, y]) => pointInPolygon(y, x, b)) || vb.some(([x, y]) => pointInPolygon(y, x, a))
}

function polygons(g: Geom): number[][][][] {
  return g.type === 'Polygon' ? [g.coordinates] : g.coordinates
}

/**
 * Merge adjoining lettered siblings with the same class, type and limits
 * (ESR121A + ESR121B REVINGE) into one feature named "ESR121 REVINGE (A, B)".
 * Siblings apart from each other, or with other limits, stay separate. The
 * merged feature keeps the first sibling's other fields: a caller that keys
 * features by name has to rebuild the key.
 */
export function mergeSiblingSubAreas<T extends SubAreaCandidate>(features: T[]): T[] {
  const groups = new Map<string, number[]>()
  features.forEach((f, i) => {
    const { base, sub } = split(f.name)
    if (sub === '') return
    const k = `${base}::${f.cls}::${f.type}::${f.lower_ft}-${f.upper_ft}`
    const list = groups.get(k)
    if (list) list.push(i); else groups.set(k, [i])
  })
  const replaced = new Map<number, T | null>()   // index -> merged feature, or null (merged away)
  for (const idx of groups.values()) {
    if (idx.length < 2) continue
    // Connected clusters (union-find over touching pairs).
    const root = idx.map((_, i) => i)
    const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i])))
    for (let i = 0; i < idx.length; i++) {
      for (let j = i + 1; j < idx.length; j++) {
        if (find(i) !== find(j) && touches(features[idx[i]].geometry, features[idx[j]].geometry)) root[find(j)] = find(i)
      }
    }
    const clusters = new Map<number, number[]>()
    idx.forEach((fi, i) => {
      const r = find(i)
      const c = clusters.get(r)
      if (c) c.push(fi); else clusters.set(r, [fi])
    })
    for (const members of clusters.values()) {
      if (members.length < 2) continue
      const first = features[members[0]]
      const { base } = split(first.name)
      const subs = [...new Set(members.map((m) => split(features[m].name).sub))].sort()
      const name = `${base} (${subs.join(', ')})`
      const geometry: Geom = { type: 'MultiPolygon', coordinates: members.flatMap((mi) => polygons(features[mi].geometry)) }
      replaced.set(members[0], { ...first, name, geometry })
      for (const mi of members.slice(1)) replaced.set(mi, null)
    }
  }
  const out: T[] = []
  features.forEach((f, i) => {
    const r = replaced.has(i) ? replaced.get(i) : f
    if (r) out.push(r)
  })
  return out
}

/** Parent + covered sub-areas warn once, adjoining siblings warn once. */
export function collapseSubAreas<T extends SubAreaCandidate>(features: T[]): T[] {
  return mergeSiblingSubAreas(dropCoveredSubAreas(features))
}
