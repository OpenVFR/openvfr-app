import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  classifyOffsets, initGpsAltitudeReference, gpsAltitudeReference, gpsAltitudeReferenceStatus, describeGpsAltitudeReference,
  observeGroundSample, noteGpsAltitudeSource, __resetGpsAltitudeReferenceForTests, type GroundSample,
} from './gpsAltitudeReference'

// Arlanda: EGM96 geoid ~23.2 m.
const ARLANDA = { lat: 59.652, lng: 17.919 }
const GROUND_M = 41
// A second site > 500 m away (Malmö, geoid ~35 m).
const MALMO = { lat: 55.536, lng: 13.376 }

function memStore() {
  const m = new Map<string, string>()
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) } }
}

/** n stationary fixes, 6 s apart, raw = ground + offset + deterministic noise. */
function feed(n: number, offsetM: number, extra: Partial<GroundSample> = {}, t0 = 1_000_000) {
  for (let i = 0; i < n; i++) {
    const noise = ((i * 7919) % 11) - 5   // -5..+5 m
    observeGroundSample({ ...ARLANDA, rawAltM: GROUND_M + offsetM + noise, groundElevM: GROUND_M, speedKts: 0, altAccuracyM: 6, t: t0 + i * 6000, ...extra })
  }
}

beforeEach(() => __resetGpsAltitudeReferenceForTests())

describe('classifyOffsets', () => {
  const around = (c: number) => Array.from({ length: 20 }, (_, i) => c + ((i % 5) - 2) * 2)
  it('tells ellipsoidal from sea-level heights', () => {
    expect(classifyOffsets(around(23), 23).ref).toBe('ellipsoid')
    expect(classifyOffsets(around(0), 23).ref).toBe('msl')
  })
  it('stays undecided in between, with too few samples, or where the geoid is small', () => {
    expect(classifyOffsets(around(11.5), 23).ref).toBeNull()
    expect(classifyOffsets(around(23).slice(0, 10), 23).ref).toBeNull()
    expect(classifyOffsets(around(0), 6).ref).toBeNull()
  })
})

