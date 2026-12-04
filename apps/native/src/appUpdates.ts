/**
 * Self-hosted app updates (expo-updates): which channel this install follows,
 * and what to show as the running app code.
 *
 * The channel follows the backend environment (src/environment.ts): the
 * second ("staging") backend gets the beta channel, the default backend the
 * channel built into the binary. Beta app code is written against the staging
 * api, so the two are switched together and take effect at the same restart.
 *
 * How a switch behaves (expo-updates 58, tested on Android):
 *  - Downloaded updates are kept per channel; the launcher only starts updates
 *    fetched with the current channel, or the bundle built into the binary.
 *  - Under the beta override the built-in bundle counts as the default
 *    channel's, so with no beta update on the device yet the first cold start
 *    after switching waits for the beta download (offline: it gives up at once
 *    and starts the built-in bundle). Publish a beta update for every runtime
 *    testers have, or each of their cold starts does that wait.
 *  - Back to the default channel: its last update (or the built-in bundle)
 *    runs from the next cold start, no download needed.
 * Nothing here polls or reloads: the only update check is the one
 * expo-updates makes at cold start.
 *
 * No-op in builds without updates (EXPO_UPDATES_BASE unset, dev builds).
 */
import * as Updates from 'expo-updates'
import { UPDATE_CHANNEL_HEADER, BETA_UPDATE_CHANNEL } from '../updateChannels'
import type { AppEnvironmentId } from '@open-vfr/shared/appEnvironment'

type ChannelChoice = 'beta' | 'built-in'

const choiceFor = (env: AppEnvironmentId): ChannelChoice => (env === 'staging' ? 'beta' : 'built-in')

// The header override in effect for the next update check (Updates.channel is
// the value this process started with and does not change).
let applied: ChannelChoice = Updates.channel === BETA_UPDATE_CHANNEL ? 'beta' : 'built-in'

/**
 * Make the next update check use the channel for `env`. Called at startup and
 * after every environment switch; a call without a change does nothing.
 */
export function applyUpdateChannel(env: AppEnvironmentId): void {
  if (!Updates.isEnabled) return
  const want = choiceFor(env)
  if (want === applied) return
  try {
    // null = back to the request headers built into the binary.
    Updates.setUpdateRequestHeadersOverride(want === 'beta' ? { [UPDATE_CHANNEL_HEADER]: BETA_UPDATE_CHANNEL } : null)
    applied = want
  } catch (e) {
    // Dev clients refuse overrides; they load JS from Metro anyway.
    console.warn('[appUpdates] could not switch update channel:', e)
  }
}

/**
 * The app code this process runs, for the version line and bug reports:
 * null without updates, "built-in" for the binary's own bundle, otherwise the
 * short update id and its date, plus the channel when it is not the default.
 */
export function runningUpdateLabel(): string | null {
  if (!Updates.isEnabled) return null
  const channel = Updates.channel === BETA_UPDATE_CHANNEL ? ' (beta)' : ''
  if (Updates.isEmbeddedLaunch || !Updates.updateId) return `built-in${channel}`
  const date = Updates.createdAt ? Updates.createdAt.toISOString().slice(0, 10) : '?'
  return `${Updates.updateId.slice(0, 8)} · ${date}${channel}`
}
