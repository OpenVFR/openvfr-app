import { beforeEach, describe, expect, it, vi } from 'vitest'

// Just enough of React to run the hook without a renderer: effects run when their dependencies change.
const effects = vi.hoisted(() => ({ prev: [] as unknown[][], i: 0 }))
vi.mock('react', () => ({
  useMemo: (f: () => unknown) => f(),
  useCallback: (f: unknown) => f,
  useEffect: (f: () => void, deps: unknown[]) => {
    const n = effects.i++
    const old = effects.prev[n]
    effects.prev[n] = deps
    if (!old || deps.some((d, k) => d !== old[k])) f()
  },
}))
vi.mock('../hooks/useGyroAvailable', () => ({ useGyroAvailable: () => true }))

import { useFlightInstrument } from '../hooks/useFlightInstrument'
import type { AppSettings } from '../hooks/useSettings'

let settings: AppSettings
const update = async (p: Partial<AppSettings>) => { settings = { ...settings, ...p } }

/** Renders until the settings stop changing. */
function render(flying: boolean) {
  for (let n = 0; n < 5; n++) {
    effects.i = 0
    const before = settings
    const r = useFlightInstrument({
      settings, update, flying, extConnected: false, windowW: 411, windowH: 914, mapW: 411, mapH: 700,
      insets: { left: 0, right: 0, railRight: 0 }, gap: 8, alertMargin: 16, alertMaxW: 400, bottomClearance: 34,
      controls: { columnW: 48, row: false, rowBottom: 0, rowContentW: 0, rowMaxW: 0 },
    })
    if (settings === before) return r
  }
  throw new Error('the settings never settle')
}

beforeEach(() => {
  effects.prev = []
  settings = { instrumentEnabled: true, instrumentShown: true, instrumentKind: 'attitude', instrumentPlaces: {} } as AppSettings
})

describe('hiding the flight instrument', () => {
  it('lasts for the flight, and the next one starts with it shown', () => {
    render(true).hide()
    expect(render(true).visible).toBe(false)
    expect(render(true).visible).toBe(false)
    render(false)
    expect(render(true).visible).toBe(true)
  })

  it('left over from an earlier version or a killed app is cleared before the next flight', () => {
    settings = { ...settings, instrumentShown: false }
    render(false)
    expect(render(true).visible).toBe(true)
  })

  it('an instrument turned off in Settings stays off', () => {
    settings = { ...settings, instrumentEnabled: false, instrumentShown: false }
    render(false)
    expect(settings.instrumentShown).toBe(false)
    expect(render(true).visible).toBe(false)
  })
})
