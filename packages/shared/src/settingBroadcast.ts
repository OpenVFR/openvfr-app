/**
 * settingBroadcast -- one stored setting read by several mounted hooks: a
 * change made by any of them reaches all, and a hook that mounts around a
 * change never puts the older stored value back.
 */
export interface SettingBroadcast<T> {
  /** Starts listening and delivers the current value (the last one set, else the stored one; nothing when there is none). Returns the stop function. */
  attach: (onValue: (v: T | null) => void, load: () => Promise<T | null>) => () => void
  /** Tells every listener. `stored`: the caller's write; until it is done a hook that mounts gets the new value, after it storage
   *  is read again (a sync from another device may have written a newer one). */
  emit: (v: T | null, stored?: Promise<unknown>) => void
}

export function createSettingBroadcast<T>(): SettingBroadcast<T> {
  const listeners = new Set<(v: T | null) => void>()
  // A value set but not known to be stored yet: storage may still have the older one.
  let last: { value: T | null } | null = null
  let sets = 0
  return {
    attach(onValue, load) {
      let live = true
      listeners.add(onValue)
      const stop = () => { live = false; listeners.delete(onValue) }
      if (last) { onValue(last.value); return stop }
      const before = sets
      load().catch(() => null).then((v) => {
        if (live && sets === before && v !== null) onValue(v)
      })
      return stop
    },
    emit(v, stored) {
      const mine = { value: v }
      last = mine
      sets++
      // A failed write keeps it: this session goes on with the value that was set.
      stored?.then(() => { if (last === mine) last = null }, () => {})
      for (const l of [...listeners]) l(v)
    },
  }
}
