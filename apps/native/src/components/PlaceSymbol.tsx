import React from 'react'
import { View } from 'react-native'

/** A saved place's symbol: the yellow dot with the violet ring the map draws it with (same size as the PNG symbols in the sheet headers). */
export function PlaceSymbol({ size, style }: { size: number; style?: object }) {
  const dot = Math.round(size * 0.62)
  return (
    <View style={[{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }, style]}>
      <View style={{ width: dot, height: dot, borderRadius: dot / 2, backgroundColor: '#facc15', borderWidth: 2, borderColor: '#7c3aed' }} />
    </View>
  )
}

/** `icon` value of a saved place in a sheet header. */
export const PLACE_ICON = 'place'
