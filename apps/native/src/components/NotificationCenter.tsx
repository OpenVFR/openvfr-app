/**
 * NotificationCenter (native) — single consolidated alert/toast stack.
 *
 * RN port of web's src/components/NotificationCenter.tsx. Replaces the old
 * native AirspaceWarningBanner (which was the only alert UI native had) with
 * the same 5-source consolidated, severity-ordered stack the web app uses --
 * all four position-driven sources now come from the single combined
 * usePositionAlerts hook (see its doc comment for why they were merged):
 *   - airspaceAlerts        (persistent while airspace conflict active)
 *   - obstructionAlerts     (persistent while obstacle proximity active)
 *   - airfieldAlerts        (persistent while near unplanned aerodrome)
 *   - airspaceNotifications (transient entry/exit toasts)
 *   - ceiling-escalation msg + waypoint-reminder note (transient / dismissible)
 *
 * Layout (see @open-vfr/shared/alertStack): red alerts and at most two cards in
 * total are full cards; obstacles ahead are merged into one card; entry/exit
 * events, advisories and overflow are one-line chips. Items pass through
 * useStableItems first, so a condition must hold ~2 s before it shows and a
 * shown item stays a few seconds -- no flicker at trigger edges.
 *
 * Positioned top-centre, absolute, inside mapContainer (parent already has
 * insets.top padding applied — see MapScreen.tsx's outer container).
 */

import React, { useEffect, useState } from 'react'
import { summarizeObstructionAlerts, obstructionSummaryText, obstructionDistLabel } from '@open-vfr/shared/obstructionPoints'
import { layoutAlertStack, type AlertTier } from '@open-vfr/shared/alertStack'
import { summarizeAirspaceAlerts } from '@open-vfr/shared/airspaceAlertSummary'
import type { StableTiming } from '@open-vfr/shared/alertStability'
import { useStableItems } from '../hooks/useStableItems'
import { useAlertLog } from '../hooks/useAlertLog'
import { useVoiceAlerts, type VoiceOptions } from '../hooks/useVoiceAlerts'
import { cancelVoice, setVoiceMuted, voiceMutedUntil } from '../utils/voicePlayer'
import { useStoreValue } from '../utils/valueStore'
import {
  aerodromePhrase, airspaceAlertPhrase, airspaceEventPhrase, airspaceGroupPhrase, obstaclePhrase, waypointNotePhrase,
  type VoicePhrase,
} from '@open-vfr/shared/voiceAlerts'
import { alertLogTime } from '@open-vfr/shared/alertLog'
import { View, Text, TouchableOpacity } from 'react-native'
import { AppIcon } from './AppIcon'
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'
import type { AirspaceAlert, AirspaceNotification, ObstructionAlert, AirfieldProximityAlert } from '../hooks/usePositionAlerts'
import { theme, useScaledTheme, useThemedStyles, type ScaledTheme } from '../styles/theme'

type Severity = 'red' | 'yellow' | 'blue'

interface Item extends StableTiming {
  key:         string
  tier?:       AlertTier   // set by withPolicy(); drives card vs chip layout
  chipTitle?:  string      // shorter title for the one-line chip
  short?:      string      // trailing detail shown on the one-line chip
  severity:    Severity
  badge:       string
  status?:     string
  title:       string
  meta?:       string
  text?:       string
  dismissible: boolean
  onDismiss?:  () => void
  /** What to say for it when voice alerts are on (null: not spoken). */
  phrase?:     VoicePhrase | null
}


// Near-opaque backgrounds — legibility over a busy map matters more than
// see-through chrome (mirrors web's --alert-bg-* tokens; also fixes the
// old AirspaceWarningBanner's 0.18-alpha readability bug).
const SEVERITY_BG: Record<Severity, string> = {
  red:    'rgba(180,30,30,0.92)',
  yellow: 'rgba(160,110,0,0.92)',
  blue:   'rgba(20,60,140,0.92)',
}
const SEVERITY_BORDER: Record<Severity, string> = {
  red:    '#ff4444',
  yellow: '#f5c518',
  blue:   '#5a9cf5',
}
const SEVERITY_ACCENT: Record<Severity, string> = {
  red:    '#ff6666',
  yellow: '#ffdd55',
  blue:   '#8ab8ff',
}

