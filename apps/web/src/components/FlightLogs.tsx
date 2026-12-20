import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { flightLogToGpx, gpxToFlightLog } from '@open-vfr/shared/gpx'
import {
  computeLogStats, formatLogDuration, logTotals, logPeriodStart, LOG_PERIODS, LOG_PERIOD_LABEL, logSearchText, matchesLogSearch,
  type LogStats, type LogPeriod,
} from '@open-vfr/shared/flightLogStats'
import { LIST_PAGE_SIZE, showMoreLabel } from '@open-vfr/shared/listPaging'
import { getDb, type FlightLogDocType, type TrackPoint } from '../db'
import { useAircraftProfiles } from '../db/useAircraftProfiles'
import { useSyncRejected } from '../sync/cloudSync'
import SyncRefusedNote from './SyncRefusedNote'
import { flightLogEventsForLog } from '@open-vfr/shared/flightLogEvents'
import { formatElapsed, formatUtcTime, type FlownEvent } from '@open-vfr/shared/flightLogProfile'
import { mergeCandidates, mergeLogs } from '@open-vfr/shared/flightLogRoute'
import { loadCountryGeojson, getServedCountries, countryFileUrlReady } from '@open-vfr/shared/countryData'
import { trackCountries as trackCountriesOf } from '@open-vfr/shared/countryScope'
import { SEARCH_INDEX_FILE, entriesOfCountries, loadSearchIndex, searchIndexPublished } from '@open-vfr/shared/searchIndex'

/** Served countries the logged track crosses: only their airspace is loaded for the log's events. */
const trackCountries = (trackJson: string) => trackCountriesOf(trackJson, getServedCountries())
import { logEndAerodromes, normalizeLogPlace, LOG_PLACE_MAX_CHARS, type LogAerodrome, type LogPlace } from '@open-vfr/shared/flightLogAerodromes'
import type { AircraftProfileDocType } from '../db'
import css from './FlightLogs.module.css'
import { IconCheck, IconX, IconChevronDown, IconChevronRight, IconEye, IconEyeOff, IconDownload, IconUpload, IconTrash, IconPencil } from '@tabler/icons-react'
import SectionActions from './SectionActions'
import { formatNumber } from '@open-vfr/shared/formatNumber'

const EVENT_ICON: Record<FlownEvent['kind'], string> = {
  takeoff: '\u2197', landing: '\u2198', 'touch-and-go': '\u21c4', gap: '\u26a0', airspace: '\u25a3',
}

/**
 * A log's events (takeoff, landing, touch-and-go, not recorded, airspace entered),
 * worked out when opened: the track is parsed and the airspace it crosses looked
 * up only then. Picking one opens the log on the map at that moment.
 */
/** Aerodromes with a code (logged flights may be anywhere): the published search index when there is one (a small file
 *  for every country), else every served country's aerodrome file. Rejects offline. */
async function loadLogAerodromes(): Promise<LogAerodrome[]> {
  const url = await countryFileUrlReady(SEARCH_INDEX_FILE)
  if (searchIndexPublished()) {
    const entries = await loadSearchIndex(url)
    if (entries) {
      return entriesOfCountries(entries, getServedCountries())
        .filter(e => e.kind === 'AD').map(e => ({ icao: e.sub, lat: e.lat, lng: e.lng }))
    }
  }
  const fc = await loadCountryGeojson('aerodromes', getServedCountries())
  const aerodromes: LogAerodrome[] = []
  for (const f of fc.features) {
    if (f.geometry?.type !== 'Point') continue
    const [lng, lat] = f.geometry.coordinates as [number, number]
    aerodromes.push({ icao: String(f.properties?.['icao'] ?? ''), lat, lng })
  }
  return aerodromes
}

