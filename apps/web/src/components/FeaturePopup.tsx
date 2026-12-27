import type React from 'react'
import type { AirspaceSubject } from './AirspacePopup'
import RouteActionButton, { type RouteActionProps } from './RouteActionButton'
import css from './FeaturePopup.module.css'
import { TRAFFIC_CATEGORY_LABEL, trafficAircraftLabel, trafficDeviceLabel, trafficNetworkLabel } from '@open-vfr/shared/trafficState'
import { IconX } from '@tabler/icons-react'
import { orbitLabel, type LocalAreaInfo } from '@open-vfr/shared/aerodromeDetails'
import { useLocalInfo } from '../utils/aerodromeDetails'
import { formatNumber } from '@open-vfr/shared/formatNumber'
import { groupRows } from '@open-vfr/shared/pointSymbolStyle'
import { obstacleFigures, landmarkFigures, obstacleFigureRows } from '@open-vfr/shared/obstaclePopup'
import { navaidSubtitle, isNdbType, waypointTypeLabel, navaidBaseRows } from '@open-vfr/shared/waypointLabels'
import { useUnits } from '../db/useSettings'
import { airspaceLimitLabel } from '@open-vfr/shared/units'
import { LANDMARK_COLORS, OBSTACLE_COLORS, NAVAID_COLORS, WAYPOINT_COLORS } from '@open-vfr/shared/featureColors'

// ── Feature type definitions ──────────────────────────────────────────────────
// Each variant carries only the properties available in its GeoJSON source.

export interface NavaidFeature {
  kind: 'navaid'
  id: string
  name: string
  navaid_type: string   // e.g. DVOR, DVOR/DME, NDB, HOMER
  freq_str: string      // formatted frequency, e.g. "116.45" or "340.0"
  has_dme: boolean
  elevation_ft: number | null
}

export interface WaypointFeature {
  kind: 'waypoint'
  id: string
  name: string
  wp_type: string       // MRP | RP | ENR | ICAO
  aerodrome: string | null
}

export interface ObstacleFeature {
  kind: 'obstacle'
  obstacleKind: string  // wind_turbine | tower | chimney | building | other
  name: string
  elevation_ft: number
  height_m: number      // AGL height in metres; 0 if unknown
  height_est_m?: number // the data's own estimate when height_m is unknown (e.g. 45 m for a Danish household turbine)
  group?: number        // how many the tapped symbol stands for (pointSymbolStyle)
  groupTop?: { ft: number; estimated: boolean }  // highest top of that group when above its own
}

export interface LandmarkFeature {
  kind: 'landmark'
  landmarkKind: string  // landmarkKind(): church | mast | floodlight | windmill | water_tower | chimney | lighthouse
  name: string
  height_m: number      // 0 if not tagged in OSM
  group?: number        // how many the tapped symbol stands for
}


export interface TrafficFeature {
  kind: 'traffic'
  icao24: string
  callsign: string | null
  altFt: number
  speedKts: number
  trackDeg: number
  vertFpm: number
  relAltFt: number | null
  category: number | null
  onGround: boolean
  source:   'opensky' | 'ogn'
  registration: string | null
  typeCode: string | null
  model:    string | null
}

export interface RegionalNotamFeature {
  kind: 'regionalNotam'
  notamId:        string       // NOTAM number, e.g. "B2671/26"
  text:           string
  effective:      string | null
  expires:        string | null
  classification: string | null
  radiusNm:       number | null
}

/** A noise-sensitive area, circuit line or other local area of an aerodrome (aerodrome-details layers). */
export interface LocalAreaFeature extends LocalAreaInfo {
  kind: 'localArea'
  /** Airspace over the tapped point (an area is usually inside a CTR/TMA): shown under the area so it is not lost. */
  airspace?: { class: string; name: string; lower: string; upper: string }[]
}

/** One of the pilot's saved places. */
export interface PlaceFeature {
  kind: 'place'
  id: string
  name: string
  folder: string
}

export type PointFeature =
  | PlaceFeature
  | NavaidFeature
  | WaypointFeature
  | ObstacleFeature
  | LandmarkFeature
  | TrafficFeature
  | RegionalNotamFeature
  | LocalAreaFeature

// ── Label maps ────────────────────────────────────────────────────────────────

const OBSTACLE_KIND_LABEL: Record<string, string> = {
  wind_turbine: 'Wind Turbine',
  tower:        'Tower / Mast',
  chimney:      'Chimney',
  building:     'Building',
  other:        'Obstacle',
}

