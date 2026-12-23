/**
 * useAuth — better-auth client hook for open-vfr.
 *
 * Provides email OTP + passkey authentication.
 * The PostgREST JWT is held in React state (never localStorage — avoids XSS).
 *
 * Usage:
 *   const { user, loading, sendOtp, signInOtp, signInPasskey, registerPasskey, signOut } = useAuth()
 */

import { useState, useEffect, useCallback, useRef } from 'react'
import { createAuthClient } from 'better-auth/client'
import { emailOTPClient }   from 'better-auth/client/plugins'
import { passkeyClient }    from '@better-auth/passkey/client'
import { oauthProviderClient } from '@better-auth/oauth-provider/client'
import { API_BASE_URL } from '../utils/env'
import { markOtpSignIn, consumeOtpSignIn } from '@open-vfr/shared/passkeyPrompt'
import { passkeyRequestErrorMessage, passkeyCeremonyOutcome, type PasskeyRequestError } from '@open-vfr/shared/passkeyErrors'
import { flagWipeOnSignOut } from '../db/userScope'
import { flushBeforeSignOut, stopCloudSync } from '../sync/cloudSync'

// ---------------------------------------------------------------------------
// Client singleton — created once per app lifecycle.
//
// baseURL must be absolute in production if you deploy the frontend and
// API on different origins/subdomains (see docs/self-hosting.md). Falls
// back to window.location.origin in dev, where API_BASE_URL is '' and
// Vite's proxy (vite.config.ts) forwards /api/auth to the local server,
// matching same-origin production behavior exactly.
// ---------------------------------------------------------------------------
const authClient = createAuthClient({
  baseURL: `${API_BASE_URL || window.location.origin}/api/auth`,
  // credentials: 'include' is required if you deploy the frontend and API
  // on different subdomains — without it, the session cookie (set with a
  // shared parent domain) wouldn't be sent on cross-subdomain requests.
  fetchOptions: { credentials: 'include' },
  // oauthProviderClient: on the sign-in and consent pages of an assistant
  // connection (/oauth/login, /oauth/consent) it carries the signed
  // authorization request through sign-in and consent, and the server then
  // sends the browser on to the assistant.
  plugins: [emailOTPClient(), passkeyClient(), oauthProviderClient()],
})

// ---------------------------------------------------------------------------
// Assistant connection (OAuth consent for the pilot's AI assistant)
// ---------------------------------------------------------------------------
export interface AssistantClientInfo { name: string | null; uri: string | null; icon: string | null }
export interface AssistantConsent { id: string; clientId: string; scopes: string[]; createdAt: string | null }

/** Public name and links of an assistant (OAuth client), for the consent page and the connected list. */
export async function assistantClientInfo(clientId: string): Promise<AssistantClientInfo | null> {
  const res = await authClient.$fetch<Record<string, unknown>>('/oauth2/public-client', { method: 'GET', query: { client_id: clientId } })
  const d = res.data
  if (!d) return null
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null)
  return { name: str(d['client_name']), uri: str(d['client_uri']), icon: str(d['logo_uri']) }
}

/** Approve or deny the pending authorization request on /oauth/consent (the server then redirects). */
export async function answerAssistantConsent(accept: boolean, scope?: string): Promise<void> {
  const res = await authClient.$fetch<{ url?: string; redirect_uri?: string }>('/oauth2/consent', { method: 'POST', body: { accept, ...(scope ? { scope } : {}) } })
  if (res.error) throw new Error(res.error.message || 'Could not answer the request')
  const next = res.data?.url ?? res.data?.redirect_uri
  // No redirect target: the page would stay on "Connecting…" for good.
  if (!next) throw new Error('The server did not say where to go next. Try connecting again from the assistant.')
  window.location.assign(next)
}

/** On /oauth/login when already signed in: resume the pending authorization request (the server redirects on). */
export async function continueAssistantLogin(): Promise<void> {
  const res = await authClient.$fetch<{ url?: string }>('/oauth2/continue', { method: 'POST', body: {} })
  if (res.error) throw new Error(res.error.message || 'Could not continue')
  if (!res.data?.url) throw new Error('The server did not say where to go next. Try connecting again from the assistant.')
  window.location.assign(res.data.url)
}

