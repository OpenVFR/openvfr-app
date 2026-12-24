/**
 * Notepad: a full-screen page to scribble on with a finger or stylus, for
 * clearances, ATIS, QNH, squawk and frequencies in flight.
 *
 *  - Pages with a faint background: writing lines, blank, or an ATIS or
 *    clearance form. The page menu (tap the title) lists every page, deletes
 *    one, switches the background, the ink colour (red for night) and finger
 *    input.
 *  - Pen and stroke eraser. Undo takes back the last change of any kind:
 *    a line, an erase, a cleared or deleted page, so nothing asks for a
 *    confirmation mid-flight (only "clear all pages" does).
 *  - The header shows when the page was started and how old it is (how old
 *    is that ATIS?). The screen stays on while the pad is open.
 *  - Notes are kept on this device until cleared (utils/notepad.ts).
 *
 * Input: only one finger writes. A second touch (palm, two-finger gesture)
 * drops the stroke being drawn. Once a stylus is used, finger touches stop
 * writing (palm rejection) until switched back on in the page menu. On
 * Android the writing area keeps clear of the screen edges, where the system
 * back gesture would otherwise take strokes that start there.
 *
 * Drawing: the pen runs on the UI thread (a pan gesture worklet collects the
 * points and drives an animated path), so a busy JS thread in flight (GPS,
 * map, alerts) never merges touch moves into straight segments. The stroke
 * under the finger is drawn in a small box around itself, not a full-screen
 * Svg (react-native-svg re-rasterises a whole Svg per change on Android).
 * Finished strokes are one memoized Svg that only redraws when they change;
 * only a finished stroke crosses to JS. Nothing runs while the pad is idle
 * or closed.
 */
import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, AppState, Modal, Platform, Pressable, ScrollView, Text, TouchableOpacity, View, type LayoutChangeEvent } from 'react-native'
import { MODAL_ORIENTATIONS } from '../utils/modalOrientations'
import Svg, { Line, Path, Text as SvgText } from 'react-native-svg'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import * as KeepAwake from 'expo-keep-awake'
import { GestureDetector, GestureHandlerRootView, PointerType, usePanGesture } from 'react-native-gesture-handler'
import Animated, { useAnimatedProps, useAnimatedStyle, useSharedValue, type SharedValue } from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'
import IconChevronLeft from '@tabler/icons-react-native/IconChevronLeft'
import IconChevronRight from '@tabler/icons-react-native/IconChevronRight'
import IconChevronDown from '@tabler/icons-react-native/IconChevronDown'
import IconPlus from '@tabler/icons-react-native/IconPlus'
import IconArrowBackUp from '@tabler/icons-react-native/IconArrowBackUp'
import IconTrash from '@tabler/icons-react-native/IconTrash'
import IconX from '@tabler/icons-react-native/IconX'
import IconPencil from '@tabler/icons-react-native/IconPencil'
import IconEraser from '@tabler/icons-react-native/IconEraser'
import { theme, useThemedStyles, type ScaledTheme } from '../styles/theme'
import { useStoreValue } from '../utils/valueStore'
import { usePersistedFlag } from '../utils/usePersistedFlag'
import {
  ageLabel, emptyDoc, emptyPage, fitScale, isNewPoint, liveBox, loadNotepad, mergedPaths, notepadHasNotes, notepadState,
  assignRows, formRows, layoutSize, lineTimes, notepadStorageStatus, reflowPage, rowOf, pageHasInk, peekHasNotes, pruneEmptyPages, r1, retryPendingSave, ruleYs, saveNotepad, startedLabel,
  strokeExtent, strokePath, strokesHit,
  LINE_GAP, MAX_PAGES, MAX_STROKES_PER_PAGE, NOTE_TEMPLATES, TEMPLATE_LABEL,
  type NotePage, type NotepadDoc, type NoteStroke, type NoteTemplate, type UndoEntry,
} from '../utils/notepad'

const KEEP_AWAKE_TAG = 'notepad'
/** Pen widths in page units (~dp). Thick (default, about 0.8 mm) reads at a
 *  glance in turbulence; thin fits more on a page. */
const PEN_THICK = 5
const PEN_THIN = 3
/** Eraser radius, page units: about a fingertip. */
const ERASER_R = 14
/** Android: margin kept clear at the left and right screen edges, where the
 *  system back gesture starts (its default inset is about 20-24 dp). */
const EDGE_MARGIN = Platform.OS === 'android' ? 24 : 0
/** Below this fit scale a page written in another orientation gets a hint. */
const SHRUNK_HINT_SCALE = 0.8
/** The live stroke's box grows in steps of this many dp, so it rarely resizes. */
const LIVE_BOX_STEP = 96
const NOTICE_MS = 3500
const UNDO_DEPTH = 100
const ICON = 24
/** Night ink: a dim red that keeps dark adaptation. */
const NIGHT_INK = '#c8483c'
const STYLUS = PointerType.STYLUS
/** What the touch currently on the page is doing (the `drawing` shared value). */
const IDLE = 0, PEN = 1, ERASER = 2
const MINUTE_MS = 60_000

interface Props {
  open: boolean
  onClose: () => void
  /** Red hazard or lost position while flying: shown above the page, which covers the map's alerts. */
  alert?: string | null
}

export const Notepad = memo(function Notepad({ open, onClose, alert = null }: Props) {
  if (!open) return null
  return <NotepadModal onClose={onClose} alert={alert} />
})

/**
 * Map-screen side of the notepad, for as long as the map is mounted (the pad
 * itself may be closed): whether there are notes (from the stored index
 * alone; the pages load when the pad opens), and a save that failed is
 * retried when the app goes to the background.
 */
export function useNotepadHasNotes(): boolean {
  const has = useStoreValue(notepadHasNotes)
  useEffect(() => { void peekHasNotes() }, [])
  useEffect(() => {
    const sub = AppState.addEventListener('change', st => { if (st === 'background') void retryPendingSave() })
    return () => sub.remove()
  }, [])
  return has
}