const LANDMARK_KIND_LABEL: Record<string, string> = {
  church:      'Church',
  mast:        'Radio / Telecom Mast',
  windmill:    'Windmill',
  water_tower: 'Water Tower',
  lighthouse: 'Lighthouse',
  chimney:     'Chimney (OSM)',
  floodlight:  'Floodlight',
}

// ── Sub-renderers ─────────────────────────────────────────────────────────────

function PointHeader({ subject }: { subject: AirspaceSubject }) {
  // The same header as the airspace popup and the native app: symbol, the name on top, what it is below.
  return (
    <div className={css.headerContent}>
      {subject.symbol && (
        <span
          className={css.headerSymbol}
          style={{ backgroundColor: subject.symbol.color, WebkitMaskImage: `url(${subject.symbol.url})`, maskImage: `url(${subject.symbol.url})` }}
          aria-hidden="true"
        />
      )}
      <div className={css.headerStack}>
        <span className={css.bigId}>{subject.name || subject.kindLabel}</span>
        {subject.name && <span className={css.subTitle}>{subject.kindLabel}</span>}
      </div>
    </div>
  )
}

/** The body of every point popup (navaid, reporting point, obstacle, landmark), built from the same subject as the header and the airspace
 *  popup, so the plain popup and the one with the airspace cannot drift apart: the plain rows, then the figures in the pilot's units. */
function PointBody({ subject, lead, children }: { subject: AirspaceSubject; lead?: React.ReactNode; children?: React.ReactNode }) {
  const [units] = useUnits()
  const holdRows = useHoldingRows(subject.holding)
  const rows = [...(subject.rows ?? []), ...holdRows, ...obstacleFigureRows(subject.figures ?? {}, units)]
  return (
    <div className={css.body}>
      {lead}
      {rows.map((r, i) => (
        <div key={i} className={css.row}>
          <span className={css.label}>{r.label}</span>
          <span className={css.value}>{r.value}</span>
        </div>
      ))}
      {children}
      {subject.source && <div className={css.source}>{subject.source}</div>}
    </div>
  )
}




/** Orbit direction and where to hold, from the aerodrome's local information (experimental): rows for a holding point. */
export function useHoldingRows(holding: { aerodrome: string; name: string } | undefined): { label: string; value: string }[] {
  const info = useLocalInfo(holding?.aerodrome, !!holding)
  const h = holding ? info?.holdings.find(x => x.name.toUpperCase() === holding.name) : undefined
  if (!h) return []
  const pending = info?.provenance['holdings']?.review === 'pending'
  return [
    ...(h.direction ? [{ label: 'Orbit', value: `${orbitLabel(h.direction)}${pending ? ' (unreviewed)' : ''}` }] : []),
    ...(h.description ? [{ label: 'Hold', value: h.description }] : []),
  ]
}






function TrafficHeader({ f }: { f: TrafficFeature }) {
  return (
    <div className={css.headerContent}>
      <span className={css.bigId}>{f.callsign ?? f.icao24}</span>
      {f.registration && <span className={css.typeTag}>{f.registration}</span>}
      {f.callsign && <span className={css.typeTag}>{f.icao24.toUpperCase()}</span>}
      <span className={css.typeTag}>{trafficDeviceLabel(f.icao24)}</span>
    </div>
  )
}

function TrafficBody({ f }: { f: TrafficFeature }) {
  const vertArrow = f.vertFpm > 100 ? ' ↑' : f.vertFpm < -100 ? ' ↓' : ' →'
  const aircraft = trafficAircraftLabel(f.model, f.typeCode)
  return (
    <div className={css.body}>
      <div className={css.row}>
        <span className={css.label}>Altitude</span>
        <span className={css.value}>{f.onGround ? 'On ground' : `${formatNumber(f.altFt)} ft${vertArrow}`}</span>
      </div>
      {!f.onGround && f.relAltFt !== null && (
        <div className={css.row}>
          <span className={css.label}>Relative alt</span>
          <span className={css.value}>{f.relAltFt > 0 ? '+' : ''}{formatNumber(f.relAltFt)} ft</span>
        </div>
      )}
      <div className={css.row}>
        <span className={css.label}>Speed</span>
        <span className={css.value}>{f.speedKts} kt</span>
      </div>
      <div className={css.row}>
        <span className={css.label}>Track</span>
        <span className={css.value}>{f.trackDeg}°</span>
      </div>
      {!f.onGround && (
        <div className={css.row}>
          <span className={css.label}>Vert rate</span>
          <span className={css.value}>{f.vertFpm > 0 ? '+' : ''}{formatNumber(f.vertFpm)} fpm</span>
        </div>
      )}
      {aircraft && (
        <div className={css.row}>
          <span className={css.label}>Aircraft</span>
          <span className={css.value}>{aircraft}</span>
        </div>
      )}
      {f.category !== null && f.category > 0 && (
        <div className={css.row}>
          <span className={css.label}>Category</span>
          <span className={css.value}>{TRAFFIC_CATEGORY_LABEL[f.category] ?? `Cat ${f.category}`}</span>
        </div>
      )}
      <div className={css.source}>© {trafficNetworkLabel(f.source)}</div>
    </div>
  )
}

