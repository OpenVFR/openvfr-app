/**
 * Notepad: a full-screen page to scribble on with a finger or stylus, for
 * clearances, ATIS, QNH, squawk and frequencies in flight. Several pages,
 * undo (a cleared page can be undone too, so nothing needs a confirmation
 * dialog mid-flight), the UTC time a page was started (how old is that
 * ATIS?), and the screen stays on while it is open. Notes are kept on this
 * device until cleared (utils/notepad.ts).
 *
 * Input: only the first finger writes. A second touch (palm, two-finger
 * gesture) drops the stroke being drawn, so resting a hand on the screen
 * does not leave marks.
 *
 * Drawing: the pen runs on the UI thread (a pan gesture worklet collects the
 * points and drives an animated path), so a busy JS thread in flight (GPS,
 * map, alerts) never merges touch moves into straight segments. Finished
 * strokes are one memoized Svg that only redraws when a stroke is added,
 * undone or cleared; only a finished stroke crosses to JS. Nothing runs
 * while the pad is idle or closed.
 */
import React, { memo, useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Modal, Text, TouchableOpacity, View, type LayoutChangeEvent } from 'react-native'
import Svg, { Line, Path } from 'react-native-svg'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import * as KeepAwake from 'expo-keep-awake'
import IconChevronLeft from '@tabler/icons-react-native/IconChevronLeft'
import IconChevronRight from '@tabler/icons-react-native/IconChevronRight'
import IconPlus from '@tabler/icons-react-native/IconPlus'
import IconArrowBackUp from '@tabler/icons-react-native/IconArrowBackUp'
import IconTrash from '@tabler/icons-react-native/IconTrash'
import IconX from '@tabler/icons-react-native/IconX'
import { theme, useThemedStyles, type ScaledTheme } from '../styles/theme'
import { GestureDetector, GestureHandlerRootView, usePanGesture } from 'react-native-gesture-handler'
import Animated, { useAnimatedProps, useSharedValue, type SharedValue } from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'
import {
  emptyDoc, emptyPage, fitPage, loadNotepad, pageHasInk, pruneEmptyPages, pushPoint, saveNotepad, startedLabel, strokeExtent, strokePath,
  MAX_PAGES, MAX_STROKES_PER_PAGE, type NotePage, type NotepadDoc, type NoteStroke,
} from '../utils/notepad'

const KEEP_AWAKE_TAG = 'notepad'
/** Pen width in page units (~dp): bold enough to read at a glance. */
const PEN_W = 3
/** Spacing of the faint writing lines, page units. */
const RULE_GAP = 56
const SAVE_DELAY_MS = 600
const UNDO_DEPTH = 100
const ICON = 26

/** The document stays in memory once loaded, so reopening is instant. */
let cachedDoc: NotepadDoc | null = null
/** Undo history for this app run; survives closing and reopening the pad. */
const undoStack: UndoEntry[] = []

interface UndoEntry { pageId: string; prev: NotePage }

interface Props {
  open: boolean
  onClose: () => void
}

export const Notepad = memo(function Notepad({ open, onClose }: Props) {
  if (!open) return null
  return <NotepadModal onClose={onClose} />
})

