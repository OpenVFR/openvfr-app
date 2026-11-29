export interface LayerLimits { lower?: string; upper?: string; lower_ft?: number; upper_ft?: number }

/** Where the object's top is against one layer, only for limits given above sea level (MSL / FL): an AGL or GND limit
 *  needs the ground height under the object, which the airspace data does not have. */
export function subjectVsLayer(topFt: number | null | undefined, f: LayerLimits): string | null {
  if (topFt == null) return null
  const seaLevel = (s?: string) => !!s && (/MSL|AMSL/i.test(s) || /^FL/i.test(s))
  const lowerOk = seaLevel(f.lower) && f.lower_ft != null
  const upperOk = seaLevel(f.upper) && f.upper_ft != null
  if (upperOk && topFt > (f.upper_ft as number)) return 'Above this layer'
  if (lowerOk && topFt < (f.lower_ft as number)) return 'Below this layer'
  if (lowerOk && topFt >= (f.lower_ft as number) && (!f.upper || upperOk || /UNL/i.test(f.upper))) return 'Reaches into this layer'
  return null
}
