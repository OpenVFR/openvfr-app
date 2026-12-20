/**
 * Admin accounts without Cloudflare Access: a passkey is the second factor
 * (see admin.ts), so a session for an admin may only come from a passkey
 * sign-in. A mailbox takeover (email OTP) alone must never be enough.
 *
 * Checked where the session is created (better-auth `databaseHooks.session.create.before`),
 * not before the sign-in route runs: the OTP is verified first exactly as for
 * any other account (same attempt counting, same answers), and only a correct
 * code for an admin is turned away, with the answer a wrong code gets. A check
 * before the route answered "Invalid OTP" to every attempt on an admin account
 * while other accounts reach "Too many attempts" after three: a way to find out
 * which addresses are admins. An allow-list of sign-in routes also covers any
 * session-creating route added later (a magic link, a social sign-in).
 */
import { APIError } from 'better-auth/api'

/** The only routes that may create a session for an admin in passkey mode. */
export const ADMIN_SESSION_PATHS: ReadonlySet<string> = new Set(['/passkey/verify-authentication'])

export type RoleLookup = (userId: string) => Promise<string | null | undefined>

/**
 * Throws when `userId` is an admin and the session is being created by any
 * route other than a passkey sign-in. `path` is the better-auth route
 * (ctx.path); an unknown path (no endpoint context) is refused for admins too.
 */
export async function assertAdminSessionAllowed(userId: string, path: string | undefined, roleOf: RoleLookup): Promise<void> {
  if (path && ADMIN_SESSION_PATHS.has(path)) return
  if ((await roleOf(userId)) !== 'admin') return
  // Same answer as a wrong code on the OTP route, so it does not reveal which emails are admins.
  if (path === '/sign-in/email-otp') throw APIError.from('BAD_REQUEST', { message: 'Invalid OTP', code: 'INVALID_OTP' })
  throw APIError.from('FORBIDDEN', { message: 'Sign in with your passkey', code: 'PASSKEY_REQUIRED' })
}
