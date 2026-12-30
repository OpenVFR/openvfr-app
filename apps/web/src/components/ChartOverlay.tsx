/**
 * Georeferenced official chart drawn on the map (experimental, admins only).
 *
 * The chart's map frame is rendered client-side from the publisher's PDF
 * (pdf.js) into a canvas and placed with a MapLibre `canvas` source at the
 * four corner coordinates from the charts index (`georef.crop_corners`), or,
 * for a small-scale chart that bends against the map (`georef.grid`), cut
 * into pieces with a source each.
 * A canvas source needs no network fetch, so it works under the app's CSP.
 * Added/removed with the runtime API only (never a style reload), below the
 * airspace layers so aviation data stays readable on top. One chart at a time.
 */
import { useEffect, useRef, useState } from 'react'
import type * as maplibregl from 'maplibre-gl'
import { overlayAccuracy, overlayGeometry, overlayPieces } from '@open-vfr/shared/chartsIndex'
import { chartUi, loadChartDocument, renderChartPage, useChartUi, ChartDocumentError } from '../utils/charts'
import { OVERLAY_BELOW_LAYERS } from '../styles/map-style'
import css from './ChartOverlay.module.css'

/** Source and layer id of a piece: `chart-overlay-0`, `-1`, ... */
const PIECE_PREFIX = 'chart-overlay-'
/** Longer side of the rendered map frame, px. ~2.5 px per PDF point at A4. */
const RENDER_MAX_PX = 3000

function removeOverlay(map: maplibregl.Map) {
  for (let i = 0; map.getSource(PIECE_PREFIX + i); i++) {
    if (map.getLayer(PIECE_PREFIX + i)) map.removeLayer(PIECE_PREFIX + i)
    map.removeSource(PIECE_PREFIX + i)
  }
}

/** The part of a canvas (fractions: left, top, right, bottom) as a canvas of its own, cut at whole pixels. */
function cutCanvas(from: HTMLCanvasElement, [l, t, r, b]: [number, number, number, number]): HTMLCanvasElement {
  const x0 = Math.round(l * from.width), y0 = Math.round(t * from.height)
  const w = Math.max(1, Math.round(r * from.width) - x0), h = Math.max(1, Math.round(b * from.height) - y0)
  const out = document.createElement('canvas')
  out.width = w
  out.height = h
  out.getContext('2d')?.drawImage(from, x0, y0, w, h, 0, 0, w, h)
  return out
}

export default function ChartOverlay({ map }: { map: maplibregl.Map | null }) {
  const { overlay, overlayOpacity } = useChartUi()
  const [status, setStatus] = useState<'idle' | 'loading' | 'shown' | 'error'>('idle')
  const [error, setError] = useState<string | null>(null)
  const opacityRef = useRef(overlayOpacity)
  opacityRef.current = overlayOpacity

  useEffect(() => {
    if (!map) return
    removeOverlay(map)
    setError(null)
    if (!overlay?.chart.georef) { setStatus('idle'); return }
    const { corners, crop } = overlayGeometry(overlay.chart.georef)
    let cancelled = false
    setStatus('loading')
    ;(async () => {
      try {
        const doc = await loadChartDocument(overlay.country, overlay.chart.id)
        const canvas = document.createElement('canvas')
        await renderChartPage(doc, overlay.chart.georef!.page, canvas, { maxPx: RENDER_MAX_PX, crop })
        if (cancelled) return
        removeOverlay(map)
        const before = OVERLAY_BELOW_LAYERS.find(id => map.getLayer(id))
        const pieces = overlayPieces(overlay.chart.georef!)
        pieces.forEach((piece, i) => {
          const id = PIECE_PREFIX + i
          map.addSource(id, {
            type: 'canvas', canvas: pieces.length > 1 ? cutCanvas(canvas, piece.part) : canvas, coordinates: piece.corners, animate: false,
          })
          map.addLayer({
            id, type: 'raster', source: id,
            paint: { 'raster-opacity': opacityRef.current, 'raster-fade-duration': 0, 'raster-resampling': 'linear' },
          }, before)
        })
        // Bring the chart into view only when it isn't already: a pilot
        // looking at the aerodrome keeps their zoom.
        const lngs = corners.map(c => c[0])
        const lats = corners.map(c => c[1])
        const view = map.getBounds()
        const visible = view.getWest() < Math.max(...lngs) && view.getEast() > Math.min(...lngs)
          && view.getSouth() < Math.max(...lats) && view.getNorth() > Math.min(...lats)
        if (!visible) {
          map.fitBounds([[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]],
            { padding: 40, duration: 800 })
        }
        setStatus('shown')
      } catch (e) {
        if (cancelled) return
        setError(e instanceof ChartDocumentError ? e.message : 'The chart could not be drawn.')
        setStatus('error')
      }
    })()
    return () => {
      cancelled = true
      removeOverlay(map)
    }
  }, [map, overlay])

  useEffect(() => {
    for (let i = 0; map?.getLayer(PIECE_PREFIX + i); i++) map.setPaintProperty(PIECE_PREFIX + i, 'raster-opacity', overlayOpacity)
  }, [map, overlayOpacity])

  if (!overlay) return null
  const accuracy = overlay.chart.georef && overlayAccuracy(overlay.chart.georef)
  return (
    <div className={css.bar} role="group" aria-label="Chart on map">
      <div className={css.text}>
        <div className={css.title}>{overlay.icao} · {overlay.chart.title}</div>
        <div className={css.sub}>
          {status === 'loading' && 'Loading chart…'}
          {status === 'error' && <span className={css.error}>{error}</span>}
          {status === 'shown' && <>Position ±{accuracy ? Math.max(100, Math.round(accuracy / 50) * 50) : '?'} m · not for navigation · {overlay.attribution}</>}
        </div>
      </div>
      <input
        className={css.slider}
        type="range" min={10} max={100} step={5}
        value={Math.round(overlayOpacity * 100)}
        onChange={e => chartUi.setOpacity(Number(e.target.value) / 100)}
        aria-label="Chart opacity"
        title="Opacity"
      />
      <button className={css.close} onClick={chartUi.closeOverlay} aria-label="Remove chart from map">✕</button>
    </div>
  )
}