function NotepadModal({ onClose, alert }: { onClose: () => void; alert: string | null }) {
  const styles = useThemedStyles(makeStyles)
  const insets = useSafeAreaInsets()
  const [doc, setDoc] = useState<NotepadDoc | null>(notepadState.doc)
  const [canvas, setCanvas] = useState<{ w: number; h: number } | null>(null)
  const [undoCount, setUndoCount] = useState(notepadState.undo.length)
  const [mode, setMode] = useState<'pen' | 'erase'>('pen')
  const [fingerOff, setFingerOffState] = useState(notepadState.fingerOff)
  const [nightInk, setNightInk] = usePersistedFlag('ovfr:notepadNightInk', false)
  const [thinPen, setThinPen] = usePersistedFlag('ovfr:notepadThinPen', false)
  const penW = thinPen ? PEN_THIN : PEN_THICK
  const [menuOpen, setMenuOpen] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const storage = useStoreValue(notepadStorageStatus)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const docRef = useRef(doc)
  docRef.current = doc
  const ink = nightInk ? NIGHT_INK : theme.textPrimary

  // Load (or, after a failed read, read again) when the pad opens.
  useEffect(() => {
    let alive = true
    loadNotepad().then(d => { if (alive) { docRef.current = d; setDoc(d) } }).catch(() => { if (alive) setDoc(notepadState.doc ?? emptyDoc()) })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    KeepAwake.activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {})
    return () => {
      KeepAwake.deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {})
      if (noticeTimer.current) clearTimeout(noticeTimer.current)
    }
  }, [])

  const say = useCallback((text: string) => {
    setNotice(text)
    if (noticeTimer.current) clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => { noticeTimer.current = null; setNotice(null) }, NOTICE_MS)
  }, [])

  const setFingerOff = useCallback((v: boolean) => {
    notepadState.fingerOff = v
    setFingerOffState(v)
  }, [])

  /** Applies a change and saves it at once (every stroke is on disk before
   *  the next one starts). `save: false` only for the steps of one eraser
   *  wipe, which saves when the finger lifts. */
  const commit = useCallback((next: NotepadDoc, save = true) => {
    notepadState.doc = next
    docRef.current = next             // two strokes can arrive before the next render
    setDoc(next)
    if (save) void saveNotepad(next)
  }, [])

  const pushUndo = useCallback((entry: UndoEntry) => {
    const u = notepadState.undo
    u.push(entry)
    if (u.length > UNDO_DEPTH) u.shift()
    setUndoCount(u.length)
  }, [])

  // Closing drops blank pages from memory too (they are never stored), and
  // retries a save that failed.
  const close = useCallback(() => {
    const d = docRef.current
    if (d) {
      const pruned = pruneEmptyPages(d)
      if (pruned !== d) commit(pruned)
      else void retryPendingSave()
    }
    onClose()
  }, [commit, onClose])

  const page = doc ? doc.pages[doc.current] : null
  const pageCount = doc?.pages.length ?? 1

  /** Records page idx for undo and replaces it. */
  const changePage = useCallback((d: NotepadDoc, idx: number, next: NotePage): NotepadDoc => {
    pushUndo({ prev: d.pages[idx], index: idx, kind: 'page' })
    return withPage(d, idx, next)
  }, [pushUndo])

  /** False when the stroke was not taken (page full): the live copy must go. */
  const addStroke = useCallback((stroke: NoteStroke, size: { w: number; h: number } | null): boolean => {
    const d = docRef.current
    if (!d) return false
    const pg = d.pages[d.current]
    if (pg.strokes.length >= MAX_STROKES_PER_PAGE) { say('This page is full: start a new page (+).'); return false }
    // A blank page is laid out for the writing area it is first written in;
    // ink reaching past the page grows it (then it is shrunk to fit, never cut
    // off). On a form the stroke remembers its row, to move with it later.
    const lw = pg.lw || pg.w || size?.w || 0, lh = pg.lh || pg.h || size?.h || 0
    const ext = strokeExtent(stroke)
    const r = rowOf(formRows(pg.tpl, lw, lh), stroke)
    const next: NotePage = {
      ...pg,
      lw, lh,
      w: Math.max(pg.w || lw, ext.x),
      h: Math.max(pg.h || lh, ext.y),
      startedAt: pg.startedAt ?? Date.now(),
      strokes: [...pg.strokes, { ...stroke, ...(r === undefined ? {} : { r }), t: Date.now() }],
    }
    commit(changePage(d, d.current, next))
    return true
  }, [commit, changePage, say])

  // ── Eraser: strokes touched along the eraser's path go; one undo per wipe ──
  const erase = useRef<{ before: NotePage; idx: number; x: number; y: number } | null>(null)
  const eraseMove = useCallback((x: number, y: number) => {
    const d = docRef.current, e = erase.current
    if (!d || !e || d.current !== e.idx) return
    const pg = d.pages[e.idx]
    const hits = strokesHit(pg.strokes, e.x, e.y, x, y, ERASER_R)
    e.x = x; e.y = y
    if (!hits.length) return
    const drop = new Set(hits)
    const strokes = pg.strokes.filter((_, i) => !drop.has(i))
    commit(withPage(d, e.idx, { ...pg, strokes, startedAt: strokes.length ? pg.startedAt : null }), false)
  }, [commit])
  const eraseStart = useCallback((x: number, y: number) => {
    const d = docRef.current
    if (!d) return
    erase.current = { before: d.pages[d.current], idx: d.current, x, y }
    eraseMove(x, y)
  }, [eraseMove])
  const eraseEnd = useCallback(() => {
    const d = docRef.current, e = erase.current
    erase.current = null
    if (d && e && d.pages[e.idx] !== e.before) { pushUndo({ prev: e.before, index: e.idx, kind: 'page' }); void saveNotepad(d) }
  }, [pushUndo])

  const onStylus = useCallback(() => {
    if (notepadState.fingerOff) return
    setFingerOff(true)
    say('Stylus in use: finger touches no longer write. Page menu to change.')
  }, [say, setFingerOff])

  const onUndo = useCallback(() => {
    const d = docRef.current
    const e = notepadState.undo.pop()
    setUndoCount(notepadState.undo.length)
    if (!d || !e) return
    const idx = d.pages.findIndex(p => p.id === e.prev.id)
    if (idx >= 0) {
      // The page is still there: restore it (a 'delete' entry whose page is
      // back already only shows it).
      commit(e.kind === 'page' ? { ...withPage(d, idx, e.prev), current: idx } : { ...d, current: idx })
      return
    }
    // A deleted page, or one no longer in the pad (dropped as blank when the
    // pad closed): put it back near its old place, never over another page.
    const next = reinsert(d, e.prev, e.index)
    if (!next) {
      notepadState.undo.push(e); setUndoCount(notepadState.undo.length)
      say(`${MAX_PAGES} pages is the most: delete a page first, then undo.`)
      return
    }
    commit(next)
  }, [commit, say])

  const onClear = useCallback(() => {
    const d = docRef.current
    if (!d || !pageHasInk(d.pages[d.current])) return
    const pg = d.pages[d.current]
    commit(changePage(d, d.current, { ...pg, w: 0, h: 0, lw: 0, lh: 0, startedAt: null, strokes: [] }))
  }, [commit, changePage])

  const onClearAll = useCallback(() => {
    const d = docRef.current
    if (!d || !d.pages.some(pageHasInk)) return
    Alert.alert('Clear all pages?', 'Every page of the notepad is erased. This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Clear all', style: 'destructive', onPress: () => {
        notepadState.undo.length = 0; setUndoCount(0)
        setMenuOpen(false)
        commit({ pages: [emptyPage()], current: 0 })
      } },
    ])
  }, [commit])

  const goTo = useCallback((i: number) => {
    const d = docRef.current
    if (d && i >= 0 && i < d.pages.length && i !== d.current) commit({ ...d, current: i })
  }, [commit])

  const newPage = useCallback(() => {
    const d = docRef.current
    if (!d) return
    if (d.pages.length >= MAX_PAGES) { say(`${MAX_PAGES} pages is the most: clear or delete a page first.`); return }
    // Same background as the page you are on: a run of ATIS pages stays one.
    commit({ pages: [...d.pages, emptyPage(Date.now(), d.pages[d.current].tpl)], current: d.pages.length })
  }, [commit, say])

  const onNext = useCallback(() => {
    const d = docRef.current
    if (!d) return
    if (d.current < d.pages.length - 1) { goTo(d.current + 1); return }
    if (!pageHasInk(d.pages[d.current])) { say('Write on this page first, then + adds a new one.'); return }
    newPage()
  }, [goTo, newPage, say])

  const deletePage = useCallback((i: number) => {
    const d = docRef.current
    if (!d) return
    const pg = d.pages[i]
    pushUndo({ prev: pg, index: i, kind: 'delete' })
    const pages = d.pages.filter((_, k) => k !== i)
    if (!pages.length) pages.push(emptyPage(Date.now(), pg.tpl))
    const current = d.current > i ? d.current - 1 : Math.min(d.current, pages.length - 1)
    commit({ pages, current })
  }, [commit, pushUndo])

  const setTemplate = useCallback((tpl: NoteTemplate) => {
    const d = docRef.current
    if (!d || d.pages[d.current].tpl === tpl) return
    const pg = d.pages[d.current]
    // Ink already on the page belongs to the rows of the new background now.
    const { w, h } = layoutSize(pg)
    commit(changePage(d, d.current, { ...pg, tpl, strokes: pageHasInk(pg) ? assignRows(tpl, w, h, pg.strokes) : pg.strokes }))
  }, [commit, changePage])

  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout
    setCanvas(c => (c && c.w === width && c.h === height ? c : { w: width, h: height }))
  }, [])

  // The page follows the writing area: after a rotation (or a split-screen
  // resize) the page on screen is laid out again for the new shape and its
  // ink moves with its rows. Not an undo step: rotating back undoes it.
  useEffect(() => {
    const d = docRef.current
    if (!d || !canvas) return
    const pg = d.pages[d.current]
    const next = reflowPage(pg, canvas.w, canvas.h)
    if (next !== pg) commit(withPage(d, d.current, next))
  // Also after an undo brings back a page laid out for the other shape.
  }, [canvas, doc?.current, page?.id, page?.lw, page?.lh, commit])

  // The age in the header keeps counting while the pad stays open (an ATIS
  // read 30 minutes ago must not say 5m). Only while the page has a start time.
  const [now, setNow] = useState(Date.now())
  const startedAt = page?.startedAt ?? null
  useEffect(() => {
    if (startedAt == null) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), MINUTE_MS)
    return () => clearInterval(t)
  }, [startedAt])

  const atLast = !doc || doc.current >= pageCount - 1
  const canNext = !!doc && (!atLast || (!!page && pageHasInk(page) && pageCount < MAX_PAGES))
  const started = startedLabel(startedAt)
  const age = ageLabel(startedAt, Math.max(now, startedAt ?? 0))
  const scale = page && canvas ? fitScale(page.w || canvas.w, page.h || canvas.h, canvas.w, canvas.h) : null
  const shrunk = !!page && pageHasInk(page) && scale != null && scale < SHRUNK_HINT_SCALE

  return (
    <Modal supportedOrientations={MODAL_ORIENTATIONS} visible animationType="fade" onRequestClose={menuOpen ? () => setMenuOpen(false) : close} statusBarTranslucent>
      {/* A Modal is its own window on Android: gestures inside need their own root. */}
      <GestureHandlerRootView style={styles.fill}>
      <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]} testID="notepad">
        {alert && (
          <Pressable onPress={close} style={{ backgroundColor: theme.accentRed, paddingHorizontal: 12, paddingVertical: 8 }} accessibilityRole="alert" accessibilityLabel={`${alert}. Tap to close the notepad`} testID="notepad-alert">
            <Text style={{ color: '#fff', fontWeight: '700' }} numberOfLines={2}>{'\u26a0'} {alert}</Text>
          </Pressable>
        )}
        <View style={styles.bar}>
          <BarButton label="Close notepad" onPress={close} testID="notepad-close">
            <IconX size={ICON} color={theme.textPrimary} />
          </BarButton>
          <TouchableOpacity
            style={styles.titleCol} onPress={() => setMenuOpen(o => !o)}
            accessibilityRole="button" accessibilityLabel={`${pageCount > 1 ? `Page ${(doc?.current ?? 0) + 1} of ${pageCount}` : 'Notepad'}${started ? `, started ${started}, ${age} ago` : ''}. Page menu`}
            accessibilityState={{ expanded: menuOpen }} testID="notepad-menu"
          >
            <View style={styles.titleRow}>
              <Text style={styles.title} numberOfLines={1} testID="notepad-page">
                {pageCount > 1 ? `Page ${(doc?.current ?? 0) + 1}/${pageCount}` : 'Notepad'}
              </Text>
              <IconChevronDown size={16} color={theme.textMuted} />
            </View>
            <Text style={styles.sub} numberOfLines={1} testID="notepad-started">
              {started ? `${started} · ${age}` : 'empty'}
            </Text>
          </TouchableOpacity>
          <BarButton
            label={mode === 'pen' ? 'Pen. Tap for the eraser' : 'Eraser. Tap for the pen'}
            onPress={() => setMode(m => (m === 'pen' ? 'erase' : 'pen'))} active={mode === 'erase'} testID="notepad-mode"
          >
            {mode === 'pen' ? <IconPencil size={ICON} color={ink} /> : <IconEraser size={ICON} color={theme.accentBlue} />}
          </BarButton>
          <BarButton label="Undo" onPress={onUndo} disabled={undoCount === 0} testID="notepad-undo">
            <IconArrowBackUp size={ICON} color={undoCount ? theme.textPrimary : theme.textFaint} />
          </BarButton>
          <BarButton
            label="Clear page" hint="Erases this page; Undo brings it back. Long-press to clear all pages."
            onPress={onClear} onLongPress={onClearAll} testID="notepad-clear"
          >
            <IconTrash size={ICON} color={page && pageHasInk(page) ? theme.statusDanger : theme.textFaint} />
          </BarButton>
          <BarButton label="Previous page" onPress={() => goTo((docRef.current?.current ?? 0) - 1)} disabled={!doc || doc.current === 0} testID="notepad-prev">
            <IconChevronLeft size={ICON} color={doc && doc.current > 0 ? theme.textPrimary : theme.textFaint} />
          </BarButton>
          <BarButton label={atLast ? 'New page' : 'Next page'} onPress={onNext} testID="notepad-next">
            {atLast
              ? <IconPlus size={ICON} color={canNext ? theme.accentBlue : theme.textFaint} />
              : <IconChevronRight size={ICON} color={theme.textPrimary} />}
          </BarButton>
        </View>

        <View style={styles.canvas} onLayout={onLayout}>
          {canvas && page && scale != null && (
            <WritingArea
              key={page.id} page={page} canvas={canvas} scale={scale} ink={ink} penW={penW}
              erasing={mode === 'erase'} fingerOff={fingerOff}
              onStroke={addStroke} onEraseStart={eraseStart} onEraseMove={eraseMove} onEraseEnd={eraseEnd} onStylus={onStylus}
            />
          )}
          {/* Over the writing area but outside its gesture: these must stay tappable. */}
          {page && !pageHasInk(page) && (
            <View style={styles.emptyHint} pointerEvents="box-none">
              {/* box-none: only the chips take touches, writing still works around them. */}
              <View style={styles.emptyCard} pointerEvents="box-none">
                <Text style={styles.emptyText}>Write here with your {fingerOff ? 'stylus' : 'finger'}</Text>
                <Text style={styles.emptySub}>Kept until you clear the page. Background:</Text>
                <TemplateChips value={page.tpl} onChange={setTemplate} />
              </View>
            </View>
          )}
          {shrunk && (
            <View style={styles.bottomHint} pointerEvents="box-none">
              <View style={styles.hintPill}>
                <Text style={styles.hintText} numberOfLines={2}>Shown smaller to fit this screen</Text>
                <TouchableOpacity onPress={newPage} style={styles.hintBtn} accessibilityRole="button" testID="notepad-shrunk-new">
                  <Text style={styles.hintBtnText}>New page</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
          {(notice || storage !== 'ok') && (
            <View style={styles.noticeWrap} pointerEvents="none">
              {storage !== 'ok' && (
                <Text style={[styles.notice, styles.noticeWarn]} testID="notepad-storage">
                  {storage === 'readFailed'
                    ? 'Stored notes could not be read. New notes are not saved; close and reopen the notepad to try again.'
                    : 'Not saved: the device storage refused the note. It is kept while the app runs and saved again on close.'}
                </Text>
              )}
              {notice && <Text style={styles.notice} testID="notepad-notice">{notice}</Text>}
            </View>
          )}
          {menuOpen && doc && (
            <PageMenu
              doc={doc} ink={ink} nightInk={nightInk} fingerOff={fingerOff} thinPen={thinPen}
              onClose={() => setMenuOpen(false)}
              onGo={(i) => { goTo(i); setMenuOpen(false) }}
              onDelete={deletePage}
              onNew={() => { newPage(); setMenuOpen(false) }}
              onTemplate={setTemplate}
              onNightInk={setNightInk}
              onThinPen={setThinPen}
              onFingerOff={setFingerOff}
              onClearAll={onClearAll}
            />
          )}
        </View>
      </View>
      </GestureHandlerRootView>
    </Modal>
  )
}

