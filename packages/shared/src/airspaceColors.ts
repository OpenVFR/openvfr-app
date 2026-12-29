/**
 * Canonical airspace colour palette — single source of truth for web and native.
 *
 * Web (MapLibre GL JS / map-style.ts) and native (@maplibre/maplibre-react-native)
 * both import from here so the map looks identical on both platforms.
 *
 * Class C has a CTR/TMA sub-distinction. The web uses MapLibre match expressions
 * for this; native builds separate expression arrays using the same raw values.
 *
 * All values are rgba() strings — understood by both MapLibre GL JS and GL Native.
 */

/** The `type` of a federation's gliding sector in the airspace data (class GLDR): AIXM's activity code for gliding. The country data
 *  pipeline writes it; the apps give these sectors their own warning category and keep them off the route profile. */
export const GLIDING_SECTOR_TYPE = 'GLIDING'

/** Area type of a rule for drones and model aircraft only (class MODEL). Drawn with the model areas, never warned about: it does not
 *  concern the pilot of a manned aircraft. */
export const DRONE_RULE_TYPE = 'DRONE'

export const AIRSPACE_COLORS = {
  /** Class C — CTR (Control Zone, stronger) */
  cCtrFill:    'rgba(180, 50, 180, 0.12)',
  cCtrBorder:  'rgba(180, 50, 180, 0.90)',

  /** Class C — TMA (Terminal Manoeuvring Area, lighter) */
  cTmaFill:    'rgba(30, 90, 200, 0.07)',
  /** Map fill for TMA/CTA: practically invisible. Sectors overlap heavily, so
   *  their fills stack into a blue tint over most of the map; the border and
   *  inset band carry the shape instead. Not fully transparent so the polygon
   *  stays hit-testable for tap-to-inspect. (cTmaFill is still used by the
   *  vertical profile.) */
  cTmaMapFill: 'rgba(30, 90, 200, 0.01)',
  cTmaBorder:  'rgba(30, 90, 200, 0.70)',

  /** Class D */
  dFill:       'rgba(50, 130, 220, 0.06)',
  /** Map fill for D: near-clear, same reasoning as cTmaMapFill. */
  dMapFill:    'rgba(50, 130, 220, 0.01)',
  dBorder:     'rgba(50, 130, 220, 0.70)',

  /** Class A (not for VFR): dark magenta, darker than the class C CTR magenta. */
  aBorder:     'rgba(120, 20, 110, 0.90)',
  aFill:       'rgba(120, 20, 110, 0.10)',
  /** Class B/C/D share the blue of cTmaBorder. Class E: same blue, drawn as a
   *  thick line only. Class F (advisory): lighter, thin line. */
  eBorder:     'rgba(30, 90, 200, 0.85)',
  eFill:       'rgba(30, 90, 200, 0.05)',
  fBorder:     'rgba(90, 150, 220, 0.75)',
  fFill:       'rgba(90, 150, 220, 0.05)',

  /** Controlled airspace whose ICAO class the source does not give (class "CTR"/"TMA"/"CTA", see
   *  CLASSLESS_CONTROLLED_TYPES): a neutral grey drawn like class B/C/D (solid line, inset band), so it reads as
   *  "controlled, clearance needed" without claiming a class. */
  unknownCtlFill:   'rgba(95, 95, 105, 0.10)',
  unknownCtlBorder: 'rgba(95, 95, 105, 0.85)',

  /** Class G — RMZ / ATZ zones */
  gFill:       'rgba(120, 120, 120, 0.12)',
  gBorder:     'rgba(60, 70, 95, 0.9)',
  /** RMZ / ATZ / TMZ label text: darker than the line so it reads over terrain and fills. */
  gLabel:      '#2b3245',

  /** Restricted (R), danger (D) and prohibited (P) areas: red. */
  rFill:       'rgba(215, 30, 40, 0.14)',
  /** Map fill for R/D/P: faint, same reasoning as cTmaMapFill. These areas are
   *  often stacked several deep and overlapping fills multiply, which hid the
   *  map below; the border and the inset band (RESTRICTED_INSET) carry the
   *  shape. (rFill and traFill: vertical profile and native popup.) */
  rMapFill:    'rgba(215, 30, 40, 0.03)',
  rBorder:     'rgba(215, 30, 40, 0.85)',

  /** TRA (Temporary Reserved Area) and TSA (Temporary Segregated Area) — lighter variant of restricted */
  traFill:     'rgba(220, 100, 0, 0.07)',
  /** Map fill for TRA/TSA: faint, see rMapFill. Much lower and a single area shows no tint at all. */
  traMapFill:  'rgba(220, 100, 0, 0.03)',
  traBorder:   'rgba(220, 100, 0, 0.55)',

  /** Glider activity area */
  gldrFill:    'rgba(0, 160, 80, 0.07)',
  gldrBorder:  'rgba(0, 160, 80, 0.70)',

  /** Model flying area */
  modelFill:   'rgba(200, 150, 0, 0.07)',
  modelBorder: 'rgba(200, 150, 0, 0.70)',

  /** Nature reserve (NRA: keep the published height above it, e.g. 2000 ft AGL in Germany) */
  nraFill:     'rgba(0, 135, 135, 0.07)',
  nraBorder:   'rgba(0, 135, 135, 0.70)',

  /** Military low-flying area (LFA) */
  // parachute drop zones: more present than the other activity areas (a hazard, shown by default)
  paraFill:    'rgba(225, 100, 20, 0.12)',
  paraBorder:  'rgba(225, 100, 20, 0.85)',
  lfaFill:     'rgba(110, 90, 160, 0.07)',
  lfaBorder:   'rgba(110, 90, 160, 0.70)',

  /** Transparent — used as MapLibre expression fallback */
  transparent: 'rgba(0, 0, 0, 0)',
} as const

