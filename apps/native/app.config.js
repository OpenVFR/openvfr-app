// app.config.js -- dynamic Expo config layered on top of app.json.
//
// app.json holds everything generic (bundle IDs, permissions, plugins).
// This file adds the maintainer-/deployment-specific EAS identifiers from
// environment variables so the repo itself stays account-agnostic:
//
//   EAS_PROJECT_ID  -- the EAS project UUID (`eas project:info`, or `eas init`
//                      to create one). Required for `eas build` / `eas update`.
//   EAS_OWNER       -- the Expo account/organisation that owns the project.
//                      Optional; only needed when the logged-in account differs
//                      from the project owner.
//
//   APP_VERSION     -- the version name (X.Y.Z), set by the build workflows from
//                      the release tags (scripts/version.mjs at the repo root).
//                      Unset = app.json's version (local builds). The build
//                      number stays with EAS (remote versioning). Not part of
//                      the update runtime (fingerprint).
//
//   PASSKEY_RP_ID   -- the WebAuthn RP ID domain (the API's
//                      BETTER_AUTH_RP_ID), declared as the iOS associated
//                      domain `webcredentials:<PASSKEY_RP_ID>` so passkeys
//                      work. Defaults to openvfr.org, the maintainers' own
//                      instance; forks set their own.
//
//   EXPO_UPDATES_BASE -- origin of a self-hosted update host (docs/self-hosting.md
//                      "App updates"), e.g. https://updates.example.org. Unset =
//                      updates are off and the app only ever runs the JS bundle
//                      built into the binary (forks, dev builds).
//   EXPO_UPDATES_CODE_SIGNING_CERT -- the update signing certificate: its PEM
//                      text (CI variable), or a path relative to apps/native.
//                      Required when EXPO_UPDATES_BASE is set: the app accepts
//                      signed updates only. Deployment-specific, so never
//                      committed: PEM text is written to the gitignored
//                      UPDATES_CERT_FILE at config time (also inside an
//                      `eas build` copy of the project, which leaves out
//                      gitignored files).
//
// Self-hosters / forks: run `eas init` in apps/native, then export the
// variables above (locally in your shell or `.env`, in CI as secrets/vars).
// Plain `expo start` / `expo run:*` work without any being set.

const fs = require('fs')
const path = require('path')
const appJson = require('./app.json')
const { UPDATE_NO_CACHE_HEADERS, UPDATE_CHANNEL_HEADER, DEFAULT_UPDATE_CHANNEL, CODE_SIGNING_KEY_ID, CODE_SIGNING_ALG } = require('./updateChannels')

// Optional tile host key (EXPO_PUBLIC_TILE_KEY, src/config.ts). The app ignores a malformed one with only a console warning,
// i.e. a release build would run keyless and every tile request would get 403: fail the build instead. Same pattern as
// parseTileKey in packages/shared/src/tileKey.ts (16-128 characters of A-Z a-z 0-9 _ -; the app trims the value first).
const tileKey = (process.env.EXPO_PUBLIC_TILE_KEY || '').trim()
if (tileKey && !/^[A-Za-z0-9_-]{16,128}$/.test(tileKey)) {
  throw new Error(`EXPO_PUBLIC_TILE_KEY is malformed (${tileKey.length} characters): it must be 16-128 characters of A-Z a-z 0-9 _ -`)
}

const UPDATES_CERT_FILE = '.updates-certificate.pem'

// The certificate path for the config (expo-updates reads it relative to
// apps/native). PEM text is written to UPDATES_CERT_FILE, only when it changed.
function codeSigningCertPath(value) {
  if (!value) throw new Error('EXPO_UPDATES_BASE is set but EXPO_UPDATES_CODE_SIGNING_CERT is not: updates must be signed')
  if (value.startsWith('-----BEGIN CERTIFICATE-----')) {
    // Some env stores keep newlines as literal \n.
    const pem = value.replace(/\\n/g, '\n').replace(/\r\n/g, '\n').trim() + '\n'
    const file = path.join(__dirname, UPDATES_CERT_FILE)
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== pem) fs.writeFileSync(file, pem)
    return UPDATES_CERT_FILE
  }
  if (path.isAbsolute(value)) throw new Error('EXPO_UPDATES_CODE_SIGNING_CERT: use PEM text or a path relative to apps/native')
  if (!fs.existsSync(path.join(__dirname, value))) throw new Error(`EXPO_UPDATES_CODE_SIGNING_CERT: ${value} not found`)
  return value
}

// Self-hosted updates (expo-updates, Expo Updates protocol v1). Only signed
// updates are accepted, and each binary only takes updates built for its exact
// native setup (fingerprint runtime version), see docs/self-hosting.md.
function updatesConfig() {
  const base = (process.env.EXPO_UPDATES_BASE || '').trim().replace(/\/+$/, '')
  if (!base) return { updates: { enabled: false } }
  if (!/^https:\/\//.test(base)) throw new Error(`EXPO_UPDATES_BASE must be an https:// origin (got ${base})`)
  const certPath = codeSigningCertPath((process.env.EXPO_UPDATES_CODE_SIGNING_CERT || '').trim())
  return {
    runtimeVersion: { policy: 'fingerprint' },
    updates: {
      enabled: true,
      url: `${base}/manifest`,
      // Check once per cold start, never wait for it: the app starts with what it
      // has, a new update is used from the next cold start.
      checkAutomatically: 'ON_LOAD',
      fallbackToCacheTimeout: 0,
      // Every store binary is built for the default channel; testers switch at
      // runtime (src/appUpdates.ts). The key must be declared here for that.
      requestHeaders: { ...UPDATE_NO_CACHE_HEADERS, [UPDATE_CHANNEL_HEADER]: DEFAULT_UPDATE_CHANNEL },
      codeSigningCertificate: certPath,
      codeSigningMetadata: { keyid: CODE_SIGNING_KEY_ID, alg: CODE_SIGNING_ALG },
    },
  }
}

const appVersion = (process.env.APP_VERSION || '').trim()
if (appVersion && !/^\d+\.\d+\.\d+$/.test(appVersion)) throw new Error(`APP_VERSION must be X.Y.Z (got ${appVersion})`)

module.exports = ({ config }) => {
  const base = { ...appJson.expo, ...config, ...(appVersion ? { version: appVersion } : {}) }
  const projectId = process.env.EAS_PROJECT_ID
  const owner     = process.env.EAS_OWNER
  const rpId      = (process.env.PASSKEY_RP_ID || '').trim() || 'openvfr.org'

  return {
    ...base,
    ...(owner ? { owner } : {}),
    ...updatesConfig(),
    ios: {
      ...(base.ios ?? {}),
      associatedDomains: [`webcredentials:${rpId}`],
    },
    extra: {
      ...(base.extra ?? {}),
      ...(projectId ? { eas: { ...(base.extra?.eas ?? {}), projectId } } : {}),
    },
  }
}
