import { describe, it, expect } from 'vitest'
import type { Feature } from 'geojson'
import { replacedRunwayKeys, withoutRunways, DETAIL_LAYERS, staticColorLayers, layerFilter, focusWithCircuits, buildDetailsMapData, circuitLabel, mapAreaLabel, belowText, CIRCUIT_LAYER_IDS, LABEL_ANCHORS, landmarkLabelFilter, landmarkNamesTakenByPoints } from './aerodromeDetailsStyle'
import { DETAIL_KIND_COLOR, CIRCUIT_GROUP_COLOR, parseAerodromeDetails, schematicCircuitFeatures, localAreaInfo } from './aerodromeDetails'

describe('aerodromeDetailsStyle', () => {
  it('static-colour layers never compute a colour from feature properties', () => {
    const layers = staticColorLayers()
    const colourKeys = (p: Record<string, unknown>) => Object.entries(p).filter(([k]) => /-color$/.test(k))
    for (const l of layers) for (const [, v] of colourKeys(l.paint)) expect(typeof v).toBe('string')
    // circuits: one layer per aircraft group, each with its own fixed colour
    expect(layers.find(l => l.id === 'ad-circuit-turn-powered')!.paint['line-color']).toBe(CIRCUIT_GROUP_COLOR.powered)
    expect(layers.find(l => l.id === 'ad-circuit-line-glider')!.paint['line-color']).toBe(CIRCUIT_GROUP_COLOR.glider)
    expect(JSON.stringify(layers.find(l => l.id === 'ad-circuit-line-ultralight')!.filter)).toContain('"ultralight"')
    expect(layers.find(l => l.id === 'ad-holding-orbit-holding')!.group).toBe('holdings')
    expect(new Set(layers.map(l => l.id)).size).toBe(layers.length)
  })

  it('runway focus narrows only circuit layers', () => {
    const f = { aerodrome: 'ESMH', runway: '06' }
    const circuit = DETAIL_LAYERS.find(l => l.id === 'ad-circuit-chevrons')!      // the direction marks follow the choice; the lines themselves stay (see the ESME tests below)
    expect(JSON.stringify(layerFilter(circuit, f))).toContain('rw_06')
    const line = DETAIL_LAYERS.find(l => l.id === 'ad-circuit-line')!
    expect(JSON.stringify(layerFilter(line, f))).not.toContain('rw_')      // the lines never narrow by runway (only a shadow copy is left out)
    expect(JSON.stringify(layerFilter(line, f))).toContain('shadow')
    const fill = DETAIL_LAYERS.find(l => l.id === 'ad-details-fill')!
    expect(layerFilter(fill, f)).toBe(fill.filter)
    expect(JSON.stringify(layerFilter(circuit, null))).toContain('hidden-until-a-runway-end-is-chosen')      // tagged legs: no direction marks until an end is chosen
  })

  it('map data: turn arrows from aerodrome circuits, labels only for areas and points', () => {
    const ad = { type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [13.33, 55.85] }, properties: {
      icao: 'ESME', circuits: [{ runway: '12', direction: 'left' }],
      runways: [{ designator: '12/30', thresholds: [{ designator: '12', lat: 55.851489, lon: 13.325088 },
        { designator: '30', lat: 55.846665, lon: 13.334574 }] }] } }
    const fc = buildDetailsMapData([], [ad])
    expect(fc.features.map(f => f.properties.role)).toEqual(['turn', 'turn', 'label', 'turn', 'turn', 'label'])      // 12 as stated, then 30 as the faint standard
    expect(fc.features.filter(f => f.properties.role === 'label').map(f => [f.properties.name, f.properties.standard])).toEqual([['RWY 12 LH', undefined], ['RWY 30 LH · standard', true]])
    expect(fc.features.every(f => f.properties.label === '')).toBe(true)
    expect(fc.features.find(f => f.properties.role === 'label')!.properties.clabel).toBe('12 LH')
    expect(circuitLabel('RWY 06 RH · RWY 24 LH')).toBe('06 RH · 24 LH')
    expect(circuitLabel('RWY 30 RH · gliders')).toBe('30 RH · gliders')
    expect(circuitLabel('ESMI UL-landningsvarv')).toBe('UL-landningsvarv')
    expect(circuitLabel('Traffic circuit gliders (runway 12) \u2014 RWY 12 RH \u00B7 RWY 30 LH', 'glider')).toBe('gliders \u00B7 12 RH \u00B7 30 LH')
    expect(circuitLabel('Traffic circuit powered aircraft (runway 12)')).toBe('powered aircraft')
    expect(circuitLabel('Traffic circuit UL (runway 30) \u2014 RWY 30 RH')).toBe('UL \u00B7 30 RH')
    // labels are dark on a white halo, never the (light) line colour
    for (const id of ['ad-circuit-label', 'ad-circuit-turn-label']) {
      expect(DETAIL_LAYERS.find(l => l.id === id)!.paint['text-color']).toBe('#0c4a6e')
    }
  })

  it('circuits carry their aircraft group: drawn (club map) and turn arrows for one group', () => {
    const fc = parseAerodromeDetails({ type: 'FeatureCollection', features: [
      { type: 'Feature', geometry: { type: 'LineString', coordinates: [[13.8, 55.58], [13.82, 55.58]] },
        properties: { icao: 'ESMI', kind: 'circuit_leg', name: 'ESMI UL-landningsvarv', aircraft: 'ultralight' } },
      { type: 'Feature', geometry: { type: 'LineString', coordinates: [[13.8, 55.58], [13.82, 55.58]] },
        properties: { icao: 'ESMI', kind: 'circuit_leg', name: 'x', aircraft: 'spaceship' } },
    ] })!
    expect(fc.features.map(f => f.properties.aircraft)).toEqual(['ultralight', undefined])
    const ad = { type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [13.33, 55.85] }, properties: {
      icao: 'ESME', circuits: [{ runway: '12', direction: 'left', aircraft: 'glider' }, { runway: '30', direction: 'left' }],
      runways: [{ designator: '12/30', thresholds: [{ designator: '12', lat: 55.851489, lon: 13.325088 },
        { designator: '30', lat: 55.846665, lon: 13.334574 }] }] } }
    const arrows = schematicCircuitFeatures([ad], new Set()).filter(f => f.properties.role === 'label')
    expect(arrows.map(f => [f.properties.name, f.properties.aircraft])).toEqual([['RWY 12 LH · gliders', 'glider'], ['RWY 30 LH', undefined]])
  })
})

