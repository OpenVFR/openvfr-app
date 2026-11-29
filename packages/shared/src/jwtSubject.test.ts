import { describe, it, expect } from 'vitest'
import { jwtSubject } from './jwtSubject'

const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')

describe('jwtSubject', () => {
  it('reads sub, with or without base64 padding', () => {
    for (const sub of ['u1', 'user-with-a-longer-id-1234567']) {
      expect(jwtSubject(`h.${b64url({ sub })}.s`)).toBe(sub)
    }
  })
  it('null for anything unreadable', () => {
    expect(jwtSubject('nope')).toBeNull()
    expect(jwtSubject('a.%%%.c')).toBeNull()
    expect(jwtSubject(`h.${b64url({ aud: 'x' })}.s`)).toBeNull()
  })
})
