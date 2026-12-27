/**
 * LoginScreen — passkey (primary) + email OTP (fallback).
 *
 * Passkey flow  (preferred — uses platform biometrics / device PIN):
 *   signInWithPasskey()  →  platform authenticator sheet  →  signed in
 *
 * Email OTP flow (fallback for devices without a passkey registered):
 *   Step 1: enter email → tap "Send code"
 *   Step 2: enter 6-digit code → tap "Sign in"
 *   After first OTP sign-in the user can register a passkey from Settings.
 */

import React, { useEffect, useState } from 'react'
import {
  View, Text, TextInput, TouchableOpacity, StyleSheet, Image, ScrollView,
  ActivityIndicator, Keyboard, Platform, useWindowDimensions, Linking,
} from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { AppIcon } from '../components/AppIcon'
import { SponsorLogo } from '../components/SponsorLogo'
import { useContentInsets } from '../hooks/useContentInsets'
import { SPONSOR } from '@open-vfr/shared/sponsor'
import { WEB_APP, SYNCED_DATA } from '@open-vfr/shared/appAvailability'
import { shouldAutoSubmitOtp } from '@open-vfr/shared/otpAutoSubmit'
import { useAuthContext } from '../context/AuthContext'
import { SITE_BASE } from '../config'
import { ACTIVE_ENVIRONMENT, appEnvironmentLabel } from '../environment'
import { useEnvironmentSwitch, useNextEnvironment, promptRestart } from '../components/EnvironmentSwitch'
import { theme, useScaledTheme, useThemedStyles, type ScaledTheme } from '../styles/theme'

// The code step survives the OS killing the app while the pilot is in the mail
// app: email + send time are kept for as long as the emailed code is valid
// (API expiresIn = 600 s), so the code in the mail still works after a restart.
import { PENDING_OTP_KEY, PENDING_OTP_TTL_MS, clearPendingOtp } from '../utils/pendingOtp'

/** Map raw auth/network errors to short, actionable text. null = stay silent. */
function friendlyError(raw: string | null): string | null {
  if (!raw) return null
  const m = raw.toLowerCase()
  if (/cancel|abort|dismiss|not allowed/.test(m)) return null
  if (/network|fetch failed|unable to resolve|timed? ?out|offline/.test(m))
    return 'No connection. Check your internet and try again.'
  // Before the generic /invalid/: the server's "Invalid email" is about the
  // address, not the code.
  if (/invalid email/.test(m)) return 'That does not look like an email address. Check it and try again.'
  if (/invalid|incorrect|expired/.test(m)) return 'That code is invalid or has expired. Request a new one.'
  if (/too many|rate/.test(m)) return 'Too many attempts. Wait a minute and try again.'
  // Server-side verify failures. Must come before the generic "not found" below,
  // which says "no passkey on this device" -- wrong when a passkey WAS used
  // (e.g. from another phone via the QR code) and the server rejected it.
  if (/challenge not found/.test(m)) return 'Passkey sign-in took too long or was interrupted. Try again.'
  if (/^passkey not found/.test(m)) return 'That passkey is not registered with OpenVFR. Continue with email, then add one in Settings.'
  if (/authentication failed/.test(m)) return 'Passkey sign-in failed. Try again or use an email code.'
  if (/no (passkey|credential)|not found|no_passkey/.test(m))
    return 'No passkey found on this device. Continue with email, then add one in Settings.'
  if (/passkey|credential|webauthn/.test(m))
    return 'Passkey sign-in failed. Use an email code instead.'
  return raw
}

/**
 * Height of the on-screen keyboard (0 when hidden). Tracked by hand instead of
 * relying on KeyboardAvoidingView / adjustResize: Android is edge-to-edge, where
 * the window no longer resizes for the keyboard, so 'height' avoiding silently
 * does nothing and the keyboard covers the inputs and the send button.
 */
function useKeyboardHeight(): number {
  const [kb, setKb] = useState(0)
  useEffect(() => {
    const ios = Platform.OS === 'ios'
    const show = Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', (e) => setKb(e.endCoordinates.height))
    const hide = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => setKb(0))
    return () => { show.remove(); hide.remove() }
  }, [])
  return kb
}

/** Open a link; a device with nothing to open it just ignores the tap instead of an unhandled rejection. */
function openLink(url: string): void {
  Linking.openURL(url).catch(() => {})
}