describe('mapAreaLabel', () => {
  it('labels a noise-sensitive area by its name alone', () => {
    expect(mapAreaLabel({ kind: 'noise_sensitive', name: 'Central Västerås', floor: null, ceiling: null })).toBe('Central Västerås')
  })
  it('drops the kind words the source put in the name', () => {
    expect(mapAreaLabel({ kind: 'noise_sensitive', name: 'Noise-sensitive area Kastberga', floor: null, ceiling: null })).toBe('Kastberga')
    expect(mapAreaLabel({ kind: 'noise_sensitive', name: 'Bullerkänsligt omr Djurgården', floor: null, ceiling: null })).toBe('Djurgården')
  })
  it('gives an unnamed noise-sensitive area no label (the outline and the tap say what it is)', () => {
    expect(mapAreaLabel({ kind: 'noise_sensitive', name: null, floor: null, ceiling: null })).toBe('')
    expect(mapAreaLabel({ kind: 'noise_sensitive', name: 'Noise-sensitive area', floor: null, ceiling: null })).toBe('')
  })
  it('a noise-sensitive area with a height says it below that height', () => {
    const lim = { floor: { ref: 'AGL' as const, ft: 0 }, ceiling: { ref: 'AMSL' as const, ft: 2500 } }
    expect(mapAreaLabel({ kind: 'noise_sensitive', name: 'Kil', ...lim })).toBe('Kil\nbelow 2500 ft AMSL')
    expect(mapAreaLabel({ kind: 'noise_sensitive', name: null, ...lim })).toBe('below 2500 ft AMSL')
    expect(mapAreaLabel({ kind: 'noise_sensitive', name: 'Kil', ...lim }, false)).toBe('Kil')           // the map itself shows no height
    expect(mapAreaLabel({ kind: 'noise_sensitive', name: null, ...lim }, false)).toBe('')
    expect(belowText(lim.floor, lim.ceiling)).toBe('2500 ft AMSL')
    expect(belowText(null, { ref: 'UNL' })).toBeNull()
    expect(belowText({ ref: 'AMSL', ft: 1000 }, { ref: 'AMSL', ft: 2500 })).toBeNull()      // a band above the ground is not "below"
  })
  it('keeps the kind in front of the name for other areas', () => {
    expect(mapAreaLabel({ kind: 'glider_area', name: 'Öresjö', floor: null, ceiling: null })).toBe('Glider area: Öresjö')
    expect(mapAreaLabel({ kind: 'avoid_area', name: null, floor: null, ceiling: null })).toBe('Avoid area')
  })
})

