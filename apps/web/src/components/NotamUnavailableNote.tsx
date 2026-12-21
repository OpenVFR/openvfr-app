/**
 * "NOTAMs unavailable, try again": shown instead of "no NOTAMs" when the
 * latest NOTAM request failed, with the age of the last good list when one
 * is still shown (@open-vfr/shared/notamAvailability).
 */
import { notamUnavailableText, type NotamAvailability } from '@open-vfr/shared/notamAvailability'
import { notamsNotConfigured } from '@open-vfr/shared/fetchNotam'
import css from './NotamUnavailableNote.module.css'

interface Props extends NotamAvailability {
  onRetry?: () => void
  /** Retrying now: the button is disabled. */
  retrying?: boolean
}

export default function NotamUnavailableNote({ unavailable, fetchedAt, onRetry, retrying }: Props) {
  const text = notamUnavailableText({ unavailable, fetchedAt })
  if (!text) return null
  return (
    <div className={css.note} role="status">
      {text}
      {onRetry && !notamsNotConfigured() && (
        <button type="button" className={css.retry} onClick={onRetry} disabled={retrying}>
          {retrying ? 'Trying…' : 'Try again'}
        </button>
      )}
    </div>
  )
}
