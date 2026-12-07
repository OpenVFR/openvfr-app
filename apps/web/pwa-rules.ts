/**
 * Service-worker routing rules shared by vite.config.ts and their test.
 *
 * Tile files come from the tile host however it is reached: a `/tiles/` path segment anywhere (dev; any build that proxies
 * the host; a self-hosted VITE_TILES_BASE_URL such as https://cdn.example.org/aviation/tiles) or a tile host such as
 * https://tiles.openvfr.org/<file> (production and staging, no `/tiles/` segment). A rule must match both: one written for
 * `/tiles/` alone silently matched nothing in production.
 *
 * vite.config.ts repeats this logic INLINE in its `urlPattern`: workbox serializes that function into sw.js as text, where no import
 * or helper exists. This copy is what the tests run; pwaRules.test.ts also checks the two stay identical.
 *
 * Only the manifest is cached by the service worker; the aviation GeoJSON and map archives are not (the web app needs a
 * connection for map data, see vite.config.ts).
 */

/**
 * The tile host's manifest.json (content hashes that version every tile URL). NetworkFirst in the service worker: always the
 * network copy when online, the last one offline.
 */
export function isTileManifest(url: URL): boolean {
  return url.pathname.endsWith('/manifest.json') && (url.pathname.includes('/tiles/') || url.hostname.startsWith('tiles.'))
}
