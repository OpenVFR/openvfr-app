import { describe, it, expect } from 'vitest'
import {
  aerodromePhrase, airspaceAlertPhrase, airspaceEventPhrase, airspaceGroupPhrase, airspaceKindPhrase,
  distancePhrase, enqueuePhrase, expandForSpeech, itemsToSpeak, obstaclePhrase, relativeLevelPhrase,
  takeNextPhrase, toneFor, waypointNotePhrase, gpsLostPhrase, nearRouteEnds, airspaceKeysOnRoute, VOICE_REPEAT_MS, VOICE_STALE_MS,
  type QueuedPhrase, type SpeakableItem, type VoiceMemory,
} from './voiceAlerts'

describe('wording', () => {
  it('names the kind of airspace from class and type', () => {
    expect(airspaceKindPhrase('R', 'D')).toBe('Danger area')
    expect(airspaceKindPhrase('R', 'P')).toBe('Prohibited area')
    expect(airspaceKindPhrase('R', 'R')).toBe('Restricted area')
    expect(airspaceKindPhrase('C', 'CTR')).toBe('Control zone')
    expect(airspaceKindPhrase('C', 'TMA')).toBe('Terminal area')
    expect(airspaceKindPhrase('TRA', 'TRA')).toBe('Reserved area')
    expect(airspaceKindPhrase('TSA', 'TSA')).toBe('Segregated area')
    expect(airspaceKindPhrase('D', 'OTHER')).toBe('Class D airspace')
    expect(airspaceKindPhrase('', '')).toBe('Airspace')
  })

  it('rounds levels to 100 ft', () => {
    expect(relativeLevelPhrase(320)).toBe('300 feet above')
    expect(relativeLevelPhrase(-1180)).toBe('1200 feet below')
    expect(relativeLevelPhrase(40)).toBe('same level')
  })

  it('rounds distances to half a mile, "close" when near', () => {
    expect(distancePhrase(2.2)).toBe('2 miles')
    expect(distancePhrase(1.3)).toBe('1.5 miles')
    expect(distancePhrase(1.1)).toBe('1 mile')
    expect(distancePhrase(0.3)).toBe('close')
    expect(distancePhrase(0.8, 1)).toBe('close')
  })

  it('says ahead, inside, or the vertical gap for airspace', () => {
    expect(airspaceAlertPhrase({ cls: 'R', type: 'R', severity: 'red', inside: false }).text).toBe('Restricted area ahead')
    expect(airspaceAlertPhrase({ cls: 'C', type: 'CTR', severity: 'yellow', inside: true }).text).toBe('Inside control zone')
    expect(airspaceAlertPhrase({ cls: 'C', type: 'TMA', severity: 'yellow', inside: false, verticalClosure: 'floor', gapFt: 280 }).text)
      .toBe('Terminal area, 300 feet above')
    expect(airspaceAlertPhrase({ cls: 'R', type: 'D', severity: 'red', inside: false, verticalClosure: 'ceiling', gapFt: 400 }).text)
      .toBe('Danger area, 400 feet below')
    expect(airspaceAlertPhrase({ cls: 'D', type: 'X', severity: 'yellow', inside: true }).text).toBe('Inside Class D airspace')
  })

  it('builds the merged and advisory phrases', () => {
    expect(airspaceGroupPhrase(2, false).text).toBe('2 airspaces ahead')
    expect(airspaceGroupPhrase(4, false, { cls: 'C', type: 'TMA' }).text).toBe('Terminal area ahead, plus 3 more')
    expect(airspaceGroupPhrase(3, true, { cls: 'D', type: 'CTR' }).text).toBe('Inside control zone, plus 2 more')
    expect(obstaclePhrase(3, 1.4, 1430).text).toBe('Obstacles 1.5 miles ahead, climb above 1500 feet')
    expect(aerodromePhrase(0.6, 200, 1400).text).toBe('Aerodrome close, 1200 feet below')
    expect(aerodromePhrase(2, 200, null).text).toBe('Aerodrome 2 miles')
    expect(airspaceEventPhrase('C', 'CTR', 'entered', 'yellow').text).toBe('Entering control zone')
    expect(airspaceEventPhrase('R', 'R', 'left', 'red').text).toBe('Leaving restricted area')
    expect(gpsLostPhrase()).toEqual({ text: 'GPS signal lost', severity: 'red', cls: 'alert' })
    expect(toneFor(gpsLostPhrase())).toBe('urgent')
    expect(waypointNotePhrase('Call ESMS TWR, FL065').text).toBe('Note. Call ESMS TWR, flight level 6 5')
  })

  it('writes out flight levels, runways and abbreviations', () => {
    expect(expandForSpeech('Climb to FL 095')).toBe('Climb to flight level 9 5')
    expect(expandForSpeech('RWY 24L in use')).toBe('runway 2 4 left in use')
    expect(expandForSpeech('Leave CTR at 1500 ft AGL')).toBe('Leave control zone at 1500 feet above ground')
    expect(expandForSpeech('TSA active above FL 125')).toBe('segregated area active above flight level 1 2 5')
  })
})

