/**
 * On-map controls of the 3D view (web, so mostly a desktop browser): one bar
 * at the bottom left with targets large enough for touch, an options sheet
 * above it, and a short note saying what the picture is (and is not).
 *
 * - Flying: camera (Behind / Cockpit / High), Follow after a hand gesture.
 * - Planning with a route: play the route preview, speed, a position slider.
 * - Always: tilt up / down, reset, options, leave 3D.
 */
import { useState } from 'react'
import {
  IconPlayerPlayFilled, IconPlayerPauseFilled, IconPlayerStopFilled, IconChevronUp, IconChevronDown,
  IconAdjustmentsHorizontal, IconX, IconFocus2,
} from '@tabler/icons-react'
import type { View3dSettings } from '@open-vfr/shared/scene3d/view3dSettings'
import { LEVEL_BAND_OPTIONS_FT } from '@open-vfr/shared/scene3d/view3dSettings'
import { CAMERA_VIEWS, type CameraView3d } from '@open-vfr/shared/scene3d/camera3d'
import { formatNumber } from '@open-vfr/shared/formatNumber'
import type { Scene3dState } from './useScene3d'
import type { MissingAirspace } from './useAirspaceVolumes'
import type { Player3d } from './player'
import css from './Scene3dControls.module.css'

const VIEW_LABEL: Record<CameraView3d, string> = { chase: 'Behind', pilot: 'Cockpit', overview: 'High' }
const NEXT_VIEW: Record<CameraView3d, CameraView3d> = { chase: 'pilot', pilot: 'overview', overview: 'chase' }
const ICON = { size: 22, stroke: 1.8 } as const

function missingText(m: MissingAirspace): string {
  if (m === 'all') return 'airspace could not be loaded'
  return m.length > 0 ? `airspace missing: ${m.map((cc) => cc.toUpperCase()).join(', ')}` : ''
}

function Toggle({ label, hint, on, onChange }: { label: string; hint?: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className={css.toggle} title={hint}>
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  )
}

function Chips<T extends string | number>({ value, options, label, onChange }: { value: T; options: readonly T[]; label: (v: T) => string; onChange: (v: T) => void }) {
  return (
    <div className={css.chips} role="radiogroup">
      {options.map((o) => (
        <button key={String(o)} type="button" role="radio" aria-checked={o === value}
          className={`${css.chip} ${o === value ? css.chipOn : ''}`} onClick={() => onChange(o)}>{label(o)}</button>
      ))}
    </div>
  )
}

