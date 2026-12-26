/**
 * The pictures of obstacles near the own altitude in flight: the normal symbol in red or amber, the white turbine with an edge in it (which ones: hazardFilter and
 * hazardIconImage in pointSymbolStyle.ts). Drawn at runtime on web, into PNGs for native (apps/native/scripts/gen-poi-icons.mjs,
 * plain Node: no imports here).
 */
export interface HazardColors { hazardRed: string; hazardRedEdge: string; hazardAmber: string; hazardAmberEdge: string }

/** One per obstacle kind and level: image id, the normal symbol's SVG file and the level. */
export const HAZARD_IMAGES: readonly { id: string; svg: string; level: 'red' | 'amber' }[] =
  ['obs-wind-turbine', 'obs-tower', 'obs-chimney', 'obs-building', 'obs-water-tower', 'obs-other'].flatMap((id) =>
    (['red', 'amber'] as const).map((level) => ({ id: `${id}-${level}`, svg: id === 'obs-water-tower' ? 'lmk-water-tower' : id, level })))
/** The warning image is drawn this large (px at pixel ratio 2; a normal symbol is 56) and shown at the normal symbol's icon-size. */
export const HAZARD_IMAGE_PX = 88

/** The picture of an obstacle in a warning colour with a contrasting edge, from its normal SVG. */
export function hazardIconSvg(svg: string, level: 'red' | 'amber', colors: HazardColors): string {
  const body = svg.replace(/^[\s\S]*?<svg\b[^>]*>/, '').replace(/<\/svg>\s*$/, '')
  // The turbine (its own dark outline, #0b1522) stays white, as real ones are, and gets a wide edge in the colour. Every other
  // kind takes the colour itself. Outermost is always the contrasting line: amber alone is lost on the map's yellow and beige.
  const keepsPaint = svg.includes('#0b1522')
  const color = level === 'red' ? colors.hazardRed : colors.hazardAmber
  const line = level === 'red' ? colors.hazardRedEdge : colors.hazardAmberEdge
  // An edge: the picture in one colour, shifted all round (an feMorphology edge has square corners).
  const filter = (id: string, c: string) => `<filter id="${id}" filterUnits="userSpaceOnUse" x="-2" y="-2" width="19" height="19">`
    + `<feFlood flood-color="${c}"/><feComposite in2="SourceAlpha" operator="in"/></filter>`
  const edge = (id: string, width: number) => `<g filter="url(#${id})">${Array.from({ length: 24 }, (_, i) => {
    const a = (i * Math.PI) / 12
    return `<use href="#p" x="${(Math.cos(a) * width).toFixed(2)}" y="${(Math.sin(a) * width).toFixed(2)}"/>`
  }).join('')}</g>`
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 19 19" width="88" height="88"><defs>'
    + `<g id="p" fill="${color}" color="${color}">${body}</g>${filter('line', line)}${filter('color', color)}</defs>`
    + (keepsPaint ? edge('line', 1.75) + edge('color', 1.2) : edge('line', 0.9))
    + '<use href="#p"/></svg>'
}
