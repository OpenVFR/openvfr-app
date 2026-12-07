/**
 * Joining FeatureCollection files as TEXT, without parsing them.
 *
 * The native map takes GeoJSON for a source as a file (MapLibre reads and indexes it itself). Handing it a JS object
 * instead means the object, its JSON string (kept in React's props), the native copies of that prop, and MapLibre's own
 * copy -- measured on a device as the main part of +900 MB in a release build with four countries. Several countries'
 * files for one source are therefore joined here into one FeatureCollection text: each file's top-level `features`
 * array content is cut out (a scan that skips strings) and the pieces are concatenated. Nothing is parsed and no object
 * is built; exact duplicates across countries stay (drawn twice on the same spot, which does not show).
 */

/** [start, end) of the content of the top-level "features" array of a FeatureCollection text, or null. */
export function featuresArraySpan(text: string): [number, number] | null {
  let depth = 0
  let i = 0
  const n = text.length
  // find the key "features" at depth 1 (inside the top-level object)
  while (i < n) {
    const c = text.charCodeAt(i)
    if (c === 34 /* " */) {
      const end = stringEnd(text, i)
      if (end < 0) return null
      if (depth === 1 && text.slice(i + 1, end) === 'features') {
        let j = end + 1
        while (j < n && (text[j] === ' ' || text[j] === '\n' || text[j] === '\r' || text[j] === '\t')) j++
        if (text[j] !== ':') { i = end + 1; continue }
        j++
        while (j < n && (text[j] === ' ' || text[j] === '\n' || text[j] === '\r' || text[j] === '\t')) j++
        if (text[j] !== '[') return null
        const close = matchingClose(text, j)
        return close < 0 ? null : [j + 1, close]
      }
      i = end + 1
      continue
    }
    if (c === 123 /* { */ || c === 91 /* [ */) depth++
    else if (c === 125 /* } */ || c === 93 /* ] */) depth--
    i++
  }
  return null
}

/** Index of the closing quote of the string starting at `start` (a quote), -1 when unterminated. */
function stringEnd(text: string, start: number): number {
  let i = start + 1
  while (i < text.length) {
    const c = text.charCodeAt(i)
    if (c === 92 /* \ */) { i += 2; continue }
    if (c === 34) return i
    i++
  }
  return -1
}

/** Index of the bracket closing the one at `open`, skipping strings; -1 when unbalanced. */
function matchingClose(text: string, open: number): number {
  let depth = 0
  let i = open
  while (i < text.length) {
    const c = text.charCodeAt(i)
    if (c === 34) { const e = stringEnd(text, i); if (e < 0) return -1; i = e + 1; continue }
    if (c === 123 || c === 91) depth++
    else if (c === 125 || c === 93) { depth--; if (depth === 0) return i }
    i++
  }
  return -1
}

/** One FeatureCollection text from several (files that are not a FeatureCollection are skipped). */
export function joinFeatureCollectionTexts(texts: readonly string[]): string {
  const parts: string[] = []
  for (const t of texts) {
    const span = featuresArraySpan(t)
    if (!span) continue
    const body = t.slice(span[0], span[1]).trim()
    if (body) parts.push(body)
  }
  return `{"type":"FeatureCollection","features":[${parts.join(',')}]}`
}
