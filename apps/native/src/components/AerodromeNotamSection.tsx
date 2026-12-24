/**
 * AerodromeNotamSection — the NOTAMs-tab content extracted verbatim from
 * AerodromePopup.tsx, so it can be reused wherever a single aerodrome's
 * NOTAM list needs the exact same display without a full aerodrome tap
 * (e.g. VicinityBriefSheet.tsx's NOTAM tab).
 *
 * Optionally also renders the FIR-wide "Other NOTAMs" list below the
 * aerodrome's own NOTAMs -- restricted/danger areas, navaid outages,
 * military notices not tied to any single airport, filtered + sorted to
 * the planned route via @open-vfr/shared/notamRouteFilter's
 * filterAndSortNotamsNearRoute. This was previously duplicated inline in
 * VicinityBriefSheet.tsx (the only consumer that happened to have
 * regionalNotams/waypoints in scope) and entirely missing from
 * AerodromePopup.tsx's own NOTAM tab (the map-tap popup never showed
 * regional NOTAMs at all) -- one shared component now covers both, so a
 * tapped aerodrome's NOTAM tab and the Vicinity Brief's NOTAM tab show the
 * exact same "other NOTAMs near me" list. `regionalNotams`/`routeWaypoints`
 * undefined (the default) = section omitted entirely, same as before this
 * capability existed.
 *
 * Fully self-contained: owns its own expand/collapse state per NOTAM id
 * (own-aerodrome and FIR-wide lists share the same expand-state Set, keyed
 * by nmsId -- globally unique, so no collision risk between the two lists).
 */

import React, { useMemo, useState } from 'react'
import { View, Text, TouchableOpacity, ActivityIndicator } from 'react-native'
import { AppIcon } from './AppIcon'
import { theme, useThemedStyles, type ScaledTheme } from '../styles/theme'
import { fmtNotamDate, type NotamItem } from '@open-vfr/shared/fetchNotam'
import { notamUnavailableText, type NotamAvailability } from '@open-vfr/shared/notamAvailability'
import { notamsNotConfigured } from '@open-vfr/shared/fetchNotam'
import { notamTitle } from '@open-vfr/shared/notamQCode'
import { NOTAM_AHEAD_H } from '@open-vfr/shared/fetchNotam'
import { notamStatus, notInForceNote } from '@open-vfr/shared/notamValidity'
import { filterAndSortNotamsNearRoute, DEFAULT_ROUTE_NOTAM_BUFFER_NM, DEFAULT_VICINITY_NOTAM_NM, type RoutePoint } from '@open-vfr/shared/notamRouteFilter'
import { Section } from './AerodromeBriefShared'
import { notamText } from '@open-vfr/shared/notamIcaoFormat'
import { applyNotamRelevance, relevantFirPrefixes, relevanceHiddenNote } from '@open-vfr/shared/notamRelevance'
import { useNotamView } from '../hooks/useNotamView'
import { useNotamPrefs } from '../hooks/useNotamPrefs'
import { useTriagedList } from '../hooks/useTriagedList'
import { isNewNotam, sortNewestFirst } from '@open-vfr/shared/notamAge'
import NotamViewControls from './NotamViewControls'
import NotamBody from './NotamBody'

/** Regional NOTAM feed state (useRegionalNotamsState): the latest request failed, the list's age, a retry. */
export interface RegionalNotamStatus extends NotamAvailability { retry?: () => void }

