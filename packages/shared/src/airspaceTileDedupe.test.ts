import { describe, it, expect } from 'vitest'
import { airspaceDedupeFilters } from './airspaceTileDedupe'

const hidesFlagged = (...ccs: string[]) => ['!', ['any', ...ccs.map(d => ['==', ['get', `also_${d}`], 1])]]

describe('airspaceDedupeFilters', () => {
  it('one archive: nothing hidden (SE alone draws Bornholm from its own archive)', () => {
    expect(airspaceDedupeFilters([{ cc: 'se', local: true }])).toEqual({})
  })

  it('both remote (online): the first alphabetically draws a shared airspace', () => {
    expect(airspaceDedupeFilters([{ cc: 'se', local: false }, { cc: 'dk', local: false }])).toEqual({ se: hidesFlagged('dk') })
  })

  it('the stored archive draws it before a remote one', () => {
    expect(airspaceDedupeFilters([{ cc: 'dk', local: false }, { cc: 'se', local: true }])).toEqual({ dk: hidesFlagged('se') })
  })

  it('three archives: each hides what the earlier ones draw', () => {
    expect(airspaceDedupeFilters([{ cc: 'de', local: false }, { cc: 'at', local: false }, { cc: 'dk', local: true }]))
      .toEqual({ at: hidesFlagged('dk'), de: hidesFlagged('dk', 'at') })
  })
})
