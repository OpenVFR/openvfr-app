import { describe, it, expect } from 'vitest'
import { isValidWsUrl } from './wsUrl'

describe('isValidWsUrl', () => {
  it('accepts complete addresses', () => {
    for (const u of ['ws://192.168.1.20:5104', 'ws://localhost:5104', 'wss://sim-pc.local/feed', 'ws://[::1]:5104', ' ws://10.0.0.5 '])
      expect(isValidWsUrl(u)).toBe(true)
  })
  it('refuses what crashed the native WebSocket module, and other incomplete input', () => {
    for (const u of ['ws://192.168.1.', 'ws://192.168.1', 'ws://192.168.1.300:5104', 'ws://', 'ws://host:0', 'ws://host:70000',
      'http://192.168.1.20:5104', 'ws://bad host', 'ws://-x.local', 'ws://a..b', ''])
      expect(isValidWsUrl(u)).toBe(false)
  })
})