function NotepadModal({ onClose }: { onClose: () => void }) {
  const styles = useThemedStyles(makeStyles)
  const insets = useSafeAreaInsets()
  const [doc, setDoc] = useState<NotepadDoc | null>(cachedDoc)
  const [canvas, setCanvas] = useState<{ w: number; h: number } | null>(null)
  const undo = useRef<UndoEntry[]>(undoStack)
  const [undoCount, setUndoCount] = useState(undoStack.length)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const docRef = useRef(doc)
  docRef.current = doc

  // Load once per app run; afterwards the in-memory copy is the truth.
  useEffect(() => {
    if (cachedDoc) return
    let alive = true
    loadNotepad().then(d => { if (alive) { cachedDoc = d; setDoc(d) } }).catch(() => { if (alive) { cachedDoc = emptyDoc(); setDoc(cachedDoc) } })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    KeepAwake.activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {})
    return () => {
      KeepAwake.deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {})
      // Unmounted some other way than Close (screen left): write a pending change now.
      if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; if (cachedDoc) void saveNotepad(cachedDoc) }
    }
  }, [])

  const commit = useCallback((next: NotepadDoc) => {
    cachedDoc = next
    docRef.current = next             // two strokes can arrive before the next render
    setDoc(next)
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => { saveTimer.current = null; void saveNotepad(next) }, SAVE_DELAY_MS)
  }, [])

  // Closing: drop blank pages and write at once.
  const close = useCallback(() => {
    if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null }
    const d = docRef.current
    if (d) { const pruned = pruneEmptyPages(d); cachedDoc = pruned; void saveNotepad(pruned) }
    onClose()
  }, [onClose])

  const page = doc ? doc.pages[doc.current] : null
  const pageCount = doc?.pages.length ?? 1

  const replacePage = useCallback((d: NotepadDoc, idx: number, next: NotePage, recordUndo: boolean): NotepadDoc => {
    if (recordUndo) {
      undo.current.push({ pageId: d.pages[idx].id, prev: d.pages[idx] })
      if (undo.current.length > UNDO_DEPTH) undo.current.shift()
      setUndoCount(undo.current.length)
    }
    const pages = d.pages.slice()
    pages[idx] = next
    return { ...d, pages }
  }, [])

  const addStroke = useCallback((stroke: NoteStroke, size: { w: number; h: number } | null) => {
    const d = docRef.current
    if (!d) return
    const pg = d.pages[d.current]
    if (pg.strokes.length >= MAX_STROKES_PER_PAGE) return
    // A blank page takes the size of the writing area it is first written in;
    // writing past its edge later (e.g. after rotating) grows it, so the whole
    // page is always fitted on screen and nothing is cut off.
    const ext = strokeExtent(stroke)
    const next: NotePage = {
      ...pg,
      w: Math.max(pg.w || size?.w || 0, ext.x),
      h: Math.max(pg.h || size?.h || 0, ext.y),
      startedAt: pg.startedAt ?? Date.now(),
      strokes: [...pg.strokes, stroke],
    }
    commit(replacePage(d, d.current, next, true))
  }, [commit, replacePage])

  const onUndo = useCallback(() => {
    const d = docRef.current
    const e = undo.current.pop()
    setUndoCount(undo.current.length)
    if (!d || !e) return
    const idx = d.pages.findIndex(p => p.id === e.pageId)
    if (idx < 0) return
    const next = replacePage(d, idx, e.prev, false)
    commit({ ...next, current: idx })                 // show the page that changed
  }, [commit, replacePage])

  const onClear = useCallback(() => {
    const d = docRef.current
    if (!d || !pageHasInk(d.pages[d.current])) return
    const pg = d.pages[d.current]
    commit(replacePage(d, d.current, { ...pg, w: 0, h: 0, startedAt: null, strokes: [] }, true))
  }, [commit, replacePage])

  const onClearAll = useCallback(() => {
    const d = docRef.current
    if (!d || !d.pages.some(pageHasInk)) return
    Alert.alert('Clear all pages?', 'Every page of the notepad is erased. This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Clear all', style: 'destructive', onPress: () => {
        undo.current.length = 0; setUndoCount(0)
        commit({ pages: [emptyPage()], current: 0 })
      } },
    ])
  }, [commit])

  const onPrev = useCallback(() => {
    const d = docRef.current
    if (d && d.current > 0) commit({ ...d, current: d.current - 1 })
  }, [commit])

  const onNext = useCallback(() => {
    const d = docRef.current
    if (!d) return
    if (d.current < d.pages.length - 1) { commit({ ...d, current: d.current + 1 }); return }
    // On the last page: start a new one, but only after something was written here.
    if (!pageHasInk(d.pages[d.current]) || d.pages.length >= MAX_PAGES) return
    commit({ pages: [...d.pages, emptyPage()], current: d.pages.length })
  }, [commit])

  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout
    setCanvas(c => (c && c.w === width && c.h === height ? c : { w: width, h: height }))
  }, [])

  const atLast = !doc || doc.current >= pageCount - 1
  const canNext = !!doc && (!atLast || (!!page && pageHasInk(page) && pageCount < MAX_PAGES))
  const started = startedLabel(page?.startedAt ?? null)

  return (
    <Modal visible animationType="fade" onRequestClose={close} statusBarTranslucent supportedOrientations={['portrait', 'landscape']}>
      {/* A Modal is its own window on Android: gestures inside need their own root. */}
      <GestureHandlerRootView style={styles.fill}>
      <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]} testID="notepad">
        <View style={styles.bar}>
          <BarButton label="Close notepad" onPress={close} testID="notepad-close">
            <IconX size={ICON} color={theme.textPrimary} />
          </BarButton>
          {/* Short title and start time: the bar must fit a phone in portrait. */}
          <View style={styles.titleCol} accessibilityRole="header">
            <Text style={styles.title} numberOfLines={1} testID="notepad-page">
              {pageCount > 1 ? `Page ${(doc?.current ?? 0) + 1}/${pageCount}` : 'Notepad'}
            </Text>
            <Text style={styles.sub} numberOfLines={1} testID="notepad-started">
              {started ? `from ${started}` : 'empty'}
            </Text>
          </View>
          <BarButton label="Undo" onPress={onUndo} disabled={undoCount === 0} testID="notepad-undo">
            <IconArrowBackUp size={ICON} color={undoCount ? theme.textPrimary : theme.textFaint} />
          </BarButton>
          <BarButton
            label="Clear page" hint="Erases this page; Undo brings it back. Long-press to clear all pages."
            onPress={onClear} onLongPress={onClearAll} disabled={!page || !pageHasInk(page)} testID="notepad-clear"
          >
            <IconTrash size={ICON} color={page && pageHasInk(page) ? theme.statusDanger : theme.textFaint} />
          </BarButton>
          <BarButton label="Previous page" onPress={onPrev} disabled={!doc || doc.current === 0} testID="notepad-prev">
            <IconChevronLeft size={ICON} color={doc && doc.current > 0 ? theme.textPrimary : theme.textFaint} />
          </BarButton>
          <BarButton label={atLast ? 'New page' : 'Next page'} onPress={onNext} disabled={!canNext} testID="notepad-next">
            {atLast
              ? <IconPlus size={ICON} color={canNext ? theme.accentBlue : theme.textFaint} />
              : <IconChevronRight size={ICON} color={theme.textPrimary} />}
          </BarButton>
        </View>
        <View style={styles.canvas} onLayout={onLayout}>
          {canvas && page && <WritingArea key={page.id} page={page} canvas={canvas} onStroke={addStroke} />}
        </View>
      </View>
      </GestureHandlerRootView>
    </Modal>
  )
}

