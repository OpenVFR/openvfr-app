import type { ComponentProps } from 'react'
import type { Layer } from '@maplibre/maplibre-react-native'
import type { AllLayoutKeys, AllPaintKeys } from './mapLayerKeys'

/** Props of one map layer (id required), for layer sets drawn from more than one source. */
export type LayerProps = ComponentProps<typeof Layer> & { id: string }

/**
 * Style properties that MapLibre React Native reads as arrays (getFloatArray / getStringArray in its MLRNStyleFactory). Its own types and
 * the web map also allow a plain number for a padding; on Android that throws while the map loads and the app crashes at every start.
 */
export const ARRAY_PROPS = ['icon-padding', 'icon-offset', 'icon-translate', 'icon-text-fit-padding', 'text-offset', 'text-translate', 'text-font',
  'text-variable-anchor', 'text-writing-mode', 'circle-translate', 'fill-translate', 'line-translate', 'line-dasharray', 'fill-extrusion-translate'] as const
type ArrayProp = typeof ARRAY_PROPS[number]

type Values<K extends string> = { [P in K]?: P extends ArrayProp ? readonly unknown[] : unknown }
export interface NativeLayer {
  id: string
  type: string
  source?: string
  'source-layer'?: string
  minzoom?: number
  maxzoom?: number
  filter?: unknown
  layout?: Values<AllLayoutKeys>
  paint?: Values<AllPaintKeys>
}

/** A layer list for <Layer>. Expressions built in @open-vfr/shared are plain arrays, so the library's types cannot check them; this
 *  checks what can go wrong with a value written by hand: a property that does not exist, a plain value where native wants an array. */
export const nativeLayers = (layers: readonly NativeLayer[]): LayerProps[] => layers as unknown as LayerProps[]