/** The document with page idx replaced. */
function withPage(d: NotepadDoc, idx: number, next: NotePage): NotepadDoc {
  const pages = d.pages.slice()
  pages[idx] = next
  return { ...d, pages }
}

/** The document with a page put back at (about) index `at`: a deleted page,
 *  or a page dropped as blank when the pad closed. Null when the pad is at
 *  MAX_PAGES. A lone blank page is replaced, not kept beside it. */
function reinsert(d: NotepadDoc, pg: NotePage, at: number): NotepadDoc | null {
  const pages = d.pages.slice()
  if (pages.length === 1 && !pageHasInk(pages[0])) pages.splice(0, 1)
  if (pages.length >= MAX_PAGES) return null
  pages.splice(Math.min(at, pages.length), 0, pg)
  return { pages, current: pages.indexOf(pg) }
}

function BarButton({ label, hint, onPress, onLongPress, disabled, active, testID, children }: {
  label: string; hint?: string; onPress: () => void; onLongPress?: () => void; disabled?: boolean; active?: boolean; testID?: string; children: React.ReactNode
}) {
  const styles = useThemedStyles(makeStyles)
  return (
    <TouchableOpacity
      style={[styles.btn, active && styles.btnActive]} onPress={onPress} onLongPress={onLongPress} disabled={disabled}
      accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={{ disabled: !!disabled, selected: !!active }}
      hitSlop={{ top: 6, bottom: 6, left: 1, right: 1 }} testID={testID}
    >
      {children}
    </TouchableOpacity>
  )
}