/** Inset band of the restricted, danger, TRA and TSA areas on the map (px, opacity). It shows which side of the border the
 *  area is on, since the fill (rMapFill, traMapFill) is too faint to. `notStartedOpacity`: the dimmed band of an area
 *  whose validity has not started yet (web only). */
export const RESTRICTED_INSET = { width: 8, offset: 4, opacity: 0.3, notStartedOpacity: 0.12 } as const

/** Map colour of NOTAM areas, points and highlights: pink, apart from the red restricted areas. */
export const NOTAM_COLOR = '#e64980'
/** Map colour of areas the Daily Use Plan has active now: amber. */
export const DAILY_USE_PLAN_COLOR = '#f08c00'

/** Map fill opacity of the overlays for areas active now or named by a NOTAM. Low, because they lie on top of the airspace fills
 *  and of each other; their coloured borders carry the shape. */
export const ACTIVE_AREA_FILL_OPACITY = {
  /** NOTAM circles and polygons */
  notam: 0.05,
  /** charted areas a NOTAM names */
  notamMatched: 0.06,
  /** areas the Daily Use Plan has active now */
  dailyUsePlan: 0.06,
} as const

export type AirspaceColorKey = keyof typeof AIRSPACE_COLORS

/**
 * The data's `class` bucket 'D' mixes ICAO Class D (type CTR/TMA) with danger
 * areas (type 'D'). Danger areas belong in the red restricted bucket, so every
 * consumer that keys on class should read it through this helper.
 */
export function airspaceDisplayClass(cls: string, type: string): string {
  if (cls === 'D' && type === 'D') return 'R'
  // A controlled area or TRA/TSA without any class: file it under its type like the data pipeline does (see
  // CLASSLESS_CONTROLLED_TYPES, TEMPORARY_RESERVED_CLASSES).
  if (!cls && (isClasslessControlled(type) || isTemporaryReserved(type))) return type
  return cls
}

/** ICAO classes that describe controlled/advisory airspace drawn as CTR or TMA/CTA. Class G is deliberately absent: it is the default airspace everywhere. */
export const CONTROLLED_CLASSES = ['A', 'B', 'C', 'D', 'E', 'F'] as const
export type ControlledClass = (typeof CONTROLLED_CLASSES)[number]

/**
 * Controlled airspace whose source record has no ICAO class: the data pipeline then sets `class` to the type ("CTR", "TMA",
 * "CTA"). It is still controlled airspace: drawn on the CTR / TMA-CTA layers with an "unknown class" label, and treated as
 * needing a clearance (the safe assumption) by alerts, the profile and the pre-flight check.
 */
export const CLASSLESS_CONTROLLED_TYPES = ['CTR', 'TMA', 'CTA'] as const

