/**
 * Whether a typed simulator-bridge address is complete enough to hand to React Native's WebSocket.
 *
 * The native WebSocket module (Android) throws on an address it cannot turn into a cookie URI, such as the
 * half-typed default `ws://192.168.1.`, on a native thread JS cannot catch: the whole app closed. Only
 * `ws://` / `wss://` with a complete host (a name, all four IPv4 numbers 0-255, or a bracketed IPv6) and an
 * optional port 1-65535 and path pass.
 */
export function isValidWsUrl(raw: string): boolean {
  const m = /^wss?:\/\/(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?(\/[^\s]*)?$/i.exec(raw.trim())
  if (!m) return false
  const host = m[1]
  if (m[2] !== undefined) {
    const port = Number(m[2])
    if (port < 1 || port > 65535) return false
  }
  if (host.startsWith('[')) return host.length > 2
  const labels = host.split('.')
  if (labels.some((l) => l.length === 0 || l.length > 63 || l.startsWith('-') || l.endsWith('-'))) return false
  if (labels.every((l) => /^\d+$/.test(l))) return labels.length === 4 && labels.every((l) => Number(l) <= 255)
  return true
}
