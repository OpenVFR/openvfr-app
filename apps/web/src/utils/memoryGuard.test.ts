import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

class Store { m = new Map<string, string>(); getItem = (k: string) => this.m.get(k) ?? null; setItem = (k: string, v: string) => { this.m.set(k, v) }; removeItem = (k: string) => { this.m.delete(k) } }
let session: Store, local: Store, touch: boolean, doc: EventTarget & { visibilityState: string }, win: EventTarget
beforeEach(() => {
  session = new Store(); local = new Store(); touch = true
  doc = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  win = Object.assign(new EventTarget(), { sessionStorage: session, localStorage: local, matchMedia: () => ({ matches: touch }) })
  vi.stubGlobal('window', win); vi.stubGlobal('document', doc)
})
afterEach(() => vi.unstubAllGlobals())
/** The module as a newly loaded page has it. */
const page = async () => { vi.resetModules(); return import('./memoryGuard') }

describe('memory guard', () => {
  it('a page that died with hillshade and 3D on: the next one knows, once, and keeps less from then on', async () => {
    const a = await page()
    expect([a.memoryBudget(), a.crashNotice(a.crashedWith())]).toEqual(['touch', null])
    a.watchHeavy(['hillshade', '3d']) // and then nothing: the page is gone
    const b = await page()
    expect([...b.crashedWith()]).toEqual(['hillshade', '3d'])
    expect(b.crashNotice(b.crashedWith())!.text).toContain('Hillshade and the 3D view are off now')
    expect([b.memoryBudget(), b.tileCacheZoomLevels(), b.max3dPixelRatio()]).toEqual(['tight', 1, 1])
    const c = await page()
    expect([c.crashedWith().size, c.memoryBudget()]).toEqual([0, 'tight'])
  })
  it('a reload, a page left, and one ended out of view are no crashes', async () => {
    const a = await page()
    a.watchHeavy(['hillshade'])
    win.dispatchEvent(new Event('pagehide'))
    expect((await page()).crashedWith().size).toBe(0)
    const b = await page()
    b.watchHeavy(['hillshade'])
    doc.visibilityState = 'hidden'; doc.dispatchEvent(new Event('visibilitychange'))
    expect((await page()).crashedWith().size).toBe(0)
  })
  it('back in view the note is there again; switched off it is gone', async () => {
    const a = await page(), stop = a.watchHeavy(['terrainColor'])
    doc.visibilityState = 'hidden'; doc.dispatchEvent(new Event('visibilitychange'))
    doc.visibilityState = 'visible'; doc.dispatchEvent(new Event('visibilitychange'))
    expect(session.m.size).toBe(1)
    stop()
    expect(session.m.size).toBe(0)
  })
  it('a computer keeps full quality, and a broken note or blocked storage does no harm', async () => {
    touch = false
    session.setItem('openvfr.heavyInView', '["3d","nonsense",5]')
    const a = await page()
    expect([...a.crashedWith()]).toEqual(['3d'])
    expect([a.memoryBudget(), a.tileCacheZoomLevels(), a.max3dPixelRatio()]).toEqual(['full', undefined, Infinity])
    session.setItem('openvfr.heavyInView', '{')
    expect((await page()).crashedWith().size).toBe(0)
    Object.defineProperty(win, 'sessionStorage', { get() { throw new Error('blocked') } })
    const b = await page()
    expect(b.crashedWith().size).toBe(0)
    expect(() => b.watchHeavy(['3d'])()).not.toThrow()
  })
})