interface Props {
  /** Fresh list, or after a failed request the last good one (fetched at notamFetchedAt). */
  notams:       NotamItem[]
  notamLoading: boolean
  /** The latest NOTAM request failed (service down, offline) -- show "NOTAMs unavailable" instead of "No NOTAMs". */
  notamFetchFailed?: boolean
  /** When the list shown was fetched (ms epoch); null when none has arrived. */
  notamFetchedAt?:   number | null
  onRetryNotams?:    () => void
  /** The aerodrome has no ICAO code: the lookup does not apply (not an outage). */
  notamNoIcao?:      boolean
  /** Regional feed state: when its latest request failed, "Other NOTAMs" says so instead of "none". */
  regionalStatus?:   RegionalNotamStatus
  /** FIR-wide NOTAMs (unfiltered) + the route to filter/sort them against --
   *  see this file's own doc comment. Omit both to skip the section. */
  regionalNotams?:  NotamItem[]
  routeWaypoints?:  RoutePoint[]
  /** Aerodrome position + ICAO -- scope NOTAMs without a usable position to
   *  the FIRs actually relevant here (see @open-vfr/shared/notamRelevance). */
  centre?:          { lat: number; lng: number }
  icao?:            string
}

// Single-line truncated preview, mirrors web's RegionalNotamsPanel.tsx --
// NMS-API's `text` is already plain English prose, so a plain character-
// count truncation is meaningfully informative, not just codes.
const PREVIEW_LEN = 80
function previewText(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > PREVIEW_LEN ? `${flat.slice(0, PREVIEW_LEN)}\u2026` : flat
}

/** The exact lists this section renders (route/vicinity scope + VFR-only +
 *  FIR relevance). Exported so a tab badge can count what the tab will
 *  actually show instead of the raw, unfiltered totals. */
export function useNotamLists({ notams: allNotams, regionalNotams, routeWaypoints, centre, icao }: Pick<Props, 'notams' | 'regionalNotams' | 'routeWaypoints' | 'centre' | 'icao'>) {
  const hasRoute = !!routeWaypoints && routeWaypoints.length > 0
  const otherNotamsAll = regionalNotams === undefined
    ? null
    : hasRoute
      ? filterAndSortNotamsNearRoute(regionalNotams, routeWaypoints!, DEFAULT_ROUTE_NOTAM_BUFFER_NM)
      // No route: the aerodrome's vicinity rather than the whole FIR-wide
      // list (same scope as web). Without a known centre, unchanged.
      : centre
        ? filterAndSortNotamsNearRoute(regionalNotams, [centre], DEFAULT_VICINITY_NOTAM_NM)
        : regionalNotams

  const { vfrOnly } = useNotamPrefs()
  const firPrefixes = relevantFirPrefixes([...(centre ? [centre] : []), ...(routeWaypoints ?? [])], icao ? [icao] : [])
  const ownRel = applyNotamRelevance(allNotams, { vfrOnly, firPrefixes: new Set() })
  const notams = ownRel.kept
  const otherRel = otherNotamsAll === null ? null : applyNotamRelevance(otherNotamsAll, { vfrOnly, firPrefixes })
  const otherNotams = otherRel ? otherRel.kept : null
  const visibleCount = notams.length + (otherNotams?.length ?? 0)
  return { ownRel, otherRel, notams, otherNotams, visibleCount }
}

/** "N hidden by you  Show / Fold away" under a list using useTriagedList. */
function HiddenNotamsNote({ list }: { list: Pick<ReturnType<typeof useTriagedList>, 'hiddenCount' | 'showHidden' | 'toggleShowHidden'> }) {
  const styles = useThemedStyles(makeStyles)
  if (list.hiddenCount === 0) return null
  return (
    <Text style={styles.muted}>
      {list.hiddenCount} hidden by you
      <Text style={styles.link} onPress={list.toggleShowHidden}>  {list.showHidden ? 'Fold away' : 'Show'}</Text>
    </Text>
  )
}

/** "NOTAMs unavailable, try again" with the age of the list still shown, and a Try again link. */
function UnavailableNote({ unavailable, fetchedAt, onRetry }: NotamAvailability & { onRetry?: () => void }) {
  const styles = useThemedStyles(makeStyles)
  const text = notamUnavailableText({ unavailable, fetchedAt })
  if (!text) return null
  return (
    <Text style={styles.unavailable} accessibilityRole="alert">
      {text}
      {onRetry && !notamsNotConfigured() && <Text style={styles.link} accessibilityRole="button" onPress={onRetry}>  Try again</Text>}
    </Text>
  )
}

