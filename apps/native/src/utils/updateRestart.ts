/**
 * Whether the app may restart itself into a downloaded update (Updates.reloadAsync).
 *
 * Not on Android: expo-modules-v2 0.3.2 keeps functions of the old JavaScript engine for the main thread, and the app can crash
 * about a second after such a restart (https://github.com/expo/expo-modules-v2-android/issues/101). The update is stored
 * already and is used when the app is opened again after being closed, so the pilot is asked to do that. Remove this once a store
 * build contains the fix; an update without a store build cannot (the fault is in the native code).
 */
import { Platform } from 'react-native'

export const canRestartInPlace = (os: string = Platform.OS): boolean => os !== 'android'

export const REOPEN_TEXT = 'To use it, close OpenVFR (swipe it away among the recent apps) and open it again.'
