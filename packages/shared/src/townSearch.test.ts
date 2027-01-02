import { expect, test } from 'vitest'
import { parseTowns, searchTowns, townLoader } from './townSearch'

const file = { v: 1, items: [
  ['c', 'Liège', 'Luik|Lüttich', 5.57, 50.64], ['c', 'Trier', '', 6.64, 49.75], ['c', 'Hamburg', '', 10.0, 53.55],
  ['t', 'Echternach', 'Iechternach', 6.42, 49.81], ['t', 'Neustadt', '', 10.81, 54.1], ['t', 'Neustadt', '', 6.9, 49.6],
  ['v', 'Bad Neustadt', '', 10.2, 50.3], ['v', 'Echternacherbrück', '', 6.43, 49.81],
  ['x', 'Odd', '', 1, 2], ['t', '', '', 1, 2], ['t', 'NoPlace', '', null, 2], 'junk',
] }
const towns = parseTowns(file)
const names = (q: string) => searchTowns(q, towns).map((r) => `${r.town.name}: ${r.label}`)

test('rows that do not fit are skipped; another format is empty', () => {
  expect(towns).toHaveLength(8)
  expect(parseTowns({ v: 2, items: file.items })).toEqual([])
  expect(parseTowns(null)).toEqual([])
})

test('found by every name, accents and case ignored', () => {
  for (const q of ['liege', 'LUIK', 'Luttich']) expect(names(q)).toEqual(['Liège: City'])
})

test('the whole name first, then longer ones; a later word last', () => {
  expect(names('echternach')).toEqual(['Echternach: Town near Trier', 'Echternacherbrück: Village near Trier'])
  expect(names('neustadt')).toEqual(['Neustadt: Town near Hamburg', 'Neustadt: Town near Trier', 'Bad Neustadt: Village near Trier'])
  expect(names('ustadt')).toEqual([])
  expect(names('e')).toEqual([])
})

test('a border town in two countries\' files shows once', () => {
  expect(searchTowns('echternach', [...towns, ...towns])).toHaveLength(2)
})

test('townLoader: a failed country is left out and asked again, the others are read once', async () => {
  const asked: string[] = []
  let broken = true
  const load = townLoader(async (cc) => {
    asked.push(cc)
    if (cc === 'de' && broken) throw new Error('offline')
    return file
  })
  expect(await load(['be', 'de'])).toHaveLength(8)
  broken = false
  const both = await load(['be', 'de'])
  expect(both).toHaveLength(16)
  expect(await load(['be', 'de'])).toBe(both)
  expect(asked).toEqual(['be', 'de', 'de'])
})
