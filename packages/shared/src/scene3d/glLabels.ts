/**
 * Name tags for the nearest airspace volumes (and other 3D items), placed at
 * their real height: plain DOM elements over the map, moved on MapLibre's own
 * render event (so nothing runs while the map is idle). A handful at most:
 * the caller picks the nearest few.
 */
import type { Map as MLMap } from 'maplibre-gl'
import { mercX, mercY } from './mercator'
import type { Scene3dLayer } from './glLayer'

/** Class names of the tag parts (each app styles them: web CSS module, native DOM view inline CSS). */
export interface SceneLabelClasses { labels: string; tag: string; tagTitle: string; tagSub: string; tagHot: string; tagSmall: string }

export interface SceneLabel {
  key: string
  lng: number
  lat: number
  altM: number
  title: string
  sub: string
  color: string
  /** Emphasised (being entered / ahead). */
  hot?: boolean
  /** Far away or less important: the name only. */
  small?: boolean
}

/** Gap kept between two tags on screen (px). */
const TAG_GAP = 4

export class SceneLabels {
  private root: HTMLDivElement
  private els = new Map<string, HTMLDivElement>()
  private items: SceneLabel[] = []
  private onRender = () => this.place()

  constructor(private map: MLMap, private layer: Scene3dLayer, private css: SceneLabelClasses) {
    this.root = document.createElement('div')
    this.root.className = css.labels
    map.getContainer().appendChild(this.root)
    map.on('render', this.onRender)
  }

  set(items: SceneLabel[]): void {
    this.items = items
    const keep = new Set(items.map((i) => i.key))
    for (const [k, el] of this.els) if (!keep.has(k)) { el.remove(); this.els.delete(k) }
    for (const it of items) {
      let el = this.els.get(it.key)
      if (!el) {
        el = document.createElement('div')
        el.className = this.css.tag
        const t = document.createElement('div'); t.className = this.css.tagTitle
        const s = document.createElement('div'); s.className = this.css.tagSub
        el.append(t, s)
        this.root.appendChild(el)
        this.els.set(it.key, el)
      }
      ;(el.children[0] as HTMLElement).textContent = it.title
      ;(el.children[1] as HTMLElement).textContent = it.sub
      el.style.setProperty('--tag-color', it.color)
      el.classList.toggle(this.css.tagHot, !!it.hot)
      el.classList.toggle(this.css.tagSmall, !!it.small && !it.hot)
    }
    this.place()
  }

  /**
   * Position the tags for the frame just drawn. Items come in priority order;
   * a tag that would overlap one already placed is hidden for this frame
   * (sizes are measured once per text change, not per frame).
   */
  private place(): void {
    const placed: { l: number; t: number; r: number; b: number }[] = []
    for (const it of this.items) {
      const el = this.els.get(it.key)
      if (!el) continue
      const p = this.layer.project(it.lng, it.lat, it.altM, mercX, mercY)
      if (!p) { el.style.display = 'none'; continue }
      el.style.display = ''
      let w = Number(el.dataset.w), h = Number(el.dataset.h)
      const text = `${it.title}|${it.sub}|${it.small ? 1 : 0}${it.hot ? 1 : 0}`
      if (!w || el.dataset.for !== text) {
        w = el.offsetWidth; h = el.offsetHeight
        el.dataset.w = String(w); el.dataset.h = String(h); el.dataset.for = text
      }
      const box = { l: p.x - w / 2 - TAG_GAP, r: p.x + w / 2 + TAG_GAP, t: p.y - h - TAG_GAP, b: p.y + TAG_GAP }
      if (!it.hot && placed.some((q) => box.l < q.r && box.r > q.l && box.t < q.b && box.b > q.t)) { el.style.display = 'none'; continue }
      placed.push(box)
      el.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px) translate(-50%, -100%)`
    }
  }

  remove(): void {
    this.map.off('render', this.onRender)
    this.root.remove()
    this.els.clear()
  }
}
