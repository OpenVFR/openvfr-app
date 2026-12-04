// Update channel names, shared by app.config.js (build), scripts/updates/
// (publish) and src/appUpdates.ts (runtime switch). Plain CommonJS so Node
// can require it without a build step.
//
// A channel is one request header the update host routes on
// (docs/self-hosting.md "App updates"). Every store binary is built for
// DEFAULT_UPDATE_CHANNEL; a tester on the second backend switches to
// BETA_UPDATE_CHANNEL at runtime.

module.exports = {
  UPDATE_CHANNEL_HEADER: 'expo-channel-name',
  DEFAULT_UPDATE_CHANNEL: 'production',
  BETA_UPDATE_CHANNEL: 'beta',
  UPDATE_CHANNELS: ['production', 'beta'],
}
