/**
 * FindDestinationSheet — native equivalent of web's FindDestPanel.tsx
 * ("Find a Destination" aerodrome picker), bottom-sheet wrapped the same
 * way as RegionalNotamsSheet/WeatherAlongRouteSheet. All parsing/filtering/
 * sorting logic lives in @open-vfr/shared/findDestination — shared 1:1
 * with the web panel.
 *
 * Typing also finds saved places (listed above the aerodromes) and towns (below them).
 *
 * Filters: free-text search (ICAO / name), fuel type, surface, minimum
 * runway length. Row tap → pan map to aerodrome (onFlyTo); in flight
 * (directTo) the row tap is Direct To. "+" button → append aerodrome as a
 * route waypoint (onAddToRoute).
 */

import { FUEL_TAGS, sellsAnyFuel } from '@open-vfr/shared/fuelTypes'
import React from 'react'
import { View, Text, FlatList } from 'react-native'
import { TouchTap as TouchableOpacity } from './TouchTap'
import Slider from '@react-native-community/slider'
import { AppIcon } from './AppIcon'
import { theme, useThemedStyles, type ScaledTheme } from '../styles/theme'
import { getServedCountries } from '@open-vfr/shared/countryData'
import { loadTileGeoJson } from '../utils/geoJsonCache'
import type { AircraftProfileDocType } from '../db'
import type { RouteWaypoint } from '@open-vfr/shared/routeCalc'
import { parseBearingDistance, pointFromBearingDistance, describeBearingDistance } from '@open-vfr/shared/bearingDistance'
import { parseCoordinate, formatCoordinate } from '@open-vfr/shared/coordinateParse'
import { NativeSheet, useSheetMaxHeight } from './NativeSheet'
import { ClearableTextInput } from './ClearableTextInput'
import {
  parseAerodromesGeoJson, filterAndSortAerodromes, computeGlideRangeNm, type AerodromeFeatureCollectionLike,
  aerodromeToWaypoint, isRouteEnd, hasAvgas, hasJet, isHard, isGrass, fmtBrg, fmtDist,
  type AerodromeEntry, type AerodromeResult, type FuelFilter, type SurfaceFilter,
} from '@open-vfr/shared/findDestination'
import { foldForSearch } from '@open-vfr/shared/searchFold'
import { nameForQuery } from '@open-vfr/shared/airfieldAliases'
import { searchTowns, type Town } from '@open-vfr/shared/townSearch'
import { loadTowns } from '../utils/towns'

interface Centre {
  lat: number
  lng: number
  /** altitude ft — used for glide range when > 200 ft */
  altFt?: number
}

interface Props {
  /** Current GPS/map centre used for distance sorting */
  center:           Centre
  homeIcao:         string | null
  aircraftProfile?: AircraftProfileDocType
  /** Pan the map to this location (at this zoom, else the map's usual one) */
  onFlyTo:          (lat: number, lng: number, zoom?: number) => void
  /** Append as a route waypoint (or, with directTo, fly direct to it) */
  onAddToRoute:     (wp: RouteWaypoint, isAerodrome?: boolean) => void
  /** In flight: each row's action is Direct To instead of Add to route. */
  directTo?:        boolean
  /** Current route points; with onInsertInRoute, rows offer insert-at-position. */
  routePoints?:     { name?: string; lat: number; lng: number }[]
  onInsertInRoute?: (wp: RouteWaypoint, afterIdx: number) => void
  /** Saved places; matches (by name/folder) are listed above the aerodromes. */
  /** Save a typed coordinate as a place. */
  onSavePlace?:     (lat: number, lng: number) => void
  places?:          { id: string; name: string; folder: string; lat: number; lng: number }[]
  /** Controlled open state (map toolbar menu); omit for the built-in trigger button. */
  open?:            boolean
  onOpenChange?:    (open: boolean) => void
}

const NO_RESULTS: AerodromeResult[] = []
/** A town opens with its surroundings, not at street level. */
const TOWN_ZOOM = 11

