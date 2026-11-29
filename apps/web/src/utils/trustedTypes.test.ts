import { describe, expect, it, vi } from 'vitest'

vi.mock('maplibre-gl', () => ({ setTrustedTypesPolicy: vi.fn() }))
const { checkHtmlText, checkElements, checkScriptUrl, isScriptUrl } = await import('./trustedTypes')

const OWN_MARKUP = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 2v20" stroke="currentColor"/></svg>',
  '<div class="ovfr-own-position-heading"></div><div class="ovfr-own-position-dot"></div>',
  '<a href="https://openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap</a>',
  '<img src="data:image/png;base64,iVBORw0KGgo=" alt="">',
]

// Each must be refused. Several passed the first, regex-only version.
const BAD = [
  '<script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  '<svg onload="alert(1)"></svg>',
  '<svg/onload=alert(1)>',
  '<img src="x"onerror=alert(1)>',
  '<a href="javascript:alert(1)">x</a>',
  '<a href="JaVaScRiPt :alert(1)">x</a>',
  '<a href="&#106;avascript:alert(1)">x</a>',
  '<a href="java\tscript:alert(1)">x</a>',
  '<a href="jav&#x61;script&colon;alert(1)">x</a>',
  '<button formaction="jav&#x61;script:alert(1)">x</button>',
  '<iframe src="https://example.org"></iframe>',
  '<svg><foreignObject><div></div></foreignObject></svg>',
  '<object data="data:text/html,<b>"></object>',
  '<base href="https://evil.example/">',
  '<link rel="stylesheet" href="https://evil.example/x.css">',
  '<meta http-equiv="refresh" content="0;url=https://evil.example">',
  '<style>input[value^="a"]{background:url(https://evil.example/a)}</style>',
]

/** What the browser parse yields for these strings, written out by hand (tests run without a DOM). */
const el = (localName: string, attrs: Record<string, string> = {}) =>
  ({ localName, attributes: Object.entries(attrs).map(([name, value]) => ({ name, value })) })

describe('Trusted Types default policy: string check (no DOM, or CSP without ovfr-inert)', () => {
  it('lets our own markup through', () => {
    for (const html of OWN_MARKUP) expect(checkHtmlText(html)).toBe(html)
  })
  it('refuses HTML that could run script or restyle the page', () => {
    for (const bad of BAD) expect(() => checkHtmlText(bad), bad).toThrow(TypeError)
  })
})

describe('Trusted Types default policy: element check (browser path)', () => {
  it('lets our own elements through', () => {
    expect(() => checkElements([el('svg', { viewBox: '0 0 24 24' }), el('path', { d: 'M12 2v20' })])).not.toThrow()
    expect(() => checkElements([el('a', { href: 'https://openstreetmap.org/copyright', target: '_blank' })])).not.toThrow()
    expect(() => checkElements([el('img', { src: 'data:image/png;base64,AAAA' })])).not.toThrow()
  })
  it('refuses blocked tags, handlers and script URLs (attribute values arrive entity-decoded)', () => {
    for (const bad of [
      [el('script')], [el('style')], [el('foreignObject')], [el('link', { href: 'x.css' })],
      [el('svg', { onload: 'alert(1)' })], [el('img', { src: 'x', onerror: 'alert(1)' })],
      [el('a', { href: 'javascript:alert(1)' })], [el('a', { href: 'java\tscript:alert(1)' })],
      [el('button', { formaction: ' JAVASCRIPT:alert(1)' })], [el('set', { attributeName: 'href', to: 'javascript:alert(1)' })],
      [el('object', { data: 'data:text/html,<b>' })],
    ]) expect(() => checkElements(bad), JSON.stringify(bad)).toThrow(TypeError)
  })
  it('isScriptUrl ignores control characters and case', () => {
    expect(isScriptUrl('\u0001jAvA\nScRiPt:1')).toBe(true)
    expect(isScriptUrl('https://example.org/javascript:')).toBe(false)
  })
})

describe('Trusted Types default policy: script URLs', () => {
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