describe('arrival routes', () => {
  const route = {
    type: 'Feature' as const, geometry: { type: 'LineString' as const, coordinates: [[13, 55], [13.01, 55.01]] },
    properties: { icao: 'ESTT', kind: 'arrival_route', name: 'Fly-in and join', geometry_quality: 'approximate' },
  }
  it('is its own kind but is drawn, named and switched like a circuit', () => {
    const fc = parseAerodromeDetails({ type: 'FeatureCollection', features: [route] })!
    expect(fc.features[0]!.properties.kind).toBe('arrival_route')
    const data = buildDetailsMapData(fc.features, [])
    expect(data.features[0]!.properties).toMatchObject({ clabel: 'Fly-in and join', label: '' })
    const line = DETAIL_LAYERS.find(l => l.id === 'ad-circuit-line-dashed')!
    expect(line.group).toBe('circuits')
    expect(JSON.stringify(line.filter)).toContain('arrival_route')
    expect(JSON.stringify(DETAIL_LAYERS.find(l => l.id === 'ad-details-line-dashed')!.filter)).toContain('arrival_route')   // excluded from the plain-line layer
    expect(staticColorLayers().some(l => l.id === 'ad-circuit-line-dashed-powered')).toBe(true)     // native
    // a fly-in route has its own colour and is never drawn by a group layer
    const routeLayer = staticColorLayers().find(l => l.id === 'ad-circuit-line-route')!
    expect(routeLayer.paint['line-color']).toBe(DETAIL_KIND_COLOR.arrival_route)
    expect(JSON.stringify(staticColorLayers().find(l => l.id === 'ad-circuit-line-powered')!.filter)).toContain('arrival_route')
  })
  it('has a fly-out twin: its own kind and colour, drawn and switched like the fly-in', () => {
    const out = { ...route, properties: { ...route.properties, kind: 'departure_route', name: 'Departure RWY 09' } }
    const fc = parseAerodromeDetails({ type: 'FeatureCollection', features: [out] })!
    expect(fc.features[0]!.properties.kind).toBe('departure_route')
    expect(buildDetailsMapData(fc.features, []).features[0]!.properties).toMatchObject({ clabel: 'Departure 09', label: '' })
    const layer = staticColorLayers().find(l => l.id === 'ad-circuit-line-route-departure_route')!
    expect(layer.paint['line-color']).toBe(DETAIL_KIND_COLOR.departure_route)
    expect(DETAIL_KIND_COLOR.departure_route).not.toBe(DETAIL_KIND_COLOR.arrival_route)
    expect(JSON.stringify(staticColorLayers().find(l => l.id === 'ad-circuit-line-powered')!.filter)).toContain('departure_route')   // never drawn by a group layer
    expect(localAreaInfo({ aerodrome: 'ESTT', kind: 'departure_route', name: 'Departure RWY 09' })).toMatchObject({ kindLabel: 'Departure route' })
    // a line flown both ways (or without a stated direction) is a plain route, not forced to be an arrival or a departure
    const both = { ...route, properties: { ...route.properties, kind: 'route', name: 'Route via H', oneWay: false } }
    const bc = parseAerodromeDetails({ type: 'FeatureCollection', features: [both] })!
    expect(bc.features[0]!.properties.kind).toBe('route')
    expect(buildDetailsMapData(bc.features, []).features[0]!.properties).toMatchObject({ clabel: 'Route via H', label: '' })
    expect(staticColorLayers().find(l => l.id === 'ad-circuit-line-route-route')!.paint['line-color']).toBe(DETAIL_KIND_COLOR.route)
    expect(localAreaInfo({ aerodrome: 'ESTT', kind: 'route', name: 'Route via H' })).toMatchObject({ kindLabel: 'Arrival and departure route' })
  })
  it('opens a tap popup', () => {
    expect(localAreaInfo({ aerodrome: 'ESTT', kind: 'arrival_route', name: 'Fly-in and join' })).toMatchObject({ kindLabel: 'Arrival route', name: 'Fly-in and join' })
  })
})

