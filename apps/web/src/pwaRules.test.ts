import { describe, it, expect } from 'vitest'
import { isTileManifest } from '../pwa-rules'
import config from '../vite.config.ts?raw'

describe('isTileManifest', () => {
  it('matches the tile host manifest, not the web app manifest or other json', () => {
    expect(isTileManifest(new URL('https://tiles.example.org/manifest.json'))).toBe(true)
    expect(isTileManifest(new URL('http://localhost:5174/tiles/manifest.json'))).toBe(true)
    expect(isTileManifest(new URL('https://app.example.org/manifest.webmanifest'))).toBe(false)
    expect(isTileManifest(new URL('https://app.example.org/manifest.json'))).toBe(false)
    expect(isTileManifest(new URL('https://tiles.example.org/wx/se/latest.json'))).toBe(false)
  })
})

describe('the tile-manifest service-worker rule in vite.config.ts', () => {
  const block = config.slice(config.indexOf("cacheName: 'tile-manifest'") - 900, config.indexOf("cacheName: 'tile-manifest'"))
  const fn = /urlPattern: \(\{ url \}: \{ url: URL \}\) =>\s*([\s\S]*?),\n\s*handler/.exec(block)?.[1]
  it('is self-contained and behaves like isTileManifest', () => {
    expect(fn).toBeTruthy()
    expect(fn).not.toMatch(/isTileManifest/)
    expect(config).not.toMatch(/from '\.\/pwa-rules'/)
    const rule = new Function('url', `return ${fn}`) as (u: URL) => boolean
    for (const u of ['https://tiles.example.org/manifest.json', 'http://localhost:5174/tiles/manifest.json',
      'https://app.example.org/manifest.json', 'https://tiles.example.org/se-airspace.geojson']) {
      expect(rule(new URL(u))).toBe(isTileManifest(new URL(u)))
    }
  })
})

describe('no map data in the service worker', () => {
  it('has no runtime cache for the aviation GeoJSON or map archives (the web app needs a connection for map data)', () => {
    expect(config).not.toMatch(/cacheName: 'aviation-data'/)
    expect(config).not.toMatch(/endsWith\('\.geojson'\)/)
    expect(config).toMatch(/globIgnores: \['\*\*\/\*\.pmtiles'/)
  })
})

describe('weather and NOTAM service-worker rules', () => {
  // The rule's block: from its urlPattern to the next rule (or the end of runtimeCaching).
  const ruleFor = (cacheName: string) => {
    const at = config.indexOf(`cacheName: '${cacheName}'`)
    return config.slice(config.lastIndexOf('urlPattern', at), config.indexOf('}', config.indexOf('cacheableResponse', at)) + 1)
  }
  it('weather asks the network first, with a short timeout (the cache is only the offline fallback)', () => {
    const rule = ruleFor('wx-cache')
    // StaleWhileRevalidate answers from the cache while online: a new SPECI was missing on the first open.
    expect(rule).not.toMatch(/StaleWhileRevalidate|CacheFirst/)
    expect(rule).toMatch(/handler: 'NetworkFirst'/)
    expect(rule).toMatch(/networkTimeoutSeconds: 3,/)
    expect(rule).toMatch(/cacheableResponse: \{ statuses: \[200\] \}/)
  })
  it('NOTAMs are not cached by the service worker (a cached answer looked fresh to the client)', () => {
    expect(config).not.toMatch(/cacheName: 'notam-cache'/)
    expect(config).not.toMatch(/urlPattern: \/\\\/api\\\/notam/)
  })
})
