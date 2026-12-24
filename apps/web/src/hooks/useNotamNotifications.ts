/**
 * useNotamNotifications — silent entry/exit toasts for regional NOTAM circles.
 *
 * Mirrors useAirspaceNotifications.ts exactly, but for NOTAM circles instead
 * of se-airspace.geojson polygons. See useNotamWarnings.ts for why this
 * takes regionalNotams as a parameter rather than fetching independently.
 */

import { useState, useEffect, useRef, useCallback } from 'react'
import type { GpsPosition } from '../utils/gpsTypes'
import type { NotamItem } from '@open-vfr/shared/fetchNotam'
import { notamTitle } from '@open-vfr/shared/notamQCode'
import { notamsInWindow } from '@open-vfr/shared/notamMapLayers'
import { pointInNotamArea } from '@open-vfr/shared/notamTextGeometry'
import { pruneExpired } from '../utils/pruneExpired'

const NOTIFICATION_TTL_MS = 9_000
const MAX_QUEUE           = 8

export type NotamNotificationDirection = 'entered' | 'left'

export type NotamNotification = {
  id:        string
  notamId:   string
  text:      string
  direction: NotamNotificationDirection
  expiresAt: number
}

export function useNotamNotifications(
  position: GpsPosition | null,
  regionalNotams: NotamItem[],
): {
  notifications: NotamNotification[]
  clearAll:      () => void
} {
  const [notifications, setNotifications] = useState<NotamNotification[]>([])
  const insideRef       = useRef<Set<string>>(new Set())
  const initializedRef  = useRef(false)

  // Prune expired notifications every second, only while there are any (idle must be idle), and without a new array
  // when nothing expired: a fresh array every second re-rendered the whole map screen once a second.
  const hasNotifications = notifications.length > 0
  useEffect(() => {
    if (!hasNotifications) return
    const timer = setInterval(() => setNotifications(prev => pruneExpired(prev, Date.now())), 1_000)
    return () => clearInterval(timer)
  }, [hasNotifications])

  useEffect(() => {
    if (!position || regionalNotams.length === 0) return

    const { lat, lng } = position
    const now = Date.now()

    // Tracked by nmsId (NMS-API's own globally-unique internal id), not the
    // display id -- confirmed live that different issuing authorities reuse
    // the same published NOTAM number (a German and an unrelated Italian
    // NOTAM both "M3011/26"), so tracking by display id risks conflating
    // two unrelated NOTAMs' entry/exit state and showing the wrong text.
    const current = new Set<string>()
    for (const n of notamsInWindow(regionalNotams, now, now + 60_000)) {
      if (pointInNotamArea(lat, lng, n)) current.add(n.nmsId)
    }

    const prev = insideRef.current

    if (!initializedRef.current) {
      insideRef.current     = current
      initializedRef.current = true
      return
    }

    const fresh: NotamNotification[] = []

    for (const id of current) {
      if (!prev.has(id)) {
        const n = regionalNotams.find(x => x.nmsId === id)
        if (!n) continue
        fresh.push({ id: `${id}::${now}::entered`, notamId: notamTitle(n), text: n.text, direction: 'entered', expiresAt: now + NOTIFICATION_TTL_MS })
      }
    }
    for (const id of prev) {
      if (!current.has(id)) {
        const n = regionalNotams.find(x => x.nmsId === id)
        fresh.push({ id: `${id}::${now}::left`, notamId: n ? notamTitle(n) : '', text: n?.text ?? '', direction: 'left', expiresAt: now + NOTIFICATION_TTL_MS })
      }
    }

    insideRef.current = current

    if (fresh.length > 0) {
      setNotifications(prev => [...fresh, ...prev].slice(0, MAX_QUEUE))
    }
  }, [position, regionalNotams])

  useEffect(() => {
    if (!position) {
      insideRef.current     = new Set()
      initializedRef.current = false
      setNotifications(prev => (prev.length === 0 ? prev : []))
    }
  }, [position])

  const clearAll = useCallback(() => setNotifications([]), [])

  return { notifications, clearAll }
}