function Chip({ label, selected, onPress, testID }: { label: string; selected: boolean; onPress: () => void; testID?: string }) {
  const styles = useThemedStyles(makeStyles)
  return (
    <TouchableOpacity
      style={[styles.chip, selected && styles.chipOn]} onPress={onPress}
      accessibilityRole="radio" accessibilityState={{ selected }} testID={testID}
    >
      <Text style={[styles.chipText, selected && styles.chipTextOn]}>{label}</Text>
    </TouchableOpacity>
  )
}

function TemplateChips({ value, onChange, start }: { value: NoteTemplate; onChange: (t: NoteTemplate) => void; start?: boolean }) {
  const styles = useThemedStyles(makeStyles)
  return (
    <View style={[styles.chips, start && styles.chipsStart]} accessibilityRole="radiogroup">
      {NOTE_TEMPLATES.map(t => <Chip key={t} label={TEMPLATE_LABEL[t]} selected={value === t} onPress={() => onChange(t)} testID={`notepad-tpl-${t}`} />)}
    </View>
  )
}

/** Page list and settings, dropped down from the title. */
function PageMenu({ doc, ink, nightInk, fingerOff, thinPen, onClose, onGo, onDelete, onNew, onTemplate, onNightInk, onThinPen, onFingerOff, onClearAll }: {
  doc: NotepadDoc; ink: string; nightInk: boolean; fingerOff: boolean; thinPen: boolean; onThinPen: (v: boolean) => void
  onClose: () => void; onGo: (i: number) => void; onDelete: (i: number) => void; onNew: () => void
  onTemplate: (t: NoteTemplate) => void; onNightInk: (v: boolean) => void; onFingerOff: (v: boolean) => void; onClearAll: () => void
}) {
  const styles = useThemedStyles(makeStyles)
  const now = Date.now()
  return (
    <>
      <Pressable style={styles.menuBackdrop} onPress={onClose} accessibilityLabel="Close page menu" />
      <View style={styles.menu} testID="notepad-menu-panel">
        <ScrollView contentContainerStyle={styles.menuBody} showsVerticalScrollIndicator={false}>
          <Text style={styles.menuHeading}>Pages</Text>
          <View style={styles.thumbs}>
            {doc.pages.map((pg, i) => (
              <View key={pg.id} style={[styles.thumb, i === doc.current && styles.thumbOn]}>
                <TouchableOpacity onPress={() => onGo(i)} accessibilityRole="button" accessibilityLabel={`Go to page ${i + 1}`} testID={`notepad-thumb-${i}`}>
                  <PageThumb page={pg} ink={ink} />
                  <Text style={styles.thumbLabel} numberOfLines={1}>
                    {i + 1}{pg.startedAt ? ` · ${ageLabel(pg.startedAt, now)}` : ''}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.thumbDel} onPress={() => onDelete(i)} hitSlop={8}
                  accessibilityRole="button" accessibilityLabel={`Delete page ${i + 1}`} accessibilityHint="Undo brings it back" testID={`notepad-thumb-del-${i}`}
                >
                  <IconX size={14} color={theme.textPrimary} />
                </TouchableOpacity>
              </View>
            ))}
            {doc.pages.length < MAX_PAGES && (
              <TouchableOpacity style={[styles.thumb, styles.thumbNew]} onPress={onNew} accessibilityRole="button" accessibilityLabel="New page" testID="notepad-thumb-new">
                <IconPlus size={22} color={theme.accentBlue} />
              </TouchableOpacity>
            )}
          </View>

          <Text style={styles.menuHeading}>Background of this page</Text>
          <TemplateChips value={doc.pages[doc.current].tpl} onChange={onTemplate} start />

          <Text style={styles.menuHeading}>Ink</Text>
          <View style={[styles.chips, styles.chipsStart]}>
            <Chip label="Normal" selected={!nightInk} onPress={() => onNightInk(false)} testID="notepad-ink-normal" />
            <Chip label="Night red" selected={nightInk} onPress={() => onNightInk(true)} testID="notepad-ink-night" />
          </View>
          <View style={[styles.chips, styles.chipsStart]}>
            <Chip label="Thick pen" selected={!thinPen} onPress={() => onThinPen(false)} testID="notepad-pen-thick" />
            <Chip label="Thin pen" selected={thinPen} onPress={() => onThinPen(true)} testID="notepad-pen-thin" />
          </View>

          <Text style={styles.menuHeading}>Finger</Text>
          <View style={[styles.chips, styles.chipsStart]}>
            <Chip label="Writes" selected={!fingerOff} onPress={() => onFingerOff(false)} testID="notepad-finger-on" />
            <Chip label="Stylus only" selected={fingerOff} onPress={() => onFingerOff(true)} testID="notepad-finger-off" />
          </View>
          <Text style={styles.menuNote}>Switches to stylus only by itself the first time a stylus writes, so a resting hand leaves no marks.</Text>

          <TouchableOpacity style={styles.dangerBtn} onPress={onClearAll} accessibilityRole="button" testID="notepad-clear-all">
            <IconTrash size={18} color={theme.statusDanger} />
            <Text style={styles.dangerText}>Clear all pages</Text>
          </TouchableOpacity>
        </ScrollView>
      </View>
    </>
  )
}

