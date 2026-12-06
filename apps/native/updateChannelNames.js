// The update channels the app, the publish scripts and the cleanup know: production (the default every binary is built for),
// staging (the staging server's channel) and `beta`, the old name of staging.
//
// WHY THIS IS A SEPARATE FILE: app.config.js loads ./updateChannels.js, and Expo's fingerprint (the runtime version that decides
// which binaries take an update) covers the files the config loads. Any edit to updateChannels.js, even a comment, gives every
// build a new runtime and needs new store builds. Channel names that only the JavaScript and the scripts use live here, which
// app.config.js does not load.
//
// `beta` stays until every phone has moved to `staging`: a phone that remembers it as its override keeps asking for it until it
// runs code that knows `staging` (src/appUpdates.ts switches it once). Publish to both channels once, then drop `beta` here, in
// the Cloudflare rewrite rule and delete its objects from the bucket.
const { BETA_UPDATE_CHANNEL } = require('./updateChannels')

module.exports = {
  STAGING_UPDATE_CHANNEL: 'staging',
  LEGACY_BETA_UPDATE_CHANNEL: BETA_UPDATE_CHANNEL,
  UPDATE_CHANNELS: ['production', 'staging', BETA_UPDATE_CHANNEL],
}