/** Whether a display class is controlled airspace of unknown ICAO class (see CLASSLESS_CONTROLLED_TYPES). */
export function isClasslessControlled(cls: string): boolean {
  return (CLASSLESS_CONTROLLED_TYPES as readonly string[]).includes(cls)
}

/**
 * Temporary reserved / segregated areas: TRA, and TSA (temporary segregated area, e.g. Denmark's military areas from
 * FL125). A TSA is drawn and treated exactly like a TRA (orange, the restricted layer group and switch, restricted alert
 * category, profile band); only its name says TSA.
 */
export const TEMPORARY_RESERVED_CLASSES = ['TRA', 'TSA'] as const

/** Whether a display class is a temporary reserved or segregated area (TRA, TSA). */
export function isTemporaryReserved(cls: string): boolean {
  return (TEMPORARY_RESERVED_CLASSES as readonly string[]).includes(cls)
}

/** Classes drawn on the controlled-airspace (CTR, TMA/CTA) layers: ICAO A-F plus controlled airspace of unknown class. */
export const CONTROLLED_LAYER_CLASSES: readonly string[] = [...CONTROLLED_CLASSES, ...CLASSLESS_CONTROLLED_TYPES]

/** Whether a display class is drawn as controlled airspace (ICAO A-F, or controlled of unknown class). */
export function isControlledLayerClass(cls: string): boolean {
  return CONTROLLED_LAYER_CLASSES.includes(cls)
}

/** Whether VFR flight in an airspace of this display class needs an ATC clearance: ICAO A-D, and controlled airspace whose
 *  class is unknown (assume the stricter case). */
export function needsClearance(cls: string): boolean {
  return cls === 'A' || cls === 'B' || cls === 'C' || cls === 'D' || isClasslessControlled(cls)
}

/** Types that are structural zones inside uncontrolled airspace or not airspace to draw (RMZ/ATZ/TMZ get their own style, FIR/UIR none). */
export const ZONE_TYPES = ['RMZ', 'ATZ', 'TMZ'] as const

/** Same colour with a different alpha, for rgba() palette strings. */
export function withAlphaColor(color: string, alpha: number): string {
  return color.replace(/rgba?\(([^)]*)\)/, (_m, inner: string) => {
    const [r, g, b] = inner.split(',').map((v) => v.trim())
    return `rgba(${r}, ${g}, ${b}, ${alpha})`
  })
}

/**
 * Border/fill colours of a controlled-airspace polygon by ICAO class and type.
 * The colour follows what the pilot must do: A (not for VFR) dark magenta;
 * B/C/D (clearance needed) blue with an inset band; E (no clearance) the same
 * blue as a thicker line only, no band or fill; F (advisory) a thin lighter
 * line. Controlled airspace of unknown class (class = its type, see
 * CLASSLESS_CONTROLLED_TYPES) is drawn like B/C/D in a neutral grey.
 * `fill` is the profile/popup fill, `mapFill` the near-clear map fill
 * for TMA/CTA (their sectors overlap heavily) while CTRs keep `fill`.
 * `band` scales the inset band's opacity, `width` the border width.
 */
export type ControlledStyle = { border: string; fill: string; mapFill: string; band: number; width: number }
export function controlledStyle(cls: string, type: string): ControlledStyle {
  const A = AIRSPACE_COLORS
  const isCtr = type === 'CTR'
  const clear = (c: string) => withAlphaColor(c, 0.01)
  if (isClasslessControlled(cls)) return controlledStyleUnknown(type)
  switch (cls) {
    case 'A': return { border: A.aBorder, fill: A.aFill, mapFill: isCtr ? A.aFill : clear(A.aBorder), band: 1, width: 1 }
    case 'B': return { border: A.cTmaBorder, fill: A.cTmaFill, mapFill: isCtr ? A.cTmaFill : A.cTmaMapFill, band: 1, width: 1 }
    case 'C': return isCtr
      ? { border: A.cCtrBorder, fill: A.cCtrFill, mapFill: A.cCtrFill, band: 1, width: 1 }
      : { border: A.cTmaBorder, fill: A.cTmaFill, mapFill: A.cTmaMapFill, band: 1, width: 1 }
    case 'D': return { border: A.cTmaBorder, fill: A.dFill, mapFill: isCtr ? A.dFill : A.dMapFill, band: 1, width: 1 }
    case 'E': return { border: A.eBorder, fill: A.eFill, mapFill: clear(A.eBorder), band: 0, width: 2 }
    case 'F': return { border: A.fBorder, fill: A.fFill, mapFill: clear(A.fBorder), band: 0, width: 0.7 }
    default:  return { border: A.gBorder, fill: A.gFill, mapFill: A.transparent, band: 0, width: 1 }
  }
}

