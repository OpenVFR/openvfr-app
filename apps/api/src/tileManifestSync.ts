/**
 * Keeps the shared tile manifest (`@open-vfr/shared/tileManifest`) loaded in the api, so file names that depend on it
 * resolve as they do in the apps. Today that is `countryArchiveFile()`: it picks `next-<cc>-<kind>.pmtiles` only when
 * the manifest lists that file. Without a manifest every name is the plain one, which is also the fallback when the
 * tile host is unreachable or TILES_BASE_URL is unset.
 *
 * Cost: no timer. The manifest is refreshed at most once per `checkMs` and only when a caller asks; a caller waits
 * (bounded by `waitMs`) only while no manifest is known at all, otherwise it goes on with the last one and the refresh
 * runs in the background. A failed refresh keeps the last manifest (the shared module's rule).
 *
 * Requests: the user agent of every api request to the tile host (TILE_FETCH_HEADERS) and the manifest size cap; the
 * tile host key is added by the global fetch wrapper (tileKeyFetch.ts).
 */
import { refreshTileManifest, setTileManifestFetch, waitForTileManifest } from '@open-vfr/shared/tileManifest'
import { TILE_FETCH_HEADERS, TILE_MANIFEST_MAX_BYTES, readCapped } from './tileFetch.js'

/** A fetch for manifest.json with the api's headers and size cap; an oversized body rejects (the manifest load then fails). */
export function apiManifestFetch(fetchImpl: typeof fetch = (...a) => fetch(...a)): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const res = await fetchImpl(input, {
      ...init,
      headers: { ...TILE_FETCH_HEADERS, Accept: 'application/json', ...(init?.headers as Record<string, string> | undefined) },
    })
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined)
      return new Response(null, { status: res.status })
    }
    const body = new TextDecoder().decode(await readCapped(res, TILE_MANIFEST_MAX_BYTES))
    return new Response(body, { status: res.status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
}

export function createTileManifestSync(opts: {
  baseUrl: string
  checkMs?: number
  waitMs?: number
  fetchImpl?: typeof fetch
  now?: () => number
}): () => Promise<void> {
  const checkMs = opts.checkMs ?? 5 * 60 * 1000
  const waitMs = opts.waitMs ?? 3000
  const now = opts.now ?? Date.now
  let lastCheck: number | null = null
  if (opts.baseUrl) setTileManifestFetch(apiManifestFetch(opts.fetchImpl))
  return async () => {
    if (!opts.baseUrl) return
    if (lastCheck === null || now() - lastCheck >= checkMs) {
      lastCheck = now()
      void refreshTileManifest(opts.baseUrl)
    }
    await waitForTileManifest(opts.baseUrl, waitMs)
  }
}

const TILES_BASE_URL = (process.env['TILES_BASE_URL'] ?? '').trim().replace(/\/+$/, '')

/** The api's manifest: await before resolving a tile file name (countryArchiveFile). Never rejects. */
export const tileManifestReady = createTileManifestSync({ baseUrl: TILES_BASE_URL })
