import { describe, it, expect } from 'vitest'
import airspaceWarnings from './useAirspaceWarnings.ts?raw'
import airspaceNotifications from './useAirspaceNotifications.ts?raw'
import airfieldProximity from './useAirfieldProximity.ts?raw'
import obstructionWarnings from './useObstructionWarnings.ts?raw'

// Position alerts concern the aircraft, so they read the SAFETY set (route + position + home, with a border margin),
// never the active set: the active set also follows the map view, so panning in flight reloaded and re-parsed the
// alert data, and a slow load for an earlier set could replace the current one.
describe('position alert hooks read the safety set', () => {
  it.each([
    ['useAirspaceWarnings', airspaceWarnings],
    ['useAirspaceNotifications', airspaceNotifications],
    ['useAirfieldProximity', airfieldProximity],
    ['useObstructionWarnings', obstructionWarnings],
  ])('%s', (_name, src) => {
    expect(src).toMatch(/useSafetyCountries\(\)/)
    expect(src).toMatch(/loadSafetyCountryGeojson\(/)
    expect(src).not.toMatch(/useActiveCountries\(\)/)
    expect(src).not.toMatch(/\bloadCountryGeojson\(/)
  })

  it.each([
    ['useAirspaceWarnings', airspaceWarnings],
    ['useAirspaceNotifications', airspaceNotifications],
    ['useAirfieldProximity', airfieldProximity],
  ])('%s drops a load that answers after the set changed', (_name, src) => {
    expect(src).toMatch(/if \(cancelled\) return/)
    expect(src).toMatch(/return \(\) => \{ cancelled = true \}/)
  })
})
