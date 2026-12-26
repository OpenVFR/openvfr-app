import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * MapLibre React Native reads these style properties as arrays (getFloatArray / getStringArray in its MLRNStyleFactory). A plain number,
 * which the web map accepts for paddings, throws in the native code while the map loads: the app crashes at every start. The layer lists
 * are cast, so the type check does not see it.
 */
const ARRAY_PROPS = ['icon-padding', 'icon-offset', 'icon-translate', 'icon-text-fit-padding', 'text-offset', 'text-translate', 'text-font',
  'text-variable-anchor', 'text-writing-mode', 'circle-translate', 'fill-translate', 'line-translate', 'line-dasharray']

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [join(dir, e.name)] : [])

/** `'icon-padding': 0`, `iconPadding: 2`: an array property given a number or a string. */
export function scalarsForArrays(source: string): string[] {
  const names = ARRAY_PROPS.flatMap((p) => [`['"]${p}['"]`, `\\b${p.replace(/-(\w)/g, (_, c: string) => c.toUpperCase())}`])
  return source.match(new RegExp(`(?:${names.join('|')})\\s*:\\s*(?:-?\\.?\\d|['"\`])[^,}\\n]*`, 'g')) ?? []
}

describe('native map layers', () => {
  it('finds a scalar', () => {
    expect(scalarsForArrays("'icon-padding': 0,\n iconPadding: 2, 'text-offset': [0, 1], 'text-padding': 2")).toEqual(["'icon-padding': 0", 'iconPadding: 2'])
  })
  it('give array properties arrays', () => {
    const src = join(__dirname, '..'), shared = join(__dirname, '../../../../packages/shared/src')
    const found = [...files(src), ...files(shared)].flatMap((f) => scalarsForArrays(readFileSync(f, 'utf8')).map((m) => `${f}: ${m}`))
    expect(found).toEqual([])
  })
})
