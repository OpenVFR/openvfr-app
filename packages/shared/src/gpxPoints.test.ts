import { describe, it, expect } from 'vitest'
import { gpxPoints, gpxToRoute, gpxToWaypoints } from './gpx'

describe('gpxPoints', () => {
  it('reads <wpt> with names, including a GPX 1.1 <link href> and odd text', () => {
    const xml = `<?xml version="1.0"?>
<gpx version="1.1" creator="x" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><link href="https://example.org/"><text>javascript: one = two</text></link></metadata>
  <wpt lat="59.65" lon="17.94"><name>essa</name><link href="https://example.org/essa"/></wpt>
  <wpt lat='59.35' lon='17.94'><name>Bromma &amp; Co</name></wpt>
  <wpt lat="x" lon="1"><name>bad</name></wpt>
</gpx>`
    expect(gpxPoints(xml)).toEqual([
      { lat: 59.65, lng: 17.94, name: 'essa' },
      { lat: 59.35, lng: 17.94, name: 'Bromma & Co' },
    ])
  })

  it('falls back to every <trkpt> of every track when there is no <wpt>', () => {
    const xml = `<gpx><trk><trkseg><trkpt lat="1" lon="2"/><trkpt lat="3" lon="4"><ele>10</ele></trkpt></trkseg></trk>
<trk><trkseg><trkpt lat="5" lon="6"></trkpt></trkseg></trk></gpx>`
    expect(gpxPoints(xml)).toEqual([{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }, { lat: 5, lng: 6 }])
  })

  it('refuses text that is not GPX', () => {
    expect(() => gpxPoints('not xml at all')).toThrow('Invalid GPX file')
  })

  it('reads lat/lon from the point\'s own tag only', () => {
    expect(gpxPoints('<gpx><wpt lon="2" lat="1"><name>a</name></wpt></gpx>')).toEqual([{ lat: 1, lng: 2, name: 'a' }])
    expect(gpxToWaypoints("<gpx><wpt lat='1' lon='2'><name>a</name></wpt></gpx>")).toEqual([{ name: 'a', lat: 1, lng: 2 }])
  })

  it('keeps a self-closing point separate from the next one (routes too)', () => {
    const r = gpxToRoute('<gpx><rte><name>r</name><rtept lat="1" lon="2"/><rtept lat="3" lon="4"><name>B</name></rtept></rte></gpx>')
    expect(r.waypoints.map(w => [w.lat, w.lng])).toEqual([[1, 2], [3, 4]])
  })
})

describe('gpxToRoute / gpxToWaypoints: points without a usable position', () => {
  it('skips points whose lat/lon is missing, empty, not a number or out of range', () => {
    const pts = '<rtept lon="2"/><rtept lat="" lon=""/><rtept lat="x" lon="2"/><rtept lat="91" lon="2"/><rtept lat="1" lon="181"/><rtept lat="1" lon="2"><name>OK</name></rtept>'
    expect(gpxToRoute(`<gpx><rte><name>r</name>${pts}</rte></gpx>`).waypoints).toEqual([{ lat: 1, lng: 2, name: 'OK' }])
    const wpts = pts.replace(/rtept/g, 'wpt')
    expect(gpxToWaypoints(`<gpx>${wpts}</gpx>`)).toEqual([{ name: 'OK', lat: 1, lng: 2 }])
  })
})