describe('reporting points of a club map: only for the relevant aerodrome', () => {
  it('filters by the aerodromes whose card was opened', () => {
    const icon = DETAIL_LAYERS.find(l => l.id === 'ad-reporting-point-icon')!
    const f = layerFilter(icon, null, ['ESTT'])
    expect(JSON.stringify(f)).toContain('"ESTT"')
    expect(JSON.stringify(f)).toContain('aerodrome')
    expect(JSON.stringify(layerFilter(icon, null, []))).toContain('"literal",[]')            // none relevant: nothing drawn
    expect(layerFilter(icon, null)).toEqual(icon.filter)                                       // no rule given: unchanged
    const circuit = DETAIL_LAYERS.find(l => l.id === CIRCUIT_LAYER_IDS[0])!
    expect(JSON.stringify(layerFilter(circuit, null, ['ESTT']))).not.toContain('ESTT')                       // circuits are not affected
  })
})

describe('reporting points of a club map', () => {
  it('are drawn as the VFR reporting-point triangle, in a group of their own, and not twice', () => {
    const icon = DETAIL_LAYERS.find(l => l.id === 'ad-reporting-point-icon')!
    expect(icon.group).toBe('reportingPoints')
    expect(icon.layout?.['icon-image']).toBe('wp-rp')
    expect(JSON.stringify(DETAIL_LAYERS.find(l => l.id === 'ad-details-point')!.filter)).toContain('reporting_point')      // not the plain dot as well
    expect(JSON.stringify(DETAIL_LAYERS.find(l => l.id === 'ad-details-label')!.filter)).toContain('reporting_point')
    expect(DETAIL_LAYERS.find(l => l.id === 'ad-reporting-point-label')!.group).toBe('reportingPoints')
    expect(staticColorLayers().some(l => l.id === 'ad-reporting-point-icon')).toBe(true)                                  // native keeps it
  })
})

describe('area labels on the map', () => {
  const area = (name: string | null, pending: boolean, kind: 'noise_sensitive' | 'avoid_area' = 'avoid_area') => ({
    type: 'Feature' as const, geometry: { type: 'Polygon' as const, coordinates: [[[13, 55], [13.01, 55], [13.01, 55.01], [13, 55]]] },
    properties: { aerodrome: 'ESXX', kind, name, remarks: null, floor: null, ceiling: null,
      approximate: true, accuracy_m: 86, pending },
  })
  it('an unnamed area has no label at all, not even "(unreviewed)" on its own', () => {
    const [f] = buildDetailsMapData([area(null, true, 'noise_sensitive')], []).features
    expect(f!.properties.label).toBe('')
  })
  it('a named, unreviewed area says its name and that it is unreviewed', () => {
    const [f] = buildDetailsMapData([area('Kastberga', true)], []).features
    expect(f!.properties.label).toBe('Avoid area: Kastberga\n(unreviewed)')
    expect(buildDetailsMapData([area('Kastberga', false)], []).features[0]!.properties.label).toBe('Avoid area: Kastberga')
  })
  it('a noise-sensitive area has no map label (the tap popup has the name)', () => {
    expect(buildDetailsMapData([area('Kastberga', true, 'noise_sensitive')], []).features[0]!.properties.label).toBe('')
  })
})