function LocalAreaHeader({ f }: { f: LocalAreaFeature }) {
  return (
    <div className={css.headerContent}>
      <span className={css.typeTag}>{f.kindLabel}</span>
    </div>
  )
}

function LocalAreaBody({ f }: { f: LocalAreaFeature }) {
  const [units] = useUnits()
  return (
    <div className={css.body}>
      {f.name && <div className={css.name}>{f.name}</div>}
      {f.note && <div className={css.row}><span className={css.value}>{f.note}</span></div>}
      {f.limits && !f.below && (
        <div className={css.row}>
          <span className={css.label}>Limits</span>
          <span className={css.value}>{f.limits}</span>
        </div>
      )}
      <div className={css.row}>
        <span className={css.label}>Aerodrome</span>
        <span className={css.value}>{f.aerodrome}</span>
      </div>
      {f.approximate && (
        <div className={css.row}>
          <span className={css.label}>Outline</span>
          <span className={css.value}>Approximate{f.accuracyM ? `, about ±${f.accuracyM} m` : ''}: drawn from a map, not surveyed</span>
        </div>
      )}
      {f.pending && <div className={css.row}><span className={css.value}>Unreviewed</span></div>}
      {f.airspace && f.airspace.length > 0 && (
        <div className={css.row}>
          <span className={css.label}>Airspace here</span>
          <span className={css.value}>{f.airspace.map(a => `${a.class} ${a.name} ${airspaceLimitLabel(a.lower, units)}–${airspaceLimitLabel(a.upper, units)}`).join(' · ')}</span>
        </div>
      )}
      {f.source && <div className={css.source}>Source: {f.source}</div>}
    </div>
  )
}

// (former RegionalNotamHeader/RegionalNotamBody removed -- see PointFeature comment above)

// ── Main component ────────────────────────────────────────────────────────────

interface Props {
  feature: PointFeature
  onClose: () => void
  /** Route button (navaids, reporting points): "Start route here", "Add to route", "Direct to"... */
  routeAction?: RouteActionProps
}

export default function FeaturePopup({ feature: f, onClose, routeAction }: Props) {
  let header: React.ReactNode
  let body: React.ReactNode

  // A navaid, reporting point, obstacle or landmark: one subject feeds the header and the body.
  const subject = f.kind === 'navaid' || f.kind === 'waypoint' || f.kind === 'obstacle' || f.kind === 'landmark' || f.kind === 'place' ? pointAirspaceSubject(f) : null

  switch (f.kind) {
    case 'navaid':
    case 'obstacle':
    case 'landmark':
    case 'place':
      header = <PointHeader subject={subject!} />
      body   = <PointBody subject={subject!} />
      break
    case 'waypoint':
      header = <PointHeader subject={subject!} />
      body   = (
        <PointBody
          subject={subject!}
          lead={f.name && f.name !== f.id ? <div className={css.name}>{f.name}</div> : undefined}
        />
      )
      break
    case 'traffic':
      header = <TrafficHeader f={f} />
      body   = <TrafficBody   f={f} />
      break
    case 'localArea':
      header = <LocalAreaHeader f={f} />
      body   = <LocalAreaBody   f={f} />
      break
  }

  return (
    <div className={css.panel}>
      <div className={css.header}>
        {header}
        {routeAction && <span className={css.routeAction}><RouteActionButton {...routeAction} /></span>}
        <button className={css.close} onClick={onClose} aria-label="Close"><IconX size={14} aria-hidden="true" /></button>
      </div>
      {body}
    </div>
  )
}

