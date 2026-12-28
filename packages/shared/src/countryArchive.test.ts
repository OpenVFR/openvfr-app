import { describe, it, expect, vi, beforeEach } from 'vitest'

let files: Record<string, { sha256: string; bytes: number }> | null = null
vi.mock('./tileManifest', async (orig) => ({
  terrainArchiveName: (await orig<typeof import('./tileManifest')>()).terrainArchiveName,
  getCachedTileManifest: () => (files ? { files } : null),
}))

const { countryArchiveFile, countryTerrainFile } = await import('./countryData')

describe('archive file names', () => {
  beforeEach(() => { files = null })

  it('one name per country and kind, with or without a manifest', () => {
    expect(countryArchiveFile('se', 'basemap')).toBe('se-basemap.pmtiles')
    files = { 'next-se-basemap.pmtiles': { sha256: 'a', bytes: 1 } }   // a former name is never asked for
    expect(countryArchiveFile('se', 'basemap')).toBe('se-basemap.pmtiles')
  })

  it('relief and heights: the terrain archive where it is published, else hillshade', () => {
    files = { 'se-terrain.pmtiles': { sha256: 'a', bytes: 1 }, 'se-hillshade.pmtiles': { sha256: 'c', bytes: 1 } }
    expect(countryTerrainFile('se')).toBe('se-terrain.pmtiles')
    expect(countryTerrainFile('dk')).toBe('dk-hillshade.pmtiles')
  })
})
