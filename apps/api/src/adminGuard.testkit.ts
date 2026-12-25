/**
 * Shared by adminGuardAccess.test.ts and adminGuardPasskey.test.ts: the real admin router (admin.ts) with a made-up session and
 * database, and every route it has. Two files, because the mode is fixed when the module loads.
 */
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'

export const ADMIN = 'https://admin.example.org'

export interface Caller { role?: string | null; email?: string; ageMs?: number; signInMethod?: string; passkeys?: number }

export async function loadAdmin(env: Record<string, string>) {
  Object.assign(process.env, {
    DATABASE_URL: 'postgres://none:none@127.0.0.1:1/none', BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
    BETTER_AUTH_URL: 'http://localhost:5298', ADMIN_APP_ORIGIN: ADMIN, ADMIN_RATE_PER_MIN: '100000', ...env,
  })
  const { auth } = await import('./auth.js')
  const { pool } = await import('./db.js')
  const { admin } = await import('./admin.js')
  let caller: Caller | null = null
  /** Every SQL text that reached the database, without the guard's own passkey lookup. */
  const queries: string[] = []
  ;(auth.api as unknown as { getSession: unknown }).getSession = async () => caller && {
    user: { id: 'u1', email: caller.email ?? 'boss@example.org', role: caller.role },
    session: { createdAt: new Date(Date.now() - (caller.ageMs ?? 60_000)), signInMethod: caller.signInMethod },
  }
  ;(pool as unknown as { query: unknown }).query = async (sql: string) => {
    if (/^SELECT 1 FROM ba_passkey/.test(sql)) return { rows: [], rowCount: caller?.passkeys ?? 0 }
    queries.push(sql)
    return { rows: [], rowCount: 0 }
  }
  const routes = admin.routes.filter(r => r.method !== 'ALL').map(r => ({ method: r.method, path: r.path.replace(':id', 'u2').replace(':code', 'se') }))
  assert.ok(routes.length >= 12, `only ${routes.length} admin routes found`)

  const call = (method: string, path: string, headers: Record<string, string> = {}) =>
    admin.request(path, { method, headers: { origin: ADMIN, 'content-type': 'application/json', ...headers }, ...(method === 'GET' ? {} : { body: '{}' }) })

  /** Every route refuses this caller with this status, before anything is read or written. */
  const refusedEverywhere = async (who: Caller | null, status: number, code?: string, headers: Record<string, string> = {}) => {
    caller = who
    queries.length = 0
    for (const r of routes) {
      const res = await call(r.method, r.path, headers)
      const body = await res.json() as { code?: string }
      assert.equal(res.status, status, `${r.method} ${r.path}`)
      if (code) assert.equal(body.code, code, `${r.method} ${r.path}`)
      assert.equal(res.headers.get('cache-control'), 'no-store')
    }
    assert.deepEqual(queries, [], 'nothing may reach the database')
  }
  const me = async (who: Caller, headers: Record<string, string> = {}) => { caller = who; return call('GET', '/me', headers) }
  return { refusedEverywhere, me, call, routes, as: (who: Caller | null) => { caller = who } }
}