export default function Scene3dControls({ state, settings, onSettings, player, flying, noAltitude, onExit }: {
  state: Scene3dState
  settings: View3dSettings
  onSettings: (patch: Partial<View3dSettings>) => void
  /** The route preview or a flight-log replay; null when there is nothing to play. */
  player: Player3d | null
  flying: boolean
  /** In flight without an altitude from the GPS: no aircraft in 3D, the flat map follows instead. */
  noAltitude: boolean
  onExit: () => void
}) {
  const [sheet, setSheet] = useState(false)
  const showCamera = flying || !!player?.active
  const missing = missingText(state.missing)
  const qnhText = state.qnh
    ? `FL on QNH ${formatNumber(Math.round(state.qnh.qnhHpa))}`
    : 'FL on 1013 hPa (no QNH)'

  return (
    <>
      <div className={css.note} role="note">
        <strong>3D</strong> · not for navigation{flying ? '' : ` · terrain is generalised · ${qnhText}`}
        {noAltitude && <span className={css.incomplete}> · no GPS altitude: seen from above</span>}
        {missing && <span className={css.incomplete}> · {missing}</span>}
        {state.building ? ' · building…' : ''}
      </div>

      {sheet && (
        <div className={css.sheet} role="dialog" aria-label="3D view options">
          <div className={css.sheetHead}>
            <span>3D view</span>
            <button type="button" className={css.iconBtn} onClick={() => setSheet(false)} aria-label="Close options"><IconX {...ICON} /></button>
          </div>
          <div className={css.section}>
            <div className={css.heading}>Airspace</div>
            <Toggle label="Volumes" hint="Airspace as volumes between their published floor and ceiling" on={settings.volumes} onChange={(v) => onSettings({ volumes: v })} />
            <Toggle label="Ceilings" hint="Faint surfaces at ceilings and raised floors" on={settings.caps} onChange={(v) => onSettings({ caps: v })} />
            <Toggle label="Fade other levels" hint="Fade airspace wholly above or below your altitude (planned levels when not flying)" on={settings.levelBand} onChange={(v) => onSettings({ levelBand: v })} />
            {settings.levelBand && (
              <Chips value={settings.levelBandFt} options={LEVEL_BAND_OPTIONS_FT} label={(v) => `±${formatNumber(v)} ft`} onChange={(v) => onSettings({ levelBandFt: v })} />
            )}
          </div>
          <div className={css.section}>
            <div className={css.heading}>Ground</div>
            <Toggle label="Satellite ground" hint="Satellite image on the terrain while planning. In flight the map is used." on={settings.satellite} onChange={(v) => onSettings({ satellite: v })} />
            <Toggle label="Clean view" hint="Hides flat map symbols, and obstacles and landmarks away from the route and the middle of the view" on={settings.clean} onChange={(v) => onSettings({ clean: v })} />
            <Toggle label="Relief shading" on={settings.relief} onChange={(v) => onSettings({ relief: v })} />
            <Toggle label="Buildings" hint="Buildings from the basemap at their height, when zoomed in. Heights are often estimated." on={settings.buildings} onChange={(v) => onSettings({ buildings: v })} />
            <Toggle label="Peaks" hint="Mountain peaks with their elevation" on={settings.peaks} onChange={(v) => onSettings({ peaks: v })} />
            <div className={css.row}>
              <span className={css.rowLabel}>Height scale</span>
              <Chips value={settings.exaggeration} options={[1, 1.5, 2] as const} label={(v) => `${v}×`} onChange={(v) => onSettings({ exaggeration: v })} />
            </div>
          </div>
          <div className={css.section}>
            <div className={css.heading}>Camera</div>
            <Chips value={settings.view} options={CAMERA_VIEWS} label={(v) => VIEW_LABEL[v]} onChange={(v) => onSettings({ view: v })} />
            <Toggle label="Smooth motion" hint="A few extra frames between position updates. Uses more battery." on={settings.smooth} onChange={(v) => onSettings({ smooth: v })} />
          </div>
          <p className={css.fine}>
            Heights are approximate: terrain is a generalised model (peaks can read low) and flight levels are placed with the
            QNH shown, at standard temperature. Never use this view to judge terrain or obstacle clearance.
          </p>
        </div>
      )}

      {/* In flight the bar sits at the bottom left, clear of the alerts and of the aircraft (lower middle) */}
      <div className={`${css.bar} ${flying ? css.barFlying : ''}`}>
        {player && !flying && (
          <div className={css.group}>
            {player.playing
              ? <button type="button" className={`${css.btn} ${css.on}`} onClick={player.pause} aria-label={player.labels.pause}><IconPlayerPauseFilled {...ICON} /></button>
              : <button type="button" className={css.btn} onClick={player.play} aria-label={player.labels.play} title={player.labels.hint}><IconPlayerPlayFilled {...ICON} /></button>}
            {player.active && (
              <>
                <button type="button" className={css.btn} onClick={player.stop} aria-label={player.labels.stop}><IconPlayerStopFilled {...ICON} /></button>
                <input className={css.slider} type="range" min={0} max={player.max} step={player.step} value={player.value}
                  aria-label={player.labels.position} onChange={(e) => player.seek(Number(e.target.value))} />
                <span className={css.progress}>{player.valueLabel}</span>
                <button type="button" className={`${css.btn} ${css.speed}`} aria-label={`Speed ${player.speedLabel}, change`} onClick={player.nextSpeed}>{player.speedLabel}</button>
              </>
            )}
          </div>
        )}
        {showCamera && (
          <div className={css.group}>
            {flying
              ? <button type="button" className={`${css.btn} ${css.wide}`} aria-label={`Camera: ${VIEW_LABEL[settings.view]}. Change`}
                  onClick={() => onSettings({ view: NEXT_VIEW[settings.view] })}><span className={css.camLabel}>{VIEW_LABEL[settings.view]}</span></button>
              : <Chips value={settings.view} options={CAMERA_VIEWS} label={(v) => VIEW_LABEL[v]} onChange={(v) => onSettings({ view: v })} />}
            {state.followPausedUntil != null && (
              <button type="button" className={`${css.btn} ${css.wide} ${css.attn}`} onClick={state.resumeFollow}>
                <IconFocus2 {...ICON} /><span>Follow</span>
              </button>
            )}
          </div>
        )}
        <div className={css.group}>
          {!flying && <>
            <button type="button" className={css.btn} onClick={() => state.tilt(10)} aria-label="Tilt towards the horizon"><IconChevronUp {...ICON} /></button>
            <button type="button" className={css.btn} onClick={() => state.tilt(-10)} aria-label="Tilt towards straight down"><IconChevronDown {...ICON} /></button>
          </>}
          <button type="button" className={`${css.btn} ${sheet ? css.on : ''}`} onClick={() => setSheet((s) => !s)} aria-label="3D view options" aria-expanded={sheet}>
            <IconAdjustmentsHorizontal {...ICON} />
          </button>
          <button type="button" className={`${css.btn} ${css.wide}`} onClick={onExit} aria-label="Back to the 2D map"><span className={css.twoD}>2D</span></button>
        </div>
      </div>
    </>
  )
}
