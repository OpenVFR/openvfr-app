/**
 * Points along a route's legs, for "which country / cell / terrain does the route touch" questions. One sampler for all
 * of them (country scope, route prompts, traffic cells, offline readiness), with the same flat-earth leg length -- fine
 * at the step sizes used (a few km to tens of km).
 */

export interface LatLngPoint { lat: number; lng: number }

const KM_PER_DEG = 111

/** Leg length in km (equirectangular at the leg's mean latitude). */
export function legKm(a: LatLngPoint, b: LatLngPoint): number {
  return Math.hypot((b.lat - a.lat) * KM_PER_DEG, (b.lng - a.lng) * KM_PER_DEG * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180))
}

/** The first waypoint, then every leg cut into equal pieces no longer than `stepKm` (each leg's end included). */
export function samplesAlongRoute(route: readonly LatLngPoint[], stepKm: number): LatLngPoint[] {
  const out: LatLngPoint[] = route.length > 0 ? [{ lat: route[0]!.lat, lng: route[0]!.lng }] : []
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1]!, b = route[i]!
    const n = Math.max(1, Math.ceil(legKm(a, b) / stepKm))
    for (let k = 1; k <= n; k++) out.push({ lat: a.lat + (b.lat - a.lat) * k / n, lng: a.lng + (b.lng - a.lng) * k / n })
  }
  return out
}
