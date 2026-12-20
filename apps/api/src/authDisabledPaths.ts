/**
 * better-auth routes this deployment never uses, answered 404 (better-auth's
 * `disabledPaths`). Kept in its own module, without side effects, so a test can
 * run them against a real better-auth instance (authDisabledPaths.test.ts).
 *
 * Sign-in is passkeys plus a one-time code by email (`/email-otp/send-verification-otp`
 * then `/sign-in/email-otp`); there are no passwords. The email-OTP plugin still
 * registers its password-reset routes, and those send a code email of their own
 * (with this app's mailer: a "sign-in code" email) WITHOUT passing the daily
 * per-IP and per-address caps that auth.ts puts on sign-in code emails. Left
 * open, anyone could send an account holder thousands of emails a day from a
 * handful of IPs.
 */
export const UNUSED_AUTH_PATHS: readonly string[] = [
  // email-OTP plugin: password reset by code (current and deprecated route).
  '/email-otp/request-password-reset',
  '/forget-password/email-otp',
  '/email-otp/reset-password',
  // Core password reset: refused anyway without emailAndPassword, closed here too.
  '/request-password-reset',
  '/reset-password',
]
