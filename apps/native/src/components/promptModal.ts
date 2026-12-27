/**
 * Shared bits of the first-run prompt modals (BaroPromptModal, PasskeyPromptModal).
 * Their text is already scaled by the theme (Display size), so the OS font size is capped on top of it:
 * at the largest accessibility sizes the card would otherwise outgrow the screen.
 */
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useScaledTheme } from '../styles/theme'

export const PROMPT_MAX_FONT_SCALE = 1.3

/** Backdrop padding that keeps the card clear of the notch / home indicator, with the theme's scaled gutter on top. */
export function usePromptBackdropInsets() {
  const insets = useSafeAreaInsets()
  const gutter = useScaledTheme().space4
  return { paddingTop: insets.top + gutter, paddingBottom: insets.bottom + gutter }
}
