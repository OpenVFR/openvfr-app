/**
 * primaryFrequency -- the one frequency a pilot calls first at an aerodrome
 * (tower, else AFIS, else the information/radio station ...), so every
 * surface that shows "the" frequency of a field (aerodrome card header,
 * airfield brief) shows the same one.
 */

/** Services in the order they count as the aerodrome's primary voice frequency. */
export const PRIMARY_FREQ_ORDER = ['TWR', 'AFIS', 'INFO', 'APP', 'RDO', 'RADIO', 'COM'] as const

export interface FrequencyLike {
  service: string
  freq_mhz: number | null | undefined
}

/**
 * The primary frequency entry, or null. A field whose stations are all of
 * other services gets its first listed frequency only with `anyService`.
 */
export function primaryFrequency<F extends FrequencyLike>(
  freqs: readonly F[] | null | undefined,
  opts: { anyService?: boolean } = {},
): (F & { freq_mhz: number }) | null {
  const list = (freqs ?? []).filter((f): f is F & { freq_mhz: number } => typeof f.freq_mhz === 'number')
  for (const svc of PRIMARY_FREQ_ORDER) {
    const m = list.find((f) => f.service === svc)
    if (m) return m
  }
  return opts.anyService ? list[0] ?? null : null
}
