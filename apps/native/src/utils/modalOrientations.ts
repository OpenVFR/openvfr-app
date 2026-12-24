import type { ModalProps } from 'react-native'

/**
 * `supportedOrientations` for every <Modal>. iOS turns the whole app to an orientation the open modal allows, and
 * without this prop an iPhone modal allows upright portrait only: the screen would flip while it is open. Keep it
 * equal to what the app itself supports (`orientation: default` in app.json = all four). Ignored on Android.
 */
export const MODAL_ORIENTATIONS: ModalProps['supportedOrientations'] = ['portrait', 'portrait-upside-down', 'landscape']
