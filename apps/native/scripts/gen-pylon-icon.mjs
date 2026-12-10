// One-off script: the power-line pylon glyph (packages/shared/src/basemapStack.ts, PYLON_IMAGE) as PNGs for MapLibre RN's
// <Images>. Same drawing as the web's canvas version (apps/web/src/styles/basemapStack.ts pylonImage): a lattice pylon
// seen from the side with a white halo, 16 logical px. @2x/@3x variants carry the scale, so the shared layer's icon-size
// and icon-offset apply unchanged. Run with: node scripts/gen-pylon-icon.mjs
import { Resvg } from '@resvg/resvg-js'
import { writeFileSync, mkdirSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { POWER_COLOR } from '@open-vfr/shared/basemapStack'

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'poi_icons')
mkdirSync(OUT_DIR, { recursive: true })

// 32x32 units = the web canvas (pixelRatio 2)
const frame = 'M10 29 L14.5 12 L16 4 L17.5 12 L22 29 M6 10 L26 10'
const arms = 'M12 21 L20 21 M6 10 L6 13 M26 10 L26 13'
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32" fill="none" stroke-linecap="round" stroke-linejoin="round">
  <path d="${frame}" stroke="rgba(255,255,255,0.85)" stroke-width="5"/>
  <path d="${frame} ${arms}" stroke="${POWER_COLOR}" stroke-width="2.4"/>
</svg>`

for (const [suffix, px] of [['', 16], ['@2x', 32], ['@3x', 48]]) {
  const png = new Resvg(svg, { fitTo: { mode: 'width', value: px }, background: 'rgba(0,0,0,0)' }).render().asPng()
  const out = join(OUT_DIR, `power-pylon${suffix}.png`)
  writeFileSync(out, png)
  console.log('wrote', out)
}
