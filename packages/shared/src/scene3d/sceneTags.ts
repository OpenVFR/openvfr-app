/**
 * The name tags of the 3D view: which airspace, aerodromes and aircraft get one, in what order and size. Order matters:
 * where two tags overlap on screen the earlier one wins (glLabels).
 */
import { airspaceDisplayClass, airspaceVolumeColor, isControlledLayerClass, needsClearance } from '../airspaceColors'
import { AERODROME_COLORS, TRAFFIC_3D_COLOR } from '../featureColors'
import { formatNumber } from '../formatNumber'
import type { VolumeMeta } from './airspaceMesh'
import { FT_TO_M } from './limits3d'
import { localDistanceM } from './mercator'
import { airspaceKey, limitsText, volumeTitle } from './pathAirspace'
import type { PointFeatureLike } from './spots'

const MAX_VOLUME_TAGS = 10
/** The first few tags show limits; the rest, and those farther than TAG_FULL_M, the name only. */
const FULL_VOLUME_TAGS = 4
const TAG_FULL_M = 25_000
/** Farther than this from the view centre: no tag (unless being entered). */
const TAG_RANGE_M = 40_000
const MAX_AERODROME_TAGS = 6
const MAX_TRAFFIC_TAGS = 6

/** One name tag; drawn by the web app's glLabels. */
export interface SceneLabel {
  key: string
  lng: number
  lat: number
  altM: number
  title: string
  sub: string
  color: string
  /** Emphasised (being entered / ahead). */
  hot?: boolean
  /** Far away or less important: the name only. */
  small?: boolean
}

export interface AlertLike { name: string; lower: string; upper: string; inside: boolean }

export interface TrafficLike {
  icao24: string; callsign: string | null; lat: number; lon: number; altFt: number; trackDeg: number; onGround: boolean
}

export interface AerodromeTag { id: string; lng: number; lat: number; elevM: number; title: string; sub: string; towered: boolean }

/** Alert → volume index by name and published limits (the same feature both sides). */
export function alertVolumes(volumes: readonly VolumeMeta[], alerts: readonly AlertLike[]): { ahead: number[]; inside: number[] } {
  const ahead: number[] = [], inside: number[] = []
  for (const a of alerts) {
    const key = airspaceKey({ name: a.name, lowerText: a.lower, upperText: a.upper })
    const v = volumes.find((m) => airspaceKey(m) === key)
    if (!v) continue
    ;(a.inside ? inside : ahead).push(v.index)
  }
  return { ahead, inside }
}

/** Tag order: what restricts a VFR flight first (restricted, CTR, controlled), activity areas last. */
function volumeRank(v: VolumeMeta): number {
  const d = airspaceDisplayClass(v.cls, v.type)
  if (d === 'R' || d === 'P' || d === 'TRA') return 0
  if (v.type === 'CTR') return 1
  if (needsClearance(d)) return 2
  if (isControlledLayerClass(d) || ['RMZ', 'TMZ', 'ATZ'].includes(v.type)) return 3
  return 4
}

/** Tag height: on the ceiling, but no higher than 2,500 m over the floor (an UNL top would put it out of sight). */
function volumeTagAltM(v: VolumeMeta): number {
  const floor = Number.isFinite(v.bottomM) ? v.bottomM : 800
  return Math.min(Number.isFinite(v.topM) ? v.topM : floor + 2500, floor + 2500)
}

/** Aerodromes worth a tag (no heliports), from the aerodrome dataset. */
export function aerodromeTags(features: readonly PointFeatureLike[]): AerodromeTag[] {
  const out: AerodromeTag[] = []
  for (const f of features) {
    const p = f.properties
    if (!p || f.geometry?.type !== 'Point' || p.type === 'HP') continue
    const [lng, lat] = f.geometry.coordinates as [number, number]
    const icao = String(p.icao ?? ''), name = String(p.name ?? ''), ft = Number(p.elevation_ft)
    if (!icao && !name) continue
    const known = p.elevation_ft != null && Number.isFinite(ft)
    out.push({
      id: `${icao}|${lng}|${lat}`, lng, lat, elevM: known ? ft * FT_TO_M : 0, title: icao || name,
      sub: [icao ? name : '', known ? `${formatNumber(Math.round(ft))} ft` : ''].filter(Boolean).join(' · '), towered: p.towered === true,
    })
  }
  return out
}

/** Tags in order: airspace being entered, near aerodromes with a tower, the nearest airspace, other aerodromes, the rest
 *  of the airspace, aircraft. */
export function sceneTags(input: {
  centre: { lng: number; lat: number }
  volumes: readonly VolumeMeta[]
  /** Indices of the volumes being entered. */
  hot: ReadonlySet<number>
  aerodromes: readonly AerodromeTag[]
  traffic: readonly TrafficLike[]
}): SceneLabel[] {
  const { centre: c, hot } = input
  const dist = (lng: number, lat: number) => localDistanceM(c.lng, c.lat, lng, lat)
  const isHot = (v: VolumeMeta) => Number(hot.has(v.index))

  const airspace: SceneLabel[] = []
  const names = new Set<string>()
  const byRank = input.volumes
    .map((v) => ({ v, d: dist(v.labelLng, v.labelLat), r: volumeRank(v) }))
    .sort((a, b) => isHot(b.v) - isHot(a.v) || a.r - b.r || a.d - b.d)
  for (const { v, d } of byRank) {
    if (airspace.length >= MAX_VOLUME_TAGS) break
    if (d > TAG_RANGE_M && !hot.has(v.index)) continue
    const key = airspaceKey(v)
    if (names.has(key) || !v.name) continue
    names.add(key)
    airspace.push({
      key: `v${v.index}`, lng: v.labelLng, lat: v.labelLat, altM: volumeTagAltM(v), title: volumeTitle(v).title, sub: limitsText(v),
      color: airspaceVolumeColor(v.cls, v.type), hot: hot.has(v.index), small: airspace.length >= FULL_VOLUME_TAGS || d > TAG_FULL_M,
    })
  }

  const main: SceneLabel[] = [], other: SceneLabel[] = []
  const ads = input.aerodromes
    .map((a) => ({ a, d: dist(a.lng, a.lat) }))
    .filter((x) => x.d <= TAG_RANGE_M)
    .sort((x, y) => Number(y.a.towered) - Number(x.a.towered) || x.d - y.d)
    .slice(0, MAX_AERODROME_TAGS)
  for (const { a, d } of ads) {
    const small = d > TAG_FULL_M
    ;(a.towered && !small ? main : other).push({
      key: `a${a.id}`, lng: a.lng, lat: a.lat, altM: a.elevM + 40, title: a.title, sub: a.sub, color: AERODROME_COLORS.default, small,
    })
  }

  const aircraft = input.traffic
    .filter((t) => !t.onGround)
    .map((t) => ({ t, d: dist(t.lon, t.lat) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, MAX_TRAFFIC_TAGS)
    .map(({ t }): SceneLabel => ({
      key: `t${t.icao24}`, lng: t.lon, lat: t.lat, altM: t.altFt * FT_TO_M + 60, title: t.callsign?.trim() || t.icao24.toUpperCase(),
      sub: `${Math.round(t.altFt / 100) * 100} ft`, color: TRAFFIC_3D_COLOR,
    }))

  const hotCount = airspace.filter((l) => l.hot).length
  const full = Math.max(hotCount, FULL_VOLUME_TAGS)
  return [...airspace.slice(0, hotCount), ...main, ...airspace.slice(hotCount, full), ...other, ...airspace.slice(full), ...aircraft]
}