/** Assistants this account has approved. */
export async function listAssistantConsents(): Promise<AssistantConsent[]> {
  const res = await authClient.$fetch<unknown[]>('/oauth2/get-consents', { method: 'GET' })
  if (res.error) throw new Error(res.error.message || 'Could not load connected assistants')
  return (res.data ?? []).map((c) => {
    const o = c as Record<string, unknown>
    const scopes = Array.isArray(o['scopes']) ? (o['scopes'] as string[]) : typeof o['scopes'] === 'string' ? (o['scopes'] as string).split(' ') : []
    return { id: String(o['id'] ?? ''), clientId: String(o['clientId'] ?? o['client_id'] ?? ''), scopes, createdAt: typeof o['createdAt'] === 'string' ? o['createdAt'] : null }
  })
}

/** Disconnect an assistant: removes the consent, so its next use needs sign-in and approval again. */
export async function revokeAssistantConsent(id: string): Promise<void> {
  const res = await authClient.$fetch('/oauth2/delete-consent', { method: 'POST', body: { id } })
  if (res.error) throw new Error(res.error.message || 'Could not disconnect')
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
export interface AuthUser {
  id:    string
  email: string
  name:  string
  /** 'admin' for operators (ba_user.role); anything else, or null, is an ordinary account. */
  role?: string | null
}

/** Staging (app-staging.<domain>) shares the RP ID with prod, so its passkeys need telling apart in the picker. */
const isStagingHost = (): boolean => /(^|[.-])staging\./.test(window.location.hostname)
const stagingLabel = (s: string): string => (isStagingHost() ? `${s} (staging)` : s)

/** Default passkey label, e.g. "Chrome on Windows". */
function deviceLabel(): string {
  const ua = navigator.userAgent
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser'
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : ''
  return os ? `${browser} on ${os}` : browser
}

export interface PasskeyInfo {
  id:         string
  name:       string | null
  createdAt:  Date | null
}

export interface AuthState {
  user:    AuthUser | null
  loading: boolean
  /** Step 1 — send a 6-digit OTP to the given email. */
  sendOtp:         (email: string) => Promise<void>
  /** Step 2 — verify the OTP and sign in. */
  signInOtp:       (email: string, otp: string) => Promise<void>
  /** Sign in with a stored passkey (WebAuthn) via explicit browser modal. */
  signInPasskey:   () => Promise<void>
  /** Register a new passkey for the currently signed-in user. */
  registerPasskey: () => Promise<void>
  /** Rename a passkey (the label shown in the list). */
  renamePasskey:   (id: string, name: string) => Promise<void>
  /** List all passkeys for the current user. */
  listPasskeys:    () => Promise<PasskeyInfo[]>
  /** Delete a passkey by ID. */
  deletePasskey:   (id: string) => Promise<void>
  /** Update the current user's profile (e.g. name on first sign-in). */
  updateUser: (data: { name: string }) => Promise<void>
  /**
   * Request permanent account deletion. Sends a one-time confirmation link
   * to the user's email (see auth.ts sendDeleteAccountVerification) —
   * the account and all associated data are only deleted once that link
   * is clicked, not immediately on this call.
   */
  requestAccountDeletion: () => Promise<void>
  signOut:    () => Promise<void>
}

// Service-worker runtime caches of API responses (vite.config.ts workbox
// runtimeCaching). The terrain cache is keyed by the coordinates of routes
// this account planned and flew, so it goes with the account's other local
// data on sign-out; weather and NOTAM caches go too, for a clean slate
// ('notam-cache' is no longer filled, but versions before it may have left it).
const API_RESPONSE_CACHES = ['elevation-cache-v2', 'wx-cache', 'notam-cache']

async function clearApiResponseCaches(): Promise<void> {
  if (typeof caches === 'undefined') return
  await Promise.all(API_RESPONSE_CACHES.map((name) => caches.delete(name).catch(() => false)))
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------
export function useAuth(): AuthState {
  const [user,    setUser]    = useState<AuthUser | null>(null)
  const [loading, setLoading] = useState(true)

  // Fetch the current session. (Cloud sync fetches its own PostgREST JWT,
  // see sync/cloudSync.ts.)
  // `silent` (after an explicit sign-in) skips the loading flag: App.tsx renders
  // nothing while `loading`, which unmounted the login panel mid sign-in and
  // reset it to the email step. Returns whether a session exists.
  // The last check could not reach the server (offline, a 5xx): that says nothing about the session, so the
  // user stays as known and the check is repeated when the network is back.
  const unreachableRef = useRef(false)
  const refreshSession = useCallback(async (silent = false): Promise<boolean> => {
    if (!silent) setLoading(true)
    try {
      const session = await authClient.getSession()
      if (session?.data?.user) {
        const u = session.data.user
        unreachableRef.current = false
        setUser({ id: u.id, email: u.email ?? '', name: u.name ?? '', role: (u as { role?: string | null }).role ?? null })
        return true
      }
      const status = (session?.error as { status?: number } | null | undefined)?.status
      // Only a refusal of the session (401/403) is "signed out"; no answer, a 5xx, a 429 or a 408 say nothing about it.
      if (session?.error && status !== 401 && status !== 403) {
        unreachableRef.current = true
        return false
      }
      unreachableRef.current = false
      setUser(null)
      return false
    } catch (err) {
      console.warn('[useAuth] session refresh failed:', err)
      unreachableRef.current = true     // a network failure: not "signed out"
      return false
    } finally {
      setLoading(false)
    }
  }, [])

  // Check session on mount, and again once the server can be reached after a failed check.
  useEffect(() => {
    void refreshSession()
    const retry = () => { if (unreachableRef.current && document.visibilityState !== 'hidden') void refreshSession(true) }
    window.addEventListener('online', retry)
    document.addEventListener('visibilitychange', retry)
    return () => { window.removeEventListener('online', retry); document.removeEventListener('visibilitychange', retry) }
  }, [refreshSession])

  const sendOtp = useCallback(async (email: string) => {
    const result = await authClient.emailOtp.sendVerificationOtp({ email, type: 'sign-in' })
    if (result.error) throw new Error(result.error.message ?? 'Failed to send OTP')
  }, [])

  const signInOtp = useCallback(async (email: string, otp: string) => {
    const result = await authClient.signIn.emailOtp({ email, otp })
    if (result.error) throw new Error(result.error.message ?? 'Invalid code')
    // Flag before the session refresh: the offer mounts as soon as the user is set.
    markOtpSignIn()
    if (!(await refreshSession(true))) {
      consumeOtpSignIn()
      throw new Error('Code accepted, but the browser did not keep the session. Check that cookies are allowed for the API host and that the app and API share a domain.')
    }
  }, [refreshSession])

  const signInPasskey = useCallback(async () => {
    let result: Awaited<ReturnType<typeof authClient.signIn.passkey>> | undefined
    try {
      result = await authClient.signIn.passkey({ autoFill: false })
    } catch (err) {
      // Browser threw NotAllowedError (no credentials / user cancelled)
      if (err instanceof Error && (err.name === 'NotAllowedError' || err.message.toLowerCase().includes('not allowed')))
        throw new Error('NO_PASSKEY')
      throw err
    }
    if (result?.error) {
      const err = result.error as Record<string, unknown>
      // The client words every browser-side failure "Auth cancelled"; the code says what happened.
      const code = typeof err['code'] === 'string' ? err['code'] : undefined
      const status = typeof err['status'] === 'number' ? err['status'] : undefined
      // A server answer (rate limit, disabled passkeys, ...) has its own text; a browser-side failure is told apart by its code.
      if (code && /^(ERROR_|AUTH_CANCELLED$)/.test(code)) {
        console.warn('[passkey] sign-in did not complete:', code)
        const outcome = passkeyCeremonyOutcome({ code })
        throw new Error(outcome.kind === 'cancelled' ? 'NO_PASSKEY' : outcome.message)
      }
      throw new Error(passkeyRequestErrorMessage({ status, code, message: typeof err['message'] === 'string' ? err['message'] : undefined }, 'Passkey sign-in failed'))
    }
    await refreshSession(true)
  }, [refreshSession])

  const registerPasskey = useCallback(async () => {
    // better-auth sends `name` to the browser as the WebAuthn user.name (the
    // account label in the passkey picker), so it must be the account (email),
    // not the device label. The label is stored afterwards via rename.
    const result = await authClient.passkey.addPasskey({ name: user?.email ? stagingLabel(user.email) : undefined })
    if (result?.error) {
      const code = (result.error as PasskeyRequestError).code
      if (code && /^(ERROR_|AUTH_CANCELLED$)/.test(code)) {
        console.warn('[passkey] registration did not complete:', code)
        const outcome = passkeyCeremonyOutcome({ code })
        throw new Error(outcome.kind === 'cancelled' ? 'The passkey was not added: the prompt was cancelled or blocked.' : outcome.message)
      }
      throw new Error(passkeyRequestErrorMessage(result.error as PasskeyRequestError, 'Passkey registration failed'))
    }
    const id = (result?.data as { id?: string } | null | undefined)?.id
    const name = stagingLabel(deviceLabel())
    if (id) {
      // The passkey exists either way; only its list label is at stake.
      const renamed = await authClient.passkey.updatePasskey({ id, name }).catch(() => null)
      if (!renamed || renamed.error) throw new Error('Passkey added, but naming it failed. Click its name to rename it.')
    }
  }, [user?.email])

  const renamePasskey = useCallback(async (id: string, name: string) => {
    const trimmed = name.trim()
    if (!trimmed) throw new Error('Name cannot be empty')
    const result = await authClient.passkey.updatePasskey({ id, name: trimmed })
    if (result?.error) throw new Error(result.error.message ?? 'Failed to rename passkey')
  }, [])

  const updateUser = useCallback(async (data: { name: string }) => {
    const result = await authClient.updateUser(data)
    if (result?.error) throw new Error(result.error.message ?? 'Failed to update profile')
    await refreshSession(true)
  }, [refreshSession])

  const listPasskeys = useCallback(async (): Promise<PasskeyInfo[]> => {
    const result = await authClient.passkey.listUserPasskeys()
    if (result?.error) throw new Error(result.error.message ?? 'Failed to list passkeys')
    return (result.data ?? []).map((p: { id: string; name?: string | null; createdAt?: Date | string | null }) => ({
      id:        p.id,
      name:      p.name ?? null,
      createdAt: p.createdAt ? new Date(p.createdAt) : null,
    }))
  }, [])

  const deletePasskey = useCallback(async (id: string) => {
    const result = await authClient.passkey.deletePasskey({ id })
    if (result?.error) throw new Error(result.error.message ?? 'Failed to delete passkey')
  }, [])

  const requestAccountDeletion = useCallback(async () => {
    const result = await authClient.deleteUser({
      callbackURL: `${window.location.origin}/`,
    })
    if (result?.error) throw new Error(result.error.message ?? 'Failed to request account deletion')
  }, [])

  // One sign-out at a time: a repeated click while the first is still sending
  // unsynced data would run the whole sequence again in parallel.
  const signingOutRef = useRef(false)
  const signOut = useCallback(async () => {
    if (signingOutRef.current) return
    signingOutRef.current = true
    // A code sign-in that never reached the offer must not hand it to the next account.
    consumeOtpSignIn()
    try {
      // Sign-out wipes this browser's copy of the account's data: send what has
      // not reached the server yet, and ask before dropping what still can't be.
      if (!(await flushBeforeSignOut()) && !window.confirm(
        'Some routes, aircraft, waypoints, settings or flight logs in this browser have not reached the cloud yet (no connection?). Signing out deletes them from this browser. Sign out anyway?',
      )) return
      await stopCloudSync()
      // A failed request (offline, server down) must not skip the local wipe
      // below; the server session then simply expires on its own.
      try {
        const res = await authClient.signOut()
        if (res?.error) console.warn('[useAuth] server sign-out failed; signing out locally:', res.error)
      } catch (err) {
        console.warn('[useAuth] server sign-out failed; signing out locally:', err)
      }
      // The local copy of this account's data must not survive into the next
      // sign-in; useSync wipes it once cloud sync has stopped.
      flagWipeOnSignOut()
      await clearApiResponseCaches()
      setUser(null)
    } finally {
      signingOutRef.current = false
    }
  }, [])

  return { user, loading, sendOtp, signInOtp, signInPasskey, registerPasskey, renamePasskey, listPasskeys, deletePasskey, updateUser, requestAccountDeletion, signOut }
}
