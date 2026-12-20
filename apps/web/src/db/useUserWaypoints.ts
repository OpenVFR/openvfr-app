import { useState, useEffect, useCallback } from 'react'
import { getDb, type UserWaypointDocType } from './index'

/**
 * Reactive CRUD hook for the user_waypoints RxDB collection.
 * `waypoints` is kept in sync with the database via a live subscription.
 */
export function useUserWaypoints() {
  const [waypoints, setWaypoints] = useState<UserWaypointDocType[]>([])

  useEffect(() => {
    let sub: { unsubscribe(): void } | null = null
    let cancelled = false
    getDb()
      .then((db) => {
        // Unmounted before the database opened: subscribing now would never be undone.
        if (cancelled) return
        sub = db.user_waypoints
          .find()
          .sort({ updatedAt: 'asc' })
          .$.subscribe((docs) => setWaypoints(docs.map((d) => d.toJSON())))
      })
      .catch(console.error)
    return () => { cancelled = true; sub?.unsubscribe() }
  }, [])

  /** Create or update a user waypoint. Returns the persisted id. */
  const saveWaypoint = useCallback(
    async (wp: Omit<UserWaypointDocType, 'id' | 'updatedAt'> & { id?: string }): Promise<string> => {
      const db = await getDb()
      const id = wp.id ?? crypto.randomUUID()
      await db.user_waypoints.upsert({ ...wp, id, updatedAt: Date.now() })
      return id
    },
    [],
  )

  /** Permanently remove a waypoint by id. */
  const deleteWaypoint = useCallback(async (id: string) => {
    const db = await getDb()
    const doc = await db.user_waypoints.findOne(id).exec()
    if (doc) await doc.remove()
  }, [])

  /** Rename a waypoint in-place without changing its position. Pass `folder`
   *  to move it in the same write (one patch = one cloud push, so two quick
   *  edits can't land out of order on the server). */
  const renameWaypoint = useCallback(async (id: string, name: string, folder?: string) => {
    const db = await getDb()
    const doc = await db.user_waypoints.findOne(id).exec()
    if (doc) await doc.patch({ name, ...(folder !== undefined ? { folder } : {}), updatedAt: Date.now() })
  }, [])

  /** Move a waypoint to a different folder. Empty string = "Unfiled". */
  const moveToFolder = useCallback(async (id: string, folder: string) => {
    const db = await getDb()
    const doc = await db.user_waypoints.findOne(id).exec()
    if (doc) await doc.patch({ folder, updatedAt: Date.now() })
  }, [])

  return { waypoints, saveWaypoint, deleteWaypoint, renameWaypoint, moveToFolder }
}
