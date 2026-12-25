/** Who gets into the admin API without Cloudflare Access (self-hosted): checked on every route. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadAdmin } from './adminGuard.testkit.js'

const t = await loadAdmin({ CF_ACCESS_TEAM_DOMAIN: '', CF_ACCESS_AUD: '' })

test('signed out and ordinary users are refused on every route', async () => {
  await t.refusedEverywhere(null, 401)
  await t.refusedEverywhere({ role: 'user', signInMethod: 'passkey', passkeys: 1 }, 403)
})
test('an admin without a passkey, or not signed in with it, is refused on every route', async () => {
  await t.refusedEverywhere({ role: 'admin', signInMethod: 'passkey', passkeys: 0 }, 403, 'passkey_required')
  for (const signInMethod of [undefined, '/sign-in/email-otp', 'unknown']) {
    await t.refusedEverywhere({ role: 'admin', signInMethod, passkeys: 1 }, 403, 'reauth_required')
  }
})
test('the admin signed in with a passkey gets in', async () => {
  const r = await t.me({ role: 'admin', signInMethod: 'passkey', passkeys: 1 })
  assert.equal(r.status, 200)
  assert.equal((await r.json() as { mode: string }).mode, 'passkey')
})
