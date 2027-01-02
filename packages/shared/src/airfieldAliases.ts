/**
 * Names pilots use for an airfield that its official name does not have: "Sturup" for ESMS (officially MALMÖ), "Zaventem" for EBBR,
 * "Munich" for EDDM. Only for finding it in the searches and shown beside the official name there, never instead of it.
 *
 * Picked by hand. OpenStreetMap's other names were a source, not imported: some of them belong to another airfield. A name that is
 * part of the official one (accents and case ignored) does not belong here, the search finds it already.
 */
import { foldForSearch } from './searchFold'

export const AIRFIELD_ALIASES: Readonly<Record<string, readonly string[]>> = {
  // Sweden
  ESMS: ['Sturup'], ESGG: ['Gothenburg'], ESGP: ['Gothenburg'], ESGT: ['Trollhättan', 'Vänersborg'], ESDF: ['Kallinge'],
  ESGJ: ['Axamo'], ESMK: ['Everöd', 'Österlen'], ESTA: ['Helsingborg'], ESMX: ['Öjaby'], ESNN: ['Midlanda'], ESNZ: ['Frösön'],
  ESSD: ['Dala Airport'], ESSK: ['Sandviken', 'Rörberg'], ESOW: ['Hässlö'], ESSU: ['Kjula'], ESCM: ['Ärna'], ESKN: ['Nyköping'],
  ESNK: ['Höga Kusten'], ESNO: ['Gideå'], ESSV: ['Gotland'], ESKS: ['Trysil'],
  // Denmark
  EKCH: ['Copenhagen'], EKRK: ['Copenhagen', 'Tune'], EKOD: ['Beldringe', 'Hans Christian Andersen'], EKAH: ['Tirstrup'],
  EKKA: ['Midtjylland'], EKVH: ['Aars'], EKKL: ['Kaldred'],
  // Germany
  EDDB: ['Schönefeld', 'Willy Brandt'], EDDC: ['Klotzsche'], EDDF: ['Rhein-Main'], EDDG: ['FMO', 'Greven'],
  EDDH: ['Fuhlsbüttel', 'Helmut Schmidt'], EDDK: ['Cologne', 'Wahn'], EDDL: ['Lohausen'], EDDM: ['Munich', 'Franz Josef Strauss'],
  EDDN: ['Nuremberg', 'Albrecht Dürer'], EDDP: ['Schkeuditz'], EDDR: ['Ensheim'], EDDS: ['Echterdingen', 'Manfred Rommel'],
  EDDV: ['Langenhagen', 'Hanover'], EDAC: ['Nobitz'], EDAH: ['Usedom'], EDAX: ['Rechlin', 'Lärz'], EDBH: ['Stralsund'],
  EDBN: ['Trollenhagen'], EDCB: ['Quedlinburg'], EDCG: ['Güttin'], EDCO: ['Schlotheim'], EDCY: ['Spremberg'], EDEN: ['Johannesberg'],
  EDES: ['August Euler'], EDFC: ['Großostheim', 'Ringheim'], EDFE: ['Frankfurt'], EDFW: ['Schenkenturm'], EDFX: ['Auchtweid'],
  EDJA: ['Allgäu'], EDKA: ['Würselen'], EDKL: ['Kurtekotten'], EDKR: ['Rennefeld'],
  EDLI: ['Windelsbleiche'], EDLN: ['Düsseldorf'], EDLV: ['Weeze'], EDLW: ['Wickede'], EDMD: ['Gröbenried'], EDMH: ['Reutberg'],
  EDMK: ['Durach'], EDML: ['Ellermühle'], EDMN: ['Mattsies'], EDMS: ['Wallmühle'], EDNA: ['Waldkraiburg'], EDNL: ['Unterzeil'],
  EDNR: ['Oberhub'], EDNY: ['Bodensee'], EDOF: ['Udersleben'], EDOZ: ['Zackmünde'], EDPA: ['Elchingen'], EDPF: ['Charlottenhof'],
  EDQA: ['Breitenau'], EDQP: ['Speichersdorf'], EDQT: ['Haßberge'], EDRK: ['Winningen'], EDRM: ['Mont Royal'], EDRS: ['Domberg'],
  EDSB: ['Baden-Airpark', 'Söllingen'], EDTY: ['Hessental', 'Adolf Würth'], EDVE: ['Wolfsburg'], EDVW: ['Hameln'],
  EDWF: ['Nüttermoor'], EDWI: ['JadeWeserAirport', 'Mariensiel'], EDXF: ['Schäferhaus'], EDXJ: ['Schwesing'], EDXM: ['Hopen'],
  EDXP: ['Harlesiel'], ETMN: ['Cuxhaven'], ETNL: ['Rostock'], ETNS: ['Jagel'],
  // Austria
  LOWW: ['Vienna', 'Schwechat'], LOWL: ['Hörsching'], LOWG: ['Thalerhof'], LOWI: ['Kranebitten'], LOWS: ['Mozart'],
  LOAG: ['Gneixendorf', 'Langenlois'], LOAN: ['Wiener Neustadt'], LOXN: ['Wiener Neustadt'], LOAV: ['Kottingbrunn'],
  LOGW: ['Unterfladnitz'], LOIH: ['Dornbirn'], LOIK: ['Langkampfen'], LOIR: ['Höfen'], LOKF: ['Ossiacher See'], LOKL: ['Nikolsdorf'],
  LOLG: ['Leutzmannsdorf'], LOXT: ['Langenlebarn'], LOXZ: ['Hinterstoisser'],
  // Belgium and Luxembourg
  EBBR: ['Zaventem', 'Bruxelles', 'Brussels National'], EBLG: ['Bierset', 'Luik'], EBAW: ['Deurne', 'Anvers'],
  EBCI: ['Gosselies', 'Bruxelles'], EBOS: ['Bruges', 'Middelkerke'], EBKT: ['Wevelgem', 'Courtrai'], EBSP: ['Malchamps'],
  EBNM: ['Temploux', 'Suarlée'], EBTX: ['Laboru'], EBZH: ['Kiewit'], EBDT: ['Schaffen'], EBLE: ['Beverlo'], EBGG: ['Overboelare'],
  EBAR: ['Sterpenich'], EBBX: ['Jehonville'], EBBZ: ['Buzet'], EBFN: ['Coxyde'], EBMG: ['Matagne'], EBTN: ['Tienen'],
  ELLX: ['Findel', 'Luxemburg'], ELNT: ['Wiltz'],
}

/** Shorter queries would match by chance. */
const ALIAS_MIN_QUERY = 3
let _keys: Map<string, { name: string; key: string }[]> | null = null

/** The common name of the airfield that a folded query (foldForSearch) is the start of, or the start of a word of; else null. */
export function matchingAlias(icao: string, foldedQuery: string): string | null {
  if (foldedQuery.length < ALIAS_MIN_QUERY) return null
  _keys ??= new Map(Object.entries(AIRFIELD_ALIASES).map(([id, names]) => [id, names.map((name) => ({ name, key: foldForSearch(name) }))]))
  return _keys.get(icao)?.find(({ key }) => key.startsWith(foldedQuery) || key.includes(` ${foldedQuery}`) || key.includes(`-${foldedQuery}`))?.name ?? null
}

/** The official name for a search result, with the common name when that is what was searched for: "MALMÖ (Sturup)". */
export function nameForQuery(icao: string, name: string, query: string): string {
  const q = foldForSearch(query.trim())
  if (!q || foldForSearch(name).includes(q) || icao.toUpperCase().includes(q)) return name
  const alias = matchingAlias(icao, q)
  return alias ? `${name} (${alias})` : name
}
