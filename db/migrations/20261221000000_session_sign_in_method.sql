-- migrate:up

-- How the session was signed in: 'passkey' for a passkey sign-in, else the better-auth route that created it
-- (e.g. '/sign-in/email-otp'). Set at creation by the databaseHooks in apps/api/src/auth.ts. In passkey mode the
-- admin API accepts only sessions created by a passkey sign-in: a session made by an email code BEFORE the account
-- was granted the admin role no longer passes because the account has a passkey somewhere. Existing sessions have
-- NULL and are refused for admin use (an admin signs in again once with the passkey).
ALTER TABLE ba_session ADD COLUMN IF NOT EXISTS "signInMethod" TEXT;

-- migrate:down

ALTER TABLE ba_session DROP COLUMN IF EXISTS "signInMethod";