describe('itemsToSpeak', () => {
  const item = (key: string, severity: 'red' | 'yellow' | 'blue', cls: 'alert' | 'advisory' = 'alert'): SpeakableItem =>
    ({ key, severity, phrase: { text: key, severity, cls } })

  it('speaks a new alert once, not on every update', () => {
    const mem: VoiceMemory = new Map()
    expect(itemsToSpeak([item('a', 'yellow')], new Set(), mem, { advisories: true }, 0)).toHaveLength(1)
    expect(itemsToSpeak([item('a', 'yellow')], new Set(['a']), mem, { advisories: true }, 1000)).toHaveLength(0)
  })

  it('repeats only after the alert has been gone for the repeat time', () => {
    const mem: VoiceMemory = new Map()
    itemsToSpeak([item('a', 'yellow')], new Set(), mem, { advisories: true }, 0)
    expect(itemsToSpeak([item('a', 'yellow')], new Set(), mem, { advisories: true }, 60_000)).toHaveLength(0)
    expect(itemsToSpeak([item('a', 'yellow')], new Set(), mem, { advisories: true }, VOICE_REPEAT_MS)).toHaveLength(1)
  })

  it('speaks again at once when the alert got worse', () => {
    const mem: VoiceMemory = new Map()
    itemsToSpeak([item('a', 'yellow')], new Set(), mem, { advisories: true }, 0)
    expect(itemsToSpeak([item('a', 'red')], new Set(['a']), mem, { advisories: true }, 5000)).toHaveLength(1)
  })

  it('speaks a merged card when a member is new, not when one leaves or merges in from its own card', () => {
    const mem: VoiceMemory = new Map()
    const f = { advisories: true }
    const group = (members: string[]): SpeakableItem => ({ key: 'airspaces', severity: 'yellow', phrase: { text: 'g', severity: 'yellow', cls: 'alert' }, members })
    // A alone (its own card), then A and B merge: B is new.
    expect(itemsToSpeak([item('as-A', 'yellow')], new Set(), mem, f, 0)).toHaveLength(1)
    expect(itemsToSpeak([group(['as-A', 'as-B'])], new Set(['as-A']), mem, f, 1000)).toHaveLength(1)
    // B leaves: nothing new.
    expect(itemsToSpeak([group(['as-A'])], new Set(['as-A', 'as-B']), mem, f, 2000)).toHaveLength(0)
    // C (unplanned) joins a card whose other members are on the route (not members): spoken.
    expect(itemsToSpeak([group(['as-C'])], new Set(['as-A']), mem, f, 3000)).toHaveLength(1)
  })

  it('never speaks blue alerts, and advisories only when wanted', () => {
    const mem: VoiceMemory = new Map()
    expect(itemsToSpeak([item('b', 'blue')], new Set(), mem, { advisories: true }, 0)).toHaveLength(0)
    expect(itemsToSpeak([item('n', 'blue', 'advisory')], new Set(), mem, { advisories: false }, 0)).toHaveLength(0)
    expect(itemsToSpeak([item('n', 'blue', 'advisory')], new Set(), mem, { advisories: true }, 0)).toHaveLength(1)
  })
})

