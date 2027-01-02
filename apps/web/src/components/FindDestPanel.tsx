/**
 * FindDestPanel — "Find a Destination" aerodrome picker.
 *
 * Available in both planning mode and Go Flying mode.  When GPS is active,
 * distances are computed from the aircraft position; otherwise from the map
 * centre passed in as `center`.
 *
 * Filters:
 *   - Free-text search (ICAO / name)
 *   - Fuel type: Any / AVGAS / JET A1
 *   - Surface: Any / Hard (ASPH+CONC) / Grass (GRASS+SAND)
 *   - Minimum runway length slider
 *
 * Row actions:
 *   - Click row → pan map to aerodrome (onFlyTo)
 *   - "+" button → append aerodrome as a route waypoint (onAddToRoute)
 */

import { nameForQuery } from '@open-vfr/shared/airfieldAliases'
import { useState, useEffect, useMemo, useRef } from 'react'
import type { AircraftProfileDocType } from '../db/index'
import type { RouteWaypoint } from '../utils/routeCalc'
import css from './FindDestPanel.module.css'
import { loadCountryGeojson, getServedCountries } from '@open-vfr/shared/countryData'
import {
  parseAerodromesGeoJson, filterAndSortAerodromes, computeGlideRangeNm,
  aerodromeToWaypoint, isRouteEnd, hasAvgas, hasJet, isHard, isGrass, fmtBrg, fmtDist,
  type AerodromeEntry, type FuelFilter, type SurfaceFilter,
} from '@open-vfr/shared/findDestination'
import { IconX } from '@tabler/icons-react'
import { FUEL_LABELS, sellsAnyFuel } from '@open-vfr/shared/fuelTypes'

interface Centre {
  lat: number
  lng: number
  /** altitude ft — used for glide range when > 200 ft */
  altFt?: number
}

interface Props {
  /** Current GPS/map centre used for distance sorting */
  center:          Centre
  homeIcao:        string | null
  aircraftProfile?: AircraftProfileDocType
  /** Pan the map to this location */
  onFlyTo:         (lat: number, lng: number) => void
  /** Append as a route waypoint */
  onAddToRoute:    (wp: RouteWaypoint) => void
  /** Current route points: one that already ends the route is not offered again. */
  routePoints?:    { lat: number; lng: number }[]
  onClose:         () => void
}

// ── Component ──────────────────────────────────────────────────────────────────

