// @ts-nocheck -- a tiny stand-in for React's hook runtime
/** Native useFlightLog with the app in the background on Android: fixes keep coming, JS timers do not (RN JavaTimerManager pauses them on host pause). */
import { it, expect, vi } from 'vitest'
const store = new Map<string, string>()
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {
  getItem: async (k: string) => store.get(k) ?? null, setItem: async (k: string, v: string) => { store.set(k, v) }, removeItem: async (k: string) => { store.delete(k) },
  getAllKeys: async () => [...store.keys()], getMany: async (ks: string[]) => Object.fromEntries(ks.map(k => [k, store.get(k) ?? null])),
  setMany: async (e: Record<string, string>) => { for (const [k, v] of Object.entries(e)) store.set(k, v) }, removeMany: async (ks: string[]) => { for (const k of ks) store.delete(k) } } }))
vi.mock('expo-crypto', () => ({ randomUUID: () => 'log-' + Math.random().toString(36).slice(2) }))
vi.mock('../hooks/useNearbyFrequencies', () => ({ getAerodromes: async () => [{ icao: 'ESMS', name: 'Sturup', lat: 55.53, lng: 13.37 }] }))
vi.mock('../sync/cloudSync', () => ({ notifyLocalChange: () => {} }))
// minimal hook runtime (same semantics: effects run after render when a dep changed)
const H = vi.hoisted(() => ({ slots: [] as any[], i: 0, effects: [] as (() => void)[] }))
vi.mock('react', () => ({
  useState: (v: any) => { const i = H.i++; H.slots[i] ??= { v }; const s = H.slots[i]; return [s.v, (n: any) => { s.v = typeof n === 'function' ? n(s.v) : n }] },
  useRef: (v: any) => { const i = H.i++; return (H.slots[i] ??= { current: v }) },
  useCallback: (f: any) => { H.i++; return f },
  useEffect: (f: any, d: any[]) => { const i = H.i++; const p = H.slots[i]; if (!p || p.d.some((x: any, k: number) => !Object.is(x, d[k]))) { H.slots[i] = { d }; H.effects.push(f) } },
}))
const { useFlightLog, recoverOrphanedLogs } = await import('../hooks/useFlightLog')
function render(pos: any, mode: any, defer?: any) {
  H.i = 0; H.effects = []
  useFlightLog(mode === 'off' ? null : pos, mode, 'ac1', 'SE-ABC', 300_000, { takeoffKts: 30, landedKts: 20 }, defer, { simulated: false, record: false }, undefined, pos)
  H.effects.forEach(f => f())
}
const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve() }
const stored = () => { const v = [...store].filter(([k]) => k.startsWith('ovfr:flight_log:')).map(([, x]) => JSON.parse(x)); return v.map(l => ({ points: JSON.parse(l.trackJson).length, endedAt: l.endedAt, distanceNm: +l.distanceNm.toFixed(1), arr: l.arrivalIcao, dep: l.departureIcao })) }

for (const pausedTimers of [false, true]) it(`60 min flight, background from minute 5, timers ${pausedTimers ? 'paused (Android background)' : 'running'}`, async () => {
  store.clear(); H.slots = []
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const T0 = 1766400000000; let now = T0
  const defer = { current: false }
  let lat = 55.53
  const step = async (kts: number, alt: number, background: boolean, mode = 'gps') => {
    now += 1000
    if (background && pausedTimers) vi.setSystemTime(now)          // clock runs, timers do not fire
    else await vi.advanceTimersByTimeAsync(1000)
    lat += kts / 3600 / 60
    render({ lat, lng: 13.37, altFt: alt, speedKts: kts, trackDeg: 0, accuracy: 5 }, mode, defer); await flush()
  }
  vi.setSystemTime(now)
  render(null, 'off', defer)
  for (let i = 0; i < 5 * 60; i++) await step(90, 2000, false)
  for (let i = 0; i < 55 * 60; i++) await step(90, 2000, true)
  // At most one save interval behind, whatever the timers do.
  expect(stored()[0]!.points).toBeGreaterThan(3_580)
  for (let i = 0; i < 12; i++) await step(5, 200, true)            // landed
  defer.current = true; render(null, 'off', defer); await flush()   // auto stop: flying mode off, foreground service gone
  expect(stored()[0]!.points).toBeGreaterThan(3_600)   // saved again at the landing
  if (!pausedTimers) await vi.advanceTimersByTimeAsync(400_000)
  // process killed here; next app start one hour later
  vi.setSystemTime(now + 3_600_000)
  vi.useRealTimers()
  await recoverOrphanedLogs(20, 300_000)
  const s = stored()
  expect(s.length).toBe(1)
  expect((s[0]!.endedAt - T0) / 60_000).toBeGreaterThan(59)
  expect(s[0]!.distanceNm).toBeGreaterThan(88)
}, 120_000)

