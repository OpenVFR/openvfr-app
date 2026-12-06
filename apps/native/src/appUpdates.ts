/**
 * Self-hosted app updates (expo-updates): which channel this install follows,
 * and what to show as the running app code.
 *
 * The channel follows the backend environment (src/environment.ts): the
 * second ("staging") backend gets the staging channel, the default backend the
 * channel built into the binary. Staging app code is written against the staging
 * api, so the two are switched together and take effect at the same restart.
 *
 * How a switch behaves (expo-updates 58, tested on Android):
 *  - Downloaded updates are kept per channel; the launcher only starts updates
 *    fetched with the current channel, or the bundle built into the binary.
 *  - Under the staging override the built-in bundle counts as the default
 *    channel's, so with no staging update on the device yet the first cold start
 *    after switching waits for the staging download (offline: it gives up at once
 *    and starts the built-in bundle). Publish a staging update for every runtime
 *    testers have, or each of their cold starts does that wait.
 *  - Back to the default channel: its last update (or the built-in bundle)
 *    runs from the next cold start, no download needed.
 * By default the only update check is the one expo-updates makes at cold
 * start, and a new update is used from the next cold start.
 * components/AppUpdateGate.tsx adds a check on return to the foreground after
 * an hour or more, and restarts into urgent updates at a safe moment (never in
 * flight), using isUrgentUpdate and PROCESS_STARTED_AT from here. No polling.
 *
 * No-op in builds without updates (EXPO_UPDATES_BASE unset, dev builds).
 */
import * as Updates from 'expo-updates'
import * as Application from 'expo-application'
import { UPDATE_CHANNEL_HEADER, UPDATE_NO_CACHE_HEADERS, DEFAULT_UPDATE_CHANNEL } from '../updateChannels'
import { STAGING_UPDATE_CHANNEL, LEGACY_BETA_UPDATE_CHANNEL } from '../updateChannelNames'
import type { AppEnvironmentId } from '@open-vfr/shared/appEnvironment'

/** When this JS process started (module load, before the first render). */
export const PROCESS_STARTED_AT = Date.now()

/**
 * An update to apply at the next safe moment instead of the next cold start
 * (components/AppUpdateGate.tsx): published with --urgent
 * (extra.openvfr.urgent in the signed manifest), or a roll back to the
 * built-in bundle (always urgent: the update it replaces was bad).
 */
export function isUrgentUpdate(update: Updates.UpdateInfo | undefined): boolean {
  if (!update) return false
  if (update.type === Updates.UpdateInfoType.ROLLBACK) return true
  const extra = (update.manifest as { extra?: { openvfr?: { urgent?: unknown } } } | undefined)?.extra
  return extra?.openvfr?.urgent === true
}

const channelFor = (env: AppEnvironmentId): string => (env === 'staging' ? STAGING_UPDATE_CHANNEL : DEFAULT_UPDATE_CHANNEL)

/** The staging channel, under its current name or the old one (a phone that still remembers `beta` as its override). */
const isStagingChannel = (c: string | null | undefined): boolean => c === STAGING_UPDATE_CHANNEL || c === LEGACY_BETA_UPDATE_CHANNEL

// The channel the next update check asks for (Updates.channel is the value this
// process started with and does not change).
let applied: string = Updates.channel ?? DEFAULT_UPDATE_CHANNEL

/**
 * Make the next update check use the channel for `env`. Called at startup and
 * after every environment switch; a call without a change does nothing.
 */
export function applyUpdateChannel(env: AppEnvironmentId): void {
  if (!Updates.isEnabled) return
  const want = channelFor(env)
  if (want === applied) return   // a remembered `beta` is not `staging`: it is switched once, to the new name
  try {
    // null = back to the request headers built into the binary.
    // The override replaces the whole header map: keep the no-cache header in it.
    Updates.setUpdateRequestHeadersOverride(want === DEFAULT_UPDATE_CHANNEL ? null : { ...UPDATE_NO_CACHE_HEADERS, [UPDATE_CHANNEL_HEADER]: want })
    applied = want
  } catch (e) {
    // Dev clients refuse overrides; they load JS from Metro anyway.
    console.warn('[appUpdates] could not switch update channel:', e)
  }
}