const CLS_LABEL: Record<string, string> = {
  A: 'Class A', B: 'Class B', C: 'Class C', D: 'Class D',
  E: 'Class E', G: 'Class G', R: 'Restricted', TRA: 'TRA',
  CTR: 'CTR', GLDR: 'Glider', MODEL: 'Model', NRA: 'Nature reserve', LFA: 'Low-flying area', RMZ: 'RMZ', ATZ: 'ATZ',
}
function clsLabel(cls: string, type: string): string {
  return CLS_LABEL[cls] ?? CLS_LABEL[type] ?? (cls || type)
}

function airspaceSeverityLabel(a: AirspaceAlert): string {
  if (a.cls === 'R')   return a.type === 'D' ? 'DANGER' : a.type === 'P' ? 'PROHIBITED' : 'RESTRICTED'
  if (a.cls === 'TRA') return 'TEMP RESERVED'
  if (/^[A-F]$/.test(a.cls) && a.type !== 'CTR') return `CLASS ${a.cls}`
  if (a.type === 'ATZ') return 'ATZ'
  if (a.type === 'RMZ') return 'RMZ'
  if (a.type === 'CTR') return `CTR ${a.cls}`
  if (a.cls === 'GLDR') return 'GLIDER AREA'
  if (a.cls === 'MODEL') return 'MODEL FLYING'
  if (a.cls === 'NRA') return 'NATURE RESERVE'
  if (a.cls === 'LFA') return 'LOW-FLYING AREA'
  return a.cls || a.type
}

function airspaceStatus(a: AirspaceAlert): string {
  if (a.verticalClosure === 'floor')   return `\u2191 CLIMBING +${a.gapFt}ft`
  if (a.verticalClosure === 'ceiling') return `\u2193 DESCENDING +${a.gapFt}ft`
  if (a.inside) return '\u25b2 INSIDE'
  return '\u26a0 AHEAD'
}

/** Card/chip tier and debounce timing by item kind (keys are prefixed per source). */
function withPolicy(item: Item): Item & { tier: AlertTier } {
  const instant = { enterMs: 0, minShowMs: 0, lingerMs: 0 }
  const k = item.key
  if (k === 'ceiling' || k.startsWith('nt-')) return { ...item, ...instant, tier: 'event' }
  if (k === 'reminder' || k === 'planning') return { ...item, ...instant, tier: 'note' }
  // Red hazards show at once; the rest wait a moment so edge flicker never reaches the screen.
  return { ...item, ...(item.severity === 'red' ? { enterMs: 0 } : {}), tier: 'alert' }
}

const CONTROLS_SIZE = 40   // map control button edge, dp