export function LoginScreen() {
  const styles = useThemedStyles(makeStyles)
  const insets                           = useContentInsets()
  const scaledTheme                      = useScaledTheme()
  const { width, height }                = useWindowDimensions()
  // The form and footer keep their natural (theme-scaled) size, scrolling only when too tall (large system font); and
  // the brand area above them takes whatever height is left (flex: 1). The
  // logo is sized to that measured area, so the screen always fits -- with or
  // without the keyboard -- and a short area just gets a smaller logo (hidden only below 24px).
  const kbHeight                         = useKeyboardHeight()
  const keyboardOpen                     = kbHeight > 0
  const [brandH, setBrandH]              = useState(0)
  const titleBlockH = scaledTheme.text2xl * 1.4 + scaledTheme.space3
    + (keyboardOpen ? 0 : scaledTheme.textSm * 1.4 + scaledTheme.space2)
  const logoFit  = Math.floor(Math.min(width * 0.6, 320, brandH - titleBlockH))
  const logoSize = logoFit >= 24 ? logoFit : 0
  // Short area (small phone + keyboard): hide the title too instead of showing it clipped.
  const showTitle = brandH === 0 || brandH >= scaledTheme.text2xl * 1.4
  const { state, sendOtp, verifyOtp, signInWithPasskey, updateName, passkeySupported, error } = useAuthContext()
  const needsName                        = state.status === 'authenticated' && !state.user.name
  const [name, setName]                  = useState('')
  const [email, setEmail]                = useState('')
  const [otp, setOtp]                    = useState('')
  const [step, setStep]                  = useState<'choose' | 'otp'>('choose')
  const [busy, setBusy]                  = useState(false)

  const shownError = friendlyError(error)
  const normalizedEmail = email.trim().toLowerCase()

  useEffect(() => {
    let alive = true
    AsyncStorage.getItem(PENDING_OTP_KEY).then((raw) => {
      if (!alive || !raw) return
      let p: { email?: string; sentAt?: number } = {}
      try { p = JSON.parse(raw) as typeof p } catch { /* corrupt: dropped below */ }
      if (p.email && p.sentAt && Date.now() - p.sentAt < PENDING_OTP_TTL_MS) {
        setEmail(p.email)
        setStep('otp')
      } else {
        void AsyncStorage.removeItem(PENDING_OTP_KEY)
      }
    }).catch(() => { /* start at the email step */ })
    return () => { alive = false }
  }, [])
  // Any successful sign-in (code, passkey, restored session) ends the pending code step.
  useEffect(() => {
    if (state.status === 'authenticated') void clearPendingOtp()
  }, [state.status])
  const leaveOtpStep = () => {
    setStep('choose'); setOtp('')
    void clearPendingOtp()
  }

  // Hidden server picker (production / staging, environment.ts): tap the logo
  // 7 times. While a saved switch waits for the app restart, sign-in is
  // blocked: it would still go to the old server.
  const { available: envSwitchAvailable, openPicker, requestSwitch } = useEnvironmentSwitch()
  const nextEnv = useNextEnvironment()
  const restartPending = nextEnv !== ACTIVE_ENVIRONMENT
  const logoTaps = React.useRef(0)
  const onLogoTap = () => {
    if (!envSwitchAvailable) return
    logoTaps.current += 1
    if (logoTaps.current >= 7) { logoTaps.current = 0; openPicker() }
  }

  // try/finally: a rejected auth call must never leave the screen on its
  // spinner with every button disabled (useAuth settles the known rejections,
  // this guards the rest).
  const handlePasskey = async () => {
    setBusy(true)
    try { await signInWithPasskey() } finally { setBusy(false) }
  }

  const handleSendOtp = async () => {
    if (!email.trim()) return
    setBusy(true)
    let ok = false
    try { ok = await sendOtp(normalizedEmail) } finally { setBusy(false) }
    if (ok) {
      setStep('otp')
      AsyncStorage.setItem(PENDING_OTP_KEY, JSON.stringify({ email: normalizedEmail, sentAt: Date.now() })).catch(() => {})
    }
  }

  const handleSaveName = async () => {
    if (!name.trim()) return
    setBusy(true)
    try { await updateName(name) } finally { setBusy(false) }
  }

  const handleVerifyOtp = async (code: string = otp.trim()) => {
    if (!code) return
    setBusy(true)
    try { await verifyOtp(normalizedEmail, code) } finally { setBusy(false) }
  }

  // Auto sign-in only when autofill/paste fills exactly 6 digits in one go;
  // typed digits never submit (the app-review code is longer than 6).
  const onOtpChange = (text: string) => {
    const digits = text.replace(/\D/g, '')
    setOtp(digits)
    if (!busy && shouldAutoSubmitOtp(otp, digits)) void handleVerifyOtp(digits)
  }

  return (
    <View style={[styles.container, { paddingTop: insets.top, paddingBottom: kbHeight, paddingLeft: insets.left, paddingRight: insets.right }]}>
      <View style={[styles.body, { paddingBottom: (keyboardOpen ? 0 : insets.bottom) + scaledTheme.space4 }]}>
      <View style={styles.brand} onLayout={(e) => setBrandH(e.nativeEvent.layout.height)}>
        {logoSize > 0 && (
          <TouchableOpacity activeOpacity={1} onPress={onLogoTap} accessible={false} testID="login-logo">
            <Image
              source={require('../../assets/icon.png')}
              style={[styles.logoImg, { width: logoSize, height: logoSize, borderRadius: logoSize / 2 }]}
            />
          </TouchableOpacity>
        )}
        {showTitle && <Text style={styles.logo}><Text style={styles.logoOpen}>Open</Text>VFR</Text>}
        {showTitle && !keyboardOpen && (
          <Text style={styles.subtitle} numberOfLines={1} adjustsFontSizeToFit>Open-Source VFR Flight Planning & Navigation</Text>
        )}
      </View>
      <ScrollView style={styles.formScroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
      <View style={styles.card}>

        {restartPending && (
          <>
            <Text style={styles.label} testID="login-restart-pending">
              Switching to {appEnvironmentLabel(nextEnv)}: close OpenVFR completely and open it again, then sign in.
            </Text>
            <TouchableOpacity style={styles.btn} onPress={() => promptRestart(nextEnv)}>
              <Text style={styles.btnText}>How to restart</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.backBtn} onPress={() => requestSwitch(ACTIVE_ENVIRONMENT)}>
              <Text style={styles.backBtnText}>Stay on {appEnvironmentLabel(ACTIVE_ENVIRONMENT)}</Text>
            </TouchableOpacity>
          </>
        )}

        {!restartPending && needsName && (
          <>
            <Text style={styles.label}>One last thing: what should we call you?</Text>
            <TextInput
              style={styles.input}
              testID="login-name"
              value={name}
              onChangeText={setName}
              placeholder="Firstname Lastname"
              accessibilityLabel="Your name"
              placeholderTextColor={theme.textFaint}
              autoCapitalize="words"
              autoComplete="name"
              textContentType="name"
              autoFocus
              returnKeyType="done"
              onSubmitEditing={handleSaveName}
            />
            <TouchableOpacity
              style={[styles.btn, (busy || !name.trim()) && styles.btnDisabled]}
              testID="login-save-name"
              onPress={handleSaveName}
              disabled={busy || !name.trim()}
            >
              <Text style={styles.btnText}>Continue</Text>
            </TouchableOpacity>
          </>
        )}

        {!restartPending && !needsName && step === 'choose' && (
          <>
            {/* ── Passkey first: one tap, no typing (hidden when the OS has no passkey support) ── */}
            {passkeySupported && (<>
            <TouchableOpacity
              style={[styles.btn, styles.btnSecondary, busy && styles.btnDisabled]}
              testID="login-passkey"
              accessibilityRole="button"
              accessibilityLabel="Sign in with passkey"
              onPress={handlePasskey}
              disabled={busy}
            >
              <View style={styles.btnRow}>
                <AppIcon name="key" size={22} color={theme.accentBlue} />
                <Text style={styles.btnText} numberOfLines={1} adjustsFontSizeToFit>Sign in with passkey</Text>
              </View>
            </TouchableOpacity>
            <Text style={styles.orText}>or get a code by email</Text>
            </>)}

            {/* ── Email OTP: field with a send arrow ───────────────── */}
            <View style={styles.emailRow}>
              <TextInput
                style={[styles.input, styles.emailInput]}
                testID="login-email"
                value={email}
                onChangeText={setEmail}
                placeholder="Email address"
                accessibilityLabel="Email address"
                placeholderTextColor={theme.textFaint}
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="email"
                textContentType="emailAddress"
                returnKeyType="send"
                onSubmitEditing={handleSendOtp}
                // Both inputs: a focus selects the old value so typing replaces
                // it, and iOS shows its clear button. Besides the UX, the store
                // screenshot flow (apps/native/.maestro/login.yaml) relies on the
                // clear button: its erase command only deletes backwards from
                // the caret, which a tap into the field puts mid-text.
                selectTextOnFocus
                clearButtonMode="while-editing"
              />
              <TouchableOpacity
                style={[styles.sendBtn, (busy || !email.trim()) && styles.btnDisabled]}
                testID="login-send-otp"
                accessibilityRole="button"
                accessibilityLabel="Send sign-in code"
                onPress={handleSendOtp}
                disabled={busy || !email.trim()}
              >
                <AppIcon name="arrowRight" size={24} color="#fff" />
              </TouchableOpacity>
            </View>
          </>
        )}

        {!restartPending && !needsName && step === 'otp' && (
          <>
            <Text style={styles.label}>OTP code sent, check your email.</Text>
            <TextInput
              style={[styles.input, styles.otpInput]}
              testID="login-otp"
              value={otp}
              onChangeText={onOtpChange}
              placeholder="000000"
              placeholderTextColor={theme.textFaint}
              keyboardType="number-pad"
              autoComplete="one-time-code"
              textContentType="oneTimeCode"
              // Not 6: the fixed app-review test OTP (apps/api/src/auth.ts,
              // APP_REVIEW_TEST_OTP) is >= 10 digits and would be truncated,
              // locking store reviewers (and the screenshot CI) out.
              maxLength={32}
              autoFocus
              returnKeyType="done"
              onSubmitEditing={() => handleVerifyOtp()}
              selectTextOnFocus
              clearButtonMode="while-editing"
            />
            <TouchableOpacity
              style={[styles.btn, (busy || !otp.trim()) && styles.btnDisabled]}
              testID="login-verify-otp"
              onPress={() => handleVerifyOtp()}
              disabled={busy || !otp.trim()}
            >
              <Text style={styles.btnText}>Sign in</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.backBtn, busy && styles.btnDisabled]}
              disabled={busy}
              onPress={leaveOtpStep}
            >
              <Text style={styles.backBtnText}>← Use a different email</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.backBtn, busy && styles.btnDisabled]} onPress={handleSendOtp} disabled={busy}>
              <Text style={styles.backBtnText}>Resend code</Text>
            </TouchableOpacity>
          </>
        )}

        {busy && <ActivityIndicator color={theme.textMuted} testID="login-progress" />}

        {shownError && <Text style={styles.error} testID="login-error">{shownError}</Text>}
        {shownError && error && shownError !== error && /passkey|credential|challenge|authentication/i.test(error) && (
          <Text style={styles.errorDetail} testID="login-error-detail" selectable>Details: {error}</Text>
        )}

      </View>
      {/* Hidden while the keyboard is up: the form needs the room, the credit and legal links return with the keyboard closed. */}
      {!keyboardOpen && (
        <View style={styles.footer}>
          <Text style={styles.webHint} onPress={() => openLink(WEB_APP.url)} accessibilityRole="link">
            Also on the web at <Text style={styles.webHintLink}>{WEB_APP.host}</Text>. Your {SYNCED_DATA} are the same everywhere you sign in.
          </Text>
          <TouchableOpacity style={styles.sponsorRow} onPress={() => openLink(SPONSOR.url)} accessibilityRole="link" accessibilityLabel={`Supported by ${SPONSOR.name}`}>
            <SponsorLogo size={theme.textXs * 2} />
            <Text style={styles.sponsorText}>
              Supported by <Text style={styles.sponsorName}>{SPONSOR.name}</Text> {'\u203a'}
            </Text>
          </TouchableOpacity>
          {!!SITE_BASE && (
          <View style={styles.footerLinks}>
            <Text style={styles.footerLink} onPress={() => openLink(`${SITE_BASE}/privacy`)}>
              Privacy
            </Text>
            <Text style={styles.footerDot}>·</Text>
            <Text style={styles.footerLink} onPress={() => openLink(`${SITE_BASE}/terms`)}>
              Terms & Disclaimer
            </Text>
          </View>
          )}
        </View>
      )}
      </ScrollView>
      </View>
    </View>
  )
}

