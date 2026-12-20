/**
 * The unused password-reset routes are closed on a real better-auth instance
 * with the email-OTP plugin (in-memory Postgres), while the sign-in code route
 * the apps use keeps working.
 */
import { test, before } from 'node:test'
import assert from 'node:assert/strict'

const { betterAuth } = await import('better-auth')
const { emailOTP } = await import('better-auth/plugins')
const { getMigrations } = await import('better-auth/db/migration')
const { PGlite } = await import('@electric-sql/pglite')
const { PGliteDialect } = await import('kysely-pglite-dialect')
const { UNUSED_AUTH_PATHS } = await import('./authDisabledPaths.js')

const BASE = 'http://localhost:5999'
const sent: { email: string; type: string }[] = []
const auth = betterAuth({
  secret: 'test-secret-0123456789-0123456789-0123456789',
  baseURL: BASE,
  trustedOrigins: [BASE],
  database: { dialect: new PGliteDialect(new PGlite()), type: 'postgres' } as never,
  rateLimit: { enabled: false },
  disabledPaths: [...UNUSED_AUTH_PATHS],
  plugins: [emailOTP({ sendVerificationOTP: async ({ email, type }) => { sent.push({ email, type }) } })],
})

const post = (path: string, body: unknown) => auth.handler(new Request(`${BASE}/api/auth${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify(body),
}))

before(async () => {
  await (await getMigrations((await auth.$context).options)).runMigrations()
  // An existing account: the reset routes only email existing users.
  const r = await post('/email-otp/send-verification-otp', { email: 'pilot@example.org', type: 'sign-in' })
  assert.equal(r.status, 200)
  const code = (await (await auth.$context).internalAdapter.findVerificationValue('sign-in-otp-pilot@example.org'))?.value.split(':')[0]
  assert.ok(code)
  assert.equal((await post('/sign-in/email-otp', { email: 'pilot@example.org', otp: code })).status, 200)
  sent.length = 0
})

test('password-reset code routes answer 404 and send no email', async () => {
  for (const path of ['/email-otp/request-password-reset', '/forget-password/email-otp']) {
    const r = await post(path, { email: 'pilot@example.org' })
    assert.equal(r.status, 404, path)
  }
  assert.deepEqual(sent, [])
})

test('the sign-in code route still sends its email', async () => {
  const r = await post('/email-otp/send-verification-otp', { email: 'pilot@example.org', type: 'sign-in' })
  assert.equal(r.status, 200)
  assert.deepEqual(sent, [{ email: 'pilot@example.org', type: 'sign-in' }])
})
