/**
 * Passkey mode for admins, through better-auth itself (email OTP + admin
 * plugin on an in-memory Postgres): a correct email code never gives an admin
 * a session, and an admin account answers wrong codes exactly like any other
 * (no way to tell which addresses are admins).
 */
import { test, before } from 'node:test'
import assert from 'node:assert/strict'

const { betterAuth } = await import('better-auth')
const { emailOTP, admin } = await import('better-auth/plugins')
const { getMigrations } = await import('better-auth/db/migration')
const { PGlite } = await import('@electric-sql/pglite')
const { PGliteDialect } = await import('kysely-pglite-dialect')
const { assertAdminSessionAllowed, assertPasskeyRegistrationAllowed, signInMethodOf, adminSessionUsable, ADMIN_SESSION_PATHS } = await import('./adminSessionGuard.js')
const { passkey } = await import('@better-auth/passkey')
const { createAuthMiddleware, getSessionFromCtx } = await import('better-auth/api')

const BASE = 'http://localhost:5299'
const pg = new PGlite()
const codes = new Map<string, string>()
const auth = betterAuth({
  secret: 'test-secret-0123456789-0123456789-0123456789',
  baseURL: BASE,
  trustedOrigins: [BASE],
  database: { dialect: new PGliteDialect(pg), type: 'postgres' } as never,
  rateLimit: { enabled: false },
  session: { additionalFields: { signInMethod: { type: 'string', required: false, input: false } } },
  databaseHooks: {
    session: {
      create: {
        before: async (session, ctx) => {
          await assertAdminSessionAllowed(session.userId, ctx?.path, async (id) => {
            const { rows } = await pg.query<{ role: string | null }>('SELECT role FROM "user" WHERE id = $1', [id])
            return rows[0]?.role
          })
          return { data: { ...session, signInMethod: signInMethodOf(ctx?.path) } }
        },
      },
    },
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path === '/passkey/generate-register-options' || ctx.path === '/passkey/verify-registration') {
        const s = await getSessionFromCtx(ctx)
        await assertPasskeyRegistrationAllowed(s?.user.id, (s?.session as { signInMethod?: unknown } | undefined)?.signInMethod, async (id) => {
          const { rows } = await pg.query<{ role: string | null }>('SELECT role FROM "user" WHERE id = $1', [id])
          return rows[0]?.role
        })
      }
    }),
  },
  plugins: [passkey({ rpID: 'localhost', rpName: 'test', origin: BASE }), admin(), emailOTP({ sendVerificationOTP: async ({ email, otp }) => { codes.set(email, otp) } })],
})