function makeStyles(theme: ScaledTheme) {
 return {
  container: {
    flex:            1,
    backgroundColor: theme.surfaceBase,
  },
  body: {
    flex:            1,
    padding:         theme.space4,
  },
  // Takes all height the form and footer don't need; the logo is sized to it.
  brand: {
    flex:            1,
    justifyContent:  'center',
    alignItems:      'center',
    overflow:        'hidden',
  },
  formScroll: { flexGrow: 0, flexShrink: 1 },
  card: {
    gap:             theme.space3,
    width:           '100%',
    maxWidth:        480,
    alignSelf:       'center',
  },
  logoImg: {
    alignSelf:    'center',
    marginBottom: theme.space3,
  },
  logo: {
    color:      theme.textPrimary,
    fontSize:   theme.text2xl,
    fontWeight: '700',
    textAlign:  'center',
  },
  logoOpen: {
    color: theme.accentBlueBright,
  },
  subtitle: {
    color:        theme.textMuted,
    fontSize:     theme.textSm,
    textAlign:    'center',
    marginBottom: theme.space2,
  },
  label: {
    color:     theme.textSecondary,
    fontSize:  theme.textSm,
    textAlign: 'center',
  },
  input: {
    backgroundColor:   theme.surfaceOverlay,
    borderWidth:       1,
    borderColor:       theme.borderDefault,
    borderRadius:      theme.radiusMd,
    paddingHorizontal: theme.space3,
    paddingVertical:   theme.space3,
    color:             theme.textPrimary,
    fontSize:          theme.textSm,
  },
  emailRow: {
    flexDirection: 'row',
    alignItems:    'stretch',
    gap:           theme.space2,
  },
  emailInput: {
    flex:            1,
    minHeight:       48,
    paddingVertical: theme.space2,
  },
  sendBtn: {
    backgroundColor: theme.accentBlue,
    borderRadius:    theme.radiusMd,
    minWidth:        48,
    alignItems:      'center',
    justifyContent:  'center',
  },
  orText: {
    color:     theme.textFaint,
    fontSize:  theme.textXs,
    textAlign: 'center',
  },
  otpInput: {
    textAlign:    'center',
    fontSize:     theme.textXl,
    letterSpacing: 8,
    fontWeight:   '700',
  },
  btn: {
    backgroundColor: theme.accentBlue,
    borderRadius:    theme.radiusMd,
    paddingVertical: theme.space2,
    paddingHorizontal: theme.space3,
    minHeight:       44,
    justifyContent:  'center',
    alignItems:      'center',
  },
  btnSecondary: {
    backgroundColor: theme.surfaceOverlay,
    borderWidth:     2,
    borderColor:     theme.accentBlue,
  },
  btnRow: {
    flexDirection: 'row',
    alignItems:    'center',
    gap:           theme.space2,
    maxWidth:      '100%',
  },
  btnDisabled: {
    opacity: 0.6,
  },
  btnText: {
    flexShrink: 1,
    color:      '#fff',
    fontSize:   theme.textSm,
    fontWeight: '600',
  },
  backBtn: {
    alignItems: 'center',
    padding:    theme.space2,
  },
  backBtnText: {
    color:    theme.textMuted,
    fontSize: theme.textSm,
  },
  error: {
    color:     theme.statusDanger,
    fontSize:  theme.textSm,
    textAlign: 'center',
  },
  errorDetail: {
    color:     theme.textFaint,
    fontSize:  theme.textXs,
    textAlign: 'center',
  },
  footer: {
    alignItems: 'center',
    gap:        theme.space1,
    marginTop:  theme.space3,
  },
  footerLinks: {
    flexDirection:  'row',
    justifyContent: 'center',
    alignItems:     'center',
    gap:            theme.space2,
  },
  sponsorRow: {
    flexDirection: 'row',
    alignItems:    'center',
    gap:           theme.space2,
    padding:       theme.space1,
  },
  webHint: {
    color:     theme.textFaint,
    fontSize:  theme.textXs,
    textAlign: 'center',
  },
  webHintLink: { color: theme.accentBlue },
  sponsorText: {
    color:    theme.textSecondary,
    fontSize: theme.textXs,
  },
  sponsorName: {
    color:      SPONSOR.color,
    fontWeight: '600',
  },
  footerLink: {
    color:              theme.textMuted,
    fontSize:           theme.textXs,
    textDecorationLine: 'underline',
    padding:            theme.space1,
  },
  footerDot: {
    color:    theme.textFaint,
    fontSize: theme.textXs,
  },
} as const
}
