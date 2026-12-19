/**
 * useAuth — auth state + passkey / email OTP sign-in / sign-out for React Native.
 *
 * Flow:
 *   1. sendOtp(email)           → server sends a 6-digit code to the inbox
 *   2. verifyOtp(email, code)   → server verifies, returns bearer token
 *                                  kept in secure storage (utils/sessionToken.ts)
 *   3. signOut()                → clears server session + local token
 *
 * Passkeys go through utils/passkeyNative.ts: the better-auth passkey *client*
 * plugin is browser-only (navigator.credentials), so the platform step is
 * done by react-native-passkey against the same server endpoints.
 */

import { useEffect, useState, useCallback, useRef } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { authClient } from '../utils/authClient'
import { getSessionToken, clearSessionToken } from '../utils/sessionToken'
import * as Device from 'expo-device'
import { markOtpSignIn, consumeOtpSignIn } from '@open-vfr/shared/passkeyPrompt'
import { passkeySignIn, passkeyRegister, isPasskeySupported } from '../utils/passkeyNative'
import { clearPendingOtp } from '../utils/pendingOtp'
import { claimLocalData, wipePrivateLocalData } from '../utils/userScope'
import { stopCloudSync } from '../sync/cloudSync'

export type AuthUser = {
  id:    string
  email: string
  name:  string | null
}

export type AuthState =
  | { status: 'loading' }
  | { status: 'unauthenticated' }
  | { status: 'authenticated'; user: AuthUser }

const CACHED_USER_KEY = 'openvfr-cached-user'

async function readCachedUser(): Promise<AuthUser | null> {
  try {
    const raw = await AsyncStorage.getItem(CACHED_USER_KEY)
    // A cached user is only useful together with the bearer token that
    // authHeaders() sends once back online; without one it's stale.
    if (!raw || !(await getSessionToken())) return null
    const u = JSON.parse(raw) as AuthUser
    return u?.id && u?.email ? u : null
  } catch {
    return null
  }
}

/**
 * better-auth's client returns server errors as `{ error }`, but a request
 * that never reaches the server (no network, DNS failure, the 30 s timeout in
 * authClient.ts) REJECTS instead. Callers below only looked at `{ error }`,
 * so such a rejection escaped them, LoginScreen never cleared its busy state
 * (no try/finally) and the user was left on a spinner with no message (seen
 * on the iOS simulator in the screenshot workflow). Turn the rejection into
 * the same `{ error }` shape; LoginScreen.friendlyError maps the message to
 * "No connection ...".
 */
async function settle<T>(call: Promise<T>): Promise<T | { data: null; error: { message: string; status?: number } }> {
  try {
    return await call
  } catch (e) {
    const name = (e as { name?: string } | null)?.name
    const message = name === 'AbortError' || name === 'TimeoutError'
      ? 'Request timed out'
      : (e instanceof Error && e.message) || 'Network request failed'
    return { data: null, error: { message } }
  }
}

/** Label for a newly registered passkey, so the list in Settings says which device it is. */
function deviceLabel(): string | undefined {
  return Device.deviceName || Device.modelName || undefined
}

