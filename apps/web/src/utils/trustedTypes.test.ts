import { describe, expect, it, vi } from 'vitest'

vi.mock('maplibre-gl', () => ({ setTrustedTypesPolicy: vi.fn() }))
const { checkHtml, checkScriptUrl } = await import('./trustedTypes')

describe('Trusted Types default policy', () => {
  it('lets our own markup through', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 2v20" stroke="currentColor"/></svg>'
    expect(checkHtml(svg)).toBe(svg)
    expect(checkHtml('<div class="ovfr-own-position-dot"></div>')).toContain('ovfr-own-position-dot')
    const attribution = '<a href="https://openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap</a>'
    expect(checkHtml(attribution)).toBe(attribution)
  })

  it('refuses HTML that could run script', () => {
    for (const bad of [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '<svg onload="alert(1)"></svg>',
      '<a href="javascript:alert(1)">x</a>',
      '<a href="JaVaScRiPt :alert(1)">x</a>',
      '<iframe src="https://example.org"></iframe>',
      '<svg><foreignObject><div></div></foreignObject></svg>',
      '<object data="data:text/html,<b>"></object>',
      '<base href="https://evil.example/">',
    ]) expect(() => checkHtml(bad), bad).toThrow(TypeError)
  })

  it('accepts script URLs on this origin only, blob: URLs included', () => {
    const origin = 'https://app.example.org', base = 'https://app.example.org/map'
    expect(checkScriptUrl('/sw.js', origin, base)).toBe('/sw.js')
    expect(checkScriptUrl('/assets/maplibre-gl-worker-x.js', origin, base)).toBe('/assets/maplibre-gl-worker-x.js')
    expect(checkScriptUrl('blob:https://app.example.org/8c1e', origin, base)).toBe('blob:https://app.example.org/8c1e')
    expect(() => checkScriptUrl('https://cdn.example.net/w.js', origin, base)).toThrow(TypeError)
    expect(() => checkScriptUrl('blob:https://evil.example/8c1e', origin, base)).toThrow(TypeError)
    expect(() => checkScriptUrl('data:text/javascript,1', origin, base)).toThrow(TypeError)
    expect(() => checkScriptUrl('//evil.example/w.js', origin, base)).toThrow(TypeError)
  })
})
