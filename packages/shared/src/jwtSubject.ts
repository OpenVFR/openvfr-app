/**
 * The account (`sub` claim) a JWT was issued for; null when it cannot be read. Only reads the payload: the
 * signature is the server's business. Used by cloud sync to refuse a token that is not for the account being
 * synced (web and native).
 */
export function jwtSubject(jwt: string): string | null {
  try {
    const part = jwt.split('.')[1]
    if (!part) return null
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((part.length + 3) % 4)
    const json = JSON.parse(globalThis.atob(b64)) as { sub?: unknown }
    return typeof json.sub === 'string' ? json.sub : null
  } catch {
    return null
  }
}
