// The update channels the app, the publish scripts and the cleanup know: production (the default every binary is built for) and
// staging (the staging server's channel; called `beta` until 2026-12-06).
//
// WHY THIS IS A SEPARATE FILE: app.config.js loads ./updateChannels.js, and Expo's fingerprint (the runtime version that decides
// which binaries take an update) covers the files the config loads. Any edit to updateChannels.js, even a comment, gives every
// build a new runtime and needs new store builds. Channel names that only the JavaScript and the scripts use live here, which
// app.config.js does not load. (updateChannels.js still exports the old BETA_UPDATE_CHANNEL for that reason; nothing uses it.)
module.exports = {
  STAGING_UPDATE_CHANNEL: 'staging',
  UPDATE_CHANNELS: ['production', 'staging'],
}