/** What names a take-off or landing: the aerodromes, and the user's own saved places. */
async function loadEventNaming(): Promise<{ aerodromes: LogAerodrome[]; places: LogPlace[] } | null> {
  const [aerodromes, places] = await Promise.all([
    loadLogAerodromes().catch(() => [] as LogAerodrome[]),
    getDb().then(db => db.user_waypoints.find().exec())
      .then(ws => ws.map(w => ({ name: w.name, lat: w.lat, lng: w.lng })))
      .catch(() => [] as LogPlace[]),
  ])
  return aerodromes.length === 0 && places.length === 0 ? null : { aerodromes, places }
}

function LogEvents({ log, aircraft, onPick }: {
  log: FlightLogDocType
  aircraft?: AircraftProfileDocType
  onPick: (ts: number) => void
}) {
  const [events, setEvents] = useState<FlownEvent[] | null>(null)
  useEffect(() => {
    let cancelled = false
    void flightLogEventsForLog(log, aircraft, () => loadCountryGeojson('airspace', trackCountries(log.trackJson)), loadEventNaming)
      .then((ev) => { if (!cancelled) setEvents(ev) })
    return () => { cancelled = true }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [log.trackJson, aircraft?.takeoffSpeedKts, aircraft?.category])
  if (events == null) return <div className={css.events}><span className={css.eventsNote}>Working out events…</span></div>
  if (events.length === 0) return <div className={css.events}><span className={css.eventsNote}>No events found.</span></div>
  return (
    <div className={css.events}>
      {events.map((e, i) => (
        <button key={`${e.kind}-${e.index}-${i}`} className={css.eventRow} onClick={() => onPick(e.point.ts)}
          title={`${formatUtcTime(e.point.ts)}. Open the log here.`}>
          <span className={css.eventIcon}>{EVENT_ICON[e.kind]}</span>
          <span className={css.eventTime}>{formatElapsed(e.point.elapsedMs)}</span>
          <span className={e.kind === 'gap' ? css.eventWarn : undefined}>{e.label}</span>
        </button>
      ))}
    </div>
  )
}

interface Props {
  selectedLogId: string | null
  /** `atTs`: open the log inspecting the recorded point at that time. */
  onSelect: (id: string, atTs?: number) => void
  onClear: () => void
  /** Selected aircraft profile: imported logs are attributed to it (a GPX file carries no aircraft). */
  importAircraft?: { id: string; registration: string }
  /** The AI-assistant sparkle (shown top right with the section menu), when the account is offered it. */
  assistant?: ReactNode
}

function fmt(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit',
  })
}

// Default takeoff/landed speeds; the aircraft profile's own thresholds are not
// known per log, and the list only needs a good approximation.
const STATS_THR = { takeoffKts: 30, landedKts: 20 }

function statsFor(log: FlightLogDocType): LogStats | null {
  try {
    return computeLogStats(JSON.parse(log.trackJson || '[]') as TrackPoint[], STATS_THR)
  } catch { return null }
}

function landingsLabel(st: LogStats): string {
  const base = `${st.landings} landing${st.landings === 1 ? '' : 's'}`
  return st.touchAndGos > 0 ? `${base} (${st.touchAndGos} T&G)` : base
}

