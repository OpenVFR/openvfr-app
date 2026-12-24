/**
 * settingBroadcast -- one stored setting read by several mounted hooks: a
 * change made by any of them reaches all, and a hook that mounts around a
 * change never puts the older stored value back.
 */
export interface SettingBroadcast<T> {
  /** Starts listening and delivers the current value (the last one set, else the stored one; nothing when there is none). Returns the stop function. */
  attach: (onValue: (v: T | null) => void, load: () => Promise<T | null>) => () => void
  /** Tells every listener. Storing the value is up to the caller. */
  emit: (v: T | null) => void
}

export function createSettingBroadcast<T>(): SettingBroadcast<T> {
  const listeners = new Set<(v: T | null) => void>()
  // Set once a value was set in this session: from then on storage has nothing newer.
  let last: { value: T | null } | null = null
  return {
    attach(onValue, load) {
      let live = true
      listeners.add(onValue)
      const stop = () => { live = false; listeners.delete(onValue) }
      if (last) { onValue(last.value); return stop }
      load().catch(() => null).then((v) => {
        if (live && !last && v !== null) onValue(v)
      })
      return stop
    },
    emit(v) {
      last = { value: v }
      for (const l of [...listeners]) l(v)
    },
  }
}