const post = (path: string, body: unknown) => auth.handler(new Request(`${BASE}/api/auth${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE }, body: JSON.stringify(body),
}))
const sendCode = async (email: string) => assert.equal((await post('/email-otp/send-verification-otp', { email, type: 'sign-in' })).status, 200)
const signIn = async (email: string, otp: string) => {
  const r = await post('/sign-in/email-otp', { email, otp })
  return { status: r.status, body: await r.json().catch(() => null) as { code?: string; token?: string } | null }
}
const sessions = async (email: string) => (await pg.query<{ n: number }>(
  'SELECT count(*)::int AS n FROM session s JOIN "user" u ON u.id = s."userId" WHERE u.email = $1', [email])).rows[0]!.n

before(async () => {
  await (await getMigrations((await auth.$context).options)).runMigrations()
  // Both accounts exist (first sign-in creates them); then one becomes admin by hand, as in production.
  for (const email of ['pilot@example.org', 'boss@example.org']) {
    await sendCode(email)
    assert.equal((await signIn(email, codes.get(email)!)).status, 200)
  }
  await pg.query(`UPDATE "user" SET role = 'admin' WHERE email = 'boss@example.org'`)
})

test('a correct email code signs a user in but never an admin, who gets the wrong-code answer', async () => {
  await sendCode('pilot@example.org')
  const pilot = await signIn('pilot@example.org', codes.get('pilot@example.org')!)
  assert.equal(pilot.status, 200)
  assert.ok(pilot.body?.token)

  const before = await sessions('boss@example.org')
  await sendCode('boss@example.org')
  const boss = await signIn('boss@example.org', codes.get('boss@example.org')!)
  assert.equal(boss.status, 400)
  assert.equal(boss.body?.code, 'INVALID_OTP')
  assert.equal(await sessions('boss@example.org'), before, 'no session row for the admin')
})

test('wrong codes are answered the same for an admin as for anyone (no admin enumeration)', async () => {
  const answers = async (email: string) => {
    await sendCode(email)
    const out: string[] = []
    for (let i = 0; i < 4; i++) { const r = await signIn(email, '000000'); out.push(`${r.status} ${r.body?.code}`) }
    return out
  }
  const pilot = await answers('pilot@example.org')
  assert.deepEqual(await answers('boss@example.org'), pilot)
  assert.equal(pilot.at(-1), '403 TOO_MANY_ATTEMPTS')
})

test('only a passkey sign-in may create an admin session; other users are not affected', async () => {
  const roleOf = async (id: string) => (id === 'admin-1' ? 'admin' : 'user')
  await assertAdminSessionAllowed('admin-1', '/passkey/verify-authentication', roleOf)
  await assert.rejects(assertAdminSessionAllowed('admin-1', '/sign-in/magic-link', roleOf), { status: 'FORBIDDEN' })
  await assert.rejects(assertAdminSessionAllowed('admin-1', undefined, roleOf), { status: 'FORBIDDEN' })
  await assertAdminSessionAllowed('user-1', '/sign-in/email-otp', roleOf)
  await assertAdminSessionAllowed('user-1', undefined, roleOf)
})

test('every session records how it was signed in; only a passkey sign-in is usable for the admin API', async () => {
  await sendCode('pilot@example.org')
  assert.equal((await signIn('pilot@example.org', codes.get('pilot@example.org')!)).status, 200)
  const { rows } = await pg.query<{ m: string | null }>(
    'SELECT s."signInMethod" AS m FROM session s JOIN "user" u ON u.id = s."userId" WHERE u.email = $1 ORDER BY s."createdAt" DESC LIMIT 1', ['pilot@example.org'])
  assert.equal(rows[0]!.m, '/sign-in/email-otp')
  // An account made admin AFTER this sign-in: its email-code session is refused, whatever passkeys it has since.
  assert.equal(adminSessionUsable(rows[0]!.m), false)
  assert.equal(adminSessionUsable(null), false)                 // sessions from before the column existed: sign in again
  assert.equal(signInMethodOf('/passkey/verify-authentication'), 'passkey')
  assert.equal(adminSessionUsable(signInMethodOf('/passkey/verify-authentication')), true)
})

test('the passkey plugin still has the sign-in route the admin guard allows (a rename would lock admins out)', async () => {
  const { passkey } = await import('@better-auth/passkey')
  const paths = Object.values(passkey().endpoints ?? {}).map((e) => (e as { path?: string }).path)
  for (const p of ADMIN_SESSION_PATHS) assert.ok(paths.includes(p), `@better-auth/passkey has no ${p} (has ${paths.join(', ')})`)
})

test('an email-code session from before the admin grant cannot register a passkey (and so never becomes a passkey session)', async () => {
  const email = 'later-admin@example.org'
  await sendCode(email)
  const r = await post('/sign-in/email-otp', { email, otp: codes.get(email)! })
  assert.equal(r.status, 200)
  const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]!
  const options = () => auth.handler(new Request(`${BASE}/api/auth/passkey/generate-register-options`, { headers: { Cookie: cookie, Origin: BASE } }))
  assert.equal((await options()).status, 200)                       // not an admin yet: the bootstrap step works
  await pg.query(`UPDATE "user" SET role = 'admin' WHERE email = $1`, [email])
  const refused = await options()
  assert.equal(refused.status, 403)
  assert.equal((await refused.json() as { code?: string }).code, 'PASSKEY_SIGN_IN_REQUIRED')
  await assertPasskeyRegistrationAllowed('admin-1', 'passkey', async () => 'admin')    // a passkey session may add one
})