interface Props {
  airspaceAlerts:        AirspaceAlert[]
  onDismissAirspace:     (key: string) => void
  obstructionAlerts:     ObstructionAlert[]
  onDismissObstruction:  (key: string) => void
  airfieldAlerts:        AirfieldProximityAlert[]
  onDismissAirfield:     (key: string) => void
  airspaceNotifications: AirspaceNotification[]
  ceilingMsg?:           string | null
  reminderNote?:         { wpName: string; text: string } | null
  onDismissReminder?:    () => void
  /** Planning-time notice (e.g. a new leg's altitude raised for terrain);
   *  auto-dismisses after PLANNING_NOTICE_MS. */
  planningNotice?:       { title: string; text: string } | null
  onDismissPlanning?:    () => void
  /** Extra space to leave at the top (the route edit banner and route hint
   *  sit there), so neither covers the other. */
  topInset?:             number
  /** Extra space to leave at the right edge (the iPhone Duo cover's rail,
   *  which the map runs under while the control column keeps clear of it). */
  rightInset?:           number
  /** Where the map controls are, so the cards keep clear of them: a column down
   *  the right edge, a row along the top (landscape, or a map too short for the
   *  column), or 'none' when they sit in the status bar's free strip (iPhone
   *  Duo). MapScreen owns that decision. */
  controls:              'column' | 'row' | 'none'
  /** Full cards to show before the rest become one-line chips (fewer on a
   *  short map, so the stack does not cover the profile below it). */
  maxCards?:             number
  /** Spoken alerts (Settings → Voice alerts): `active` only while flying with the setting on. */
  voice?:                VoiceOptions
  /** Keys of airspaces the planned route flies through: their yellow warnings and entered/left notices are not spoken. */
  routeAirspaceKeys?:    ReadonlySet<string>
  /** Own altitude (ft AMSL) for the spoken aerodrome-nearby level; null when unknown. */
  ownAltFt?:             number | null
}

const VOICE_OFF: VoiceOptions = { active: false, advisories: false, voiceId: '', level: 'red-yellow', quiet: false }
const NO_KEYS: ReadonlySet<string> = new Set()

const AUTO_DISMISS_MS = 30_000
const PLANNING_NOTICE_MS = 10_000

