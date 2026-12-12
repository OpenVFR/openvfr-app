// Generates the aerodrome chart symbols in public/poi_icons/ (shared with
// native: apps/native/scripts/gen-poi-icons.mjs rasterises them to PNGs).
// Run with: node apps/web/scripts/gen-aerodrome-icons.mjs
//
// Chart convention: a circle with the main runway drawn through it. The runway
// points north in the file; the map layer turns it to the real runway bearing
// (icon-rotate = rwy_brg, aligned to the map).
//
//   ad-<kind>-<bar>
//     kind  civ       filled circle  -- civil, controlled (tower)
//           civ-open  open circle    -- civil, uncontrolled
//           mil       filled red     -- military
//           joint     filled circle in a red ring -- joint civil/military
//           minor     small faint ring -- private
//           glider    ring, runway behind it -- glider site (the G is the upright ad-letter-g)
//           ulm       ring, runway behind it -- ultralight / microlight site (ad-letter-m)
//     bar   hard      solid runway (paved)
//           soft      outlined runway (grass, gravel, ...)
//           none      no runway data
//   ad-closed  faint ring with a cross
import { writeFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { AERODROME_SYMBOL_COLORS } from '@open-vfr/shared/aerodromeSymbol'

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'poi_icons')

const { civil: CIVIL, military: MILITARY, minor: MINOR } = AERODROME_SYMBOL_COLORS
const EDGE = '#ffffff'

const KINDS = {
  civ: { r: 7, fill: CIVIL, stroke: EDGE, sw: 1.6, color: CIVIL },
  'civ-open': { r: 7, fill: EDGE, stroke: CIVIL, sw: 2.4, color: CIVIL },
  mil: { r: 7, fill: MILITARY, stroke: EDGE, sw: 1.6, color: MILITARY },
  joint: { r: 7, fill: CIVIL, stroke: EDGE, sw: 1.6, color: CIVIL, ring: MILITARY },
  minor: { r: 5, fill: EDGE, stroke: MINOR, sw: 1.8, color: MINOR, opacity: 0.85, small: true },
  // lettered sites: a bigger ring so the letter reads, the runway drawn BEHIND the ring so it sticks out on both sides
  glider: { r: 7, fill: EDGE, stroke: MINOR, sw: 1.8, color: MINOR, opacity: 0.95, behind: true },
  ulm: { r: 7, fill: EDGE, stroke: MINOR, sw: 1.8, color: MINOR, opacity: 0.95, behind: true },
}

function bar(kind, style) {
  if (style === 'none') return ''
  const k = KINDS[kind]
  // Wide enough to read its direction at small map sizes, and longer than
  // the circle so the runway sticks out on both sides.
  const w = k.small ? 3.2 : 4.4
  const len = k.small ? 20 : 26.4
  const x = (14 - w / 2).toFixed(2)
  const y = (14 - len / 2).toFixed(2)
  return style === 'hard'
    ? `<rect x="${x}" y="${y}" width="${w}" height="${len}" rx="0.6" fill="${k.color}" stroke="${EDGE}" stroke-width="1.2"/>`
    : `<rect x="${x}" y="${y}" width="${w}" height="${len}" rx="0.6" fill="${EDGE}" stroke="${k.color}" stroke-width="1.4"/>`
}

// Letters as strokes (no font needed: the native PNGs are rasterised without one), centred on (14, 14), 8 high.
const LETTERS = {
  G: 'M17.4,11.4C16.6,10.2 15.4,9.6 14,9.6C11.6,9.6 10.2,11.4 10.2,14C10.2,16.6 11.6,18.4 14,18.4C15.8,18.4 17.4,17.4 17.4,15.2V14.4H14.2',
  M: 'M10.6,18.2V9.8L14,15L17.4,9.8V18.2',
}

function svg(body, opacity) {
  const g = opacity ? `<g opacity="${opacity}">${body}</g>` : body
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28">${g}</svg>\n`
}

const written = []
for (const [kind, k] of Object.entries(KINDS)) {
  for (const style of ['hard', 'soft', 'none']) {
    const ring = k.ring ? `<circle cx="14" cy="14" r="${k.r + 2.6}" fill="none" stroke="${k.ring}" stroke-width="2"/>` : ''
    const circle = `<circle cx="14" cy="14" r="${k.r}" fill="${k.fill}" stroke="${k.stroke}" stroke-width="${k.sw}"/>`
    const id = `ad-${kind}-${style}`
    // lettered kinds: runway first, ring on top (the letter is drawn by its own upright layer)
    const body = k.behind ? ring + bar(kind, style) + circle : ring + circle + bar(kind, style)
    writeFileSync(join(OUT_DIR, `${id}.svg`), svg(body, k.opacity))
    written.push(id)
  }
}
for (const L of ['G', 'M']) {
  const path = `<path d="${LETTERS[L]}" fill="none" stroke="${MINOR}" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>`
  writeFileSync(join(OUT_DIR, `ad-letter-${L.toLowerCase()}.svg`), svg(path, 0.95))
  written.push(`ad-letter-${L.toLowerCase()}`)
}
{
  const d = 3.2
  const body = `<circle cx="14" cy="14" r="5.5" fill="${EDGE}" stroke="${MINOR}" stroke-width="1.8"/>`
    + `<path d="M${14 - d},${14 - d}L${14 + d},${14 + d}M${14 + d},${14 - d}L${14 - d},${14 + d}" fill="none" stroke="${MINOR}" stroke-width="1.6" stroke-linecap="round"/>`
  writeFileSync(join(OUT_DIR, 'ad-closed.svg'), svg(body, 0.85))
  written.push('ad-closed')
}
console.log(written.join('\n'))
