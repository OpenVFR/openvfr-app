/**
 * The sync JWT for one account, checked against that account (pure: the token
 * source and the "is this account still being synced" test are passed in, so
 * it can be tested without a device).
 *
 * Used by ../sync/cloudSync.ts, one closure per account: a sync round that is
 * still running after its account stopped syncing (sign-out, account switch)
 * gets no token at all, never the token of whoever is signed in next. With a
 * shared "current account" that was null during the stop, such a round used
 * to get the next account's token unchecked, and could then have pulled that
 * account's rows into the device copy being wiped or pushed the previous
 * account's rows into it.
 */
import { jwtSubject } from '@open-vfr/shared/jwtSubject'

export interface AccountJwtDeps {
  /** True while `account` is the one being synced. */
  active: () => boolean
  /** The cached or freshly fetched sync JWT, null when there is none (offline, signed out). */
  get: () => Promise<string | null>
  /** Drop the cached JWT so the next `get` fetches a new one. */
  invalidate: () => void
  log?: (...a: unknown[]) => void
}

/**
 * The sync JWT when it may be used for `account`, else null (treated as
 * offline by the sync engine). A token for another account is dropped and
 * fetched once more; a token whose account cannot be read is used (the
 * server still enforces the token's own account), with a log line.
 */
export async function jwtForAccount(account: string, deps: AccountJwtDeps): Promise<string | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!deps.active()) return null
    const jwt = await deps.get()
    // Stopped while the token was being fetched: whatever came back is not for this round.
    if (!jwt || !deps.active()) return null
    const sub = jwtSubject(jwt)
    if (sub === account) return jwt
    if (sub === null) {
      deps.log?.('[sync] sync token has no readable account (sub); using it unchecked')
      return jwt
    }
    deps.log?.('[sync] JWT is for another account; fetching a new one')
    deps.invalidate()
  }
  return null
}
