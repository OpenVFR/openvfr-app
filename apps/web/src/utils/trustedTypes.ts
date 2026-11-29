// Trusted Types: the production CSP (`public/_headers`) sets
// `require-trusted-types-for 'script'; trusted-types default`, so the browser
// refuses a plain string at every DOM sink that can run code (innerHTML,
// new Worker(url), navigator.serviceWorker.register(url), ...) unless the one
// policy below accepts it. An injection bug elsewhere then cannot turn text into
// script, even if it reaches such a sink.
//
// The policy is named `default` so third-party code that hands strings to sinks
// itself (workbox-window registering the service worker, React's
// dangerouslySetInnerHTML) goes through it without changes. It is created here,
// before any other module runs: import this file first in main.tsx.
//
// What it accepts:
// - script URLs (workers, the service worker) on this origin only, including
//   `blob:` URLs this origin created (MapLibre, pdf.js);
// - HTML only without script: no <script>/<iframe>/<object>/<embed>/<foreignObject>,
//   no on* handler attributes, no javascript: or data:text/html URLs. Our own
//   markup (icons, map attribution links) never needs any of those;
// - no script text at all (createScript is not defined: eval-style sinks stay closed).
//
// Browsers without Trusted Types (Firefox, older Safari) ignore the CSP directive
// and skip this file's policy: nothing changes there.
import * as maplibregl from 'maplibre-gl'

const SCRIPTY_HTML = /<\s*\/?\s*(script|iframe|object|embed|foreignobject|base|meta|link)\b|\son[a-z]+\s*=|javascript\s*:|data\s*:\s*text\/html/i

export function checkHtml(html: string): string {
  if (SCRIPTY_HTML.test(html)) throw new TypeError('Trusted Types: blocked HTML that could run script')
  return html
}

export function checkScriptUrl(url: string, origin = location.origin, base = location.href): string {
  // A blob: URL's origin is the origin that created it.
  if (new URL(url, base).origin !== origin) throw new TypeError(`Trusted Types: blocked script URL ${url}`)
  return url
}

type Policy = { createHTML(s: string): unknown; createScriptURL(s: string): unknown }
type TrustedTypesFactory = { createPolicy(name: string, rules: { createHTML?: (s: string) => string; createScriptURL?: (s: string) => string }): Policy; defaultPolicy?: Policy | null }

const tt = (globalThis as { trustedTypes?: TrustedTypesFactory }).trustedTypes
if (tt && !tt.defaultPolicy) {
  const policy = tt.createPolicy('default', {
    createHTML: s => checkHtml(s),
    createScriptURL: s => checkScriptUrl(s),
  })
  // MapLibre builds its worker URL and attribution HTML with this policy.
  maplibregl.setTrustedTypesPolicy(policy)
}
