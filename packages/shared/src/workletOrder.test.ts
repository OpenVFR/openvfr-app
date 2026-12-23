import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'

/**
 * A worklet captures what it uses when it is created, at its place in the file. A helper or constant declared further
 * down is still undefined then: on the device the call throws on the UI thread and closes the app, while everything
 * works in these tests (plain functions are hoisted). So the order in the file is checked here.
 */
function lateReferences(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '')
  const declared = [...code.matchAll(/^(?:export )?(?:function|const|let) (\w+)/gm)].map((m) => ({ name: m[1], at: m.index }))
  const late: string[] = []
  declared.forEach((d, i) => {
    const body = code.slice(d.at, declared[i + 1]?.at ?? code.length)
    if (!/^\s*'worklet'/m.test(body)) return
    for (const other of declared) {
      if (other.at > d.at && new RegExp(`(?<![.\\w])${other.name}\\b(?!\\s*:)`).test(body)) late.push(`${d.name} uses ${other.name}`)
    }
  })
  return late
}

describe('worklets only use what is declared above them', () => {
  for (const file of ['./attitude.ts', '../../../apps/native/src/utils/instrumentPlacement.ts', '../../../apps/native/src/hooks/useSpecificForce.ts']) {
    it(file, () => {
      expect(lateReferences(readFileSync(new URL(file, import.meta.url), 'utf8'))).toEqual([])
    })
  }
  it('notices one that does not', () => {
    expect(lateReferences("function a() {\n  'worklet'\n  return b()\n}\nfunction b() {\n  'worklet'\n  return 1\n}\n")).toEqual(['a uses b'])
  })
})
