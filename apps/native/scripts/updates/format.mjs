// The update objects' format, shared by publish.mjs and cleanup.mjs; the host
// must match it (nginx.conf repeats BOUNDARY and the two cache-control values:
// change both).

// The manifest object is a static file whose stored content type names a fixed
// multipart boundary. It cannot occur in the JSON parts.
export const BOUNDARY = 'openvfr-update-part-7c1e5a9d'
export const MANIFEST_CONTENT_TYPE = `multipart/mixed; boundary=${BOUNDARY}`
// Content-addressed assets never change.
export const IMMUTABLE = 'public, max-age=31536000, immutable'
// Manifests, state, history, runtimes, gc marks: always revalidated.
export const NO_CACHE = 'private, max-age=0'

/** A multipart part: headers + JSON body; the expo-signature header if signed. */
export function part(name, body, signature) {
  const headers = [
    `Content-Disposition: form-data; name="${name}"`,
    'Content-Type: application/json; charset=utf-8',
    ...(signature ? [`expo-signature: ${signature}`] : []),
  ]
  return `--${BOUNDARY}\r\n${headers.join('\r\n')}\r\n\r\n${body}\r\n`
}
export const multipart = (parts) => parts.join('') + `--${BOUNDARY}--\r\n`

/**
 * What an m/ object serves: { kind: 'update', id } or { kind: 'embedded' }
 * (a rollBackToEmbedded directive); null when it is neither.
 */
export function servedBy(object) {
  const text = Buffer.isBuffer(object) ? object.toString('utf8') : String(object)
  for (const p of text.split(`--${BOUNDARY}`)) {
    const name = /name="([^"]+)"/.exec(p)?.[1]
    const body = p.slice(p.indexOf('\r\n\r\n') + 4).replace(/\r\n$/, '')
    try {
      if (name === 'manifest') return { kind: 'update', id: JSON.parse(body).id }
      if (name === 'directive' && JSON.parse(body).type === 'rollBackToEmbedded') return { kind: 'embedded' }
    } catch { return null }
  }
  return null
}
