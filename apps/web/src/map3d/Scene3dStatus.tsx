/**
 * Status card of the 3D view (top left): the airspace the previewed aircraft is in and the next one ahead, or the stack of
 * airspace over the middle of the map. One line until opened.
 */
import { useState } from 'react'
import { IconChevronDown, IconChevronUp, IconPlayerTrackNext } from '@tabler/icons-react'
import { airspaceVolumeColor } from '@open-vfr/shared/airspaceColors'
import { volumeTitle, type AirspaceVolume } from '@open-vfr/shared/scene3d/pathAirspace'
import type { AirspaceStatus } from './useAirspaceStatus'
import css from './Scene3dControls.module.css'

const limits = (v: AirspaceVolume) => `${v.lowerText} – ${v.upperText}`.replace(/\s*ft\s*/gi, ' ft ').replace(/\s+/g, ' ').trim()

function Row({ v }: { v: AirspaceVolume }) {
  const { title, kind } = volumeTitle(v)
  return (
    <div className={css.asRow} style={{ borderLeftColor: airspaceVolumeColor(v.cls, v.type) }}>
      <span className={css.asName}>{title}{kind && <span className={css.asKind}> {kind}</span>}</span>
      <span className={css.asSub}>{limits(v)}{v.approx ? ' ≈' : ''}{v.freq ? <> · <b>{v.freq}</b></> : null}</span>
    </div>
  )
}

export default function Scene3dStatus({ status, aheadLabel, onGoTo }: {
  status: AirspaceStatus
  /** "3.2 NM · 2 min" from here to a value on the path. */
  aheadLabel: (at: number) => string
  onGoTo: (at: number) => void
}) {
  const [open, setOpen] = useState(false)
  const { list, next, kind } = status
  const more = list.length > 1
  // Closed: on a path the lowest-reaching one is what the pilot deals with; over the map centre the one from the ground up.
  const first = list[list.length - 1]
  return (
    <section className={css.status} aria-label={kind === 'path' ? 'Airspace along the route' : 'Airspace at the middle of the map'}>
      <button type="button" className={css.asHead} onClick={() => setOpen((o) => !o)} disabled={!more} aria-expanded={more ? open : undefined}>
        <span className={css.asBody}>
          <span className={css.heading}>{kind === 'path' ? 'In' : 'Map centre'}</span>
          {open && more ? list.map((v) => <Row key={v.index} v={v} />)
            : first ? <Row v={first} /> : <span className={css.asSub}>None of the airspace shown</span>}
        </span>
        {more && <span className={css.asMore}>{!open && `+${list.length - 1}`}{open ? <IconChevronUp size={16} /> : <IconChevronDown size={16} />}</span>}
      </button>
      {next && (
        <button type="button" className={css.asHead} onClick={() => onGoTo(next.enterAt)} title="Go to where the path enters it">
          <span className={css.asBody}>
            <span className={css.heading}>Next · {aheadLabel(next.enterAt)}</span>
            <Row v={next.volume} />
          </span>
          <span className={css.asMore}><IconPlayerTrackNext size={16} /></span>
        </button>
      )}
    </section>
  )
}