const FUEL_OPTS: { v: FuelFilter; label: string }[] = [
  { v: 'any', label: 'Any' }, { v: 'avgas', label: 'AVGAS' }, { v: 'jet', label: 'JET A1' },
]
const SURF_OPTS: { v: SurfaceFilter; label: string }[] = [
  { v: 'any', label: 'Any' }, { v: 'hard', label: 'Hard' }, { v: 'grass', label: 'Grass' },
]

export function FindDestinationSheet({ center, homeIcao, aircraftProfile, onFlyTo, onAddToRoute, directTo = false, routePoints, onInsertInRoute, places, onSavePlace, open: openProp, onOpenChange }: Props) {
  const addIcon = directTo ? 'navigateFilled' as const : 'add' as const
  // On the ground a point that already ends the route shows a tick instead of "+": adding it again would repeat it.
  const isEnd = (lat: number, lng: number) => !directTo && isRouteEnd(routePoints, lat, lng)
  const addVerb = directTo ? 'Direct to' : 'Add to route:'
  const styles = useThemedStyles(makeStyles)
  const sheetMaxH = useSheetMaxHeight()
  const [openState, setOpenState] = React.useState(false)
  const controlled = openProp !== undefined
  const open = controlled ? openProp : openState
  const setOpen = (v: boolean) => { if (controlled) onOpenChange?.(v); else setOpenState(v) }
  const [aerodromes, setAerodromes] = React.useState<AerodromeEntry[]>([])
  // Row whose "insert at position" chips are showing.
  const [insertKey, setInsertKey] = React.useState<string | null>(null)
  const canInsert = !!onInsertInRoute && !!routePoints && routePoints.length > 0
  const renderInsert = (key: string, wp: RouteWaypoint) => canInsert && insertKey === key ? (
    <View style={styles.insertChips}>
      <TouchableOpacity style={styles.insertChip} onPress={() => { onInsertInRoute!(wp, -1); setInsertKey(null) }}>
        <Text style={styles.insertChipTxt}>At start</Text>
      </TouchableOpacity>
      {routePoints!.map((r, i) => (
        <TouchableOpacity key={i} style={styles.insertChip} onPress={() => { onInsertInRoute!(wp, i); setInsertKey(null) }}>
          <Text style={styles.insertChipTxt}>After {i + 1}{r.name ? ` · ${r.name}` : ''}</Text>
        </TouchableOpacity>
      ))}
    </View>
  ) : null
  const insertBtn = (key: string, label: string) => canInsert ? (
    <TouchableOpacity
      style={styles.addBtn}
      onPress={() => setInsertKey(insertKey === key ? null : key)}
      accessibilityLabel={`Insert ${label} into route`}
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
    >
      <AppIcon name="merge" size={16} color={theme.textPrimary} />
    </TouchableOpacity>
  ) : null
  const [search, setSearch] = React.useState('')
  // A typed coordinate (any format coordinateParse accepts, e.g. a NOTAM's
  // "5939N01756E") offers a "Go to" row above the aerodrome list.
  const coord = React.useMemo(() => parseCoordinate(search), [search])
  // "EGLL 270 10" (or a place name): a point on a magnetic bearing and
  // distance from a reference, shown as a "Go to" row like a coordinate.
  const bdTarget = React.useMemo(() => {
    const bd = parseBearingDistance(search)
    if (!bd) return null
    const up = bd.ref.toUpperCase()
    const ref = aerodromes.find(a => a.icao.toUpperCase() === up) ?? places?.find(p => p.name.toUpperCase() === up)
    if (!ref) return null
    const pt = pointFromBearingDistance(ref, bd.bearingMag, bd.distNm)
    return { lat: pt.lat, lng: pt.lng, label: describeBearingDistance(bd, bd.ref) }
  }, [search, aerodromes, places])
  // A fresh search each time the sheet opens: the last query would otherwise hide the nearest-first list.
  React.useEffect(() => { if (open) setSearch('') }, [open])
  const [minRunwayM, setMinRunway] = React.useState(0)
  const [fuelFilter, setFuelFilter] = React.useState<FuelFilter>('any')
  const [surfFilter, setSurfFilter] = React.useState<SurfaceFilter>('any')
  const aircraftFuels = aircraftProfile?.fuelTypes ?? []

  // Each time the sheet opens, start from the active aircraft's fuel and runway limits.
  React.useEffect(() => {
    if (!open) return
    setFuelFilter((aircraftProfile?.fuelTypes?.length ?? 0) > 0 ? 'aircraft' : 'any')
    setSurfFilter(aircraftProfile?.hardRunwayOnly ? 'hard' : 'any')
    setMinRunway(Math.min(2000, Math.max(0, Math.round((aircraftProfile?.minRunwayM ?? 0) / 100) * 100)))
  }, [open, aircraftProfile])

  // ── Load once, on first open ────────────────────────────────────────────
  React.useEffect(() => {
    if (!open || aerodromes.length > 0) return
    // Every served country's aerodromes (a destination may be across a border), like web's destination finder.
    loadTileGeoJson('aerodromes', getServedCountries())
      .then(fc => setAerodromes(parseAerodromesGeoJson(fc as unknown as AerodromeFeatureCollectionLike)))
      .catch(() => {})
  }, [open, aerodromes.length])

  const glideRangeNm = React.useMemo(
    () => computeGlideRangeNm(center, aircraftProfile),
    [center.altFt, aircraftProfile],
  )

  // Only while the sheet is open, and keyed on the centre's coordinates: `center` is a new object on every map screen
  // render, so this sorted every served country's aerodromes on each position fix, also with the sheet closed.
  const sorted = React.useMemo(
    () => (open ? filterAndSortAerodromes(
      aerodromes, { lat: center.lat, lng: center.lng, altFt: center.altFt }, homeIcao,
      { search, minRunwayM, fuelFilter, fuelCodes: aircraftProfile?.fuelTypes, surfFilter },
      aircraftProfile?.glideRatio ?? null,
    ).slice(0, 80) : NO_RESULTS),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [open, aerodromes, center.lat, center.lng, center.altFt, homeIcao, minRunwayM, fuelFilter, aircraftProfile?.fuelTypes, surfFilter, search, aircraftProfile?.glideRatio],
  )

  const placeMatches = React.useMemo(() => {
    const q = foldForSearch(search.trim())
    if (!q || !places) return []
    return places.filter(p => foldForSearch(p.name).includes(q) || foldForSearch(p.folder ?? '').includes(q)).slice(0, 5)
  }, [places, search])

  // Towns: loaded with the first search, not with the sheet.
  const [towns, setTowns] = React.useState<Town[]>([])
  const searching = open && search.trim().length > 0
  React.useEffect(() => {
    if (!searching) return
    let alive = true
    loadTowns().then(t => { if (alive) setTowns(t) }).catch(() => {})
    return () => { alive = false }
  }, [searching])
  const townMatches = React.useMemo(() => (open ? searchTowns(search, towns) : []), [open, search, towns])

  const renderRow = ({ item: a }: { item: AerodromeResult }) => (
    <>
    <View style={[styles.row, a.icao === homeIcao && styles.rowHome, a.withinGlide && styles.rowGlide]}>
      <TouchableOpacity
        style={styles.rowMain}
        // In flight the whole row is the action (the small button at the edge is hard to hit); on the ground it shows the place.
        onPress={() => { if (directTo) onAddToRoute(aerodromeToWaypoint(a), true); else { onFlyTo(a.lat, a.lng); setOpen(false) } }}
      >
        <View style={styles.rowTop}>
          <Text style={styles.rowIcao}>{a.icao}</Text>
          <Text style={styles.rowName} numberOfLines={1}>{nameForQuery(a.icao, a.name, search)}</Text>
        </View>
        <View style={styles.rowBottom}>
          <View style={styles.rowTags}>
            {a.icao === homeIcao && <Text style={styles.tagHome}>HOME</Text>}
            {a.withinGlide && <Text style={styles.tagGlide}>GLIDE</Text>}
            {hasAvgas(a.fuel) && <Text style={styles.tag}>{FUEL_TAGS.AVGAS100LL}</Text>}
            {hasJet(a.fuel) && <Text style={styles.tag}>{FUEL_TAGS.JETA1}</Text>}
            {sellsAnyFuel(a.fuel, ['AVGAS_UL91']) && <Text style={styles.tag}>{FUEL_TAGS.AVGAS_UL91}</Text>}
            {sellsAnyFuel(a.fuel, ['MOGAS']) && <Text style={styles.tag}>{FUEL_TAGS.MOGAS}</Text>}
            {isHard(a.surfaces) && <Text style={styles.tag}>ASPH</Text>}
            {isGrass(a.surfaces) && !isHard(a.surfaces) && <Text style={styles.tagGrass}>GRASS</Text>}
            {a.maxRunwayM > 0 && <Text style={styles.tag}>{a.maxRunwayM}m</Text>}
          </View>
          <Text style={styles.rowNav}>{fmtDist(a.dist)} · {fmtBrg(a.bearing)}</Text>
        </View>
      </TouchableOpacity>
      <TouchableOpacity
        style={styles.addBtn}
        onPress={() => onAddToRoute(aerodromeToWaypoint(a), true)}
        disabled={isEnd(a.lat, a.lng)}
        testID={`find-destination-add-${a.icao}`}
        accessibilityLabel={isEnd(a.lat, a.lng) ? `${a.icao} is the last point of the route` : `${addVerb} ${a.icao}`}
        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      >
        <AppIcon name={isEnd(a.lat, a.lng) ? 'check' : addIcon} size={18} color={isEnd(a.lat, a.lng) ? theme.textMuted : theme.textPrimary} />
      </TouchableOpacity>
      {insertBtn(a.icao, a.icao)}
    </View>
    {renderInsert(a.icao, aerodromeToWaypoint(a))}
    </>
  )

  return (
    <>
      {!controlled && (
        <TouchableOpacity style={styles.trigger} activeOpacity={0.85} onPress={() => setOpen(true)} testID="find-destination-open" accessibilityLabel="Find a destination">
          <AppIcon name="search" size={20} color={theme.textSecondary} />
        </TouchableOpacity>
      )}

      <NativeSheet
        isPresented={open}
        onDismiss={() => setOpen(false)}
        testID="find-destination-sheet"
        scroll={false}
        header={(
          <View style={styles.header}>
            <Text style={styles.headerTitle}>{directTo ? 'Direct To' : 'Find a Destination'}</Text>
            {glideRangeNm !== null && (
              <Text style={styles.glideNote}>⬡ Glide {glideRangeNm.toFixed(0)} NM</Text>
            )}
            <TouchableOpacity onPress={() => setOpen(false)} testID="find-destination-close" accessibilityLabel="Close" hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <AppIcon name="close" size={18} color={theme.textMuted} />
            </TouchableOpacity>
          </View>
        )}
      >

        <View style={styles.filters}>
          <ClearableTextInput
            style={styles.search}
            value={search}
            onChangeText={setSearch}
            testID="find-destination-search"
            placeholder="Search ICAO, name, town or saved place…"
            placeholderTextColor={theme.textFaint}
            autoCapitalize="characters"
          />

          <View style={styles.filterRow}>
            <Text style={styles.filterLabel}>Fuel</Text>
            {(aircraftFuels.length > 0 ? [{ v: 'aircraft' as FuelFilter, label: 'Aircraft' }, ...FUEL_OPTS] : FUEL_OPTS).map(({ v, label }) => (
              <TouchableOpacity
                key={v}
                style={[styles.filterBtn, fuelFilter === v && styles.filterBtnActive]}
                onPress={() => setFuelFilter(v)}
              >
                <Text style={[styles.filterBtnTxt, fuelFilter === v && styles.filterBtnTxtActive]}>{label}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <View style={styles.filterRow}>
            <Text style={styles.filterLabel}>Surface</Text>
            {SURF_OPTS.map(({ v, label }) => (
              <TouchableOpacity
                key={v}
                style={[styles.filterBtn, surfFilter === v && styles.filterBtnActive]}
                onPress={() => setSurfFilter(v)}
              >
                <Text style={[styles.filterBtnTxt, surfFilter === v && styles.filterBtnTxtActive]}>{label}</Text>
              </TouchableOpacity>
            ))}
          </View>

          <View style={styles.runwayRow}>
            <Text style={styles.runwayTxt}>Min runway: {minRunwayM > 0 ? `${minRunwayM} m` : 'Any'}</Text>
            <Slider
              style={{ flex: 1 }}
              minimumValue={0}
              maximumValue={2000}
              step={100}
              value={minRunwayM}
              onValueChange={setMinRunway}
              minimumTrackTintColor={theme.accentBlue}
              maximumTrackTintColor={theme.borderDefault}
              thumbTintColor={theme.accentBlue}
            />
          </View>
        </View>

        <FlatList
          data={sorted}
          keyExtractor={a => a.icao}
          renderItem={renderRow}
          // First tap on a row button must act, not just dismiss the keyboard (the buttons are TouchTap: the sheet hides the
          // keyboard on touch-down and resizes under the finger, which cancels a normal touchable).
          keyboardShouldPersistTaps="handled"
          // Fixed height, not maxHeight: the sheet sizes itself to its content, so
          // a list that shrinks while the search narrows made the whole sheet
          // jump. The "Go to" and saved-place rows scroll inside the list too.
          style={[styles.list, { height: sheetMaxH - 200 }]}
          ListHeaderComponent={(
            <>
              {(coord || bdTarget) && (() => {
                const goTo = coord
                  ? { lat: coord.lat, lng: coord.lng, label: formatCoordinate(coord.lat, coord.lng, coord.format) }
                  : bdTarget!
                return (
                <View style={styles.row}>
                  <TouchableOpacity
                    style={styles.rowMain}
                    onPress={() => { if (directTo) onAddToRoute({ lat: goTo.lat, lng: goTo.lng }); else { onFlyTo(goTo.lat, goTo.lng); setOpen(false) } }}
                  >
                    <View style={styles.rowTop}>
                      <Text style={styles.rowIcao}>Go to</Text>
                      <Text style={styles.rowName} numberOfLines={1}>{goTo.label}</Text>
                    </View>
                  </TouchableOpacity>
                  {onSavePlace && (
                    <TouchableOpacity
                      style={styles.addBtn}
                      onPress={() => { onSavePlace(goTo.lat, goTo.lng); setSearch('') }}
                      accessibilityLabel="Save as place"
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    >
                      <AppIcon name="bookmark" size={16} color={theme.textPrimary} />
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity
                    style={styles.addBtn}
                    onPress={() => onAddToRoute({ lat: goTo.lat, lng: goTo.lng })}
                    disabled={isEnd(goTo.lat, goTo.lng)}
                    accessibilityLabel={directTo ? 'Direct to this position' : isEnd(goTo.lat, goTo.lng) ? 'Already the last point of the route' : 'Add to route'}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <AppIcon name={isEnd(goTo.lat, goTo.lng) ? 'check' : addIcon} size={18} color={isEnd(goTo.lat, goTo.lng) ? theme.textMuted : theme.textPrimary} />
                  </TouchableOpacity>
                </View>
                )
              })()}

              {placeMatches.map(p => (
                <React.Fragment key={p.id}>
                <View style={styles.row}>
                  <TouchableOpacity style={styles.rowMain} onPress={() => { if (directTo) onAddToRoute({ lat: p.lat, lng: p.lng, name: p.name }); else { onFlyTo(p.lat, p.lng); setOpen(false) } }}>
                    <View style={styles.rowTop}>
                      <AppIcon name="bookmarkFilled" size={13} color={theme.accentYellow} />
                      <Text style={styles.rowName} numberOfLines={1}>{p.name}</Text>
                    </View>
                    <Text style={styles.rowNav}>{p.folder ? p.folder : 'Saved place'}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.addBtn}
                    onPress={() => onAddToRoute({ lat: p.lat, lng: p.lng, name: p.name })}
                    disabled={isEnd(p.lat, p.lng)}
                    accessibilityLabel={isEnd(p.lat, p.lng) ? `${p.name} is the last point of the route` : `${addVerb} ${p.name}`}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <AppIcon name={isEnd(p.lat, p.lng) ? 'check' : addIcon} size={18} color={isEnd(p.lat, p.lng) ? theme.textMuted : theme.textPrimary} />
                  </TouchableOpacity>
                  {insertBtn(p.id, p.name)}
                </View>
                {renderInsert(p.id, { lat: p.lat, lng: p.lng, name: p.name })}
                </React.Fragment>
              ))}
            </>
          )}
          ListFooterComponent={townMatches.length === 0 ? undefined : (
            <>
              {townMatches.map(({ town: t, label }) => {
                const key = `town:${t.name}:${t.lat}:${t.lng}`
                const wp = { lat: t.lat, lng: t.lng, name: t.name }
                return (
                  <React.Fragment key={key}>
                  <View style={styles.row}>
                    <TouchableOpacity style={styles.rowMain} onPress={() => { if (directTo) onAddToRoute(wp); else { onFlyTo(t.lat, t.lng, TOWN_ZOOM); setOpen(false) } }}>
                      <View style={styles.rowTop}>
                        <AppIcon name="pin" size={13} color={theme.textMuted} />
                        <Text style={styles.rowName} numberOfLines={1}>{t.name}</Text>
                      </View>
                      <Text style={styles.rowNav}>{label}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.addBtn}
                      onPress={() => onAddToRoute(wp)}
                      disabled={isEnd(t.lat, t.lng)}
                      accessibilityLabel={isEnd(t.lat, t.lng) ? `${t.name} is the last point of the route` : `${addVerb} ${t.name}`}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    >
                      <AppIcon name={isEnd(t.lat, t.lng) ? 'check' : addIcon} size={18} color={isEnd(t.lat, t.lng) ? theme.textMuted : theme.textPrimary} />
                    </TouchableOpacity>
                    {insertBtn(key, t.name)}
                  </View>
                  {renderInsert(key, wp)}
                  </React.Fragment>
                )
              })}
            </>
          )}
          ListEmptyComponent={townMatches.length > 0 ? undefined : (
            <Text style={styles.empty}>
              {aerodromes.length === 0 ? 'Loading…' : 'No aerodromes match your filters'}
            </Text>
          )}
        />
      </NativeSheet>
    </>
  )
}

function makeStyles(theme: ScaledTheme) {
 return {
  trigger: {
    width: 40, height: 40, borderRadius: theme.radiusMd,
    backgroundColor: theme.surfaceSheet, borderWidth: 1, borderColor: theme.borderDefault,
    alignItems: 'center', justifyContent: 'center',
  },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: {
    backgroundColor: theme.surfaceSheet, borderTopLeftRadius: 20, borderTopRightRadius: 20,
    borderTopWidth: 1, borderColor: theme.borderDefault, maxHeight: '80%', paddingBottom: 8,
  },
  handle: { width: 40, height: 4, borderRadius: 2, backgroundColor: theme.borderDefault, alignSelf: 'center', marginTop: 10, marginBottom: 4 },
  header: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingHorizontal: theme.space4, paddingVertical: theme.space2,
    borderBottomWidth: 1, borderBottomColor: theme.borderSubtle,
  },
  headerTitle: { color: theme.accentBlue, fontSize: theme.textMd, fontWeight: '700' },
  glideNote: { color: '#4ade80', fontSize: 11, fontWeight: '600', flex: 1, textAlign: 'center' },
  filters: {
    paddingHorizontal: theme.space4, paddingVertical: theme.space2, gap: 6,
    borderBottomWidth: 1, borderBottomColor: theme.borderSubtle,
  },
  search: {
    borderWidth: 1, borderColor: theme.borderDefault, borderRadius: theme.radiusMd,
    paddingHorizontal: 10, paddingVertical: 6, fontSize: 13, color: theme.textPrimary,
    backgroundColor: theme.surfaceHover,
  },
  filterRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  filterLabel: { fontSize: 11, color: theme.textFaint, marginRight: 2 },
  filterBtn: {
    backgroundColor: theme.surfaceHover, borderWidth: 1, borderColor: theme.borderDefault,
    borderRadius: 4, paddingHorizontal: 8, paddingVertical: 3,
  },
  filterBtnActive: { backgroundColor: 'rgba(59,130,246,0.18)', borderColor: theme.accentBlue },
  filterBtnTxt: { fontSize: 11, color: theme.textMuted },
  filterBtnTxtActive: { color: theme.accentBlue, fontWeight: '700' },
  runwayRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  runwayTxt: { fontSize: 11, color: theme.textFaint, minWidth: 108 },
  list: { paddingHorizontal: theme.space4 },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    borderBottomWidth: 1, borderBottomColor: theme.borderSubtle, paddingVertical: 8,
  },
  rowHome: { borderLeftWidth: 3, borderLeftColor: '#facc15' },
  rowGlide: { backgroundColor: 'rgba(74,222,128,0.08)' },
  rowMain: { flex: 1, gap: 3 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowIcao: { fontSize: 13, fontWeight: '700', color: theme.accentBlue, minWidth: 44 },
  rowName: { fontSize: 12, color: theme.textSecondary, flex: 1 },
  rowBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
  rowTags: { flexDirection: 'row', gap: 4, flexWrap: 'wrap', flexShrink: 1, flexGrow: 1 },
  tag: {
    fontSize: 9, fontWeight: '700', color: theme.textMuted, backgroundColor: theme.surfaceHover,
    borderWidth: 1, borderColor: theme.borderDefault, paddingHorizontal: 4, borderRadius: 3, flexShrink: 0,
  },
  tagHome: {
    fontSize: 9, fontWeight: '700', color: '#facc15', backgroundColor: 'rgba(250,204,21,0.12)',
    borderWidth: 1, borderColor: 'rgba(250,204,21,0.4)', paddingHorizontal: 4, borderRadius: 3, flexShrink: 0,
  },
  tagGlide: {
    fontSize: 9, fontWeight: '700', color: '#4ade80', backgroundColor: 'rgba(74,222,128,0.12)',
    borderWidth: 1, borderColor: 'rgba(74,222,128,0.4)', paddingHorizontal: 4, borderRadius: 3, flexShrink: 0,
  },
  tagGrass: {
    fontSize: 9, fontWeight: '700', color: '#a3e635', backgroundColor: theme.surfaceHover,
    borderWidth: 1, borderColor: theme.borderDefault, paddingHorizontal: 4, borderRadius: 3, flexShrink: 0,
  },
  rowNav: { fontSize: 10, color: theme.textFaint, flexShrink: 0 },
  addBtn: {
    width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center',
    backgroundColor: theme.surfaceHover, borderWidth: 1, borderColor: theme.borderDefault,
  },
  insertChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingVertical: 6 },
  insertChip: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 4, borderWidth: 1, borderColor: theme.borderDefault },
  insertChipTxt: { color: theme.textMuted, fontSize: 11 },
  empty: { color: theme.textFaint, fontSize: 12, textAlign: 'center', paddingVertical: 24 },
 } as const
}
