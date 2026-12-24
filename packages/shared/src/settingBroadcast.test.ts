import { describe, expect, it, vi } from 'vitest'
import { createSettingBroadcast } from './settingBroadcast'

const flush = () => new Promise(r => setTimeout(r, 0))

describe('settingBroadcast', () => {
  it('delivers the stored value, then every change to every listener', async () => {
    const s = createSettingBroadcast<number>(), a = vi.fn(), b = vi.fn()
    s.attach(a, async () => 1); const stop = s.attach(b, async () => null)
    await flush()
    expect(a.mock.calls).toEqual([[1]]); expect(b).not.toHaveBeenCalled()
    s.emit(2); stop(); s.emit(null)
    expect(a.mock.calls).toEqual([[1], [2], [null]]); expect(b.mock.calls).toEqual([[2]])
  })
  it('a load that ends after a change does not put the old value back, nor does a later mount', async () => {
    const s = createSettingBroadcast<number>(), a = vi.fn(), late = vi.fn(), load = vi.fn(async () => 1)
    s.attach(a, async () => 1); s.emit(2)
    await flush()
    expect(a.mock.calls).toEqual([[2]])
    s.attach(late, load); await flush()
    expect(late.mock.calls).toEqual([[2]]); expect(load).not.toHaveBeenCalled()
  })
  it('after the value is stored, a later mount reads storage again (it may have been synced); a failed write keeps it', async () => {
    const s = createSettingBroadcast<number>(), a = vi.fn(), b = vi.fn()
    s.emit(2, Promise.resolve()); await flush()
    s.attach(a, async () => 3); await flush()
    expect(a.mock.calls).toEqual([[3]])
    s.emit(4, Promise.reject(new Error('full'))); await flush()
    s.attach(b, async () => 3); await flush()
    expect(b.mock.calls).toEqual([[4]])
  })
  it('a failing load is no value', async () => {
    const s = createSettingBroadcast<number>(), a = vi.fn()
    s.attach(a, async () => { throw new Error('x') }); await flush()
    expect(a).not.toHaveBeenCalled()
  })
})