describe('reporting point labels and landmark labels', () => {
  const pt = (name: string, over: Record<string, unknown> = {}) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [13, 55] },
    properties: { kind: 'reporting_point', name, aerodrome: 'ESTT', on_landmark: true, ...over } }) as never
  it('names of landmarks a drawn point sits on: only relevant aerodromes, only when the layer is on', () => {
    const fc = { features: [pt('Rängs kyrka'), pt('Elsewhere', { aerodrome: 'ESMI' }), pt('Free', { on_landmark: false })] }
    expect(landmarkNamesTakenByPoints(fc, ['ESTT'], true)).toEqual(['Rängs kyrka'])
    expect(landmarkNamesTakenByPoints(fc, [], true)).toEqual([])
    expect(landmarkNamesTakenByPoints(fc, ['ESTT'], false)).toEqual([])
    expect(landmarkNamesTakenByPoints(null, ['ESTT'], true)).toEqual([])
  })
  it('the landmark label filter drops only the taken names', () => {
    const base = ['!=', ['get', 'name'], ''] as never
    expect(landmarkLabelFilter(base, [])).toEqual(base)
    expect(landmarkLabelFilter(base, ['Rängs kyrka'])).toEqual(['all', base, ['!', ['in', ['get', 'name'], ['literal', ['Rängs kyrka']]]]])
  })
  it('the point label always looks for room: variable anchors, no fixed spot, and it is not left off for a landmark', () => {
    const l = DETAIL_LAYERS.find(x => x.id === 'ad-reporting-point-label')!
    expect((l.layout as Record<string, unknown>)['text-variable-anchor']).toEqual(LABEL_ANCHORS)
    expect((l.layout as Record<string, unknown>)['text-anchor']).toBeUndefined()
    expect(JSON.stringify(l.filter)).not.toContain('on_landmark')
  })
})

describe('direction marks for a loop flown both ways', () => {
  const spec = DETAIL_LAYERS.find(l => l.id === 'ad-circuit-dirmarks')!

  it('are hidden until a runway end is chosen, then shown for that end at that aerodrome only', () => {
    expect(JSON.stringify(layerFilter(spec, null))).toContain('hidden-until-a-runway-end-is-chosen')
    const f = JSON.stringify(layerFilter(spec, { aerodrome: 'ESTT', runway: '03' }))
    expect(f).toContain('"ESTT"')
    expect(f).toContain('rw_03')
    expect(f).not.toContain('hidden-until-a-runway-end-is-chosen')
    // every comparison in these filters has an expression as its first operand (the new filter syntax), never two plain values
    const bare = (x: unknown): boolean => Array.isArray(x) && ((x[0] === '==' && x.length === 3 && !Array.isArray(x[1])) || x.some(bare))
    expect(bare(layerFilter(spec, null))).toBe(false)
    expect(bare(layerFilter(spec, { aerodrome: 'ESTT', runway: '03' }))).toBe(false)
  })

  it('no other circuit layer draws a direction feature (they are schematic) and the map data carries them', () => {
    const others = DETAIL_LAYERS.filter(l => l.group === 'circuits' && l.id !== 'ad-circuit-dirmarks' && l.id !== 'ad-circuit-turn' && l.id !== 'ad-circuit-turn-label')
    for (const l of others) expect(JSON.stringify(l.filter)).toContain('"schematic"')
    const fc = buildDetailsMapData([{ type: 'Feature', geometry: { type: 'LineString', coordinates: [[13, 55], [13.1, 55], [13.1, 55.1], [13, 55.1], [13, 55]] },
      properties: { aerodrome: 'ESTT', kind: 'circuit_leg', name: 'RWY 03 RH · RWY 21 LH', remarks: null, floor: null, ceiling: null, approximate: true, accuracy_m: null, pending: false } as never }], [])
    expect(fc.features.filter(f => f.properties.role === 'dir')).toHaveLength(2)
    expect(fc.features).toHaveLength(3)
    // an older published file marked this loop one-way: the map data overrides it, so no one-way marks are drawn for it
    const old = buildDetailsMapData([{ type: 'Feature', geometry: { type: 'LineString', coordinates: [[13, 55], [13.1, 55], [13.1, 55.1], [13, 55.1], [13, 55]] },
      properties: { aerodrome: 'ESTT', kind: 'circuit_leg', name: 'RWY 03 RH · RWY 21 LH', oneWay: true, remarks: null, floor: null, ceiling: null, approximate: true, accuracy_m: null, pending: false } as never }], [])
    expect(old.features.find(f => f.properties.role !== 'dir')!.properties.oneWay).toBe(false)
  })
})

