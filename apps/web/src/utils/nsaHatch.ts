/** Diagonal amber stripes (a seamless 16 px tile) drawn over noise-sensitive areas, which have no map label. */
import type * as maplibregl from 'maplibre-gl'
import { NSA_HATCH_IMAGE } from '@open-vfr/shared/aerodromeDetailsStyle'

export function registerNsaHatch(map: Pick<maplibregl.Map, 'addImage' | 'hasImage'>): void {
  if (map.hasImage(NSA_HATCH_IMAGE)) return
  const px = 32                                   // 16 logical px at pixelRatio 2
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = px
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.strokeStyle = 'rgba(245,158,11,0.59)'
  ctx.lineWidth = 3
  ctx.beginPath()
  // the diagonal and its two wrapped copies, so the tile repeats without a gap
  for (const o of [-px, 0, px]) { ctx.moveTo(o, px); ctx.lineTo(o + px, 0) }
  ctx.stroke()
  map.addImage(NSA_HATCH_IMAGE, ctx.getImageData(0, 0, px, px), { pixelRatio: 2 })
}
