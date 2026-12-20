/**
 * Web Mercator helpers for the 3D scene: positions as fractions of the world
 * square (0..1, the unit MapLibre's MercatorCoordinate uses), and distances.
 * Pure maths, no map library.
 */

export const EARTH_CIRCUMFERENCE_M = 40075016.686

export function mercX(lng: number): number {
  return (180 + lng) / 360
}

export function mercY(lat: number): number {
  const φ = (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180
  return (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + φ / 2))) / 360
}

export function lngFromMercX(x: number): number {
  return x * 360 - 180
}

export function latFromMercY(y: number): number {
  const y2 = 180 - y * 360
  return (360 / Math.PI) * Math.atan(Math.exp((y2 * Math.PI) / 180)) - 90
}

/** Metres per mercator unit at a latitude (world square = circumference × cos φ there). */
export function metresPerMercUnit(lat: number): number {
  return EARTH_CIRCUMFERENCE_M * Math.cos((lat * Math.PI) / 180)
}

/** Great-circle-free local distance in metres (equirectangular; fine at airspace scale). */
export function localDistanceM(aLng: number, aLat: number, bLng: number, bLat: number): number {
  const k = Math.cos((((aLat + bLat) / 2) * Math.PI) / 180)
  const dx = (bLng - aLng) * 111320 * k
  const dy = (bLat - aLat) * 110540
  return Math.hypot(dx, dy)
}

/** Point `distM` metres from (lng, lat) on true bearing `brgDeg` (local flat approximation). */
export function offsetLngLat(lng: number, lat: number, brgDeg: number, distM: number): [number, number] {
  const r = (brgDeg * Math.PI) / 180
  const dLat = (Math.cos(r) * distM) / 110540
  const dLng = (Math.sin(r) * distM) / (111320 * Math.cos((lat * Math.PI) / 180))
  return [lng + dLng, lat + dLat]
}