const THUMB_W = 84, THUMB_H = 108
const PageThumb = memo(function PageThumb({ page, ink }: { page: NotePage; ink: string }) {
  const w = page.w || 400, h = page.h || 600
  const lw = page.lw || w, lh = page.lh || h
  // One path for all of the page's ink (cached per stroke), drawn at the same
  // on-screen width for every page, however large it grew.
  const d = useMemo(() => mergedPaths(page.strokes).map(m => m.d).join(''), [page.strokes])
  return (
    <Svg width={THUMB_W} height={THUMB_H} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="xMidYMin meet">
      {page.tpl === 'lines' ? <Rules w={w} h={h} nonScaling /> : <TemplateArt tpl={page.tpl} pw={lw} ph={lh} labels={false} nonScaling />}
      {d ? <Path d={d} stroke={ink} strokeWidth={1.5} vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round" fill="none" /> : null}
    </Svg>
  )
})

/** One page: the touch surface plus its drawing layers. Remounted per page. */
function WritingArea({ page, canvas, scale, ink, penW, erasing, fingerOff, onStroke, onEraseStart, onEraseMove, onEraseEnd, onStylus }: {
  page: NotePage
  canvas: { w: number; h: number }
  scale: number
  ink: string
  penW: number
  erasing: boolean
  fingerOff: boolean
  onStroke: (s: NoteStroke, size: { w: number; h: number } | null) => boolean
  onEraseStart: (x: number, y: number) => void
  onEraseMove: (x: number, y: number) => void
  onEraseEnd: () => void
  onStylus: () => void
}) {
  const styles = useThemedStyles(makeStyles)
  // Page units -> screen: fitted, top-left aligned, never enlarged.
  const vw = canvas.w / scale, vh = canvas.h / scale

  const geom = useSharedValue({ scale, vw, vh, cw: canvas.w, ch: canvas.h })
  useEffect(() => { geom.value = { scale, vw, vh, cw: canvas.w, ch: canvas.h } }, [geom, scale, vw, vh, canvas.w, canvas.h])
  const erasingSV = useSharedValue(erasing)
  useEffect(() => { erasingSV.value = erasing }, [erasingSV, erasing])
  const fingerOffSV = useSharedValue(fingerOff)
  useEffect(() => { fingerOffSV.value = fingerOff }, [fingerOffSV, fingerOff])

  const pts = useSharedValue<number[]>([])
  const drawing = useSharedValue(IDLE)
  // The stroke under the finger: its path and the screen box it is drawn in
  // are separate values. The path changes on every move; the box (a layout
  // change, which costs a layout pass) only when the stroke outgrows it.
  const liveD = useSharedValue('')
  const liveBoxSV = useSharedValue({ l: 0, t: 0, w: 0, h: 0 })
  // Built incrementally, so a move costs the same however long the stroke:
  // running bounds (screen units), the last point (page units) and the path
  // before its final segment.
  const run = useSharedValue({ n: 0, lx: 0, ly: 0, minX: 0, minY: 0, maxX: 0, maxY: 0, prefix: '' })
  const cursor = useSharedValue({ x: -100, y: -100, on: false })

  const finish = useCallback((p: number[]) => {
    // Not taken (page full): the live copy must not stay on screen as if written.
    if (!onStroke({ w: penW, p }, page.w ? null : { w: vw, h: vh })) liveD.value = ''
  }, [onStroke, page.w, vw, vh, penW, liveD])

  // Defined before the gesture: its worklets capture these when they are created.
  /** Adds a point to the live stroke (page units). */
  const addPoint = (x: number, y: number) => {
    'worklet'
    const r = run.value
    if (!isNewPoint(r.n, r.lx, r.ly, x, y)) return
    pts.modify((a) => { 'worklet'; a.push(x, y); return a })
    const g = geom.value, k = g.scale
    const sx = x * k, sy = y * k
    const n = r.n + 1
    const minX = n === 1 ? sx : Math.min(r.minX, sx), maxX = n === 1 ? sx : Math.max(r.maxX, sx)
    const minY = n === 1 ? sy : Math.min(r.minY, sy), maxY = n === 1 ? sy : Math.max(r.maxY, sy)
    const b = liveBox(minX, minY, maxX, maxY, LIVE_BOX_STEP, g.cw, g.ch)
    const cur = liveBoxSV.value
    let prefix: string
    if (n === 1 || b.l !== cur.l || b.t !== cur.t || b.w !== cur.w || b.h !== cur.h) {
      // New stroke or the box moved: rebuild the path in the new box (rare).
      liveBoxSV.value = b
      const full = strokePath(pts.value, k, b.l, b.t)
      prefix = n <= 1 ? full : full.slice(0, full.lastIndexOf('L'))
    } else {
      // One more smoothing segment: through the previous point, to the midpoint.
      prefix = n >= 3
        ? `${r.prefix}Q${r1(r.lx * k - b.l)} ${r1(r.ly * k - b.t)} ${r1(((r.lx + x) / 2) * k - b.l)} ${r1(((r.ly + y) / 2) * k - b.t)}`
        : r.prefix
    }
    run.value = { n, lx: x, ly: y, minX, minY, maxX, maxY, prefix }
    liveD.value = n === 1 ? prefix : `${prefix}L${r1(sx - b.l)} ${r1(sy - b.t)}`
  }

  const endErase = () => {
    'worklet'
    scheduleOnRN(onEraseEnd)
    cursor.value = { x: -100, y: -100, on: false }
  }

  const pan = usePanGesture({
    minDistance: 0,
    onBegin: (e) => {
      'worklet'
      if (e.pointerType === STYLUS) { if (!fingerOffSV.value) scheduleOnRN(onStylus) }
      else if (fingerOffSV.value) { drawing.value = IDLE; return }       // palm or finger beside the stylus
      if (e.numberOfPointers > 1) { drawing.value = IDLE; return }
      const g = geom.value
      const x = clampTo(e.x / g.scale, g.vw), y = clampTo(e.y / g.scale, g.vh)
      if (erasingSV.value) {
        drawing.value = ERASER
        cursor.value = { x: e.x, y: e.y, on: true }
        scheduleOnRN(onEraseStart, x, y)
        return
      }
      pts.value = []
      run.value = { n: 0, lx: 0, ly: 0, minX: 0, minY: 0, maxX: 0, maxY: 0, prefix: '' }
      drawing.value = PEN
      addPoint(x, y)
    },
    onUpdate: (e) => {
      'worklet'
      if (drawing.value === IDLE) return
      // A second finger or a resting palm: drop the stroke being drawn, or
      // end the wipe (what it erased so far gets its undo entry and is saved).
      if (e.numberOfPointers > 1) {
        if (drawing.value === PEN) { pts.value = []; liveD.value = '' }
        else endErase()
        drawing.value = IDLE
        return
      }
      const g = geom.value
      const x = clampTo(e.x / g.scale, g.vw), y = clampTo(e.y / g.scale, g.vh)
      if (drawing.value === ERASER) {
        cursor.value = { x: e.x, y: e.y, on: true }
        scheduleOnRN(onEraseMove, x, y)
        return
      }
      addPoint(x, y)
    },
    onFinalize: () => {
      'worklet'
      if (drawing.value === ERASER) endErase()
      // A tap leaves a dot (one point), handy for decimals and the i.
      else if (drawing.value === PEN && pts.value.length >= 2) scheduleOnRN(finish, pts.value.slice())
      drawing.value = IDLE
      pts.value = []
    },
  })
  // The live stroke is cleared once the committed copy is drawn, so it never
  // blinks off between finger-up and commit.
  useEffect(() => { liveD.value = '' }, [page.strokes, liveD])

  return (
    <GestureDetector gesture={pan}>
      <View style={styles.fill} accessibilityLabel="Writing area" testID="notepad-canvas" collapsable={false}>
        {page.tpl === 'lines' && <RulesLayer w={canvas.w} h={canvas.h} />}
        <InkLayer strokes={page.strokes} tpl={page.tpl} ink={ink} vw={vw} vh={vh} pw={page.lw || page.w || vw} ph={page.lh || page.h || vh} w={canvas.w} h={canvas.h} />
        <LiveLayer d={liveD} box={liveBoxSV} ink={ink} strokeW={penW * scale} />
        <EraserCursor cursor={cursor} r={ERASER_R * scale} />
      </View>
    </GestureDetector>
  )
}

function clampTo(v: number, max: number): number {
  'worklet'
  return v < 0 ? 0 : v > max ? max : v
}

/** Writing lines across an area w x h (in whatever units the Svg uses). */
function Rules({ w, h, nonScaling }: { w: number; h: number; nonScaling?: boolean }) {
  return (
    <>
      {ruleYs(h, LINE_GAP).map(y => (
        <Line key={y} x1={0} y1={y} x2={w} y2={y} stroke={theme.borderStrong} strokeWidth={1} vectorEffect={nonScaling ? 'non-scaling-stroke' : undefined} />
      ))}
    </>
  )
}

/** Writing lines in screen space: the same spacing however a page is fitted. */
const RulesLayer = memo(function RulesLayer({ w, h }: { w: number; h: number }) {
  return (
    <Svg width={w} height={h} style={absFill} pointerEvents="none">
      <Rules w={w} h={h} />
    </Svg>
  )
})

/** The rows of a form template, in page units (they belong to the page). */
/** The rows of a form template laid out on a page of pw x ph (page units:
 *  they belong to the page), with a divider between columns. */
function TemplateArt({ tpl, pw, ph, labels = true, nonScaling }: { tpl: NoteTemplate; pw: number; ph: number; labels?: boolean; nonScaling?: boolean }) {
  const rows = useMemo(() => formRows(tpl, pw, ph), [tpl, pw, ph])
  if (!rows.length) return null
  const ve = nonScaling ? 'non-scaling-stroke' as const : undefined
  const out: React.ReactElement[] = []
  rows.forEach((r, i) => {
    out.push(<Line key={`l${i}`} x1={r.x} y1={r.y + r.h} x2={r.x + r.w} y2={r.y + r.h} stroke={theme.borderStrong} strokeWidth={1} vectorEffect={ve} />)
    if (r.x > 0 && r.y === 0) {
      const colH = rows.filter(o => o.x === r.x).length * r.h
      out.push(<Line key={`c${i}`} x1={r.x} y1={0} x2={r.x} y2={colH} stroke={theme.borderStrong} strokeWidth={1} vectorEffect={ve} />)
    }
    if (labels) out.push(<SvgText key={`t${i}`} x={r.x + 8} y={r.y + 17} fill={theme.textFaint} fontSize={12} fontWeight="700">{r.label}</SvgText>)
  })
  return <>{out}</>
}

/** Template and finished strokes; redraws only when they change. */
const InkLayer = memo(function InkLayer({ strokes, tpl, ink, vw, vh, pw, ph, w, h }: {
  strokes: NoteStroke[]; tpl: NoteTemplate; ink: string; vw: number; vh: number; pw: number; ph: number; w: number; h: number
}) {
  // One path per pen width (two at most), each stroke's path cached: adding a
  // stroke costs the same on a full page as on an empty one, and the Svg has
  // a couple of elements instead of one per stroke.
  const paths = useMemo(() => mergedPaths(strokes), [strokes])
  // Lines pages: the time each line was started, at the right end of the line.
  const times = useMemo(() => (tpl === 'lines' ? lineTimes(strokes, LINE_GAP) : []), [tpl, strokes])
  return (
    <Svg width={w} height={h} viewBox={`0 0 ${vw} ${vh}`} preserveAspectRatio="xMinYMin meet" style={absFill} pointerEvents="none">
      <TemplateArt tpl={tpl} pw={pw} ph={ph} />
      {times.map(({ line, t }) => (
        <SvgText key={line} x={vw - 6} y={line * LINE_GAP + 15} textAnchor="end" fill={theme.textFaint} fontSize={12} fontWeight="700">
          {startedLabel(t)}
        </SvgText>
      ))}
      {paths.map(m => (
        <Path key={m.w} d={m.d} stroke={ink} strokeWidth={m.w} strokeLinecap="round" strokeLinejoin="round" fill="none" />
      ))}
    </Svg>
  )
})

/** The stroke under the finger, driven on the UI thread, in a box around itself. */
function LiveLayer({ d, box: boxSV, ink, strokeW }: { d: SharedValue<string>; box: SharedValue<{ l: number; t: number; w: number; h: number }>; ink: string; strokeW: number }) {
  const box = useAnimatedStyle(() => ({ left: boxSV.value.l, top: boxSV.value.t, width: boxSV.value.w, height: boxSV.value.h }))
  const props = useAnimatedProps(() => ({ d: d.value || 'M-10 -10' }))
  return (
    <Animated.View style={[absFill, box]} pointerEvents="none">
      <Svg width="100%" height="100%">
        <AnimatedPath animatedProps={props} stroke={ink} strokeWidth={strokeW} strokeLinecap="round" strokeLinejoin="round" fill="none" />
      </Svg>
    </Animated.View>
  )
}

/** Ring showing what the eraser covers while it is down. A plain view, no Svg. */
function EraserCursor({ cursor, r }: { cursor: SharedValue<{ x: number; y: number; on: boolean }>; r: number }) {
  const style = useAnimatedStyle(() => ({
    opacity: cursor.value.on ? 1 : 0,
    transform: [{ translateX: cursor.value.x - r }, { translateY: cursor.value.y - r }],
  }))
  return (
    <Animated.View
      pointerEvents="none"
      style={[absFill, { width: r * 2, height: r * 2, borderRadius: r, borderWidth: 1.5, borderColor: theme.accentBlue }, style]}
    />
  )
}

const AnimatedPath = Animated.createAnimatedComponent(Path)
const absFill = { position: 'absolute' as const, left: 0, top: 0 }

function makeStyles(t: ScaledTheme) {
  return {
    // The frame around the writing area is the bar colour; the page is lighter.
    root: { flex: 1, backgroundColor: t.surfaceMenu },
    bar: {
      flexDirection: 'row' as const,
      alignItems: 'center' as const,
      gap: t.space0,
      paddingHorizontal: t.space1,
      paddingVertical: t.space1,
      borderBottomWidth: 1,
      borderBottomColor: t.borderDefault,
      backgroundColor: t.surfaceMenu,
    },
    titleCol: { flex: 1, minWidth: 0, paddingHorizontal: t.space1, paddingVertical: t.space1 },
    titleRow: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: t.space0 },
    title: { flexShrink: 1, color: t.textPrimary, fontSize: t.textLg, fontWeight: '700' as const },
    sub: { color: t.textMuted, fontSize: t.textSm },
    // Big targets: used with a gloved hand in turbulence.
    btn: { width: 44, height: 52, borderRadius: t.radiusMd, alignItems: 'center' as const, justifyContent: 'center' as const },
    btnActive: { backgroundColor: t.tintBlueMid },
    canvas: { flex: 1, overflow: 'hidden' as const, marginHorizontal: EDGE_MARGIN, backgroundColor: t.surfaceSheet },
    fill: { flex: 1 },
    emptyHint: { position: 'absolute' as const, left: 0, right: 0, top: '30%' as const, alignItems: 'center' as const, paddingHorizontal: t.space4 },
    emptyCard: {
      alignItems: 'center' as const, gap: t.space2, padding: t.space3, borderRadius: t.radiusLg,
      backgroundColor: t.surfaceSheet, borderWidth: 1, borderColor: t.borderDefault, maxWidth: 420,
    },
    emptyText: { color: t.textMuted, fontSize: t.textLg, fontWeight: '600' as const, textAlign: 'center' as const },
    emptySub: { color: t.textFaint, fontSize: t.textSm, textAlign: 'center' as const },
    chips: { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: t.space1, justifyContent: 'center' as const },
    chipsStart: { justifyContent: 'flex-start' as const },
    chip: {
      minHeight: 40, paddingHorizontal: t.space3, borderRadius: t.radiusFull, justifyContent: 'center' as const,
      borderWidth: 1, borderColor: t.borderStrong, backgroundColor: t.surfaceOverlay,
    },
    chipOn: { borderColor: t.accentBlue, backgroundColor: t.tintBlueMid },
    chipText: { color: t.textSecondary, fontSize: t.textSm, fontWeight: '600' as const },
    chipTextOn: { color: t.accentBlue },
    bottomHint: { position: 'absolute' as const, left: 0, right: 0, bottom: t.space3, alignItems: 'center' as const },
    hintPill: {
      flexDirection: 'row' as const, alignItems: 'center' as const, gap: t.space2, paddingLeft: t.space3, paddingRight: t.space1,
      paddingVertical: t.space1, borderRadius: t.radiusFull, backgroundColor: t.surfaceMenu, borderWidth: 1, borderColor: t.borderStrong,
    },
    hintText: { color: t.textSecondary, fontSize: t.textSm, flexShrink: 1 },
    hintBtn: { minHeight: 36, paddingHorizontal: t.space3, borderRadius: t.radiusFull, justifyContent: 'center' as const, backgroundColor: t.tintBlueMid },
    hintBtnText: { color: t.accentBlue, fontSize: t.textSm, fontWeight: '700' as const },
    noticeWrap: { position: 'absolute' as const, left: 0, right: 0, top: t.space3, alignItems: 'center' as const, paddingHorizontal: t.space4 },
    notice: {
      color: t.textPrimary, fontSize: t.textSm, fontWeight: '600' as const, textAlign: 'center' as const, overflow: 'hidden' as const,
      paddingHorizontal: t.space3, paddingVertical: t.space2, borderRadius: t.radiusMd, backgroundColor: t.surfaceMenu,
      borderWidth: 1, borderColor: t.borderStrong,
    },
    noticeWarn: { borderColor: t.statusBoxWarnBorder, color: t.statusBoxWarnText, marginBottom: t.space1 },
    menuBackdrop: { position: 'absolute' as const, left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.35)' },
    menu: {
      position: 'absolute' as const, left: 0, right: 0, top: 0, maxHeight: '85%' as const,
      backgroundColor: t.surfaceMenu, borderBottomLeftRadius: t.radiusLg, borderBottomRightRadius: t.radiusLg,
      borderWidth: 1, borderTopWidth: 0, borderColor: t.borderStrong, elevation: 12,
    },
    menuBody: { padding: t.space3, gap: t.space2 },
    menuHeading: {
      color: t.textFaint, fontSize: t.textXs, fontWeight: '700' as const, letterSpacing: 0.6, textTransform: 'uppercase' as const, marginTop: t.space1,
    },
    menuNote: { color: t.textFaint, fontSize: t.textXs },
    thumbs: { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: t.space2 },
    thumb: {
      width: THUMB_W + 2, borderRadius: t.radiusSm, borderWidth: 1, borderColor: t.borderDefault,
      backgroundColor: t.surfaceSheet, overflow: 'hidden' as const,
    },
    thumbOn: { borderColor: t.accentBlue, borderWidth: 2 },
    thumbNew: { height: THUMB_H + 20, alignItems: 'center' as const, justifyContent: 'center' as const, borderStyle: 'dashed' as const },
    thumbLabel: { color: t.textMuted, fontSize: t.textXs, textAlign: 'center' as const, paddingVertical: 2 },
    thumbDel: {
      position: 'absolute' as const, top: 2, right: 2, width: 22, height: 22, borderRadius: 11,
      alignItems: 'center' as const, justifyContent: 'center' as const, backgroundColor: t.surfaceOverlay,
    },
    dangerBtn: {
      flexDirection: 'row' as const, alignItems: 'center' as const, gap: t.space2, alignSelf: 'flex-start' as const,
      minHeight: 44, paddingHorizontal: t.space3, marginTop: t.space2, borderRadius: t.radiusMd, borderWidth: 1, borderColor: t.statusBoxDangerBorder,
    },
    dangerText: { color: t.statusDanger, fontSize: t.textSm, fontWeight: '700' as const },
  }
}
