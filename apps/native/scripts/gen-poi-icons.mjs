// One-off script: rasterize the POI/obstacle/navaid/aerodrome SVGs
// (public/poi_icons/) to colored PNGs for MapLibre RN's Images/icon-image.
// Colors match src/utils/{obstacle,landmark,navaid,aerodrome}Icons.ts exactly.
// Run with: node scripts/gen-poi-icons.mjs
import { Resvg } from '@resvg/resvg-js'
import { readFileSync, writeFileSync, mkdirSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { AERODROME_SYMBOL_COLORS as AD, AERODROME_SYMBOL_IDS } from '@open-vfr/shared/aerodromeSymbol'
import { LANDMARK_COLORS as LMK, OBSTACLE_COLORS as OBS } from '@open-vfr/shared/featureColors'
import { HAZARD_IMAGE_PX, HAZARD_IMAGES, hazardIconSvg } from '@open-vfr/shared/hazardIcon'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SRC_DIR = join(__dirname, '..', '..', 'web', 'public', 'poi_icons')
const OUT_DIR = join(__dirname, '..', 'assets', 'poi_icons')
mkdirSync(OUT_DIR, { recursive: true })

// [id, color, sizePx] — sizePx matches web's SZ2 (logical px × 2 for HiDPI)
const ICONS = [
  // Obstacles (SZ2=56)
  ['obs-wind-turbine', OBS.windTurbine, 56],
  ['obs-tower',        OBS.tower, 56],
  ['obs-chimney',      OBS.chimney, 56],
  ['obs-building',     OBS.building, 56],
  ['obs-other',        OBS.default, 56],
  // Landmarks (SZ2=56)
  ['lmk-church',      LMK.church, 56],
  ['lmk-mast',        LMK.mast, 56],
  ['lmk-windmill',    LMK.windmill, 56],
  ['lmk-water-tower', LMK.water_tower, 56],
  ['lmk-chimney',     LMK.chimney, 56],
  ['lmk-lighthouse',  LMK.lighthouse, 56],
  ['lmk-floodlight',  LMK.floodlight, 56],
  // Navaids/waypoints (SZ2=48)
  ['nav-vor', '#5c4ae4', 48],
  ['nav-ndb', '#c05200', 48],
  ['wp-mrp',  '#0ca678', 48],
  ['wp-rp',   '#20c997', 48],
  ['wp-hold', '#0ca678', 48],
  // Aerodromes (SZ2=56)
  ['ad-airport',  AD.civil, 56],
  ['ad-heliport', AD.heliport, 56],
  ['ad-heliport-mil', AD.military, 56, 'ad-heliport'],
  // unverified OSM strip and OSM windsock (own colours in the SVG)
  ['ad-osm', AD.minor, 56],
  ['osm-helipad', AD.heliport, 56],
  ['osm-model-field', AD.minor, 56],
  ['ad-act-para', AD.civil, 56],
  ['ad-act-model', AD.civil, 56],
  ['ad-windsock', AD.civil, 56],
  // Runway chart symbols (web scripts/gen-aerodrome-icons.mjs): colours are
  // in the SVGs, the tint only fills unset parts.
  ...AERODROME_SYMBOL_IDS.map((id) => [id, AD.civil, 56]),
]

for (const [id, color, sizePx, src = id] of ICONS) {
  const svgPath = join(SRC_DIR, `${src}.svg`)
  let svg = readFileSync(svgPath, 'utf8')

  // Same recolor injection as web's registerColoredSvgIcon: fill covers the
  // plain-black Temaki/Maki downloads, color covers our currentColor-based
  // hand-written geometric symbols. Both attributes are harmless no-ops on
  // whichever convention doesn't apply to a given source file.
  svg = svg.replace(/(<svg\b)/, `$1 fill="${color}" color="${color}"`)

  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: sizePx },
    background: 'rgba(0,0,0,0)',
  })
  const png = resvg.render().asPng()
  const outPath = join(OUT_DIR, `${id}.png`)
  writeFileSync(outPath, png)
  console.log('wrote', outPath)
}

// Obstacles near the own altitude in flight: the same pictures in the warning colours.
for (const { id, svg, level } of HAZARD_IMAGES) {
  const picture = hazardIconSvg(readFileSync(join(SRC_DIR, `${svg}.svg`), 'utf8'), level, OBS)
  const outPath = join(OUT_DIR, `${id}.png`)
  writeFileSync(outPath, new Resvg(picture, { fitTo: { mode: 'width', value: HAZARD_IMAGE_PX }, background: 'rgba(0,0,0,0)' }).render().asPng())
  console.log('wrote', outPath)
}
