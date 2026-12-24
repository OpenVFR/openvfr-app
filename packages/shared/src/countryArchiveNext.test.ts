import { describe, it, expect, vi, beforeEach } from 'vitest'

let files: Record<string, { sha256: string; bytes: number }> | null = null
vi.mock('./tileManifest', async (orig) => ({
  terrainArchiveName: (await orig<typeof import('./tileManifest')>()).terrainArchiveName,
  getCachedTileManifest: () => (files ? { files } : null),
  NEXT_ARCHIVE_PREFIX: 'next-',
}))

const { countryArchiveFile, countryTerrainFile, NEXT_ARCHIVE_PREFIX } = await import('./countryData')

describe('countryArchiveFile: temporary next- twins (staging vs production)', () => {
  beforeEach(() => { files = null })

  it('plain names before the manifest has loaded', () => {
    expect(countryArchiveFile('se', 'basemap')).toBe('se-basemap.pmtiles')
  })

  it('the next- twin of basemap, landuse and hillshade when the manifest lists it', () => {
    expect(NEXT_ARCHIVE_PREFIX).toBe('next-')
    files = {
      'next-se-basemap.pmtiles': { sha256: 'a', bytes: 1 },
      'next-se-landuse.pmtiles': { sha256: 'b', bytes: 1 },
      'next-se-hillshade.pmtiles': { sha256: 'c', bytes: 1 },
      'next-se-contours.pmtiles': { sha256: 'd', bytes: 1 },   // not a next- kind: ignored
      'se-basemap.pmtiles': { sha256: 'e', bytes: 1 },
    }
    expect(countryArchiveFile('se', 'basemap')).toBe('next-se-basemap.pmtiles')
    expect(countryArchiveFile('se', 'landuse')).toBe('next-se-landuse.pmtiles')
    expect(countryArchiveFile('se', 'hillshade')).toBe('next-se-hillshade.pmtiles')
    expect(countryArchiveFile('se', 'contours')).toBe('se-contours.pmtiles')
  })

  it('the plain name for a country whose next- twin is not published yet', () => {
    files = { 'next-se-basemap.pmtiles': { sha256: 'a', bytes: 1 }, 'dk-basemap.pmtiles': { sha256: 'b', bytes: 1 } }
    expect(countryArchiveFile('dk', 'basemap')).toBe('dk-basemap.pmtiles')
  })

  it('the terrain archive before either hillshade name', () => {
    files = { 'se-terrain.pmtiles': { sha256: 'a', bytes: 1 }, 'next-se-hillshade.pmtiles': { sha256: 'b', bytes: 1 }, 'se-hillshade.pmtiles': { sha256: 'c', bytes: 1 } }
    expect(countryTerrainFile('se')).toBe('se-terrain.pmtiles')
    expect(countryArchiveFile('se', 'hillshade')).not.toContain('terrain')
    expect(countryTerrainFile('dk')).toBe('dk-hillshade.pmtiles')
  })
})
