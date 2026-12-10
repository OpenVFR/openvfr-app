import { describe, it, expect } from 'vitest'
import { featuresArraySpan, joinFeatureCollectionTexts } from './geojsonText'

const fc = (features: unknown[], extra: Record<string, unknown> = {}) => JSON.stringify({ type: 'FeatureCollection', ...extra, features })
const pt = (name: string) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [1, 2] }, properties: { name } })

describe('geojsonText', () => {
  it('finds the top-level features array, not a nested one or one inside a string', () => {
    const t = JSON.stringify({ type: 'FeatureCollection', name: 'say "features": [1]', meta: { features: [9] }, features: [pt('a')], x_enriched: true })
    const s = featuresArraySpan(t)!
    expect(JSON.parse(`[${t.slice(s[0], s[1])}]`)).toEqual([pt('a')])
  })
  it('handles whitespace, escapes and brackets inside strings (Python json.dump style)', () => {
    const t = '{"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {"name": "a ] \\" } ["}, "geometry": null}]}'
    const s = featuresArraySpan(t)!
    expect(JSON.parse(`[${t.slice(s[0], s[1])}]`)[0].properties.name).toBe('a ] " } [')
  })
  it('joins several files into one valid FeatureCollection, skipping non-collections and empty ones', () => {
    const joined = joinFeatureCollectionTexts([fc([pt('a'), pt('b')]), fc([]), 'not json', fc([pt('c')], { generated: '2026' })])
    expect(JSON.parse(joined)).toEqual({ type: 'FeatureCollection', features: [pt('a'), pt('b'), pt('c')] })
  })
  it('is null for anything without a features array', () => {
    expect(featuresArraySpan('{"type":"Feature"}')).toBeNull()
    expect(featuresArraySpan('{"features": 3}')).toBeNull()
    expect(featuresArraySpan('{"features": [1, 2')).toBeNull()
  })
})