function BarButton({ label, hint, onPress, onLongPress, disabled, testID, children }: {
  label: string; hint?: string; onPress: () => void; onLongPress?: () => void; disabled?: boolean; testID?: string; children: React.ReactNode
}) {
  const styles = useThemedStyles(makeStyles)
  return (
    <TouchableOpacity
      style={styles.btn} onPress={onPress} onLongPress={onLongPress} disabled={disabled && !onLongPress}
      accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={{ disabled: !!disabled }}
      hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }} testID={testID}
    >
      {children}
    </TouchableOpacity>
  )
}

/** One page: the touch surface plus its two drawing layers. Remounted per page.
 *  The pen runs on the UI thread (gesture worklets + an animated path): touch
 *  moves never wait for a busy JS thread, which would merge them and turn
 *  handwriting into straight segments. Only the finished stroke crosses to JS. */
function WritingArea({ page, canvas, onStroke }: {
  page: NotePage
  canvas: { w: number; h: number }
  onStroke: (s: NoteStroke, size: { w: number; h: number } | null) => void
}) {
  const styles = useThemedStyles(makeStyles)
  // Page units -> screen: fitted, top-left aligned, never enlarged.
  const pw = page.w || canvas.w, ph = page.h || canvas.h
  const { scale } = fitPage(pw, ph, canvas.w, canvas.h)
  const vw = canvas.w / scale, vh = canvas.h / scale

  const geom = useSharedValue({ scale, vw, vh })
  useEffect(() => { geom.value = { scale, vw, vh } }, [geom, scale, vw, vh])
  const pts = useSharedValue<number[]>([])
  const drawing = useSharedValue(false)
  const liveD = useSharedValue(NO_PATH)

  const finish = useCallback((p: number[]) => {
    onStroke({ w: PEN_W, p }, page.w ? null : { w: vw, h: vh })
  }, [onStroke, page.w, vw, vh])

  const pan = usePanGesture({
    minDistance: 0,
    onBegin: (e) => {
      'worklet'
      if (e.numberOfPointers > 1) { drawing.value = false; liveD.value = NO_PATH; return }
      const g = geom.value
      const p: number[] = []
      pushPoint(p, clampW(e.x / g.scale, g.vw), clampW(e.y / g.scale, g.vh))
      pts.value = p
      drawing.value = true
      liveD.value = strokePath(p)
    },
    onUpdate: (e) => {
      'worklet'
      if (!drawing.value) return
      // A second finger or a resting palm: drop the stroke being drawn.
      if (e.numberOfPointers > 1) { drawing.value = false; pts.value = []; liveD.value = NO_PATH; return }
      const g = geom.value
      const p = pts.value.slice()
      if (pushPoint(p, clampW(e.x / g.scale, g.vw), clampW(e.y / g.scale, g.vh))) {
        pts.value = p
        liveD.value = strokePath(p)
      }
    },
    onFinalize: () => {
      'worklet'
      // A tap leaves a dot (one point), handy for decimals and the i.
      if (drawing.value && pts.value.length >= 2) scheduleOnRN(finish, pts.value.slice())
      drawing.value = false
      pts.value = []
    },
  })
  // The live path is cleared once the committed copy is drawn (same frame
  // or the next), so the stroke never blinks off between finger-up and commit.
  useEffect(() => { liveD.value = NO_PATH }, [page.strokes, liveD])

  return (
    <GestureDetector gesture={pan}>
      <View style={styles.fill} accessibilityLabel="Writing area" testID="notepad-canvas" collapsable={false}>
        <InkLayer strokes={page.strokes} vw={vw} vh={vh} w={canvas.w} h={canvas.h} />
        <LiveLayer d={liveD} vw={vw} vh={vh} w={canvas.w} h={canvas.h} />
        {!pageHasInk(page) && (
          <View style={styles.emptyHint} pointerEvents="none">
            <Text style={styles.emptyText}>Write here with your finger</Text>
            <Text style={styles.emptySub}>Clearances, ATIS, QNH, squawk… kept until you clear the page</Text>
          </View>
        )}
      </View>
    </GestureDetector>
  )
}

