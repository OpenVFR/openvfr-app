// Trusted Types: the production CSP (`public/_headers`) sets
// `require-trusted-types-for 'script'; trusted-types default ovfr-inert`, so the
// browser refuses a plain string at every DOM sink that can run code (innerHTML,
// DOMParser, new Worker(url), navigator.serviceWorker.register(url), ...) unless
// the `default` policy below accepts it. An injection bug elsewhere then cannot
// turn text into script, even if it reaches such a sink.
//
// The policy is named `default` so third-party code that hands strings to sinks
// itself (workbox-window registering the service worker, React's
// dangerouslySetInnerHTML) goes through it without changes. main.tsx imports
// this file first, so the policy exists before any other module touches the DOM.
// The one module that evaluates earlier is maplibre-gl, imported below to hand
// it the policy; it touches no sink while loading.
//
// What it accepts (BLOCKED_TAGS, isHandlerAttribute and isScriptUrl below are the
// single source of the rules):
// - script URLs (workers, the service worker) on this origin only, including
//   `blob:` URLs this origin created (MapLibre, pdf.js);
// - HTML with none of BLOCKED_TAGS, no on* handler attribute and no attribute
//   value that is a javascript:/vbscript: or data:text/html URL. Our own markup
//   (icons, map attribution links) never needs any of those;
// - no script text at all (createScript is not defined: eval-style sinks stay closed).
//
// In the browser the HTML is parsed into an inert <template> and its elements and
// (entity-decoded) attributes are checked; the parse goes through a private
// `ovfr-inert` policy, which is never exported. Where that policy is not
// available (an older CSP without the name, or tests without a DOM) a string
// check with the same rules is used instead.
//
// The service worker has no policy of its own: its Workbox runtime is inlined
// (vite.config.ts `inlineWorkboxRuntime`), so it makes no importScripts call.
// Browsers without Trusted Types (Firefox, older Safari) ignore the directives.
import * as maplibregl from 'maplibre-gl'

export const BLOCKED_TAGS = new Set([
  'script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'foreignobject',
  'base', 'meta', 'link', 'style', 'template', 'noscript',
])

export function isHandlerAttribute(name: string): boolean {
  return /^on/i.test(name)
}

/** javascript:/vbscript:/data:text/html after removing whitespace and control characters (browsers ignore them in URLs). */
export function isScriptUrl(value: string): boolean {
  const v = value.replace(/[\u0000-\u0020\u007f-\u009f]+/g, '').toLowerCase()
  return v.startsWith('javascript:') || v.startsWith('vbscript:') || v.startsWith('data:text/html')
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&(colon|tab|newline);/gi, (_, n: string) => ({ colon: ':', tab: '\t', newline: '\n' })[n.toLowerCase() as 'colon' | 'tab' | 'newline'])
}

/** String check (no DOM). Errs on the side of refusing: it looks at the whole text, not only at real attributes. */
export function checkHtmlText(html: string): string {
  const fail = () => { throw new TypeError('Trusted Types: blocked HTML that could run script') }
  for (const m of html.matchAll(/<\s*\/?\s*([a-z][a-z0-9-]*)/gi)) if (BLOCKED_TAGS.has(m[1].toLowerCase())) fail()
  // A handler can follow whitespace, '/', or a closing quote: <svg/onload=…>, <img src="x"onerror=…>.
  if (/[\s/"']on[a-z]+\s*=/i.test(html)) fail()
  const flat = decodeEntities(html).replace(/[\u0000-\u0020\u007f-\u009f]+/g, '').toLowerCase()
  if (flat.includes('javascript:') || flat.includes('vbscript:') || flat.includes('data:text/html')) fail()
  return html
}

type ElementLike = { localName: string; attributes: ArrayLike<{ name: string; value: string }> }

/** Element/attribute check of parsed markup (the browser path). */
export function checkElements(elements: Iterable<ElementLike>): void {
  for (const el of elements) {
    if (BLOCKED_TAGS.has(el.localName.toLowerCase())) throw new TypeError(`Trusted Types: blocked <${el.localName}>`)
    for (const a of Array.from(el.attributes)) {
      if (isHandlerAttribute(a.name)) throw new TypeError(`Trusted Types: blocked handler attribute ${a.name}`)
      if (isScriptUrl(a.value)) throw new TypeError(`Trusted Types: blocked script URL in ${a.name}`)
    }
  }
}

export function checkScriptUrl(url: string, origin = location.origin, base = location.href): string {
  // A blob: URL's origin is the origin that created it.
  if (new URL(url, base).origin !== origin) throw new TypeError(`Trusted Types: blocked script URL ${url}`)
  return url
}

type Policy = { createHTML(s: string): unknown; createScriptURL(s: string): unknown }
type TrustedTypesFactory = {
  createPolicy(name: string, rules: { createHTML?: (s: string) => string; createScriptURL?: (s: string) => string }): Policy
  defaultPolicy?: Policy | null
}

const tt = (globalThis as { trustedTypes?: TrustedTypesFactory }).trustedTypes

function htmlChecker(): (html: string) => string {
  if (!tt || typeof document === 'undefined') return checkHtmlText
  let inert: Policy
  try {
    // Pass-through, used only to parse into an inert <template> (nothing in it runs or loads).
    inert = tt.createPolicy('ovfr-inert', { createHTML: s => s })
  } catch (err) {
    console.warn('[trusted-types] no ovfr-inert policy (CSP trusted-types list), using the string check:', err)
    return checkHtmlText
  }
  return html => {
    const t = document.createElement('template')
    t.innerHTML = inert.createHTML(html) as unknown as string
    checkElements(t.content.querySelectorAll('*') as unknown as Iterable<ElementLike>)
    return html
  }
}

if (tt) {
  try {
    if (tt.defaultPolicy) {
      maplibregl.setTrustedTypesPolicy(tt.defaultPolicy)
    } else {
      const checkHtml = htmlChecker()
      const policy = tt.createPolicy('default', {
        createHTML: s => checkHtml(s),
        createScriptURL: s => checkScriptUrl(s),
      })
      // MapLibre builds its worker URL and attribution HTML with this policy.
      maplibregl.setTrustedTypesPolicy(policy)
    }
  } catch (err) {
    // E.g. a CSP whose trusted-types list lacks `default`. Do not take the app down at
    // boot: with enforcement on, the sinks still refuse plain strings (fail closed there).
    console.error('[trusted-types] could not create the default policy; check the CSP trusted-types list:', err)
  }
}