describe('direction marks on the per-group (native) layers', () => {
  it('are hidden until a runway end is chosen, on every group layer', () => {
    const dm = staticColorLayers().filter(l => l.id.startsWith('ad-circuit-dirmarks'))
    expect(dm.length).toBeGreaterThan(1)
    for (const l of dm) {
      expect(JSON.stringify(layerFilter(l, null))).toContain('hidden-until-a-runway-end-is-chosen')
      expect(JSON.stringify(layerFilter(l, { aerodrome: 'ESMI', runway: '12' }))).not.toContain('hidden-until-a-runway-end-is-chosen')
    }
  })
})

describe('a runway the official data lacks (kind runway)', () => {
  it('is parsed with its width, surface and end numbers, and drawn by runway layers, not the taxiway line', () => {
    const fc = parseAerodromeDetails({ type: 'FeatureCollection', features: [
      { type: 'Feature', geometry: { type: 'LineString', coordinates: [[13.668, 55.6005], [13.6799, 55.5948]] }, properties: { icao: 'ESMI', kind: 'runway', name: 'Glider strip', width_m: 30, surface: 'grass' } },
      { type: 'Feature', geometry: { type: 'Point', coordinates: [13.669, 55.6] }, properties: { icao: 'ESMI', kind: 'runway', name: 'Glider strip 12', end: '12', brg: 130 } },
    ] })!
    expect(fc.features.map(f => f.properties.kind)).toEqual(['runway', 'runway'])
    expect(fc.features[0]!.properties).toMatchObject({ width_m: 30, surface: 'GRASS' })
    expect(fc.features[1]!.properties).toMatchObject({ end: '12', brg: 130 })
    const data = buildDetailsMapData(fc.features, [])
    expect(data.features.find(f => f.geometry.type === 'Point')!.properties.label).toBe('')       // the end number is not an area label
    const ids = DETAIL_LAYERS.map(l => l.id)
    expect(ids).toEqual(expect.arrayContaining(['ad-runway-outline', 'ad-runway-line', 'ad-runway-line-paved', 'ad-runway-end']))
    expect(JSON.stringify(DETAIL_LAYERS.find(l => l.id === 'ad-details-line')!.filter)).toContain('runway')       // the generic line layer leaves runways out
  })
})

describe('a runway corrected in the review replaces the official one on the map', () => {
  const fc = { features: [
    { type: 'Feature', geometry: { type: 'LineString', coordinates: [[13, 55], [13.01, 55]] }, properties: { aerodrome: 'ESMI', kind: 'runway', replaces: '12/30', surface: 'GRASS' } },
    { type: 'Feature', geometry: { type: 'Point', coordinates: [13, 55] }, properties: { aerodrome: 'ESMI', kind: 'runway', replaces: '12/30', end: '12' } },
    { type: 'Feature', geometry: { type: 'LineString', coordinates: [[13, 55], [13.01, 55]] }, properties: { aerodrome: 'ESXX', kind: 'runway' } },
  ] } as never
  it('names the base lines and end numbers to leave out, and only for corrections', () => {
    expect(replacedRunwayKeys(fc)).toEqual({ lines: ['ESMI|12/30'], ends: ['ESMI|12|GRASS', 'ESMI|30|GRASS'] })
    expect(replacedRunwayKeys(null)).toEqual({ lines: [], ends: [] })
  })
  it('puts them into a layer filter without changing a layer that has none to hide', () => {
    expect(withoutRunways(null, [], 'line')).toBeNull()
    const base = ['==', ['get', 'surface'], 'GRASS'] as never
    expect(withoutRunways(base, [], 'line')).toBe(base)
    expect(JSON.stringify(withoutRunways(base, ['ESMI|12/30'], 'line'))).toContain('ESMI|12/30')
    expect(JSON.stringify(withoutRunways(null, ['ESMI|12|GRASS'], 'end'))).toContain('"surface"')
  })
})