describe('queue', () => {
  const p = (text: string, severity: 'red' | 'yellow' | 'blue', cls: 'alert' | 'advisory' = 'alert') => ({ text, severity, cls })

  it('speaks red alerts first, advisories last, then oldest first', () => {
    let q: QueuedPhrase[] = []
    q = enqueuePhrase(q, 'adv', p('adv', 'red', 'advisory'), 0)
    q = enqueuePhrase(q, 'y1', p('y1', 'yellow'), 1)
    q = enqueuePhrase(q, 'r', p('r', 'red'), 2)
    q = enqueuePhrase(q, 'y2', p('y2', 'yellow'), 3)
    const order: string[] = []
    for (;;) {
      const { next, rest } = takeNextPhrase(q, 10)
      if (!next) break
      order.push(next.key)
      q = rest
    }
    expect(order).toEqual(['r', 'y1', 'y2', 'adv'])
  })

  it('keeps one entry per alert and drops stale ones', () => {
    let q: QueuedPhrase[] = []
    q = enqueuePhrase(q, 'a', p('old', 'yellow'), 0)
    q = enqueuePhrase(q, 'a', p('new', 'yellow'), 1)
    expect(q).toHaveLength(1)
    expect(q[0].text).toBe('new')
    q = enqueuePhrase(q, 'r', p('r', 'red'), 0)
    const { next, rest } = takeNextPhrase(q, VOICE_STALE_MS + 10)
    expect(next?.key).toBe('r')
    expect(rest).toHaveLength(0)
  })

  it('picks the tone from severity and class', () => {
    expect(toneFor(p('x', 'red'))).toBe('urgent')
    expect(toneFor(p('x', 'yellow'))).toBe('caution')
    expect(toneFor(p('x', 'yellow', 'advisory'))).toBe('info')
  })
})

describe('keeping quiet on the radio', () => {
  const item = (key: string, severity: 'red' | 'yellow' | 'blue', cls: 'alert' | 'advisory' = 'alert'): SpeakableItem =>
    ({ key, severity, phrase: { text: key, severity, cls } })

  it('speaks only red with level red', () => {
    const out = itemsToSpeak([item('r', 'red'), item('y', 'yellow'), item('e', 'red', 'advisory')], new Set(), new Map(), { advisories: true, level: 'red' }, 0)
    expect(out.map(i => i.key)).toEqual(['r', 'e'])
  })

  it('speaks only red alerts near the route ends, and not them later once on screen', () => {
    const mem: VoiceMemory = new Map()
    const items = [item('r', 'red'), item('y', 'yellow'), item('e', 'red', 'advisory')]
    expect(itemsToSpeak(items, new Set(), mem, { advisories: true, quiet: true }, 0).map(i => i.key)).toEqual(['r'])
    // Leaving the quiet zone does not read out what has been on screen all along.
    expect(itemsToSpeak(items, new Set(['r', 'y', 'e']), mem, { advisories: true }, 1000)).toHaveLength(0)
  })

  it('knows when the aircraft is near the departure or destination', () => {
    const route = [{ lat: 55.7, lng: 13.2 }, { lat: 56.5, lng: 13.2 }]
    expect(nearRouteEnds({ lat: 55.75, lng: 13.2 }, route)).toBe(true)    // 3 NM from departure
    expect(nearRouteEnds({ lat: 56.1, lng: 13.2 }, route)).toBe(false)    // mid-route
    expect(nearRouteEnds({ lat: 56.45, lng: 13.2 }, route)).toBe(true)    // 3 NM from destination
    expect(nearRouteEnds({ lat: 55.75, lng: 13.2 }, route.slice(0, 1))).toBe(false)
  })

  it('finds the airspaces the route flies through at its planned level', () => {
    const square = (lat: number, lng: number, d: number) => ({
      type: 'Polygon' as const,
      coordinates: [[[lng - d, lat - d], [lng + d, lat - d], [lng + d, lat + d], [lng - d, lat + d], [lng - d, lat - d]]],
    })
    const features = [
      { key: 'ctr', lower_ft: 0, upper_ft: 2000, geometry: square(56.0, 13.2, 0.05) },
      { key: 'tma-high', lower_ft: 4500, upper_ft: 9500, geometry: square(56.0, 13.2, 0.1) },
      { key: 'off-route', lower_ft: 0, upper_ft: 9500, geometry: square(56.0, 14.5, 0.05) },
    ]
    const route = [{ lat: 55.8, lng: 13.2 }, { lat: 56.2, lng: 13.2 }]
    expect([...airspaceKeysOnRoute(features, route, [1500])]).toEqual(['ctr'])
    expect([...airspaceKeysOnRoute(features, route, [5500])].sort()).toEqual(['tma-high'])
  })
})
