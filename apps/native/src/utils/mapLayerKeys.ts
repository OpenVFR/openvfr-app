import type { ComponentProps } from 'react'
import type { Layer } from '@maplibre/maplibre-react-native'

type Props = ComponentProps<typeof Layer>
type KeysOf<T> = T extends unknown ? keyof T : never
type Part<P extends 'layout' | 'paint'> = Props extends infer U ? U extends { [K in P]?: infer V } ? KeysOf<NonNullable<V>> : never : never

/** Every layout / paint property name of the map library, over all layer types. */
export type AllLayoutKeys = Extract<Part<'layout'>, string>
export type AllPaintKeys = Extract<Part<'paint'>, string>