export default function AerodromeNotamSection({
  notams: allNotams, notamLoading, notamFetchFailed, notamFetchedAt = null, onRetryNotams, notamNoIcao, regionalStatus,
  regionalNotams, routeWaypoints, centre, icao,
}: Props) {
  const styles = useThemedStyles(makeStyles)
  const [expandedNotams, setExpandedNotams] = useState<Set<string>>(new Set())

  function toggleNotam(id: string, key?: string) {
    if (key) ownList.markRead(key)
    setExpandedNotams((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const { ownRel, otherRel, notams, otherNotams } = useNotamLists({ notams: allNotams, regionalNotams, routeWaypoints, centre, icao })
  const { textView, setVfrOnly } = useNotamPrefs()
  const { shown: period } = useNotamView()
  const ownSorted = useMemo(() => sortNewestFirst(notams), [notams])
  const ownList = useTriagedList(ownSorted)
  const otherList = useTriagedList(otherNotams ?? NONE)
  const hasRoute = !!routeWaypoints && routeWaypoints.length > 0
  const ownHidden = relevanceHiddenNote(ownRel)
  const otherHidden = otherRel ? relevanceHiddenNote(otherRel) : null
  const hiddenRow = (note: string | null, ifr: number) => note && (
    <Text style={styles.muted}>
      {note}
      {ifr > 0 && <Text style={styles.link} onPress={() => setVfrOnly(false)}>  Show IFR-only</Text>}
    </Text>
  )

  return (
    <>
      <Section title={`NOTAMs${notams.length > 0 ? ` (${notams.length})` : ''}`}>
        <NotamViewControls />
        {notamLoading && <ActivityIndicator size="small" color={theme.accentBlue} />}
        {!notamLoading && notamNoIcao && (
          <Text style={styles.muted}>NOTAMs are not available for this aerodrome (no ICAO code)</Text>
        )}
        {/* Not loaded is not "none": keeps the last good list (if any) with its age, and offers a retry. */}
        {!notamLoading && <UnavailableNote unavailable={!!notamFetchFailed} fetchedAt={notamFetchedAt} onRetry={onRetryNotams} />}
        {!notamLoading && !notamFetchFailed && !notamNoIcao && notams.length === 0 && (
          <Text style={styles.muted}>{period ? 'No NOTAMs for the planned flight' : 'No NOTAMs'}</Text>
        )}
        {ownList.rows.map((r) => {
          const { n } = r
          // nmsId, not display id, for expand-state/React key -- see
          // apps/api/src/notam.ts's NotamItem.nmsId comment.
          const expanded = expandedNotams.has(n.nmsId)
          const notNow = notInForceNote(notamStatus(n))
          return (
            <TouchableOpacity key={n.nmsId} style={[styles.notamRow, (r.read || r.hidden) && styles.notamRowRead]} onPress={() => toggleNotam(n.nmsId, r.key)}>
              <Text style={styles.notamId}>{notamTitle(n)} {expanded ? '▴' : '▾'}{isNewNotam(n) ? '  NEW' : ''}</Text>
              {n.effective && (
                <Text style={styles.notamDate}>{fmtNotamDate(n.effective)} → {fmtNotamDate(n.expires)}{status.state === 'scheduled' || (status.state === 'upcoming' && !period) ? ` · ${status.label}` : ''}</Text>
              )}
              {!expanded && <Text style={styles.notamPreview} numberOfLines={1}>{previewText(n.text)}</Text>}
              {expanded && <Text style={[styles.notamText, textView === 'raw' && styles.rawText]}><NotamBody text={notamText(n, textView)} /></Text>}
              {expanded && (r.hidden || r.canHide) && (
                <Text style={styles.hideLink} onPress={() => ownList.toggleHidden(r)}>{r.hidden ? 'Unhide' : 'Hide this NOTAM'}</Text>
              )}
            </TouchableOpacity>
          )
        })}
        <HiddenNotamsNote list={ownList} />
        {hiddenRow(ownHidden, ownRel.hiddenIfrOnly)}
      </Section>

      {/* Non-aerodrome FIR-wide NOTAMs -- military notices, navaid outages,
          AIRAC amendments -- no single airport to pick. Omitted entirely
          when regionalNotams isn't wired up (see Props' own doc comment). */}
      {otherNotams !== null && (
        <View style={styles.otherNotams}>
          <Text style={styles.otherNotamsTitle}>
            OTHER NOTAMS{otherNotams.length > 0 ? ` (${otherNotams.length})` : ''}
          </Text>
          {hasRoute && (
            <Text style={styles.filterNote}>
              Filtered to within {DEFAULT_ROUTE_NOTAM_BUFFER_NM}nm of planned route
            </Text>
          )}
          {!hasRoute && centre && (
            <Text style={styles.filterNote}>
              Within {DEFAULT_VICINITY_NOTAM_NM} NM{icao ? ` of ${icao}` : ''} (no route loaded)
            </Text>
          )}
          {regionalStatus && <UnavailableNote unavailable={regionalStatus.unavailable} fetchedAt={regionalStatus.fetchedAt} onRetry={regionalStatus.retry} />}
          {otherNotams.length === 0 && !notamFetchFailed && !regionalStatus?.unavailable && (
            <Text style={styles.muted}>{period ? 'No other regional NOTAMs for the planned flight' : 'No other active regional NOTAMs'}</Text>
          )}
          {otherList.rows.map((r) => {
            const { n } = r
            // nmsId, not display id, for expand-state/React key -- see
            // apps/api/src/notam.ts's NotamItem.nmsId comment.
            const expanded = expandedNotams.has(n.nmsId)
            const hasGeo = n.lat !== null && n.lon !== null
            const isMilitary = n.classification === 'MILITARY'
            const notNow = notInForceNote(notamStatus(n))
            return (
              <TouchableOpacity key={n.nmsId} style={[styles.otherNotamRow, (r.read || r.hidden) && styles.notamRowRead]} onPress={() => toggleNotam(n.nmsId, r.key)}>
                <View style={styles.otherNotamHeader}>
                  {n.icaoLocation && (
                    <View style={styles.locBadge}>
                      <Text style={styles.locBadgeTxt}>{n.icaoLocation}</Text>
                    </View>
                  )}
                  {isMilitary && (
                    <View style={styles.milBadge}>
                      <Text style={styles.milBadgeTxt}>MIL</Text>
                    </View>
                  )}
                  <Text style={styles.otherNotamId}>{notamTitle(n)}</Text>
                  {hasGeo && (
                    <View style={styles.mapBadge}>
                      <Text style={styles.mapBadgeTxt}>MAP</Text>
                    </View>
                  )}
                  <Text style={styles.otherNotamPeriod} numberOfLines={1}>
                    {fmtNotamDate(n.effective)}{n.expires ? ` – ${fmtNotamDate(n.expires)}` : ''}
                  </Text>
                  <AppIcon name={expanded ? 'chevronUp' : 'chevronDown'} size={14} color={theme.textFaint} />
                </View>
                {notNow && <Text style={styles.notamDate}>{notNow}</Text>}
                {!expanded && (
                  <Text style={styles.otherNotamPreview} numberOfLines={1}>{previewText(n.text)}</Text>
                )}
                {expanded && <Text style={[styles.otherNotamText, textView === 'raw' && styles.rawText]}><NotamBody text={notamText(n, textView)} /></Text>}
                {expanded && (r.hidden || r.canHide) && (
                  <Text style={styles.hideLink} onPress={() => otherList.toggleHidden(r)}>{r.hidden ? 'Unhide' : 'Hide this NOTAM'}</Text>
                )}
              </TouchableOpacity>
            )
          })}
          <HiddenNotamsNote list={otherList} />
          {hiddenRow(otherHidden, otherRel?.hiddenIfrOnly ?? 0)}
        </View>
      )}
    </>
  )
}

const NONE: NotamItem[] = []

function makeStyles(theme: ScaledTheme) {
 return {
  muted: {
    color:    theme.textSecondary,
    fontSize: theme.textSm,
    fontStyle: 'italic',
  },
  notamRow: {
    gap:          3,
    paddingVertical: theme.space2,
    borderBottomWidth: 1,
    borderBottomColor: theme.borderSubtle,
  },
  notamRowRead: { opacity: 0.55 },
  link: { color: theme.accentBlue },
  unavailable: {
    color:    theme.statusBoxWarnText,
    backgroundColor: theme.statusBoxWarnBg,
    borderColor: theme.statusBoxWarnBorder,
    borderWidth: 1,
    borderRadius: 4,
    paddingHorizontal: theme.space2,
    paddingVertical: theme.space1,
    fontSize: theme.textSm,
  },
  hideLink: {
    color:    theme.accentBlue,
    fontSize: theme.textXs,
    paddingVertical: theme.space1,
  },
  notamId: {
    color:      theme.accentBlue,
    fontSize:   theme.textMd,
    fontWeight: '700',
  },
  notamDate: {
    color:    theme.textSecondary,
    fontSize: theme.textXs,
  },
  // Raw ICAO layout lines up field letters -- needs a fixed-width face.
  rawText: { fontFamily: 'monospace' },
  notamText: {
    color:    theme.textSecondary,
    fontSize: theme.textSm,
    lineHeight: 17,
    marginTop: 2,
  },
  notamPreview: {
    color:    theme.textFaint,
    fontSize: theme.textXs,
    marginTop: 1,
  },
  otherNotams: { marginTop: theme.space3, gap: 2 },
  otherNotamsTitle: { color: theme.textSecondary, fontSize: theme.textSm, fontWeight: '700', letterSpacing: 0.8, marginBottom: theme.space2 },
  filterNote: { color: theme.textFaint, fontSize: 10, fontStyle: 'italic', marginBottom: theme.space2 },
  otherNotamRow: { paddingVertical: theme.space2, borderTopWidth: 1, borderTopColor: theme.borderSubtle },
  otherNotamHeader: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  otherNotamId: { fontSize: theme.textSm, fontWeight: '700', color: theme.textPrimary },
  otherNotamPeriod: { fontSize: 10, color: theme.textFaint, flex: 1 },
  mapBadge: {
    borderWidth: 1, borderColor: 'rgba(230,73,128,0.4)', backgroundColor: 'rgba(230,73,128,0.1)',
    borderRadius: 3, paddingHorizontal: 4, paddingVertical: 1,
  },
  mapBadgeTxt: { fontSize: 9, fontWeight: '700', color: '#e64980' },
  locBadge: {
    borderWidth: 1, borderColor: theme.borderSubtle, backgroundColor: theme.surfaceHover,
    borderRadius: 3, paddingHorizontal: 4, paddingVertical: 1,
  },
  locBadgeTxt: { fontSize: 9, fontWeight: '700', color: theme.textSecondary },
  milBadge: {
    borderWidth: 1, borderColor: 'rgba(240,140,0,0.4)', backgroundColor: 'rgba(240,140,0,0.12)',
    borderRadius: 3, paddingHorizontal: 4, paddingVertical: 1,
  },
  milBadgeTxt: { fontSize: 9, fontWeight: '700', color: '#f08c00' },
  otherNotamPreview: { fontSize: 10, color: theme.textFaint, marginTop: 2 },
  otherNotamText: {
    fontSize: theme.textSm, color: theme.textSecondary, marginTop: 4, lineHeight: 16,
    backgroundColor: theme.surfaceOverlay ?? theme.surfaceHover, borderRadius: 6, padding: 8,
  },
 } as const
}