export function useAuth() {
  const [state, setState] = useState<AuthState>({ status: 'loading' })
  const [error, setError] = useState<string | null>(null)

  // Restore session on mount
  useEffect(() => {
    // Offline start (no signal in flight) must still open the app: when the
    // session check fails for a *network* reason (thrown, or no HTTP status /
    // 5xx), fall back to the last signed-in user. An explicit "no session"
    // or 4xx answer from the server still signs the user out.
    const fallbackOffline = async () => {
      const cached = await readCachedUser()
      if (cached) {
        console.log('[auth] offline, using cached user', cached.email)
        await claimLocalData(cached.id)
        setState({ status: 'authenticated', user: cached })
      } else {
        setState({ status: 'unauthenticated' })
      }
    }
    authClient.getSession()
      .then(async ({ data, error: err }) => {
        if (data?.user) {
          console.log('[auth] restored session for', data.user.email)
          const user = { id: data.user.id, email: data.user.email, name: data.user.name ?? null }
          AsyncStorage.setItem(CACHED_USER_KEY, JSON.stringify(user)).catch(() => {})
          await claimLocalData(user.id)
          setState({ status: 'authenticated', user })
        } else if (err && (!err.status || err.status >= 500)) {
          await fallbackOffline()
        } else {
          console.log('[auth] no session')
          AsyncStorage.removeItem(CACHED_USER_KEY).catch(() => {})
          setState({ status: 'unauthenticated' })
        }
      })
      .catch(async (e) => {
        console.warn('[auth] getSession failed', e)
        await fallbackOffline()
      })
  }, [])

  const sendOtp = useCallback(async (email: string): Promise<boolean> => {
    setError(null)
    console.log('[auth] sendOtp →', email)
    const { error: err } = await settle(authClient.emailOtp.sendVerificationOtp({
      email,
      type: 'sign-in',
    }))
    if (err) {
      console.warn('[auth] sendOtp error', err)
      setError(err.message ?? 'Failed to send code')
      return false
    }
    console.log('[auth] sendOtp ok')
    return true
  }, [])

  const verifyOtp = useCallback(async (email: string, otp: string): Promise<boolean> => {
    setError(null)
    console.log('[auth] verifyOtp →', email)
    // signIn.emailOtp is the correct endpoint for OTP sign-in (not emailOtp.verifyEmail
    // which is for email-verification flows, not sign-in).
    const { data, error: err } = await settle(authClient.signIn.emailOtp({ email, otp }))
    if (err) {
      console.warn('[auth] verifyOtp error', err)
      setError(err.message ?? 'Invalid code')
      return false
    }
    if (data?.user) {
      console.log('[auth] signed in as', data.user.email)
      const user = { id: data.user.id, email: data.user.email, name: data.user.name ?? null }
      await claimLocalData(user.id)
      // Like the passkey sign-in: without it, the next start without a connection (at the airfield) came up
      // signed out until a start with a connection had cached the user.
      await AsyncStorage.setItem(CACHED_USER_KEY, JSON.stringify(user)).catch(() => {})
      markOtpSignIn()
      void clearPendingOtp()
      setState({ status: 'authenticated', user })
    }
    return true
  }, [])

  const signInWithPasskey = useCallback(async (): Promise<boolean> => {
    setError(null)
    console.log('[auth] signInWithPasskey')
    const res = await passkeySignIn()
    if (!res.ok) {
      if (res.cancelled) { console.log('[auth] passkey cancelled'); return false }
      console.warn('[auth] passkey error', res.message)
      setError(res.message)
      return false
    }
    if (res.user) {
      console.log('[auth] signed in via passkey as', res.user.email)
      await claimLocalData(res.user.id)
      await AsyncStorage.setItem(CACHED_USER_KEY, JSON.stringify(res.user)).catch(() => {})
      void clearPendingOtp()
      setState({ status: 'authenticated', user: res.user })
    }
    return true
  }, [])

  // First sign-in has no name (matches web LoginPanel "One last thing" step).
  const updateName = useCallback(async (name: string): Promise<boolean> => {
    setError(null)
    const trimmed = name.trim()
    if (!trimmed) { setError('Enter your name'); return false }
    const { error: err } = await settle(authClient.updateUser({ name: trimmed }))
    if (err) {
      console.warn('[auth] updateName error', err)
      setError(err.message ?? 'Failed to save name')
      return false
    }
    setState((prev) => {
      if (prev.status !== 'authenticated') return prev
      const user = { ...prev.user, name: trimmed }
      AsyncStorage.setItem(CACHED_USER_KEY, JSON.stringify(user)).catch(() => {})
      return { status: 'authenticated', user }
    })
    return true
  }, [])

  // One sign-out at a time (a repeated tap would wipe and stop sync in parallel).
  const signingOutRef = useRef(false)
  const signOut = useCallback(async () => {
    if (signingOutRef.current) return
    signingOutRef.current = true
    try {
      console.log('[auth] signOut')
      // A code sign-in that never reached the offer (signed out before naming the
      // account) must not hand its offer to whoever signs in next.
      consumeOtpSignIn()
      void clearPendingOtp()
      // Offline (or the server failing) must not block signing out locally:
      // a rejected request used to skip everything below, leaving the token
      // and this account's private data on the device.
      const { error: signOutErr } = await settle(authClient.signOut())
      if (signOutErr) console.warn('[auth] server sign-out failed; signing out locally', signOutErr)
      // Clear the manually-captured bearer token too (see authClient.ts's
      // onSuccess hook) -- otherwise a stale token from the just-ended session
      // would keep being sent by authHeaders()-based fetches (traffic, regional
      // NOTAMs, weather-along-route) until overwritten by a future sign-in.
      await clearSessionToken()
      await AsyncStorage.removeItem(CACHED_USER_KEY).catch(() => {})
      // This account's private local data must not survive into the next sign-in.
      await stopCloudSync()
      await wipePrivateLocalData()
      setState({ status: 'unauthenticated' })
    } finally {
      signingOutRef.current = false
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Request permanent account deletion, required by Apple App Review Guideline
  // 5.1.1(v) and Google Play's account-deletion requirement (see apps/api/src
  // /auth.ts deleteUser config). Sends a one-time confirmation link to the
  // user's email -- nothing is deleted until that link is clicked, so this
  // resolves without a passkey/re-auth step even though native has no
  // passkey sign-in of its own.
  const requestAccountDeletion = useCallback(async (): Promise<boolean> => {
    setError(null)
    console.log('[auth] requestAccountDeletion')
    const { error: err } = await settle(authClient.deleteUser())
    if (err) {
      console.warn('[auth] requestAccountDeletion error', err)
      setError(err.message ?? 'Failed to request account deletion')
      return false
    }
    console.log('[auth] account deletion email sent')
    return true
  }, [])

  const email = state.status === 'authenticated' ? state.user.email : undefined
  const registerPasskey = useCallback(async (): Promise<{ ok: boolean; cancelled?: boolean; message?: string }> => {
    setError(null)
    console.log('[auth] registerPasskey')
    const res = await passkeyRegister(deviceLabel(), email)
    if (!res.ok) {
      if (res.cancelled) { console.log('[auth] registerPasskey cancelled'); return { ok: false, cancelled: true } }
      console.warn('[auth] registerPasskey error', res.message)
      setError(res.message)
      return { ok: false, message: res.message }
    }
    console.log('[auth] passkey registered')
    return { ok: true }
  }, [email])

  return { state, error, sendOtp, verifyOtp, signInWithPasskey, registerPasskey, updateName, requestAccountDeletion, signOut, passkeySupported: isPasskeySupported() }
}
