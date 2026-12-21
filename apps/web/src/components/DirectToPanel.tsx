/**
 * DirectToPanel — "Direct To" aerodrome picker for Go Flying mode.
 *
 * Shows all aerodromes sorted by distance from current GPS position.
 * Home airfield always appears first.  Aerodromes reachable within glide
 * range (if aircraft profile is configured) are highlighted green.
 *
 * Filters: free-text search (ICAO / name) + minimum runway length slider.
 *
 * Tapping a row calls `onDirectTo` which replaces the current route with
 * a two-waypoint route: [current position → chosen aerodrome].
 */

import { useState, useEffect, useMemo, useRef } from 'react'
import type { GpsPosition } from '../utils/gpsTypes'
import type { AircraftProfileDocType } from '../db/index'
import type { RouteWaypoint } from '../utils/routeCalc'
import { distanceNm, bearingDeg } from '../utils/routeCalc'
import css from './DirectToPanel.module.css'
import { loadCountryGeojson } from '@open-vfr/shared/countryData'
import { FUEL_TAGS } from '@open-vfr/shared/fuelTypes'
import { IconX } from '@tabler/icons-react'
import { foldForSearch } from '@open-vfr/shared/searchFold'
import { glideReachNm, runwayMeetsMin } from '@open-vfr/shared/findDestination'
import { runwayInfoFromProps, runwayUsableM } from '@open-vfr/shared/runwayDistances'

// ── Types ─────────────────────────────────────────────────────────────────────

interface AerodromeEntry {
  icao:         string
  name:         string
  lat:          number
  lng:          number
  elevationFt:  number
  /** False when the data has no elevation: never tagged as within glide. */
  elevationKnown: boolean
  maxRunwayM:   number   // 0 = unknown
  /** Distance usable for take-off and landing (declared distances when published); the min-runway filter uses it. */
  usableRunwayM: number
  fuel:         string[]
  type:         string   // 'AD' | 'HP' | 'AH'
}

