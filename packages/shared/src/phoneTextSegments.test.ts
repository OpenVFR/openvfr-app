import { describe, it, expect } from 'vitest'
import { splitPhoneNumbers } from './phoneTextSegments'

const phones = (s: string) => splitPhoneNumbers(s).filter(x => x.kind === 'phone')

describe('splitPhoneNumbers', () => {
  it('finds an international number and keeps the surrounding text', () => {
    const segs = splitPhoneNumbers('PPR: evening and weekend contact the FC on +46 43 54 45 513.')
    expect(segs).toEqual([
      { kind: 'text', text: 'PPR: evening and weekend contact the FC on ' },
      { kind: 'phone', text: '+46 43 54 45 513', tel: '+46435445513' },
      { kind: 'text', text: '.' },
    ])
  })

  it('finds a national number starting with 0', () => {
    expect(phones('Call 040-123 45 67 before landing')).toEqual([
      { kind: 'phone', text: '040-123 45 67', tel: '0401234567' },
    ])
  })

  it('drops a (0) trunk prefix after the country code', () => {
    expect(phones('Tel +46 (0)40 123 45 67')).toEqual([
      { kind: 'phone', text: '+46 (0)40 123 45 67', tel: '+46401234567' },
    ])
    expect(phones('Tel +45 (0) 1234 5678')).toEqual([
      { kind: 'phone', text: '+45 (0) 1234 5678', tel: '+4512345678' },
    ])
  })

  it('keeps a leading area-code parenthesis in the link text', () => {
    expect(splitPhoneNumbers('Call (040) 123 45 67')).toEqual([
      { kind: 'text', text: 'Call ' },
      { kind: 'phone', text: '(040) 123 45 67', tel: '0401234567' },
    ])
  })

  it('does not join an hours range with a following short number', () => {
    expect(phones('PPR 0800-1600 1 HR before')).toEqual([])
    expect(phones('0600-2000 24 HR PN')).toEqual([])
    expect(phones('0700-1500 (1 HR earlier)')).toEqual([])
  })

  it('finds a number next to an hours range or after a digit run', () => {
    expect(phones('PPR 0800-1600 040-123 45 67').map(p => p.tel)).toEqual(['0401234567'])
    expect(phones('tel +46 40 123 45 67 (0800-1600)').map(p => p.tel)).toEqual(['+46401234567'])
    expect(phones('1200 040-123 45 67').map(p => p.tel)).toEqual(['0401234567'])
  })

  it('ignores frequencies', () => {
    expect(phones('Transmit intentions on channel 130.705.')).toEqual([])
    expect(phones('When TWR closed contact Angelholm CTL 132,455')).toEqual([])
  })

  it('ignores time ranges and hours', () => {
    expect(phones('No traffic 2100-0600 UTC')).toEqual([])
    expect(phones('OPS hours 0600-2100')).toEqual([])
    expect(phones('MON-FRI 0800-1600, SAT 0900-1300')).toEqual([])
  })

  it('ignores runway designators and dates', () => {
    expect(phones('Use full RWY for DEP 29L, avoid area N of 11R/29L')).toEqual([])
    expect(phones('Valid 26NOV2026')).toEqual([])
  })

  it('does not take sentence punctuation into the number', () => {
    expect(phones('Ring +46 8 123 456 78, or email.')).toEqual([
      { kind: 'phone', text: '+46 8 123 456 78', tel: '+46812345678' },
    ])
  })

  it('finds several numbers in one text', () => {
    const got = phones('TWR +46 43 54 45 513, FC 0435-441 000')
    expect(got.map(p => p.tel)).toEqual(['+46435445513', '0435441000'])
  })

  it('returns one plain segment when there is no number', () => {
    expect(splitPhoneNumbers('Grass soft after rain')).toEqual([
      { kind: 'text', text: 'Grass soft after rain' },
    ])
    expect(splitPhoneNumbers('')).toEqual([{ kind: 'text', text: '' }])
  })

  it('rejects short national digits that are not phones', () => {
    expect(phones('Taxiway 04 closed')).toEqual([])
    expect(phones('QNH 0998')).toEqual([])
  })
})
