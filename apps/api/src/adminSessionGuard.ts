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

/** What a new session records as `signInMethod`: 'passkey' for a passkey sign-in, else the route (or 'unknown'). */
export function signInMethodOf(path: string | undefined): string {
  if (path && ADMIN_SESSION_PATHS.has(path)) return 'passkey'
  return path || 'unknown'
}

/** Whether a session may be used for the admin API in passkey mode: only one a passkey sign-in created. A session from
 *  an email code made before the account became an admin is refused, whatever passkeys the account has now. */
export function adminSessionUsable(signInMethod: unknown): boolean {
  return signInMethod === 'passkey'
}

/**
 * Throws when an admin tries to register a passkey from a session that did not come from a passkey sign-in
 * (passkey mode). Otherwise a session made by an email code before the account became an admin could register an
 * intruder's passkey, sign in with it and pass the admin check: an email code alone would be enough after all. The
 * bootstrap and lost-passkey steps register the passkey BEFORE the role is granted, so they are not affected.
 */
export async function assertPasskeyRegistrationAllowed(
  userId: string | undefined, signInMethod: unknown, roleOf: RoleLookup,
): Promise<void> {
  if (!userId || adminSessionUsable(signInMethod)) return
  if ((await roleOf(userId)) !== 'admin') return
  throw APIError.from('FORBIDDEN', { message: 'An admin adds a passkey only from a passkey sign-in', code: 'PASSKEY_SIGN_IN_REQUIRED' })
}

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
