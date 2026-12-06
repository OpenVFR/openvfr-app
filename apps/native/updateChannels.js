// App update constants shared by app.config.js (build), scripts/updates/
// (publish) and src/appUpdates.ts (runtime switch): channel names and the
// code signing key id + algorithm (build and publish must agree, or every
// client rejects every update). Plain CommonJS so Node can require it
// without a build step.
//
// A channel is one request header the update host routes on
// (docs/self-hosting.md "App updates"). Every store binary is built for
// DEFAULT_UPDATE_CHANNEL; a tester on the second (staging) backend switches to
// STAGING_UPDATE_CHANNEL at runtime.

// The update check goes through an OkHttp client with a disk cache (Android) that keys on the URL: /manifest is one entry for every
// channel. A 404 cached while the phone was on a channel with no update (production, before its first publish) came back as a
// 304 after the switch to the second channel, so the phone never saw its update. This request header makes the client neither read nor store
// the manifest response. It is part of the build's request headers, so a channel switch has to send it too (appUpdates.ts).
const NO_CACHE_HEADER = { 'cache-control': 'no-store' }

module.exports = {
  UPDATE_NO_CACHE_HEADERS: NO_CACHE_HEADER,
  UPDATE_CHANNEL_HEADER: 'expo-channel-name',
  DEFAULT_UPDATE_CHANNEL: 'production',
  STAGING_UPDATE_CHANNEL: 'staging',
  // The staging channel's old name (until 2026-12-06). Phones that still remember it as their override keep asking for it
  // until they run code that knows `staging`; publish to both once, then drop this line and the rewrite rule's value.
  LEGACY_BETA_UPDATE_CHANNEL: 'beta',
  UPDATE_CHANNELS: ['production', 'staging', 'beta'],
  CODE_SIGNING_KEY_ID: 'main',
  CODE_SIGNING_ALG: 'rsa-v1_5-sha256',
}
