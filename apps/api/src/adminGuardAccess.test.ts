/** Who gets into the admin API with Cloudflare Access configured, as on production: checked on every route. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SignJWT, exportJWK, generateKeyPair, type CryptoKey } from 'jose'
import { loadAdmin } from './adminGuard.testkit.js'

const TEAM = 'https://team.cloudflareaccess.com'
const { publicKey, privateKey } = await generateKeyPair('RS256')
const stranger = await generateKeyPair('RS256')
const jwk = { ...await exportJWK(publicKey), kid: 'k1', alg: 'RS256', use: 'sig' }
globalThis.fetch = (async (url: string | URL | Request) => {
  assert.equal(String(url instanceof Request ? url.url : url), `${TEAM}/cdn-cgi/access/certs`)
  return Response.json({ keys: [jwk] })
}) as typeof fetch
const token = (email: string, key: CryptoKey = privateKey, aud = 'aud-tag') => new SignJWT({ email })
  .setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(TEAM).setAudience(aud).setIssuedAt().setExpirationTime('5m').sign(key)
const access = async (...a: Parameters<typeof token>) => ({ 'cf-access-jwt-assertion': await token(...a) })

const t = await loadAdmin({ CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: 'aud-tag' })
const H = 3_600_000

test('signed out: refused on every route, also with a valid Access login', async () => {
  await t.refusedEverywhere(null, 401)
  await t.refusedEverywhere(null, 401, undefined, await access('boss@example.org'))
})
test('an ordinary user is refused on every route, whatever the role field holds, also with a valid Access login', async () => {
  for (const role of [undefined, null, '', 'user', 'Admin', 'user,admin']) {
    await t.refusedEverywhere({ role, signInMethod: 'passkey', passkeys: 1 }, 403, undefined, await access('boss@example.org'))
  }
})
test('an admin without a valid Access login of the same person is refused on every route', async () => {
  const boss = { role: 'admin', signInMethod: 'passkey', passkeys: 1 }
  await t.refusedEverywhere(boss, 403, 'access_required')
  await t.refusedEverywhere(boss, 403, 'access_required', await access('someone@example.org'))
  await t.refusedEverywhere(boss, 403, 'access_required', await access('boss@example.org', stranger.privateKey))
  await t.refusedEverywhere(boss, 403, 'access_required', await access('boss@example.org', privateKey, 'another-app'))
})
test('an admin session older than 12 hours is refused on every route', async () => {
  await t.refusedEverywhere({ role: 'admin', ageMs: 12 * H + 1000 }, 403, 'reauth_required', await access('boss@example.org'))
})
test('another origin is refused on every route, and a write without one', async () => {
  const boss = { role: 'admin' }
  for (const origin of ['https://app.example.org', 'https://admin.example.org.evil.example', 'null']) {
    await t.refusedEverywhere(boss, 403, undefined, { ...await access('boss@example.org'), origin })
  }
  t.as(boss)
  for (const r of t.routes.filter(x => x.method !== 'GET')) {
    const res = await t.call(r.method, r.path, { ...await access('boss@example.org'), origin: '' })
    assert.equal(res.status, 403, `${r.method} ${r.path}`)
  }
})
test('the admin with a matching Access login gets in', async () => {
  const r = await t.me({ role: 'admin' }, await access('Boss@example.org'))
  assert.equal(r.status, 200)
  assert.deepEqual(await r.json(), { email: 'boss@example.org', mode: 'access' })
})