/**
 * The app update this process runs, for Settings > About: null without
 * updates; `label` = its publish date ("5 Dec 2026"), with its version in front when that differs from the installed one, or
 * "As installed" for the bundle built into the binary, plus " · staging" on the
 * staging channel; `detail` = short update id (first 8 characters), runtime and publish time (UTC), for testers; reports use
 * updateForReport (full id).
 */
const versionOf = (m: unknown): string | null => {
  const v = (m as { extra?: { openvfr?: { version?: unknown } } } | undefined)?.extra?.openvfr?.version
  return typeof v === 'string' && v ? v : null
}

/**
 * True when a downloaded update is the code that already runs: the commit's version (scripts/version.mjs: nearest tag + commits
 * since, so one version is one commit on main) equals the running update's, or, for the code built into the binary, the
 * installed version. A store build and the update seeded from the same commit have different ids, so expo-updates reports the
 * seed as new; there is nothing for the user to restart into. A rollback (no manifest) is never "the same".
 */
export function isSameCodeAsRunning(downloaded: Updates.UpdateInfo | undefined): boolean {
  try {
    if (!downloaded || downloaded.type === Updates.UpdateInfoType.ROLLBACK) return false
    const pending = versionOf(downloaded.manifest)
    if (!pending) return false
    const running = Updates.isEmbeddedLaunch ? Application.nativeApplicationVersion : versionOf(Updates.manifest)
    return running !== null && running === pending
  } catch {
    return false
  }
}

/**
 * The running app update for a "Report a problem" email (the same text for
 * every user: version, channel, update id, runtime, ISO date). Null for the
 * code built into the app, without updates, or if anything about it is unreadable.
 */
export function updateForReport(): string | null {
  try {
    if (!Updates.isEnabled || Updates.isEmbeddedLaunch || !Updates.updateId || !Updates.createdAt) return null
    const version = (Updates.manifest as { extra?: { openvfr?: { version?: unknown } } } | undefined)?.extra?.openvfr?.version
    return [
      typeof version === 'string' ? version : null,
      isStagingChannel(Updates.channel) ? 'staging' : null,
      Updates.updateId,
      `runtime ${(Updates.runtimeVersion ?? '?').slice(0, 10)}`,
      Updates.createdAt.toISOString(),
    ].filter(Boolean).join(' \u00b7 ')
  } catch {
    return null
  }
}

export function runningUpdate(): { label: string; detail: string } | null {
  if (!Updates.isEnabled) return null
  const staging = isStagingChannel(Updates.channel)
  const runtime = (Updates.runtimeVersion ?? '?').slice(0, 10)
  const channel = staging ? ' \u00b7 staging' : ''
  if (Updates.isEmbeddedLaunch || !Updates.updateId || !Updates.createdAt) {
    return { label: `As installed${channel}`, detail: `built-in \u00b7 runtime ${runtime}` }
  }
  const at = Updates.createdAt
  const date = at.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
  // The commit's version (scripts/version.mjs, written by publish.mjs): the
  // same number the web app built from that commit shows.
  const version = (Updates.manifest as { extra?: { openvfr?: { version?: unknown } } } | undefined)?.extra?.openvfr?.version
  // The version row above already shows the installed version: name the update's only when it differs.
  const prefix = typeof version === 'string' && version && version !== Application.nativeApplicationVersion ? `${version} \u00b7 ` : ''
  return { label: `${prefix}${date}${channel}`, detail: `${Updates.updateId.slice(0, 8)} \u00b7 runtime ${runtime} \u00b7 ${at.toISOString().slice(0, 16).replace('T', ' ')}Z` }
}