describe('a runway the review added is drawn only by the runway layers', () => {
  it('has no generic point circle or label, and circuit labels move off the runway as the zoom grows', () => {
    const circle = DETAIL_LAYERS.find(l => l.type === 'circle' && JSON.stringify(l.filter).includes('Point'))
    expect(circle && JSON.stringify(circle.filter)).toContain('runway')
    const label = DETAIL_LAYERS.find(l => l.id === 'ad-circuit-label')!
    const off = (label.layout as Record<string, unknown>)['text-offset'] as unknown[]
    expect(off[0]).toBe('interpolate')
    const stops = off.slice(3)
    expect(stops.length).toBeGreaterThanOrEqual(8)
    const ems = stops.filter((_, i) => i % 2 === 1).map(v => Math.abs((v as unknown[])[1] as number))
    expect([...ems].sort((a, b) => a - b)).toEqual(ems)       // never closer to the line as the runway widens
  })
})


// A minimal evaluator for the filter subset the circuit layers use, so the test runs the REAL filters over the REAL built features.
type Ex = unknown
function evalFilter(e: Ex, f: Feature): unknown {
  const props = (f.properties ?? {}) as Record<string, unknown>
  if (!Array.isArray(e)) return e
  const [op, ...a] = e as [string, ...Ex[]]
  const v = (x: Ex) => evalFilter(x, f)
  switch (op) {
    case 'all': return a.every(x => v(x))
    case 'any': return a.some(x => v(x))
    case '!': return !v(a[0])
    case '==': return v(a[0]) === v(a[1])
    case '!=': return v(a[0]) !== v(a[1])
    case 'get': return props[a[0] as string] ?? null
    case 'has': return (a[0] as string) in props
    case 'literal': return a[0]
    case 'geometry-type': return f.geometry.type
    case 'in': { const h = v(a[1]); return Array.isArray(h) ? h.includes(v(a[0])) : typeof h === 'string' ? h.includes(String(v(a[0]))) : false }
    case 'match': { const x = v(a[0]); for (let i = 1; i + 1 < a.length; i += 2) { const k = a[i]; if (Array.isArray(k) ? k.includes(x) : k === x) return v(a[i + 1]) } return v(a[a.length - 1]) }
    default: throw new Error(`filter operator not covered by the test evaluator: ${op}`)
  }
}

