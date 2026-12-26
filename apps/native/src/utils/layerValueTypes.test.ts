import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ARRAY_PROPS } from './nativeLayers'

// The type of nativeLayers() catches this where it is used; this reads every source file, shared layers and style objects included.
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
