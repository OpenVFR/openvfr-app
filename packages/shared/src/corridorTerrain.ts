/**
 * corridorTerrain -- the terrain along a planned route, for flying without a connection through a country whose terrain
 * archive (up to ~150 MB) is not on the device: which tiles of the archive lie near the route, and heights from such
 * tiles once stored. Heights read exactly as from the whole archive (terrainDem): deepest zoom, same decoder.
 */
import { decodeTerrariumTile, latLngToTilePixel, TILE_PX, type CoveringDem, type DemBounds } from './terrainDem'
import { countryAt, nearestCountry } from './countryShapes'
import { FT_PER_M } from './obstacleHeights'
import { samplesAlongRoute, type LatLngPoint } from './routeSamples'

/** Half width of the stored strip: covers a diversion around weather or airspace, and the profile's look-ahead off track. */
export const CORRIDOR_NM = 10
const KM_PER_NM = 1.852
const KM_PER_DEG = 111.32
const STEP_KM = 3
/** Over the sea a tile belongs to the nearest coast within this. */
const SEA_KM = 30

export interface TileXY { x: number; y: number }
export const tileKey = (t: TileXY): string => `${t.x}/${t.y}`

const countryNear = (p: LatLngPoint): string | null => countryAt(p.lat, p.lng) ?? nearestCountry(p.lat, p.lng, SEA_KM) ?? null

/** The countries whose terrain the strip along the route is made of, in route order. */
export function corridorCountries(route: readonly LatLngPoint[]): string[] {
  if (route.length < 2) return []
  return [...new Set(samplesAlongRoute(route, STEP_KM).map(countryNear))].filter((cc) => cc !== null)
}

/** Zoom-`z` tiles within `halfWidthNm` of the route, per country the route is in there (over the sea the nearest coast's),
 *  in route order. */
export function corridorTiles(route: readonly LatLngPoint[], z: number, halfWidthNm = CORRIDOR_NM): Map<string, TileXY[]> {
  const out = new Map<string, Map<string, TileXY>>()
  if (route.length < 2) return new Map()
  // half a step more, so that the strip has its full width between two samples too
  const km = halfWidthNm * KM_PER_NM + STEP_KM / 2
  for (const p of samplesAlongRoute(route, STEP_KM)) {
    const cc = countryNear(p)
    if (!cc) continue
    let tiles = out.get(cc)
    if (!tiles) out.set(cc, (tiles = new Map()))
    const dLat = km / KM_PER_DEG, dLng = dLat / Math.max(0.05, Math.cos((p.lat * Math.PI) / 180))
    const nw = latLngToTilePixel(p.lat + dLat, p.lng - dLng, z), se = latLngToTilePixel(p.lat - dLat, p.lng + dLng, z)
    for (let y = nw.y; y <= se.y; y++) for (let x = nw.x; x <= se.x; x++) tiles.set(tileKey({ x, y }), { x, y })
  }
  return new Map([...out].map(([cc, t]) => [cc, [...t.values()]]))
}

/** Decoded tiles kept (128 KB each), like PmtilesDem. */
const CACHE_TILES = 6

/** Heights from stored single tiles of one country's archive. No tile there = not covered (never a guess). */
export class StoredTilesDem implements CoveringDem {
  readonly country: string
  readonly realAbroad: boolean
  private readonly cache = new Map<string, Promise<Int16Array | null>>()

  constructor(private readonly o: {
    country: string
    /** The tiles are from an archive with real heights past the border (terrainDem demRealAbroad). */
    realAbroad: boolean
    zoom: number
    /** The archive's bounds: past them its edge tiles only repeat the last known height. */
    bounds: DemBounds
    has: (t: TileXY) => boolean
    read: (t: TileXY) => Promise<Uint8Array>
  }) {
    this.country = o.country
    this.realAbroad = o.realAbroad
  }

  private inBounds(lat: number, lng: number): boolean {
    const b = this.o.bounds
    return lng >= b.minLon && lng <= b.maxLon && lat >= b.minLat && lat <= b.maxLat
  }

  async covers(lat: number, lng: number): Promise<boolean> {
    return this.inBounds(lat, lng) && this.o.has(latLngToTilePixel(lat, lng, this.o.zoom))
  }

  async elevationFt(lat: number, lng: number): Promise<number | null> {
    const t = latLngToTilePixel(lat, lng, this.o.zoom)
    if (!this.inBounds(lat, lng) || !this.o.has(t)) return null
    const m = (await this.tile(t))?.[t.py * TILE_PX + t.px]
    return m == null ? null : Math.round(m * FT_PER_M)
  }

  private tile(t: TileXY): Promise<Int16Array | null> {
    const key = tileKey(t)
    let p = this.cache.get(key)
    if (p) this.cache.delete(key) // to the end: least recently used first
    else {
      p = this.o.read(t).then(decodeTerrariumTile)
      p.catch(() => this.cache.delete(key)) // a failed read is asked again
    }
    this.cache.set(key, p)
    while (this.cache.size > CACHE_TILES) this.cache.delete(this.cache.keys().next().value!)
    return p
  }
}
