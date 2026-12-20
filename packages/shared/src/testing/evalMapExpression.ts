/**
 * Test helper: evaluates the subset of MapLibre style expressions the airspace layers use (get, has, literal, ==, !=, <=,
 * *, in, !, all, any, match, case, concat, coalesce, geometry-type) against one feature's properties. Lets unit tests check which
 * features a layer filter draws and what a label or colour expression gives, without a map. Throws on anything else, so a
 * test never passes on an operator it does not understand.
 */
export type Props = Record<string, unknown>

export function evalMapExpression(expr: unknown, props: Props, geometryType = 'Polygon'): unknown {
  if (!Array.isArray(expr)) return expr
  const [op, ...args] = expr as [string, ...unknown[]]
  const ev = (e: unknown) => evalMapExpression(e, props, geometryType)
  switch (op) {
    case 'get': return props[args[0] as string] ?? null
    case 'has': return args[0] as string in props
    case 'literal': return args[0]
    case 'geometry-type': return geometryType
    case '==': return ev(args[0]) === ev(args[1])
    case '!=': return ev(args[0]) !== ev(args[1])
    case '<=': return (ev(args[0]) as number) <= (ev(args[1]) as number)
    case '*': return args.reduce<number>((p, a) => p * (ev(a) as number), 1)
    case '!': return !ev(args[0])
    case 'all': return args.every((a) => ev(a) === true)
    case 'any': return args.some((a) => ev(a) === true)
    case 'in': {
      const needle = ev(args[0]); const hay = ev(args[1])
      if (typeof hay === 'string') return hay.includes(String(needle))
      return Array.isArray(hay) && hay.includes(needle)
    }
    case 'concat': return args.map((a) => { const v = ev(a); return v == null ? '' : String(v) }).join('')
    case 'coalesce': { for (const a of args) { const v = ev(a); if (v != null) return v } return null }
    case 'match': {
      const input = ev(args[0])
      for (let i = 1; i < args.length - 1; i += 2) {
        const label = args[i]
        if (Array.isArray(label) ? label.includes(input) : label === input) return ev(args[i + 1])
      }
      return ev(args[args.length - 1])
    }
    case 'case': {
      for (let i = 0; i < args.length - 1; i += 2) if (ev(args[i]) === true) return ev(args[i + 1])
      return ev(args[args.length - 1])
    }
    default: throw new Error(`evalMapExpression: unsupported operator ${op}`)
  }
}

/** Whether a layer filter draws a feature with these properties. */
export const filterDraws = (filter: unknown, props: Props): boolean => evalMapExpression(filter, props) === true