interface Props {
  position:       GpsPosition
  homeIcao:       string | null
  aircraftProfile?: AircraftProfileDocType
  onDirectTo:     (wp: RouteWaypoint) => void
  onClose:        () => void
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function fmtBrg(d: number): string {
  return Math.round(d).toString().padStart(3, '0') + '°'
}

function fmtDist(nm: number): string {
  if (nm < 10)  return `${nm.toFixed(1)} NM`
  return `${nm.toFixed(0)} NM`
}

function parseMaybeJsonArray<T>(val: unknown): T[] {
  if (Array.isArray(val))          return val as T[]
  if (typeof val === 'string') {
    try { return JSON.parse(val) as T[] } catch { return [] }
  }
  return []
}

// ── Component ──────────────────────────────────────────────────────────────────

export default function DirectToPanel({
  position, homeIcao, aircraftProfile, onDirectTo, onClose,
}: Props) {
  const [aerodromes, setAerodromes] = useState<AerodromeEntry[]>([])
  const [minRunwayM, setMinRunwayM] = useState(0)
  const [search,     setSearch]     = useState('')
  const searchRef = useRef<HTMLInputElement>(null)

  // ── Load aerodrome GeoJSON once ───────────────────────────────────────────
  useEffect(() => {
    loadCountryGeojson('aerodromes')
      .then(fc => {
        const entries: AerodromeEntry[] = []
        for (const f of fc.features) {
          const g = f.geometry as GeoJSON.Point
          const p = f.properties as Record<string, unknown>

          const runways = parseMaybeJsonArray<Record<string, unknown>>(p.runways)
          let maxRunwayM = 0
          let usableRunwayM = 0
          for (const rwy of runways) {
            if (!rwy || typeof rwy !== 'object') continue
            const info = runwayInfoFromProps(rwy)
            if (info.lengthM > maxRunwayM) maxRunwayM = info.lengthM
            usableRunwayM = Math.max(usableRunwayM, runwayUsableM(info))
          }

          entries.push({
            icao:        String(p.icao  ?? ''),
            name:        String(p.name  ?? ''),
            lat:         g.coordinates[1],
            lng:         g.coordinates[0],
            elevationFt: Number(p.elevation_ft ?? 0),
            elevationKnown: p.elevation_ft != null && p.elevation_ft !== '' && Number.isFinite(Number(p.elevation_ft)),
            maxRunwayM,
            usableRunwayM,
            fuel:        parseMaybeJsonArray<string>(p.fuel),
            type:        String(p.type  ?? 'AD'),
          })
        }
        setAerodromes(entries)
      })
      .catch(console.error)

    // Auto-focus search on open
    const t = setTimeout(() => searchRef.current?.focus(), 60)
    return () => clearTimeout(t)
  }, [])

  // ── Glide range from current altitude ────────────────────────────────────
  // Header figure: to sea level. Each aerodrome is checked against the height
  // above its own elevation (glideReachNm), which is shorter for any field above sea level.
  const glideRatio = aircraftProfile?.glideRatio ?? 0
  const glideRangeNm = useMemo(() => glideReachNm(position.altFt, 0, glideRatio), [position.altFt, glideRatio])

  // ── Sort + filter ─────────────────────────────────────────────────────────
  const sorted = useMemo(() => {
    const q = foldForSearch(search.trim())
    return aerodromes
      .filter(a => {
        if (!runwayMeetsMin(a, minRunwayM)) return false
        if (q && !a.icao.includes(q) && !foldForSearch(a.name).includes(q)) return false
        return true
      })
      .map(a => {
        const dist    = distanceNm(position, a)
        const bearing = bearingDeg(position, a)
        // Within glide: still-air reach from the height above this aerodrome
        // (at least 200 ft above it) covers the distance.
        const reach = a.elevationKnown ? glideReachNm(position.altFt, a.elevationFt, glideRatio) : null    // unknown elevation: could be high ground
        const withinGlide = reach !== null && dist <= reach
        return { ...a, dist, bearing, withinGlide }
      })
      .sort((a, b) => {
        if (a.icao === homeIcao && b.icao !== homeIcao) return -1
        if (b.icao === homeIcao && a.icao !== homeIcao) return  1
        // Glide-reachable aerodromes float to top (after home)
        if (a.withinGlide && !b.withinGlide) return -1
        if (!a.withinGlide && b.withinGlide) return  1
        return a.dist - b.dist
      })
  }, [aerodromes, position, homeIcao, minRunwayM, search, glideRatio])

  const hasAvgas = (a: AerodromeEntry) => a.fuel.some(f => f === 'AVGAS' || f.startsWith('100'))
  const hasJet   = (a: AerodromeEntry) => a.fuel.some(f => f === 'A1' || f.startsWith('JET'))

  return (
    <div className={css.backdrop} onClick={onClose}>
      <div className={css.panel} onClick={e => e.stopPropagation()}>

        {/* ── Header ─────────────────────────────────────────────────── */}
        <div className={css.header}>
          <span className={css.title}>Direct To</span>
          {glideRangeNm !== null && (
            <span className={css.glideNote} title="Still air, down to sea level. Each aerodrome is checked against the height above its own elevation.">
              ⬡ Glide range: {glideRangeNm.toFixed(0)} NM
            </span>
          )}
          <button className={css.closeBtn} onClick={onClose}><IconX size={14} aria-hidden="true" /></button>
        </div>

        {/* ── Filters ────────────────────────────────────────────────── */}
        <div className={css.filters}>
          <input
            ref={searchRef}
            className={css.search}
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search ICAO or name…"
          />
          <label className={css.runwayLabel}>
            <span className={css.runwayText}>
              Min runway: {minRunwayM > 0 ? `${minRunwayM} m` : 'Any'}
            </span>
            <input
              type="range" min={0} max={2000} step={100}
              value={minRunwayM}
              className={css.runwaySlider}
              onChange={e => setMinRunwayM(Number(e.target.value))}
            />
          </label>
        </div>

        {/* ── List ───────────────────────────────────────────────────── */}
        <div className={css.list}>
          {sorted.slice(0, 60).map(a => (
            <button
              key={`${a.icao}|${a.lat}|${a.lng}`}
              className={[
                css.row,
                a.icao === homeIcao ? css.rowHome  : '',
                a.withinGlide       ? css.rowGlide : '',
              ].join(' ')}
              onClick={() => { onDirectTo({ lng: a.lng, lat: a.lat, name: a.icao || a.name }); onClose() }}
            >
              <span className={css.rowIcao}>{a.icao}</span>
              <span className={css.rowName}>{a.name}</span>

              <span className={css.rowTags}>
                {a.icao === homeIcao && <span className={css.tagHome}>HOME</span>}
                {a.withinGlide       && <span className={css.tagGlide}>GLIDE</span>}
                {hasAvgas(a)         && <span className={css.tagFuel}>{FUEL_TAGS.AVGAS100LL}</span>}
                {hasJet(a)           && <span className={css.tagFuel}>{FUEL_TAGS.JETA1}</span>}
                {a.maxRunwayM > 0    && <span className={css.tagRwy}>{a.maxRunwayM}m</span>}
              </span>

              <span className={css.rowNav}>
                <span className={css.rowDist}>{fmtDist(a.dist)}</span>
                <span className={css.rowBrg}>{fmtBrg(a.bearing)}</span>
              </span>
            </button>
          ))}

          {sorted.length === 0 && aerodromes.length > 0 && (
            <div className={css.empty}>No aerodromes match your filter</div>
          )}
          {aerodromes.length === 0 && (
            <div className={css.empty}>Loading…</div>
          )}
        </div>
      </div>
    </div>
  )
}