describe('ground check', () => {
  it('keeps the platform default until verified, then confirms it quietly', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const store = memStore()
    await initGpsAltitudeReference({ platformDefault: 'ellipsoid', environment: 'android 34 app 1.0', store })
    expect(gpsAltitudeReferenceStatus().source).toBe('platform-default')
    feed(25, 23)
    expect(gpsAltitudeReference()).toBe('ellipsoid')
    expect(gpsAltitudeReferenceStatus().source).toBe('verified')
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('switches to the measured reference (and warns) when the platform changed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const store = memStore()
    await initGpsAltitudeReference({ platformDefault: 'ellipsoid', environment: 'android 36 app 2.0', store })
    feed(25, 0)   // the device already reports sea level: one site is not enough to override the default
    expect(gpsAltitudeReference()).toBe('ellipsoid')
    expect(warn).not.toHaveBeenCalled()
    feed(25, 0, MALMO, 5_000_000)   // a second site agrees
    expect(gpsAltitudeReference()).toBe('msl')
    expect(warn).toHaveBeenCalledOnce()
    // Persisted for this environment...
    __resetGpsAltitudeReferenceForTests()
    await initGpsAltitudeReference({ platformDefault: 'ellipsoid', environment: 'android 36 app 2.0', store })
    expect(gpsAltitudeReference()).toBe('msl')
    // ...and re-checked when the environment changes.
    __resetGpsAltitudeReferenceForTests()
    await initGpsAltitudeReference({ platformDefault: 'ellipsoid', environment: 'android 37 app 2.1', store })
    expect(gpsAltitudeReference()).toBe('ellipsoid')
    warn.mockRestore()
  })

  it('ignores moving, inaccurate and too-frequent fixes', async () => {
    await initGpsAltitudeReference({ platformDefault: 'ellipsoid', environment: 'x' })
    feed(30, 0, { speedKts: 40 })
    feed(30, 0, { altAccuracyM: 30 }, 5_000_000)
    for (let i = 0; i < 30; i++) observeGroundSample({ ...ARLANDA, rawAltM: GROUND_M, groundElevM: GROUND_M, speedKts: 0, t: 9_000_000 + i * 1000 })
    expect(gpsAltitudeReferenceStatus().source).toBe('platform-default')
    expect(gpsAltitudeReferenceStatus().pendingSamples).toBeLessThan(20)
  })

  it('describes the state for Settings', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await initGpsAltitudeReference({ platformDefault: 'ellipsoid', environment: 'x' })
    let d = describeGpsAltitudeReference(gpsAltitudeReferenceStatus())
    expect(d.value).toBe('Geoid-corrected \u00b7 not verified yet')
    expect(d.mismatch).toBe(false)
    feed(25, 0)
    expect(describeGpsAltitudeReference(gpsAltitudeReferenceStatus()).detail).toMatch(/second check at another site/)
    feed(25, 0, MALMO, 5_000_000)
    d = describeGpsAltitudeReference(gpsAltitudeReferenceStatus(), () => '19 Oct')
    expect(d.value).toBe('Sea level \u00b7 verified 19 Oct')
    expect(d.mismatch).toBe(true)
    expect(d.detail).toMatch(/differs from what the platform is known to report/)
    warn.mockRestore()
  })

  it('says so when the phone supplies the sea-level altitude', async () => {
    await initGpsAltitudeReference({ platformDefault: 'ellipsoid', environment: 'x' })
    noteGpsAltitudeSource('os-msl')
    const d = describeGpsAltitudeReference(gpsAltitudeReferenceStatus())
    expect(d.value).toBe('Sea level \u00b7 from the phone')
    expect(d.mismatch).toBe(false)
    noteGpsAltitudeSource('geoid')
    expect(describeGpsAltitudeReference(gpsAltitudeReferenceStatus()).value).toBe('Geoid-corrected \u00b7 not verified yet')
  })

  it('does not let a single site (e.g. a phone upstairs) override the platform default, nor the same site twice', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await initGpsAltitudeReference({ platformDefault: 'msl', environment: 'x' })
    feed(25, 22)   // looks ellipsoidal (e.g. 22 m above the terrain model), default says sea level
    feed(25, 22, {}, 5_000_000)   // same place again
    expect(gpsAltitudeReference()).toBe('msl')
    expect(gpsAltitudeReferenceStatus().candidate?.ref).toBe('ellipsoid')
    feed(25, 0, MALMO, 9_000_000)   // another site agrees with the default: the doubt is cleared
    expect(gpsAltitudeReferenceStatus().candidate).toBeNull()
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('a store that throws synchronously does not apply an unconfirmed verdict or break the fix', async () => {
    const throwing = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError') } }
    await initGpsAltitudeReference({ platformDefault: 'msl', environment: 'x', store: throwing })
    expect(() => feed(25, 22)).not.toThrow()
    expect(gpsAltitudeReference()).toBe('msl')
    expect(gpsAltitudeReferenceStatus().candidate?.ref).toBe('ellipsoid')
  })

  it('a slow storage read does not overwrite a sample result that arrived meanwhile', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => { release = r })
    const slow = { getItem: () => gate.then(() => null), setItem: () => {} }
    const init = initGpsAltitudeReference({ platformDefault: 'ellipsoid', environment: 'x', store: slow })
    feed(25, 23)   // confirms the default (ellipsoid) while the read is pending
    release()
    await init
    expect(gpsAltitudeReferenceStatus().source).toBe('verified')
  })

  it('ignores a drifting vertical fix', () => {
    const wide = Array.from({ length: 30 }, (_, i) => 23 + (i % 2 ? 14 : -14))
    expect(classifyOffsets(wide, 23).ref).toBeNull()
  })

  it('does not decide where the geoid height is unknown or small', async () => {
    await initGpsAltitudeReference({ platformDefault: 'ellipsoid', environment: 'x' })
    feed(30, 0, { lat: 80, lng: 15 })
    expect(gpsAltitudeReferenceStatus().source).toBe('platform-default')
  })
})