// The map's own symbols (public/poi_icons, tinted like the map layers: obstacleIcons.ts / landmarkIcons.ts).
const OBSTACLE_SYMBOL: Record<string, { url: string; color: string }> = {
  wind_turbine: { url: '/poi_icons/obs-wind-turbine.svg', color: OBSTACLE_COLORS.windTurbine },
  tower:        { url: '/poi_icons/obs-tower.svg',        color: OBSTACLE_COLORS.tower },
  chimney:      { url: '/poi_icons/obs-chimney.svg',      color: OBSTACLE_COLORS.chimney },
  building:     { url: '/poi_icons/obs-building.svg',     color: OBSTACLE_COLORS.building },
  water_tower:  { url: '/poi_icons/lmk-water-tower.svg',  color: OBSTACLE_COLORS.waterTower },
  other:        { url: '/poi_icons/obs-other.svg',        color: OBSTACLE_COLORS.default },
}
const LANDMARK_SYMBOL: Record<string, { url: string; color: string }> = {
  church:      { url: '/poi_icons/lmk-church.svg',      color: LANDMARK_COLORS.church },
  mast:        { url: '/poi_icons/lmk-mast.svg',        color: LANDMARK_COLORS.mast },
  windmill:    { url: '/poi_icons/lmk-windmill.svg',    color: LANDMARK_COLORS.windmill },
  water_tower: { url: '/poi_icons/lmk-water-tower.svg', color: LANDMARK_COLORS.water_tower },
  chimney:     { url: '/poi_icons/lmk-chimney.svg',     color: LANDMARK_COLORS.chimney },
  lighthouse:  { url: '/poi_icons/lmk-lighthouse.svg',  color: LANDMARK_COLORS.lighthouse },
  floodlight:  { url: '/poi_icons/lmk-floodlight.svg',  color: LANDMARK_COLORS.floodlight },
}

/** The tapped obstacle / landmark as the card above the airspace layers around and above it (AirspacePopup's `subject`). */
export function pointAirspaceSubject(f: ObstacleFeature | LandmarkFeature | NavaidFeature | WaypointFeature | PlaceFeature): AirspaceSubject {
  if (f.kind === 'place') {
    return {
      symbol: { url: '/poi_icons/user-place.svg', color: '#facc15' },
      kindLabel: f.folder ? `Saved place · ${f.folder}` : 'Saved place',
      name: f.name || undefined,
      rows: [],
    }
  }
  if (f.kind === 'navaid') {
    return {
      symbol: isNdbType(f.navaid_type) ? { url: '/poi_icons/nav-ndb.svg', color: NAVAID_COLORS.ndb } : { url: '/poi_icons/nav-vor.svg', color: NAVAID_COLORS.vor },
      kindLabel: navaidSubtitle(f),
      name: f.name || f.id || undefined,
      rows: navaidBaseRows(f),
      figures: { elevationFt: f.elevation_ft },
    }
  }
  if (f.kind === 'waypoint') {
    return {
      symbol: f.wp_type === 'MRP' ? { url: '/poi_icons/wp-mrp.svg', color: WAYPOINT_COLORS.mrp } : { url: '/poi_icons/wp-rp.svg', color: WAYPOINT_COLORS.rp },
      kindLabel: waypointTypeLabel(f.wp_type),
      name: f.id || f.name || undefined,
      rows: f.aerodrome ? [{ label: 'Aerodrome', value: f.aerodrome }] : [],
      // A holding point also shows its orbit and where to hold (from the aerodrome's local information).
      holding: f.aerodrome && /^HOLDING\s/i.test(f.name) ? { aerodrome: f.aerodrome, name: f.name.replace(/^HOLDING\s+/i, '').toUpperCase() } : undefined,
    }
  }
  if (f.kind === 'obstacle') {
    return {
      symbol: OBSTACLE_SYMBOL[f.obstacleKind] ?? OBSTACLE_SYMBOL.other,
      kindLabel: OBSTACLE_KIND_LABEL[f.obstacleKind] ?? 'Obstacle',
      name: f.name || undefined,
      rows: groupRows(f.group, 'obstacle'),
      figures: { ...obstacleFigures(f.obstacleKind, f.height_m, f.height_est_m, f.elevation_ft), groupTop: f.groupTop },
      source: '© openAIP (CC BY-NC 4.0), OpenStreetMap contributors (ODbL)',
    }
  }
  return {
    symbol: LANDMARK_SYMBOL[f.landmarkKind] ?? LANDMARK_SYMBOL.church,
    kindLabel: LANDMARK_KIND_LABEL[f.landmarkKind] ?? 'Landmark',
    name: f.name || undefined,
    rows: groupRows(f.group, 'landmark'),
    figures: landmarkFigures(f.height_m),
    source: '© OpenStreetMap contributors (ODbL)',
  }
}
