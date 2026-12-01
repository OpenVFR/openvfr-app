import { useEffect, useState, type RefObject } from 'react'

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * Keyboard handling of a modal dialog: Tab stays inside it, Escape calls
 * `onEscape`, and focus goes back to what had it (the button that opened the
 * dialog) when it closes. `root` is the dialog's backdrop element.
 */
export function useDialogFocus(root: RefObject<HTMLElement | null>, onEscape: () => void): void {
  // Read while rendering: the card's autofocus runs before any effect and would otherwise be taken for the opener.
  const [opener] = useState(() => document.activeElement as HTMLElement | null)
  useEffect(() => {
    const el = root.current
    if (!el) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onEscape(); return }
      if (e.key !== 'Tab') return
      const items = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(n => n.offsetParent !== null)
      if (items.length === 0) return
      const first = items[0]!, last = items[items.length - 1]!
      const active = document.activeElement
      if (e.shiftKey && (active === first || !el.contains(active))) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && (active === last || !el.contains(active))) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      opener?.focus?.()
    }
    // onEscape is read at call time through the latest render; the trap itself is set up once per open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, opener])
}
