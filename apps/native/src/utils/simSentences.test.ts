import { describe, expect, it } from 'vitest'
import { createNmeaParser, parseXgps } from './simSentences'

describe('parseXgps', () => {
  it('reads an X-Plane mapping packet', () => {
    const p = parseXgps('XGPSXPlane,18.0,59.5,1000,90,50')!
    expect(p.lat).toBe(59.5)
    expect(p.lng).toBe(18)
    expect(p.altFt).toBeCloseTo(3280.84, 1)
    expect(p.speedKts).toBeCloseTo(97.19, 1)
    expect(p.trackDeg).toBe(90)
  })
  it('ignores anything else', () => {
    expect(parseXgps('$GPRMC,1')).toBeNull()
    expect(parseXgps('XGPS,a,b,c,d,e')).toBeNull()
  })
})

describe('createNmeaParser', () => {
  it('RMC gives the position, GGA the altitude', () => {
    const parse = createNmeaParser()
    const rmc = parse('$GPRMC,120000,A,5930.000,N,01800.000,E,100.0,45.0,010125,,*00')!
    expect(rmc.lat).toBeCloseTo(59.5)
    expect(rmc.lng).toBeCloseTo(18)
    expect(rmc.noAlt).toBe(true)
    const gga = parse('$GPGGA,120001,5930.000,N,01800.000,E,1,08,1.0,300.0,M,,M,,*00')!
    expect(gga.altFt).toBeCloseTo(984.25, 1)
    expect(gga.noAlt).toBeUndefined()
    expect(gga.speedKts).toBe(100)
  })

  it('a GGA-only feed moves the aircraft with every sentence', () => {
    const parse = createNmeaParser()
    parse('$GPGGA,120000,5930.000,N,01800.000,E,1,08,1.0,300.0,M,,M,,*00')
    const second = parse('$GPGGA,120001,5931.000,N,01801.000,E,1,08,1.0,310.0,M,,M,,*00')!
    expect(second.lat).toBeCloseTo(59 + 31 / 60)
    expect(second.lng).toBeCloseTo(18 + 1 / 60)
  })

  it('a feed with RMC keeps the RMC position (GGA does not override it)', () => {
    const parse = createNmeaParser()
    parse('$GPRMC,120000,A,5930.000,N,01800.000,E,100.0,45.0,010125,,*00')
    const gga = parse('$GPGGA,120000,0000.000,N,00000.000,E,1,08,1.0,300.0,M,,M,,*00')!
    expect(gga.lat).toBeCloseTo(59.5)
  })

  it('a new parser starts clean (no position left from an earlier connection)', () => {
    const first = createNmeaParser()
    first('$GPRMC,120000,A,5930.000,N,01800.000,E,100.0,45.0,010125,,*00')
    const next = createNmeaParser()
    const gga = next('$GPGGA,120001,6000.000,N,02000.000,E,1,08,1.0,300.0,M,,M,,*00')!
    expect(gga.lat).toBeCloseTo(60)
    expect(gga.lng).toBeCloseTo(20)
  })

  it('no fix, empty coordinates and other sentences give no position', () => {
    const parse = createNmeaParser()
    expect(parse('$GPRMC,120000,V,,,,,,,010125,,*00')).toBeNull()
    expect(parse('$GPRMC,120000,A,,,,,0,0,010125,,*00')).toBeNull()
    expect(parse('$GPGGA,120000,5930.000,N,01800.000,E,0,00,,,M,,M,,*00')).toBeNull()
    parse('$GPRMC,120000,A,5930.000,N,01800.000,E,100.0,45.0,010125,,*00')
    expect(parse('$GPGSA,A,3,,,,,,,,,,,,,1.0,1.0,1.0*00')).toBeNull()
  })

  it('southern and western hemispheres are negative', () => {
    const p = createNmeaParser()('$GPRMC,120000,A,3330.000,S,07030.000,W,0,0,010125,,*00')!
    expect(p.lat).toBeCloseTo(-33.5)
    expect(p.lng).toBeCloseTo(-70.5)
  })
})