export function NotificationCenter({
  airspaceAlerts, onDismissAirspace,
  obstructionAlerts, onDismissObstruction,
  airfieldAlerts, onDismissAirfield,
  airspaceNotifications, ceilingMsg,
  reminderNote, onDismissReminder,
  planningNotice, onDismissPlanning, topInset = 0, rightInset = 0, controls, maxCards,
  voice = VOICE_OFF, ownAltFt = null, routeAirspaceKeys = NO_KEYS,
}: Props) {
  const mutedUntil = useStoreValue(voiceMutedUntil)
  // Read at render: the stack re-renders with every fix in flight, so no timer is needed for the mute to run out.
  const muted = mutedUntil > Date.now()
  // Planned-route airspace: the pilot planned it and is presumably talking to that unit (red is always spoken).
  const onRoute = (key: string, severity: Severity) => severity !== 'red' && routeAirspaceKeys.has(key)
  const styles = useThemedStyles(makeStyles)
  const scaledTheme = useScaledTheme()
  useEffect(() => {
    if (!reminderNote || !onDismissReminder) return
    const id = setTimeout(onDismissReminder, AUTO_DISMISS_MS)
    return () => clearTimeout(id)
  }, [reminderNote, onDismissReminder])
  useEffect(() => {
    if (!planningNotice || !onDismissPlanning) return
    const id = setTimeout(onDismissPlanning, PLANNING_NOTICE_MS)
    return () => clearTimeout(id)
  }, [planningNotice, onDismissPlanning])

  // Map control buttons sit above this stack (zIndex 50) on the right edge in
  // portrait and along the top in landscape. Reserve their space so cards are
  // never hidden underneath them.
  const controlsInset = controls === 'row'
    ? { top: CONTROLS_SIZE + 24 + topInset, right: scaledTheme.space4 + rightInset }
    : controls === 'column'
      ? { right: CONTROLS_SIZE + 24 + rightInset, top: scaledTheme.space2 + topInset }
      : { right: scaledTheme.space4 + rightInset, top: scaledTheme.space2 + topInset }

  const items: Item[] = []

  // One card per airspace: the newest transition toast (entered/left) wins
  // over the persistent alert for the same airspace; among toasts the latest
  // expiry wins; among alerts the first (inside sorts before ahead/vertical) wins.
  // Same-named sectors with different vertical bands are distinct airspaces.
  const airspaceId = (a: { name: string; cls: string; lower: string; upper: string }) =>
    `${a.name}::${a.cls}::${a.lower}-${a.upper}`
  const latestNotif = new Map<string, AirspaceNotification>()
  for (const n of airspaceNotifications) {
    const id = airspaceId(n)
    const cur = latestNotif.get(id)
    if (!cur || n.expiresAt >= cur.expiresAt) latestNotif.set(id, n)
  }
  const seenAlert = new Set<string>()
  const shownAlerts = airspaceAlerts.filter(a => {
    const id = airspaceId(a)
    if (latestNotif.has(id) || seenAlert.has(id)) return false
    seenAlert.add(id)
    return true
  })

  // Several yellow airspaces at once (stacked sectors, a CTR inside a TMA) are one
  // situation: one card listing them. Red hazards always keep their own card.
  const yellowAlerts = shownAlerts.filter(a => a.severity === 'yellow')
  const airspaceSummary = yellowAlerts.length >= 2 ? summarizeAirspaceAlerts(yellowAlerts) : null
  if (airspaceSummary) {
    items.push({
      key: 'airspaces',
      severity: 'yellow',
      badge: `${'\u25b2'} ${airspaceSummary.count} AIRSPACES`,
      status: airspaceSummary.anyInside ? '\u25b2 INSIDE' : '\u26a0 AHEAD',
      title: airspaceSummary.title,
      text: yellowAlerts.map(a => `${a.name}  ${a.lower} \u2013 ${a.upper}  ${airspaceStatus(a)}`).join('\n'),
      chipTitle: airspaceSummary.title,
      short: `${airspaceSummary.count}`,
      dismissible: true,
      phrase: (() => {
        const off = yellowAlerts.filter(a => !onRoute(a.key, a.severity))
        return off.length === 0 ? null : off.length === 1 ? airspaceAlertPhrase(off[0]!) : airspaceGroupPhrase(off.length, off.some(a => a.inside))
      })(),
      onDismiss: () => airspaceSummary.keys.forEach(onDismissAirspace),
    })
  }

  for (const a of shownAlerts) {
    if (airspaceSummary && a.severity === 'yellow') continue
    items.push({
      key: `as-${a.key}`,
      severity: a.severity,
      badge: airspaceSeverityLabel(a),
      status: airspaceStatus(a),
      title: a.name,
      meta: `${a.lower} \u2013 ${a.upper}`,
      dismissible: true,
      onDismiss: () => onDismissAirspace(a.key),
      phrase: onRoute(a.key, a.severity) ? null : airspaceAlertPhrase(a),
    })
  }

  // All obstacles ahead are one card, however many kinds there are.
  const obstructions = summarizeObstructionAlerts(obstructionAlerts)
  if (obstructions) {
    const { title, meta } = obstructionSummaryText(obstructions, obstructionAlerts.length === 1 ? obstructionAlerts[0].name : undefined)
    items.push({
      key: 'obstructions',
      severity: 'yellow',
      badge: obstructions.count === 1 ? '\u25b2 OBSTACLE AHEAD' : '\u25b2 OBSTACLES AHEAD',
      title,
      meta,
      chipTitle: `${obstructions.count} \u00b7 nearest ${obstructionDistLabel(obstructions.nearestNm)} NM`,
      short: `\u2191 ${obstructions.clearFt} ft`,
      dismissible: true,
      phrase: obstaclePhrase(obstructions.count, obstructions.nearestNm, obstructions.clearFt),
      onDismiss: () => obstructions.keys.forEach(onDismissObstruction),
    })
  }

  for (const a of airfieldAlerts) {
    items.push({
      key: `af-${a.key}`,
      severity: 'blue',
      badge: '\u2708 AERODROME NEARBY',
      title: `${a.icao ? `${a.icao} \u2014 ` : ''}${a.name}`,
      meta: `${a.distNm.toFixed(1)} NM \u00b7 elev ${a.elevationFt} ft${a.primaryFreq ? ` \u00b7 ${a.primaryFreq} MHz` : ''}`,
      short: `${a.distNm.toFixed(1)} NM`,
      dismissible: true,
      phrase: aerodromePhrase(a.distNm, a.elevationFt, ownAltFt),
      onDismiss: () => onDismissAirfield(a.key),
    })
  }

  if (ceilingMsg) {
    items.push({
      key: 'ceiling',
      severity: 'blue',
      badge: '\u25b2 CEILING FILTER',
      title: ceilingMsg,
      dismissible: false,
    })
  }

  for (const n of latestNotif.values()) {
    items.push({
      key: `nt-${n.id}`,
      severity: n.severity,
      badge: clsLabel(n.cls, n.type),
      status: n.direction === 'entered' ? '\u25b6 ENTERED' : '\u25c0 LEFT',
      title: n.name,
      meta: `${n.lower} \u2013 ${n.upper}`,
      dismissible: false,
      // Blue (advisory class E/F etc.) transitions are not worth a voice in the headset.
      // Notification ids start with the airspace key (see usePositionAlerts).
      phrase: n.severity === 'blue' || (n.severity !== 'red' && [...routeAirspaceKeys].some(k => n.id.startsWith(`${k}::`)))
        ? null : airspaceEventPhrase(n.cls, n.type, n.direction, n.severity),
    })
  }

  if (reminderNote) {
    items.push({
      key: 'reminder',
      severity: 'yellow',
      badge: '\ud83d\udccd WAYPOINT NOTE',
      title: reminderNote.wpName,
      text: reminderNote.text,
      dismissible: true,
      onDismiss: onDismissReminder,
      phrase: reminderNote.text.trim() ? waypointNotePhrase(reminderNote.text) : null,
    })
  }

  if (planningNotice) {
    items.push({
      key: 'planning',
      severity: 'yellow',
      badge: '✈ CRUISE LEVEL',
      title: planningNotice.title,
      text: planningNotice.text,
      dismissible: true,
      onDismiss: onDismissPlanning,
    })
  }

  // Debounce first (no flicker at trigger edges), then split into a few full
  // cards and one-line chips.
  const { visible: stable, forget } = useStableItems(items.map(withPolicy))
  // Spoken from what is on screen (all stable items, cards and chips alike).
  useVoiceAlerts(stable, voice)
  const { cards, chips, overflow } = layoutAlertStack(stable.map(i => ({ ...i, tier: i.tier as AlertTier })), maxCards)
  // Recently shown but no longer on screen: a muted pill opens the list.
  const history = useAlertLog([...cards, ...chips])
  const [historyOpen, setHistoryOpen] = useState(false)
  if (stable.length === 0 && history.length === 0 && !voice.active) return null
  // Dismissing an alert also silences it: cut off if playing, dropped if waiting.
  const dismissOf = (item: Item) => item.onDismiss && (() => { forget(item.key); cancelVoice(item.key); item.onDismiss?.() })

  return (
    <View style={[styles.container, controlsInset]} pointerEvents="box-none">
      {cards.map(item => {
        const bg     = SEVERITY_BG[item.severity]
        const border = SEVERITY_BORDER[item.severity]
        const accent = SEVERITY_ACCENT[item.severity]
        const dismiss = dismissOf(item)
        return (
          <SwipeableCard key={item.key} dismissible={item.dismissible} onDismiss={dismiss}>
            <View style={[styles.card, { backgroundColor: bg, borderLeftColor: border }]}>
              <View style={styles.header}>
                <Text style={[styles.badge, { color: accent }]} numberOfLines={1}>{item.badge}</Text>
                {item.status && <Text style={styles.status}>{item.status}</Text>}
                {item.dismissible && dismiss && (
                  <TouchableOpacity
                    style={styles.dismissBtn}
                    onPress={dismiss}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <AppIcon name="close" size={14} color={accent} />
                  </TouchableOpacity>
                )}
              </View>
              <Text style={styles.title} numberOfLines={1}>{item.title}</Text>
              {item.meta && <Text style={styles.meta}>{item.meta}</Text>}
              {item.text && <Text style={styles.text}>{item.text}</Text>}
            </View>
          </SwipeableCard>
        )
      })}
      {chips.map(item => {
        const accent = SEVERITY_ACCENT[item.severity]
        const dismiss = dismissOf(item)
        return (
          <SwipeableCard key={item.key} dismissible={item.dismissible} onDismiss={dismiss}>
            <View style={[styles.chip, { backgroundColor: SEVERITY_BG[item.severity], borderLeftColor: SEVERITY_BORDER[item.severity] }]}>
              <Text style={[styles.chipBadge, { color: accent }]} numberOfLines={1}>{item.badge}</Text>
              <Text style={styles.chipTitle} numberOfLines={1}>{item.chipTitle ?? item.title}</Text>
              {(item.status || item.short) && <Text style={styles.chipShort} numberOfLines={1}>{item.status ?? item.short}</Text>}
              {item.dismissible && dismiss && (
                <TouchableOpacity
                  onPress={dismiss}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <AppIcon name="close" size={12} color={accent} />
                </TouchableOpacity>
              )}
            </View>
          </SwipeableCard>
        )
      })}
      {overflow > 0 && (
        <Text style={styles.overflow}>+{overflow} more</Text>
      )}
      {voice.active && (
        <TouchableOpacity
          onPress={() => setVoiceMuted(!muted)}
          hitSlop={{ top: 8, bottom: 8, left: 10, right: 10 }}
          accessibilityLabel={muted ? 'Unmute voice alerts' : 'Mute voice alerts for 10 minutes'}
          style={styles.voicePill}
        >
          <AppIcon name={muted ? 'volumeOff' : 'volume'} size={14} color={muted ? SEVERITY_ACCENT.yellow : theme.textMuted} />
          <Text style={[styles.voiceTxt, muted && { color: SEVERITY_ACCENT.yellow }]}>
            {muted ? `Voice muted until ${new Date(mutedUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Voice'}
          </Text>
        </TouchableOpacity>
      )}
      {history.length > 0 && (
        <TouchableOpacity onPress={() => setHistoryOpen(o => !o)} hitSlop={{ top: 6, bottom: 6, left: 10, right: 10 }}>
          <Text style={styles.overflow}>{'\u21ba'} {history.length} recent</Text>
        </TouchableOpacity>
      )}
      {historyOpen && history.slice(0, 8).map(e => (
        <View
          key={`${e.key}-${e.at}`}
          style={[styles.chip, { backgroundColor: SEVERITY_BG[e.severity], borderLeftColor: SEVERITY_BORDER[e.severity], opacity: 0.8 }]}
        >
          <Text style={styles.chipShort}>{alertLogTime(e.lastAt)}</Text>
          <Text style={[styles.chipBadge, { color: SEVERITY_ACCENT[e.severity] }]} numberOfLines={1}>{e.badge}</Text>
          <Text style={styles.chipTitle} numberOfLines={1}>{e.title}</Text>
        </View>
      ))}
    </View>
  )
}

// Swipe left/right past ~30% of card width (or a fast flick) dismisses the
// card — mirrors the standard native notification-shade gesture. Cards that
// aren't dismissible (ceilingMsg, live entry/exit toasts) render inert, no
// gesture attached.
const SWIPE_DISMISS_RATIO = 0.3
const SWIPE_VELOCITY_THRESHOLD = 800
const CARD_WIDTH_FALLBACK = 360

function SwipeableCard({
  children, dismissible, onDismiss,
}: { children: React.ReactNode; dismissible: boolean; onDismiss?: () => void }) {
  const translateX = useSharedValue(0)
  const opacity     = useSharedValue(1)
  const width       = useSharedValue(CARD_WIDTH_FALLBACK)

  const triggerDismiss = (direction: 1 | -1) => {
    'worklet'
    translateX.value = withTiming(direction * (width.value + 40), { duration: 180 })
    opacity.value = withTiming(0, { duration: 180 }, finished => {
      if (finished && onDismiss) scheduleOnRN(onDismiss)
    })
  }

  // Gesture Handler 3 hook API (the Gesture.Pan() builder is deprecated).
  // onDeactivate replaces v2's onEnd; callbacks run on the UI thread.
  const pan = usePanGesture({
    enabled: dismissible && !!onDismiss,
    onUpdate: e => {
      'worklet'
      translateX.value = e.translationX
    },
    onDeactivate: e => {
      'worklet'
      const ratio = Math.abs(e.translationX) / Math.max(width.value, 1)
      if (ratio > SWIPE_DISMISS_RATIO || Math.abs(e.velocityX) > SWIPE_VELOCITY_THRESHOLD) {
        triggerDismiss(e.translationX < 0 ? -1 : 1)
      } else {
        translateX.value = withTiming(0, { duration: 150 })
      }
    },
  })

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.value }],
    opacity: opacity.value,
  }))

  return (
    <GestureDetector gesture={pan}>
      <Animated.View
        style={[{ width: '100%', maxWidth: 360 }, animatedStyle]}
        onLayout={e => { width.value = e.nativeEvent.layout.width }}
      >
        {children}
      </Animated.View>
    </GestureDetector>
  )
}

function makeStyles(theme: ScaledTheme) {
 return {
  container: {
    position:       'absolute',
    top:            theme.space2,
    left:           theme.space4,
    right:          theme.space4,
    alignItems:     'center',
    gap:            theme.space1 + 2,
    zIndex:         10,
  },
  card: {
    width:          '100%',
    maxWidth:       360,
    borderRadius:   theme.radiusMd,
    borderLeftWidth: 4,
    padding:        theme.space2,
    gap:            2,
  },
  chip: {
    width:          '100%',
    maxWidth:       360,
    borderRadius:   theme.radiusMd,
    borderLeftWidth: 4,
    paddingHorizontal: theme.space2,
    paddingVertical:   4,
    flexDirection:  'row',
    alignItems:     'center',
    gap:            6,
  },
  chipBadge: {
    fontSize:       9,
    fontWeight:     '700',
    letterSpacing:  0.4,
    textTransform:  'uppercase',
  },
  chipTitle: {
    flex:       1,
    color:      '#ffffff',
    fontSize:   12,
    fontWeight: '600',
  },
  chipShort: {
    color:      '#ffffff',
    opacity:    0.9,
    fontSize:   10,
  },
  header: {
    flexDirection: 'row',
    alignItems:    'center',
    gap:           6,
  },
  badge: {
    flex:           1,
    fontSize:       theme.textXs,
    fontWeight:     '700',
    letterSpacing:  0.5,
    textTransform:  'uppercase',
  },
  status: {
    color:      '#ffffff',
    opacity:    0.9,
    fontSize:   9,
  },
  dismissBtn: {
    padding: 2,
  },
  title: {
    color:      '#ffffff',
    fontSize:   13,
    fontWeight: '700',
  },
  meta: {
    color:    '#ffffff',
    opacity:  0.85,
    fontSize: 11,
  },
  text: {
    color:      '#ffffff',
    opacity:    0.95,
    fontSize:   12,
    lineHeight: 17,
    marginTop:  2,
  },
  overflow: {
    color:     theme.textMuted,
    fontSize:  11,
    backgroundColor: 'rgba(0,0,0,0.6)',
    borderRadius: theme.radiusMd,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  // Mute toggle for voice alerts: big enough to hit in turbulence.
  voicePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(0,0,0,0.6)',
    borderRadius: theme.radiusMd,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  voiceTxt: {
    color:    theme.textMuted,
    fontSize: 12,
  },
} as const
}