const NO_PATH = 'M-10 -10'
function clampW(v: number, max: number): number {
  'worklet'
  return v < 0 ? 0 : v > max ? max : v
}

/** Writing lines and finished strokes; redraws only when the strokes change. */
const InkLayer = memo(function InkLayer({ strokes, vw, vh, w, h }: { strokes: NoteStroke[]; vw: number; vh: number; w: number; h: number }) {
  const rules: number[] = []
  for (let y = RULE_GAP; y < vh; y += RULE_GAP) rules.push(y)
  return (
    <Svg width={w} height={h} viewBox={`0 0 ${vw} ${vh}`} preserveAspectRatio="xMinYMin meet" style={absFill} pointerEvents="none">
      {rules.map(y => <Line key={y} x1={0} y1={y} x2={vw} y2={y} stroke={theme.borderStrong} strokeWidth={1} />)}
      {strokes.map((s, i) => (
        <Path key={i} d={strokePath(s.p)} stroke={theme.textPrimary} strokeWidth={s.w} strokeLinecap="round" strokeLinejoin="round" fill="none" />
      ))}
    </Svg>
  )
})

/** The stroke under the finger, driven on the UI thread. */
function LiveLayer({ d, vw, vh, w, h }: { d: SharedValue<string>; vw: number; vh: number; w: number; h: number }) {
  const props = useAnimatedProps(() => ({ d: d.value }))
  return (
    <Svg width={w} height={h} viewBox={`0 0 ${vw} ${vh}`} preserveAspectRatio="xMinYMin meet" style={absFill} pointerEvents="none">
      <AnimatedPath animatedProps={props} stroke={theme.textPrimary} strokeWidth={PEN_W} strokeLinecap="round" strokeLinejoin="round" fill="none" />
    </Svg>
  )
}

const AnimatedPath = Animated.createAnimatedComponent(Path)

const absFill = { position: 'absolute' as const, left: 0, top: 0 }

function makeStyles(t: ScaledTheme) {
  return {
    root: { flex: 1, backgroundColor: t.surfaceSheet },
    bar: {
      flexDirection: 'row' as const,
      alignItems: 'center' as const,
      gap: t.space1,
      paddingHorizontal: t.space2,
      paddingVertical: t.space1,
      borderBottomWidth: 1,
      borderBottomColor: t.borderDefault,
      backgroundColor: t.surfaceMenu,
    },
    titleCol: { flex: 1, minWidth: 0, paddingHorizontal: t.space1 },
    title: { color: t.textPrimary, fontSize: t.textLg, fontWeight: '700' as const },
    sub: { color: t.textMuted, fontSize: t.textSm },
    // Big targets: used with a gloved hand in turbulence.
    btn: { width: 48, height: 52, borderRadius: t.radiusMd, alignItems: 'center' as const, justifyContent: 'center' as const },
    canvas: { flex: 1, overflow: 'hidden' as const },
    fill: { flex: 1 },
    emptyHint: { position: 'absolute' as const, left: 0, right: 0, top: '38%' as const, alignItems: 'center' as const, paddingHorizontal: t.space4 },
    emptyText: { color: t.textFaint, fontSize: t.textXl, fontWeight: '600' as const, textAlign: 'center' as const },
    emptySub: { color: t.textFaint, fontSize: t.textSm, marginTop: t.space1, textAlign: 'center' as const },
  }
}