export default function FindDestPanel({
  center, homeIcao, aircraftProfile, onFlyTo, onAddToRoute, routePoints, onClose,
}: Props) {
  const [aerodromes, setAerodromes] = useState<AerodromeEntry[]>([])
  const [search,      setSearch]    = useState('')
  // Filters start from the active aircraft's fuel grades and runway limits.
  const aircraftFuels = aircraftProfile?.fuelTypes ?? []
  const [minRunwayM,  setMinRunway] = useState(() => Math.min(2000, Math.max(0, Math.round((aircraftProfile?.minRunwayM ?? 0) / 100) * 100)))
  const [fuelFilter,  setFuelFilter]    = useState<FuelFilter>(() => aircraftFuels.length > 0 ? 'aircraft' : 'any')
  const [surfFilter,  setSurfFilter]    = useState<SurfaceFilter>(() => aircraftProfile?.hardRunwayOnly ? 'hard' : 'any')
  const searchRef = useRef<HTMLInputElement>(null)

  // ── Load once ──────────────────────────────────────────────────────────────
  useEffect(() => {
    // every served country: a destination may be anywhere we cover
    loadCountryGeojson('aerodromes', getServedCountries())
      .then(fc => setAerodromes(parseAerodromesGeoJson(fc as unknown as Parameters<typeof parseAerodromesGeoJson>[0])))
      .catch(console.error)

    const t = setTimeout(() => searchRef.current?.focus(), 60)
    return () => clearTimeout(t)
  }, [])

  // ── Glide range ────────────────────────────────────────────────────────────
  const glideRangeNm = useMemo(
    () => computeGlideRangeNm(center, aircraftProfile),
    [center.altFt, aircraftProfile],
  )

  // ── Sort + filter ─────────────────────────────────────────────────────────
  const sorted = useMemo(
    () => filterAndSortAerodromes(
      aerodromes, center, homeIcao,
      { search, minRunwayM, fuelFilter, fuelCodes: aircraftProfile?.fuelTypes, surfFilter },
      aircraftProfile?.glideRatio ?? null,
    ),
    [aerodromes, center, homeIcao, minRunwayM, fuelFilter, aircraftProfile?.fuelTypes, surfFilter, search, aircraftProfile?.glideRatio],
  )

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div className={css.backdrop} onClick={onClose}>
      <div className={css.panel} onClick={e => e.stopPropagation()}>

        {/* Header */}
        <div className={css.header}>
          <span className={css.title}>Find a Destination</span>
          {glideRangeNm !== null && (
            <span className={css.glideNote}>⬡ Glide {glideRangeNm.toFixed(0)} NM</span>
          )}
          <button className={css.closeBtn} onClick={onClose}><IconX size={14} aria-hidden="true" /></button>
        </div>

        {/* Filters */}
        <div className={css.filters}>
          <input
            ref={searchRef}
            className={css.search}
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search ICAO or name…"
          />

          <div className={css.filterRow}>
            <span className={css.filterLabel}>Fuel</span>
            <div className={css.filterBtns}>
              {((aircraftFuels.length > 0 ? ['any', 'aircraft', 'avgas', 'jet'] : ['any', 'avgas', 'jet']) as FuelFilter[]).map(v => (
                <button
                  key={v}
                  className={`${css.filterBtn}${fuelFilter === v ? ` ${css.filterBtnActive}` : ''}`}
                  title={v === 'aircraft' ? `Fuel for this aircraft: ${aircraftFuels.map(c => FUEL_LABELS[c]).join(', ')}` : undefined}
                  onClick={() => setFuelFilter(v)}
                >
                  {v === 'any' ? 'Any' : v === 'aircraft' ? 'Aircraft' : v === 'avgas' ? 'AVGAS' : 'JET A1'}
                </button>
              ))}
            </div>

            <span className={css.filterLabel}>Surface</span>
            <div className={css.filterBtns}>
              {(['any', 'hard', 'grass'] as SurfaceFilter[]).map(v => (
                <button
                  key={v}
                  className={`${css.filterBtn}${surfFilter === v ? ` ${css.filterBtnActive}` : ''}`}
                  onClick={() => setSurfFilter(v)}
                >
                  {v === 'any' ? 'Any' : v === 'hard' ? 'Hard' : 'Grass'}
                </button>
              ))}
            </div>
          </div>

          <label className={css.runwayLabel}>
            <span className={css.runwayText}>Min runway: {minRunwayM > 0 ? `${minRunwayM} m` : 'Any'}</span>
            <input
              type="range" min={0} max={2000} step={100}
              value={minRunwayM}
              className={css.runwaySlider}
              onChange={e => setMinRunway(Number(e.target.value))}
            />
          </label>
        </div>

        {/* List */}
        <div className={css.list}>
          {sorted.slice(0, 80).map(a => (
            <div
              key={a.icao}
              className={[
                css.row,
                a.icao === homeIcao ? css.rowHome  : '',
                a.withinGlide       ? css.rowGlide : '',
              ].join(' ')}
            >
              {/* Main clickable area → fly map to */}
              <button
                className={css.rowMain}
                onClick={() => { onFlyTo(a.lat, a.lng); onClose() }}
                title="Fly map to this aerodrome"
              >
                <span className={css.rowIcao}>{a.icao}</span>
                <span className={css.rowName}>{nameForQuery(a.icao, a.name, search)}</span>
                <span className={css.rowTags}>
                  {a.icao === homeIcao && <span className={css.tagHome}>HOME</span>}
                  {a.withinGlide       && <span className={css.tagGlide}>GLIDE</span>}
                  {hasAvgas(a.fuel)    && <span className={css.tagFuel}>100LL</span>}
                  {hasJet(a.fuel)      && <span className={css.tagFuel}>JET</span>}
                  {sellsAnyFuel(a.fuel, ['AVGAS_UL91']) && <span className={css.tagFuel}>91/96 UL</span>}
                  {sellsAnyFuel(a.fuel, ['MOGAS'])      && <span className={css.tagFuel}>MOGAS</span>}
                  {isHard(a.surfaces)  && <span className={css.tagSurf}>ASPH</span>}
                  {isGrass(a.surfaces) && !isHard(a.surfaces) && <span className={css.tagSurfGrass}>GRASS</span>}
                  {a.maxRunwayM > 0    && <span className={css.tagRwy}>{a.maxRunwayM}m</span>}
                </span>
                <span className={css.rowNav}>
                  <span className={css.rowDist}>{fmtDist(a.dist)}</span>
                  <span className={css.rowBrg}>{fmtBrg(a.bearing)}</span>
                </span>
              </button>

              {/* Add to route */}
              <button
                className={css.addBtn}
                onClick={() => onAddToRoute(aerodromeToWaypoint(a))}
                disabled={isRouteEnd(routePoints, a.lat, a.lng)}
                title={isRouteEnd(routePoints, a.lat, a.lng) ? 'Already the last point of the route' : 'Add to route'}
              >{isRouteEnd(routePoints, a.lat, a.lng) ? '✓' : '+'}</button>
            </div>
          ))}

          {sorted.length === 0 && aerodromes.length > 0 && (
            <div className={css.empty}>No aerodromes match your filters</div>
          )}
          {aerodromes.length === 0 && (
            <div className={css.empty}>Loading…</div>
          )}
        </div>
      </div>
    </div>
  )
}
