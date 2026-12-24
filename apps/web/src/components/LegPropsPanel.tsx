import { parseDecimal } from '@open-vfr/shared/parseDecimal'
import { useState, useEffect } from 'react'
import type { LegOverride } from '../db/index'
import { type Units, DEFAULT_UNITS, nmToDisplay, distLabel, ktsToDisplay, displayToKts, speedLabel } from '../utils/units'
import type { WindAloft } from '@open-vfr/shared/fetchWind'
import type { GlobalWind } from '../db/useSettings'
import css from './LegPropsPanel.module.css'
import { iasToTas } from '@open-vfr/shared/airspeed'
import { IconX } from '@tabler/icons-react'
import { formatMinSec } from '../utils/durationLabels'

interface Props {
  legIndex: number
  fromName: string
  toName:   string
  distNm:   number
  trueBrg:  number
  magBrg:   number
  override: LegOverride
  units?:   Units
  /** Altitude (ft) assumed when the leg has none: the aircraft's cruise altitude (IAS→TAS conversion). */
  defaultAltFt?: number
  /** Minimum safe altitude (ft) of this leg; 0 / undefined = unknown. */
  msaFt?: number
  /** False near departure/destination, where flying below MSA is normal. */
  msaApplies?: boolean
  /** Cruise IAS (kt) of the selected aircraft, used when the leg has no speed of its own. */
  defaultSpeedKts?: number
  /** Session-wide manual wind — used when the leg has no override of its own. */
  globalWind?: GlobalWind | null
  /** Forecast wind for this leg (takeoff time + position + altitude); null when unavailable. */
  forecastWind?: WindAloft | null
  forecastLoading?: boolean
  /** Current note on the destination waypoint (legIndex + 1). */
  wpNote?: string
  /** Called when the pilot saves or clears the destination waypoint note. */
  onSaveNote?: (destWpIdx: number, note: string) => void
  /** Whether the destination waypoint is a fuel stop (land and refuel). */
  fuelStop?: boolean
  /** Set when the destination is an intermediate point; marks or clears it as a fuel stop at once. */
  onSetFuelStop?: (destWpIdx: number, on: boolean) => void
  onSave:   (idx: number, override: LegOverride) => void
  onClose:  () => void
}

// Parse a numeric field; returns undefined if blank or NaN.
function parseField(val: string): number | undefined {
  const n = parseDecimal(val)
  return val.trim() === '' || isNaN(n) ? undefined : n
}