/** Style of controlled airspace of unknown ICAO class (any CLASSLESS_CONTROLLED_TYPES class): drawn like B/C/D
 *  (clearance assumed) in the neutral grey. */
export function controlledStyleUnknown(type: string): ControlledStyle {
  const A = AIRSPACE_COLORS
  return { border: A.unknownCtlBorder, fill: A.unknownCtlFill, mapFill: type === 'CTR' ? A.unknownCtlFill : withAlphaColor(A.unknownCtlBorder, 0.01), band: 1, width: 1 }
}

function relLuminance(r: number, g: number, b: number): number {
  const lin = (v: number) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/** WCAG contrast ratio of two relative luminances. */
function contrastRatio(l1: number, l2: number): number {
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1]
  return (hi + 0.05) / (lo + 0.05)
}

/**
 * Colours for a class/type chip in the airspace popup: the class colour as an
 * opaque background with white or near-black text, whichever contrasts more.
 * Readable on every UI theme (a solid chip does not depend on the sheet behind
 * it), unlike the old class-colour text on a dark sheet: the TMA/CTA blue was
 * unreadable there in flight.
 */
export function airspaceBadgeColors(color: string): { bg: string; fg: string } {
  const m = color.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/)
  if (!m) return { bg: color, fg: '#ffffff' }
  const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const l = relLuminance(r, g, b)
  const fg = contrastRatio(l, 1) >= contrastRatio(l, relLuminance(17, 17, 17)) ? '#ffffff' : '#111111'
  return { bg: `rgb(${r}, ${g}, ${b})`, fg }
}

/**
 * Outline colour for a small airspace shape (popup thumbnail) on the sheet:
 * the class colour made opaque and, on a dark sheet, lightened toward white
 * so dark blues stay visible. Light sheets keep the plain opaque colour.
 */
export function airspaceOutlineColor(color: string, darkSheet: boolean): string {
  const m = color.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/)
  if (!m) return color
  const mix = darkSheet ? 0.4 : 0
  const ch = (v: string | undefined) => Math.round(Number(v) + (255 - Number(v)) * mix)
  return `rgb(${ch(m[1])}, ${ch(m[2])}, ${ch(m[3])})`
}

/**
 * Colour of an airspace drawn as a 3D volume (walls, outlines): the border
 * colour the 2D map gives the same polygon, so a volume reads as the shape on
 * the chart. RMZ / ATZ / TMZ go by type (the data files them under various
 * classes), danger areas with the restricted ones.
 */
export function airspaceVolumeColor(cls: string, type: string): string {
  const A = AIRSPACE_COLORS
  if ((ZONE_TYPES as readonly string[]).includes(type)) return A.gBorder
  const d = airspaceDisplayClass(cls, type)
  if ((CONTROLLED_CLASSES as readonly string[]).includes(d)) return controlledStyle(d, type).border
  switch (d) {
    case 'R': case 'P': return A.rBorder
    case 'TRA': return A.traBorder
    case 'GLDR': return A.gldrBorder
    case 'MODEL': return A.modelBorder
    case 'NRA': return A.nraBorder
    case 'PARA': return A.paraBorder
    case 'LFA': return A.lfaBorder
    default: return A.gBorder
  }
}

/** [r, g, b, a] in 0..1 of an rgba()/rgb() or #rrggbb palette string (for GPU colour attributes). */
export function rgbaUnit(color: string): [number, number, number, number] {
  const h = color.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?$/i)
  if (h) return [parseInt(h[1]!, 16) / 255, parseInt(h[2]!, 16) / 255, parseInt(h[3]!, 16) / 255, h[4] ? parseInt(h[4], 16) / 255 : 1]
  const m = color.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)/)
  if (!m) return [0.5, 0.5, 0.5, 1]
  return [Number(m[1]) / 255, Number(m[2]) / 255, Number(m[3]) / 255, m[4] != null ? Number(m[4]) : 1]
}