describe('runway focus on a pattern drawn per runway number (ESME: legs named "Final 12", "RH base 30", an untagged "Downwind")', () => {
  const leg = (name: string, rwys?: string) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: [[13, 55], [13.01, 55.01]] },
    properties: { icao: 'ESME', kind: 'circuit_leg', name, ...(rwys ? { rwys } : {}) } })
  const data = buildDetailsMapData(parseAerodromeDetails({ type: 'FeatureCollection', features: [
    leg('Final 12', '|12L|12R|'), leg('Base 12', '|12L|12R|'), leg('Final 30', '|30L|30R|'), leg('RH base 30', '|30L|30R|'), leg('Downwind'),
  ] })!.features, []) as { features: Feature[] }
  const ALL = ['Base 12', 'Downwind', 'Final 12', 'Final 30', 'RH base 30']
  const layersOf = (prefix: string) => DETAIL_LAYERS.filter(l => l.id.startsWith(prefix))      // one layer per aircraft group
  const shown = (prefix: string, focus: { aerodrome: string; runway: string } | null, fc = data) => {
    const eff = focusWithCircuits(fc, focus)
    return fc.features.filter(f => layersOf(prefix).some(l => evalFilter(layerFilter(l, eff), f) === true)).map(f => (f.properties as { name: string }).name).sort()
  }

  it('the circuit lines and labels stay for every runway, whatever end is chosen', () => {
    for (const focus of [null, { aerodrome: 'ESME', runway: '30L' }, { aerodrome: 'ESME', runway: '12R' }, { aerodrome: 'ESME', runway: '24' }]) {
      expect(shown('ad-circuit-line', focus)).toEqual(ALL)
      expect(shown('ad-circuit-label', focus)).toEqual(ALL)
    }
  })

  it('the direction chevrons show up only for the chosen end (like the direction marks of ESTT), the untagged leg keeps its own', () => {
    expect(shown('ad-circuit-chevrons', null)).toEqual(['Downwind'])
    expect(shown('ad-circuit-chevrons', { aerodrome: 'ESME', runway: '30L' })).toEqual(['Downwind', 'Final 30', 'RH base 30'])
    expect(shown('ad-circuit-chevrons', { aerodrome: 'ESME', runway: '12R' })).toEqual(['Base 12', 'Downwind', 'Final 12'])
    expect(shown('ad-circuit-chevrons', { aerodrome: 'ESME', runway: '24' })).toEqual(['Downwind'])             // no leg of its own: nothing to point out
    expect(shown('ad-circuit-chevrons', { aerodrome: 'ESXX', runway: '30L' })).toEqual(['Downwind'])           // another aerodrome's choice
  })

  it('an end given as a bare number ("12", "30") or against legs tagged without a letter finds its legs', () => {
    expect(shown('ad-circuit-chevrons', { aerodrome: 'ESME', runway: '30' })).toEqual(['Downwind', 'Final 30', 'RH base 30'])
    expect(shown('ad-circuit-chevrons', { aerodrome: 'ESME', runway: '12' })).toEqual(['Base 12', 'Downwind', 'Final 12'])
    const bare = buildDetailsMapData(parseAerodromeDetails({ type: 'FeatureCollection', features: [leg('Final 12', '|12|'), leg('Final 30', '|30|')] })!.features, []) as { features: Feature[] }
    expect(shown('ad-circuit-chevrons', { aerodrome: 'ESME', runway: '12L' }, bare)).toEqual(['Final 12'])
    expect(shown('ad-circuit-chevrons', { aerodrome: 'ESME', runway: '30R' }, bare)).toEqual(['Final 30'])
  })

  it('an aerodrome with no leg for the chosen end is unfocused', () => {
    expect(focusWithCircuits(data, { aerodrome: 'ESXX', runway: '30L' })).toBeNull()
  })
})

describe('a shadow copy of a line (shared downwind for the other runway)', () => {
  const mk = (name: string, shadow?: boolean) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: [[13, 55], [13.01, 55.01]] },
    properties: { icao: 'ESME', kind: 'circuit_leg', name, rwys: '|12R|', ...(shadow ? { shadow: true } : {}) } })
  const data = buildDetailsMapData(parseAerodromeDetails({ type: 'FeatureCollection', features: [mk('Downwind'), mk('Downwind', true)] })!.features, []) as { features: Feature[] }
  const count = (prefix: string) => data.features.filter(f => DETAIL_LAYERS.filter(l => l.id.startsWith(prefix)).some(l => evalFilter(layerFilter(l, { aerodrome: 'ESME', runway: '12R' }), f) === true)).length

  it('adds chevrons but no second line or label (two dashed copies fill each other\'s gaps and look solid)', () => {
    expect(count('ad-circuit-line')).toBe(1)
    expect(count('ad-circuit-label')).toBe(1)
    expect(count('ad-circuit-chevrons')).toBe(2)
  })
})