export default function FlightLogs({ selectedLogId, onSelect, onClear, importAircraft, assistant }: Props) {
  const [logs, setLogs] = useState<{ doc: FlightLogDocType; stats: LogStats | null; search: string }[]>([])
  const refusedLogs = useSyncRejected('user_flight_logs')
  const [deleteId, setDeleteId] = useState<string | null>(null)
  // Departure / arrival being edited (one log at a time), with the aerodromes
  // at the track's ends as one-click suggestions.
  const [placeEdit, setPlaceEdit] = useState<{ id: string; dep: string; arr: string; sugDep: string; sugArr: string } | null>(null)
  function openPlaceEdit(log: FlightLogDocType) {
    setPlaceEdit({ id: log.id, dep: log.departureIcao, arr: log.arrivalIcao, sugDep: '', sugArr: '' })
    void loadLogAerodromes().then((aerodromes) => {
      let track: TrackPoint[] = []
      try { track = JSON.parse(log.trackJson || '[]') } catch { return }
      const s = logEndAerodromes(track, aerodromes)
      setPlaceEdit(p => p && p.id === log.id ? { ...p, sugDep: s.departure, sugArr: s.arrival } : p)
    }).catch(() => { /* no suggestions offline */ })
  }
  /** Save a corrected departure / arrival (syncs as an edit of the log, like the aircraft). */
  async function savePlaceEdit() {
    const edit = placeEdit
    if (!edit) return
    setPlaceEdit(null)
    try {
      const db = await getDb()
      const doc = await db.flight_logs.findOne(edit.id).exec()
      if (!doc) return
      const departureIcao = normalizeLogPlace(edit.dep)
      const arrivalIcao = normalizeLogPlace(edit.arr)
      if (departureIcao === doc.departureIcao && arrivalIcao === doc.arrivalIcao) return
      await doc.incrementalPatch({ departureIcao, arrivalIcao, updatedAt: Math.max(Date.now(), doc.updatedAt + 1) })
    } catch (err) {
      setImportMsg(`Could not rename the flight: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  const fileRef = useRef<HTMLInputElement>(null)
  const [importMsg, setImportMsg] = useState<string | null>(null)
  // A picked GPX file waiting for its aircraft (our own export names its registration, which picks the match): confirmed in a small row.
  const [pendingImport, setPendingImport] = useState<{ doc: FlightLogDocType; aircraftId: string } | null>(null)
  const { profiles: aircraftProfiles } = useAircraftProfiles()
  // Logs whose events are open in the list.
  const [eventsOpen, setEventsOpen] = useState<Set<string>>(new Set())
  const toggleEvents = (id: string) => setEventsOpen((prev) => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  const [period, setPeriod] = useState<LogPeriod>('30d')
  const [reg, setReg] = useState('')  // '' = all aircraft
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(LIST_PAGE_SIZE)
  // Back to the first page whenever the filter changes.
  useEffect(() => setLimit(LIST_PAGE_SIZE), [period, reg, query])
  // Track stats parse the whole track: kept per log version, so a change to one log (or a sync) does not reparse all.
  const statsCache = useRef(new Map<string, { updatedAt: number; stats: LogStats | null; search: string }>())

  const registrations = useMemo(
    () => [...new Set(logs.map(l => l.doc.registration).filter(Boolean))].sort(),
    [logs],
  )
  const shown = useMemo(() => {
    // A search looks through every flight, whatever the period says.
    const from = query.trim() ? 0 : logPeriodStart(period)
    return logs.filter(l => l.doc.startedAt >= from && (!reg || l.doc.registration === reg) && matchesLogSearch(l.search, query))
  }, [logs, period, reg, query])
  const searching = query.trim() !== ''
  const visible = useMemo(() => shown.slice(0, limit), [shown, limit])
  const totals = useMemo(() => logTotals(shown.map(l => ({ ...l.doc, stats: l.stats }))), [shown])
  const simulatedCount = useMemo(() => logs.filter(l => l.doc.simulated === true).length, [logs])

  // Simulated logs never reached the server, so removing them queues no
  // server delete (the sync's change capture skips them).
  async function handleDeleteSimulated() {
    if (!window.confirm(`Delete ${simulatedCount} simulated flight log${simulatedCount === 1 ? '' : 's'} from this browser? Real flights are not affected.`)) return
    try {
      const db = await getDb()
      const sims = await db.flight_logs.find({ selector: { endedAt: { $gt: 0 } } }).exec()
      await Promise.all(sims.filter(d => d.simulated === true).map(d => d.remove()))
      if (selectedLogId && logs.some(l => l.doc.id === selectedLogId && l.doc.simulated)) onClear()
    } catch (err) {
      // The menu calls this without awaiting it: say what happened instead of leaving a silent rejection (some logs may be gone).
      setImportMsg(`Could not delete the simulated flights: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // The flight this log can be joined with (a recording broken off by a GPS loss), by log id.
  const mergeNext = useMemo(() => mergeCandidates(logs.map(l => l.doc)), [logs])

  /** Set or correct the aircraft a log was flown with (syncs as an edit of the log). */
  async function handleSetAircraft(id: string, aircraftId: string) {
    const ac = aircraftProfiles.find(p => p.id === aircraftId)
    try {
      const db = await getDb()
      const doc = await db.flight_logs.findOne(id).exec()
      await doc?.incrementalPatch({ aircraftId: ac?.id ?? '', registration: ac?.registration ?? '', updatedAt: Math.max(Date.now(), (doc?.updatedAt ?? 0) + 1) })
    } catch (err) {
      setImportMsg(`Could not change the aircraft: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /**
   * Join a log with the one that continues it. The combined log is saved first (as a new log),
   * then both parts are deleted: a failure in between leaves an extra log, never a lost one, and
   * says which parts to delete by hand.
   */
  async function handleMerge(id: string) {
    const nextId = mergeNext.get(id)
    if (!nextId) return
    try {
      const db = await getDb()
      const [first, next] = await Promise.all([db.flight_logs.findOne(id).exec(), db.flight_logs.findOne(nextId).exec()])
      if (!first || !next) return
      const gapMin = Math.max(1, Math.round((next.startedAt - first.endedAt) / 60_000))
      if (!window.confirm(`Join this flight with the one that continues it ${gapMin} min later? They become one log; the gap stays marked as lost GPS.`)) return
      // Throws (nothing written yet) when the combined track would exceed the server's cap.
      const merged = mergeLogs(first.toJSON() as FlightLogDocType, next.toJSON() as FlightLogDocType, crypto.randomUUID())
      await db.flight_logs.insert(merged)
      if (selectedLogId === id || selectedLogId === nextId) onSelect(merged.id)
      try {
        await first.remove()
        await next.remove()
      } catch (err) {
        setImportMsg(`The flights were joined, but a part could not be deleted (${err instanceof Error ? err.message : String(err)}). Delete the leftover part from the list.`)
        return
      }
      setImportMsg('Flights joined.')
    } catch (err) {
      setImportMsg(`Could not join the flights: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  async function handleDelete(id: string) {
    const db = await getDb()
    const doc = await db.flight_logs.findOne(id).exec()
    await doc?.remove()
    setDeleteId(null)
    if (id === selectedLogId) onClear()
  }

  async function handleImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const doc: FlightLogDocType = gpxToFlightLog(await file.text(), crypto.randomUUID())
      const db = await getDb()
      // Same start and end as an existing log = the same flight imported twice.
      const dup = await db.flight_logs.findOne({ selector: { startedAt: doc.startedAt, endedAt: doc.endedAt } }).exec()
      if (dup) { setImportMsg('This flight is already in your logs.'); return }
      // Ask which aircraft flew it; a log's aircraft is set once. The file's registration (our own export) picks
      // the matching aircraft, else the selected one is preselected.
      const reg = doc.registration.trim().toUpperCase()
      const match = reg ? aircraftProfiles.find(p => p.registration.trim().toUpperCase() === reg) : undefined
      setImportMsg(null)
      setPendingImport({ doc, aircraftId: match?.id ?? importAircraft?.id ?? '' })
    } catch (err) {
      setImportMsg(err instanceof Error ? err.message : 'Could not import this GPX file.')
    }
  }

  async function confirmImport() {
    if (!pendingImport) return
    const { doc, aircraftId } = pendingImport
    const ac = aircraftProfiles.find(p => p.id === aircraftId)
    setPendingImport(null)
    // The new flight must not land outside what the list shows: widen the filters that would hide it.
    if (doc.startedAt < logPeriodStart(period)) setPeriod('all')
    if (reg && (ac?.registration || doc.registration) !== reg) setReg('')
    setQuery('')
    try {
      const db = await getDb()
      await db.flight_logs.insert({ ...doc, aircraftId: ac?.id ?? '', registration: ac?.registration || doc.registration, updatedAt: Date.now() })
      setImportMsg(`Imported ${doc.distanceNm.toFixed(1)} NM flight${ac ? ` (${ac.registration || ac.name})` : ''}.`)
    } catch (err) {
      setImportMsg(err instanceof Error ? err.message : 'Could not import this GPX file.')
    }
  }

  const importConfirm = pendingImport && (
    <div className={css.importConfirm}>
      <span className={css.importInfo}>
        {new Date(pendingImport.doc.startedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
        {' · '}{pendingImport.doc.distanceNm.toFixed(1)} NM. Aircraft:
      </span>
      <select
        className={css.filterSel}
        value={pendingImport.aircraftId}
        onChange={e => setPendingImport({ ...pendingImport, aircraftId: e.target.value })}
        aria-label="Aircraft for the imported flight"
      >
        <option value="">None</option>
        {aircraftProfiles.map(p => <option key={p.id} value={p.id}>{p.registration || p.name}</option>)}
      </select>
      <button className={css.clearBtn} onClick={() => void confirmImport()}>Import</button>
      <button className={css.clearBtn} onClick={() => setPendingImport(null)}>Cancel</button>
    </div>
  )

  function handleExport(log: FlightLogDocType) {
    try {
      const { filename, xml } = flightLogToGpx(log)
      const a = document.createElement('a')
      a.href = URL.createObjectURL(new Blob([xml], { type: 'application/gpx+xml' }))
      a.download = filename
      a.click()
      URL.revokeObjectURL(a.href)
    } catch (e) {
      window.alert(e instanceof Error ? e.message : 'Export failed')
    }
  }

  useEffect(() => {
    let sub: { unsubscribe(): void } | null = null
    let cancelled = false
    getDb().then(db => {
      // Closed before the database opened: subscribing now would never be undone.
      if (cancelled) return
      sub = db.flight_logs
        .find({ selector: { endedAt: { $gt: 0 } } })
        .$.subscribe(docs => {
          const sorted = [...docs].sort((a, b) => b.startedAt - a.startedAt)
          const cache = statsCache.current
          const live = new Set<string>()
          setLogs(sorted.map(d => {
            const doc = d.toJSON()
            live.add(doc.id)
            let hit = cache.get(doc.id)
            if (!hit || hit.updatedAt !== doc.updatedAt) {
              hit = { updatedAt: doc.updatedAt, stats: statsFor(doc), search: logSearchText(doc) }
              cache.set(doc.id, hit)
            }
            return { doc, stats: hit.stats, search: hit.search }
          }))
          for (const id of cache.keys()) if (!live.has(id)) cache.delete(id)
        })
    }).catch(console.error)
    return () => { cancelled = true; sub?.unsubscribe() }
  }, [])

  const sectionActionsFor = (inline: boolean) => (
    <SectionActions
      label="Flight logs"
      inline={inline}
      assistant={assistant}
      items={[
        { label: 'Import GPX', icon: <IconUpload size={14} aria-hidden="true" />, onSelect: () => fileRef.current?.click(), title: 'Import a flight from a GPX file' },
        ...(selectedLogId ? [{ label: 'Clear track', icon: <IconEyeOff size={14} aria-hidden="true" />, onSelect: onClear, title: 'Take the shown flight off the map' }] : []),
        ...(simulatedCount > 0 ? [{ label: `Delete simulated (${simulatedCount})`, icon: <IconTrash size={14} aria-hidden="true" />, onSelect: handleDeleteSimulated }] : []),
      ]}
    />
  )

  if (logs.length === 0) {
    return (
      <div className={css.panel}>
        {sectionActionsFor(false)}
        <input ref={fileRef} type="file" accept=".gpx,application/gpx+xml" hidden aria-label="Import GPX flight" onChange={handleImport} />
        <p className={css.empty}>No completed flights recorded yet.</p>
        {importConfirm}
        {importMsg && <p className={css.empty}>{importMsg}</p>}
      </div>
    )
  }

  return (
    <div className={css.panel}>
      <input ref={fileRef} type="file" accept=".gpx,application/gpx+xml" hidden aria-label="Import GPX flight" onChange={handleImport} />
      {importConfirm}
      {importMsg && <p className={css.empty}>{importMsg}</p>}
      <div className={css.filters}>
        <select className={css.filterSel} value={period} onChange={e => setPeriod(e.target.value as LogPeriod)} aria-label="Period"
          disabled={searching} title={searching ? 'Searching all flights' : undefined}>
          {LOG_PERIODS.map(p => <option key={p} value={p}>{LOG_PERIOD_LABEL[p]}</option>)}
        </select>
        <input
          type="search"
          className={css.searchInput}
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="Search"
          title="Search by airport, aircraft or date"
          aria-label="Search flights"
        />
        {registrations.length > 1 && (
          <select className={css.filterSel} value={reg} onChange={e => setReg(e.target.value)} aria-label="Aircraft">
            <option value="">All aircraft</option>
            {registrations.map(r => <option key={r} value={r}>{r}</option>)}
          </select>
        )}
        {sectionActionsFor(true)}
      </div>
      <div className={css.totals}>
        {searching ? 'Searching all time · ' : period !== 'all' ? `${LOG_PERIOD_LABEL[period]}: ` : ''}{totals.logs} flight{totals.logs === 1 ? '' : 's'} · {formatLogDuration(totals.airborneMs)} · {totals.landings} landing{totals.landings === 1 ? '' : 's'} · {Math.round(totals.distanceNm)} NM
      </div>
      <div className={css.list}>
        {shown.length === 0 && (
          <p className={css.empty}>
            {searching ? `No flights match "${query.trim()}".` : reg ? `No flights of ${reg} in this period.` : `No flights in this period (${LOG_PERIOD_LABEL[period]}).`}
            {' '}
            <button className={css.clearBtn} onClick={() => { setQuery(''); setReg(''); setPeriod('all') }}>Show all flights</button>
          </p>
        )}
        {visible.map(({ doc: log, stats }) => {
          const isActive = log.id === selectedLogId
          const depArr = [log.departureIcao, log.arrivalIcao]
            .filter(Boolean).join(' → ') || 'Unknown route'
          return (
            <div key={log.id} className={`${css.item} ${isActive ? css.itemActive : ''}`}>
              <div className={css.itemInfo}>
                <span className={css.itemTitle}>
                  {log.simulated && <span className={css.simBadge} title="Simulated flight: kept in this browser, not synced, not in totals">SIM</span>}
                  {depArr}
                </span>
                <div className={css.itemMeta}>
                  <span className={css.itemMetaVal}>{fmt(log.startedAt)}</span>
                  <span className={css.itemMetaVal}>{log.distanceNm.toFixed(1)} NM</span>
                  <span className={css.itemMetaVal}>
                    {formatLogDuration(stats && stats.airborneMs > 0 ? stats.airborneMs : log.endedAt - log.startedAt)}
                  </span>
                  {stats && stats.landings > 0 && <span className={css.itemMetaVal}>{landingsLabel(stats)}</span>}
                  {log.maxAltFt > 0 && <span className={css.itemMetaVal}>max {formatNumber(Math.round(log.maxAltFt))} ft</span>}
                  {stats && stats.gapCount > 0 && <span className={css.itemMetaVal} title="GPS track has gaps">⚠ gaps</span>}
                  <button className={css.eventsToggle} onClick={() => toggleEvents(log.id)} aria-expanded={eventsOpen.has(log.id)}>
                    {eventsOpen.has(log.id) ? <IconChevronDown size={11} aria-hidden="true" /> : <IconChevronRight size={11} aria-hidden="true" />}Events
                  </button>
                </div>
                {!log.simulated && (
                  <div className={css.logTools}>
                    <select
                      className={css.aircraftSel}
                      value={aircraftProfiles.some(p => p.id === log.aircraftId) ? log.aircraftId : ''}
                      onChange={e => void handleSetAircraft(log.id, e.target.value)}
                      aria-label="Aircraft flown"
                      title="Aircraft this flight was flown with"
                    >
                      <option value="">{log.aircraftId && !aircraftProfiles.some(p => p.id === log.aircraftId) ? (log.registration || 'Unknown aircraft') : 'No aircraft'}</option>
                      {aircraftProfiles.map(p => <option key={p.id} value={p.id}>{p.registration || p.name}</option>)}
                    </select>
                    <button className={css.eventsToggle} onClick={() => placeEdit?.id === log.id ? setPlaceEdit(null) : openPlaceEdit(log)}
                      title="Correct the departure and arrival" aria-expanded={placeEdit?.id === log.id}>
                      <IconPencil size={11} aria-hidden="true" /> Rename
                    </button>
                    {mergeNext.has(log.id) && (
                      <button className={css.eventsToggle} onClick={() => void handleMerge(log.id)}
                        title="The recording broke off (GPS lost or the app closed) and the next log continues this flight: join them">
                        Join with next part
                      </button>
                    )}
                  </div>
                )}
                {placeEdit?.id === log.id && (
                  <form className={css.placeEdit} onSubmit={(e) => { e.preventDefault(); void savePlaceEdit() }}>
                    {(['dep', 'arr'] as const).map(k => {
                      const sug = k === 'dep' ? placeEdit.sugDep : placeEdit.sugArr
                      return (
                        <label key={k} className={css.placeEditRow}>
                          <span>{k === 'dep' ? 'From' : 'To'}</span>
                          <input value={placeEdit[k]} maxLength={LOG_PLACE_MAX_CHARS} placeholder="ICAO or name"
                            aria-label={k === 'dep' ? 'Departure' : 'Arrival'} autoFocus={k === 'dep'}
                            onChange={e => { const v = e.target.value; setPlaceEdit(p => p && { ...p, [k]: v }) }} />
                          {!!sug && sug !== normalizeLogPlace(placeEdit[k]) && (
                            <button type="button" className={css.eventsToggle} onClick={() => setPlaceEdit(p => p && { ...p, [k]: sug })}>{sug}</button>
                          )}
                        </label>
                      )
                    })}
                    <div className={css.placeEditRow}>
                      <button type="submit" className={css.viewBtn}>Save</button>
                      <button type="button" className={css.viewBtn} onClick={() => setPlaceEdit(null)}>Cancel</button>
                    </div>
                  </form>
                )}
                <SyncRefusedNote row={refusedLogs.get(log.id)} />
                {eventsOpen.has(log.id) && (
                  <LogEvents log={log} aircraft={aircraftProfiles.find((p) => p.id === log.aircraftId)} onPick={(ts) => onSelect(log.id, ts)} />
                )}
              </div>
              <div className={css.itemActions}>
                {deleteId === log.id ? (
                  <>
                    <button className={`${css.iconBtn} ${css.iconBtnDanger}`} onClick={() => handleDelete(log.id)} title="Confirm delete"><IconCheck size={14} aria-hidden="true" /></button>
                    <button className={css.iconBtn} onClick={() => setDeleteId(null)} title="Cancel"><IconX size={14} aria-hidden="true" /></button>
                  </>
                ) : (
                  <>
                    <button
                      className={`${css.iconBtn} ${isActive ? css.iconBtnActive : ''}`}
                      title={isActive ? 'Hide the track' : 'View the track'}
                      aria-label={isActive ? 'Hide the track' : 'View the track'}
                      onClick={() => isActive ? onClear() : onSelect(log.id)}
                    >
                      {isActive ? <IconEyeOff size={14} aria-hidden="true" /> : <IconEye size={14} aria-hidden="true" />}
                    </button>
                    <button className={css.iconBtn} title="Export as GPX" aria-label="Export as GPX" onClick={() => handleExport(log)}><IconDownload size={14} aria-hidden="true" /></button>
                    <button className={`${css.iconBtn} ${css.iconBtnDanger}`} title="Delete" aria-label="Delete flight" onClick={() => setDeleteId(log.id)}><IconX size={14} aria-hidden="true" /></button>
                  </>
                )}
              </div>
            </div>
          )
        })}
        {shown.length > visible.length && (
          <button className={css.clearBtn} onClick={() => setLimit(n => n + LIST_PAGE_SIZE)}>
            {showMoreLabel(shown.length, visible.length)}
          </button>
        )}
      </div>
    </div>
  )
}
