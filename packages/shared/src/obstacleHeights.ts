/**
 * Obstacle and landmark heights for the Virtual Radar and the MSA.
 *
 * Most structures in the data have no height: 94 % of wind turbines, 78 % of
 * OpenAIP towers, 97 % of OSM masts (measured on the live Swedish files). An
 * unknown height used to mean "tip = ground", i.e. the structure silently did
 * not exist for the MSA. We now assume a typical height per kind, mark it as
 * an estimate (dashed outline on the chart) and use it as a conservative
 * floor.
 *
 * The data pipeline may ship its own per-feature estimate (`height_est_m`, e.g.
 * 45 m for a Danish household turbine, the tallest register turbine of the park
 * nearby): it replaces the per-kind figure and is still marked as an estimate.
 *
 * Estimates are the medians of the known heights in the Swedish data, rounded,
 * with 91 m (300 ft) for generic masts. Wind turbines: 200 m tip (new ones are 230-290 m, but the existing fleet is mixed, from ~100 m up;
 * the few recorded heights are mostly old, shorter turbines).
 */

export const ESTIMATED_HEIGHT_M: Readonly<Record<string, number>> = {
  wind_turbine: 200,
  tower: 91,
  mast: 91,
  chimney: 55,
  building: 40,
  water_tower: 30,
  church: 25,
  windmill: 20,
  lighthouse: 25,
}
/** Kinds not listed above. */
export const DEFAULT_ESTIMATED_HEIGHT_M = 60

export const FT_PER_M = 3.28084

/** MapLibre expression for effectiveHeight() (metres): the known height, else the data's estimate, else the per-kind one. */
export function obstacleHeightExpression(): unknown[] {
  const known   = ['to-number', ['get', 'height_m'], 0]
  const dataEst = ['to-number', ['get', 'height_est_m'], 0]
  const kindEst = ['match', ['get', 'kind'], ...Object.entries(ESTIMATED_HEIGHT_M).flat(), DEFAULT_ESTIMATED_HEIGHT_M]
  return ['case', ['>', known, 0], known, ['>', dataEst, 0], dataEst, kindEst]
}

/**
 * Map label expression (MapLibre) for an obstacle: the TIP altitude first, then the height above ground, "436' (413' AGL)".
 * The data's `elevation_ft` is the ground under the obstacle, so showing it alone ("23'" for a 126 m turbine) read as the obstacle's
 * height. An unknown height uses the same estimate as the popups and the MSA (data estimate, else per kind), marked with "~";
 * an unknown ground elevation leaves just the height: "413' AGL". Metric units (`unit` 'm'): "133 m (126 m AGL)". Used by web and native
 * so both say the same thing.
 */
export function obstacleLabelExpression(unit: 'ft' | 'm' = 'ft'): unknown[] {
  const known   = ['to-number', ['get', 'height_m'], 0]
  const heightM = obstacleHeightExpression()
  const agl     = ['round', ['*', heightM, FT_PER_M]]
  const elev    = ['to-number', ['get', 'elevation_ft'], 0]
  const mark    = ['case', ['<=', known, 0], '~', '']
  if (unit === 'm') {
    // Metric units: metres (the height is already metres in the data; the ground elevation comes in ft).
    const aglM = ['round', heightM]
    return [
      'case',
      ['>', elev, 0],
      ['concat', mark, ['to-string', ['round', ['+', ['/', elev, FT_PER_M], heightM]]], ' m (', ['to-string', aglM], ' m AGL)'],
      ['concat', mark, ['to-string', aglM], ' m AGL'],
    ]
  }
  return [
    'case',
    ['>', elev, 0],
    ['concat', mark, ['to-string', ['round', ['+', elev, agl]]], "' (", ['to-string', agl], "' AGL)"],
    ['concat', mark, ['to-string', agl], "' AGL"],
  ]
}

export type EffectiveHeight = { heightM: number; estimated: boolean }

/** The height to use for an obstacle/landmark: the known one, else the data's own estimate, else the per-kind estimate. */
export function effectiveHeight(kind: string, knownHeightM: number | null | undefined, dataEstimateM?: number | null): EffectiveHeight {
  const h = Number(knownHeightM)
  if (Number.isFinite(h) && h > 0) return { heightM: h, estimated: false }
  const e = Number(dataEstimateM)
  if (Number.isFinite(e) && e > 0) return { heightM: e, estimated: true }
  return { heightM: ESTIMATED_HEIGHT_M[kind] ?? DEFAULT_ESTIMATED_HEIGHT_M, estimated: true }
}

/**
 * Short label for the obstacle that sets the MSA: its name (OpenAIP names can
 * be long codes, so trimmed), else its kind, with the tip altitude and a mark
 * when the height is only an estimate: `Älvsborgsbron 1,096 ft`. An unnamed one is just the tip altitude: `944'`.
 */
export function limitingObstacleLabel(_kind: string, name: string | undefined, tipFt: number, estimated: boolean): string {
  const clean = (name ?? '').replace(/^[\w-]*\d[\w-]*\s*-\s*/, '').trim()
  // Unnamed structures (nearly every turbine) get just the tip altitude: the symbol already says what it
  // is, and a long "Turbine 738 ft (est.)" repeated along a wind farm buries the chart.
  if (!clean) return `${tipFt.toLocaleString('en-US')}'`
  const base = clean.length > 18 ? clean.slice(0, 17).trimEnd() + '…' : clean
  return `${base} ${tipFt.toLocaleString('en-US')} ft${estimated ? ' (est.)' : ''}`
}

type ObstacleLike = { distNm: number; kind: string; elevationFt: number; heightM: number; heightEstM?: number }
type LandmarkLike = { distNm: number; kind: string; heightM?: number; heightEstM?: number }

/**
 * Tip altitude (ft AMSL) of every obstacle and landmark along the route, for
 * the MSA, the auto cruise level and the "limiting obstacle" marker. The
 * result is shaped for computeMsaProfile's obstacle argument (`elevationFt`
 * there means the TIP).
 *
 *  - Obstacle: its surveyed ground elevation (or the terrain, if higher) plus
 *    its height.
 *  - Landmark: the terrain at its position plus its height.
 *  - A structure without a known height gets the data's own estimate, else the per-kind one.
 */
export function obstacleTipsForMsa(
  obstacles: readonly ObstacleLike[],
  landmarks: readonly LandmarkLike[],
  terrainFt: (distNm: number) => number,
): { distNm: number; elevationFt: number; estimated: boolean }[] {
  const out: { distNm: number; elevationFt: number; estimated: boolean }[] = []
  for (const o of obstacles) {
    const base = Math.max(o.elevationFt, terrainFt(o.distNm), 0)
    const h = effectiveHeight(o.kind, o.heightM, o.heightEstM)
    out.push({ distNm: o.distNm, elevationFt: Math.round(base + h.heightM * FT_PER_M), estimated: h.estimated })
  }
  for (const l of landmarks) {
    const base = Math.max(0, terrainFt(l.distNm))
    const h = effectiveHeight(l.kind, l.heightM, l.heightEstM)
    out.push({ distNm: l.distNm, elevationFt: Math.round(base + h.heightM * FT_PER_M), estimated: h.estimated })
  }
  return out
}
