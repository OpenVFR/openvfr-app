import { describe, expect, it, vi } from 'vitest'
import { jwtForAccount } from './accountJwt'

const b64url = (s: string) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const jwtFor = (sub: string | null) => `h.${b64url(JSON.stringify(sub == null ? {} : { sub }))}.s`

describe('jwtForAccount', () => {
  it('returns the token issued for the account', async () => {
    const t = jwtFor('alice')
    expect(await jwtForAccount('alice', { active: () => true, get: async () => t, invalidate: () => {} })).toBe(t)
  })

  it('gives no token once the account is no longer synced (a round still running after sign-out)', async () => {
    const get = vi.fn(async () => jwtFor('bob'))
    expect(await jwtForAccount('alice', { active: () => false, get, invalidate: () => {} })).toBeNull()
    expect(get).not.toHaveBeenCalled()
  })

  it('drops a token that arrives after the account stopped syncing', async () => {
    let active = true
    const get = async () => { active = false; return jwtFor('alice') }
    expect(await jwtForAccount('alice', { active: () => active, get, invalidate: () => {} })).toBeNull()
  })

  it("never hands out another account's token: refetches once, then gives up", async () => {
    const invalidate = vi.fn()
    const get = vi.fn(async () => jwtFor('bob'))
    expect(await jwtForAccount('alice', { active: () => true, get, invalidate })).toBeNull()
    expect(get).toHaveBeenCalledTimes(2)
    expect(invalidate).toHaveBeenCalledTimes(2)
  })

  it('takes the refetched token when it is for the account', async () => {
    const tokens = [jwtFor('bob'), jwtFor('alice')]
    const get = async () => tokens.shift() ?? null
    expect(await jwtForAccount('alice', { active: () => true, get, invalidate: () => {} })).toBe(jwtFor('alice'))
  })

  it('uses a token without a readable account (the server enforces it)', async () => {
    const t = jwtFor(null)
    expect(await jwtForAccount('alice', { active: () => true, get: async () => t, invalidate: () => {} })).toBe(t)
  })

  it('returns null when no token can be had', async () => {
    expect(await jwtForAccount('alice', { active: () => true, get: async () => null, invalidate: () => {} })).toBeNull()
  })
})