export default function LegPropsPanel({
  legIndex, fromName, toName, distNm, trueBrg, magBrg,
  override, units = DEFAULT_UNITS, defaultAltFt, msaFt, msaApplies = true, defaultSpeedKts, globalWind, forecastWind, forecastLoading, wpNote, onSaveNote, fuelStop = false, onSetFuelStop, onSave, onClose,
}: Props) {
  const [altFt,    setAltFt]    = useState(override.altFt    != null ? String(override.altFt)    : '')
  // Speed field is stored in kts internally; display in selected speed unit.
  const [speedKts, setSpeedKts] = useState(
    override.speedKts != null ? String(Math.round(ktsToDisplay(override.speedKts, units.speed))) : ''
  )
  const [windDir,  setWindDir]  = useState(override.windDir  != null ? String(override.windDir)  : '')
  const [windSpd,  setWindSpd]  = useState(
    override.windSpd != null ? String(Math.round(ktsToDisplay(override.windSpd, units.speed))) : ''
  )
  const [note, setNote] = useState(wpNote ?? '')
  // 'auto' = no per-leg wind override (global wind, else forecast); 'manual' = saved leg override.
  const [windMode, setWindMode] = useState<'auto' | 'manual'>(override.windDir != null || override.windSpd != null ? 'manual' : 'auto')
  const windLoading = !!forecastLoading && windMode === 'auto' && !globalWind
  const autoWind = globalWind ? { dirDeg: globalWind.dirDeg, speedKts: globalWind.speedKts } : forecastWind ?? null

  // Re-populate if the panel is re-used for a different leg.
  // Intentionally omits `override` from deps — it's used only for initialisation.
  // Including it would reset inputs on every parent re-render (e.g. when override
  // is `legOverrides[idx] ?? {}`, which creates a new object reference each time).
  useEffect(() => {
    setAltFt   (override.altFt    != null ? String(override.altFt)    : '')
    setSpeedKts(override.speedKts != null ? String(Math.round(ktsToDisplay(override.speedKts, units.speed))) : '')
    // Wind: per-leg override → global wind → forecast (filled by the effect below once it arrives)
    const manual = override.windDir != null || override.windSpd != null
    setWindMode(manual ? 'manual' : 'auto')
    const effDir = override.windDir  ?? autoWind?.dirDeg
    const effSpd = override.windSpd  ?? autoWind?.speedKts
    setWindDir (effDir != null ? String(Math.round(effDir))                               : '')
    setWindSpd (effSpd != null ? String(Math.round(ktsToDisplay(effSpd, units.speed)))    : '')
    setNote(wpNote ?? '')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [legIndex, units.speed])

  // Keep the fields in sync with the auto wind (forecast / global) until the pilot overrides it.
  useEffect(() => {
    if (windMode !== 'auto') return
    setWindDir(autoWind ? String(Math.round(autoWind.dirDeg)) : '')
    setWindSpd(autoWind ? String(Math.round(ktsToDisplay(autoWind.speedKts, units.speed))) : '')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windMode, autoWind?.dirDeg, autoWind?.speedKts, units.speed])

  // Derived ground-speed + ETE when enough data is present.
  // speedKts field contains display-unit value; convert back to kts for calculations.
  const spd  = parseField(speedKts) != null ? displayToKts(parseField(speedKts)!, units.speed) : defaultSpeedKts
  const wDir = parseField(windDir)
  // windSpd field also in display unit
  const wSpd = parseField(windSpd)  != null ? displayToKts(parseField(windSpd)!,  units.speed) : undefined

  let gs: number | undefined
  let eteMin: number | undefined
  const tasKts = spd != null && spd > 0 ? iasToTas(spd, parseField(altFt) ?? defaultAltFt ?? 3500) : undefined

  if (spd != null && spd > 0) {
    if (wDir != null && wSpd != null && wSpd > 0) {
      // Wind correction angle (WCA) and ground speed via vector triangle.
      // The entered speed is IAS; wind correction uses TAS at the leg altitude.
      const brg  = (trueBrg * Math.PI) / 180
      const wRad = (wDir    * Math.PI) / 180
      // Headwind/crosswind components
      const hw = wSpd * Math.cos(wRad - brg) // positive = headwind
      const xw = wSpd * Math.sin(wRad - brg)
      const wca = Math.asin(Math.max(-1, Math.min(1, xw / tasKts!))) // capped to ±1
      gs = Math.round(tasKts! * Math.cos(wca) - hw)
    } else {
      gs = Math.round(tasKts!)
    }
    if (gs > 0) eteMin = (distNm / gs) * 60
  }

  function handleSave() {
    const rawSpeed = parseField(speedKts)
    const rawWind  = parseField(windSpd)
    onSave(legIndex, {
      altFt:    parseField(altFt),
      speedKts: rawSpeed != null ? displayToKts(rawSpeed, units.speed) : undefined,
      // Auto wind (forecast/global) is never frozen into the leg — only a manual entry is saved.
      windDir:  windMode === 'manual' ? parseField(windDir) : undefined,
      windSpd:  windMode === 'manual' && rawWind != null ? displayToKts(rawWind, units.speed) : undefined,
    })
    onSaveNote?.(legIndex + 1, note.trim())
    onClose()
  }

  function handleClear() {
    onSave(legIndex, {})
    onSaveNote?.(legIndex + 1, '')
    onClose()
  }

  return (
    <div className={css.panel}>
      <div className={css.header}>
        <span className={css.title}>Leg {legIndex + 1}</span>
        <span className={css.route}>{fromName} → {toName}</span>
        <button className={css.close} onClick={onClose} title="Close"><IconX size={14} aria-hidden="true" /></button>
      </div>

      {/* Read-only info row */}
      <div className={css.infoRow}>
        <span className={css.infoItem}><span className={css.infoLabel}>Dist</span> {nmToDisplay(distNm, units.distance).toFixed(1)} {distLabel(units.distance)}</span>
        <span className={css.infoItem}><span className={css.infoLabel}>Mag</span> {String(Math.round(magBrg)).padStart(3, '0')}°M</span>
        <span className={css.infoItem}><span className={css.infoLabel}>True</span> {String(Math.round(trueBrg)).padStart(3, '0')}°T</span>
      </div>

      {/* Editable fields */}
      <div className={css.fields}>
        <label className={css.field}>
          <span className={css.label}>Alt (ft)</span>
          <input
            className={css.input}
            type="number"
            min={0}
            max={50000}
            step={100}
            placeholder="e.g. 3500"
            value={altFt}
            onChange={e => setAltFt(e.target.value)}
          />
        </label>

        <label className={css.field}>
          <span className={css.label}>IAS ({speedLabel(units.speed)})</span>
          <input
            className={css.input}
            type="number"
            min={0}
            max={units.speed === 'kmh' ? 926 : 500}
            step={1}
            placeholder={defaultSpeedKts ? String(Math.round(ktsToDisplay(defaultSpeedKts, units.speed))) : (units.speed === 'kmh' ? 'e.g. 185' : 'e.g. 100')}
            value={speedKts}
            onChange={e => setSpeedKts(e.target.value)}
          />
        </label>

        <label className={css.field}>
          <span className={css.label}>Wind from (°T){windLoading ? ' …' : ''}</span>
          <input
            className={css.input}
            type="number"
            min={0}
            max={359}
            step={1}
            placeholder="e.g. 270"
            value={windDir}
            onChange={e => { setWindMode('manual'); setWindDir(e.target.value) }}
          />
        </label>

        <label className={css.field}>
          <span className={css.label}>Wind spd ({speedLabel(units.speed)}){windLoading ? ' …' : ''}</span>
          <input
            className={css.input}
            type="number"
            min={0}
            max={units.speed === 'kmh' ? 370 : 200}
            step={1}
            placeholder={units.speed === 'kmh' ? 'e.g. 28' : 'e.g. 15'}
            value={windSpd}
            onChange={e => { setWindMode('manual'); setWindSpd(e.target.value) }}
          />
        </label>
      </div>
      <div className={css.derived}>
        <span>
          <span className={css.infoLabel}>Wind</span>{' '}
          {windMode === 'manual' ? 'manual' : globalWind ? 'global (manual)' : forecastWind ? 'forecast' : windLoading ? 'loading…' : 'no forecast'}
        </span>
        {windMode === 'manual' && (
          <button type="button" onClick={() => setWindMode('auto')} title="Drop the manual wind and use global/forecast wind">
            Reset to {globalWind ? 'global' : 'forecast'}
          </button>
        )}
      </div>

      {/* Minimum safe altitude of this leg, with a one-tap raise when below it */}
      {msaFt != null && msaFt > 0 && (() => {
        const planned = parseField(altFt) ?? defaultAltFt ?? 3500
        const below = msaApplies && planned < msaFt
        return (
          <div className={css.derived}>
            <span className={below ? css.msaWarn : undefined}>
              <span className={css.infoLabel}>MSA</span> {msaFt.toLocaleString('en-US')} ft
              {below && ' — planned level is below it'}
            </span>
            {below && (
              <button type="button" onClick={() => setAltFt(String(msaFt))} title="Set this leg's altitude to its MSA (then Apply)">
                Raise to MSA
              </button>
            )}
          </div>
        )
      })()}

      {/* Derived TAS + GS + ETE */}
      {(gs != null || eteMin != null) && (
        <div className={css.derived}>
          {tasKts  != null && <span><span className={css.infoLabel}>TAS</span> {Math.round(ktsToDisplay(tasKts, units.speed))} {speedLabel(units.speed)}</span>}
          {gs      != null && <span><span className={css.infoLabel}>GS</span> {Math.round(ktsToDisplay(gs, units.speed))} {speedLabel(units.speed)}</span>}
          {eteMin  != null && (
            <span>
              <span className={css.infoLabel}>ETE</span>{' '}
              {formatMinSec(eteMin)}
            </span>
          )}
        </div>
      )}

      {/* Turning-point reminder note */}
      <div className={css.noteSection}>
        <label className={css.noteLabel} htmlFor="leg-note">
          Note at {toName}
        </label>
        <textarea
          id="leg-note"
          className={css.noteInput}
          rows={2}
          maxLength={200}
          placeholder="Reminder shown when this turning point becomes active…"
          value={note}
          onChange={e => setNote(e.target.value)}
        />
      </div>

      {onSetFuelStop && (
        <label className={css.fuelStopRow} title="The fuel plan starts a new hop with full tanks here">
          <input
            type="checkbox"
            checked={fuelStop}
            onChange={e => onSetFuelStop(legIndex + 1, e.target.checked)}
          />
          Land and refuel at {toName}
        </label>
      )}

      <div className={css.footer}>
        <button className={css.btnClear} onClick={handleClear}>Clear</button>
        <button className={css.btnSave}  onClick={handleSave}>Apply</button>
      </div>
    </div>
  )
}
