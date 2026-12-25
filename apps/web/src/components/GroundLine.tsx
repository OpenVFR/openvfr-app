import { useUnits } from '../db/useSettings'
import { useGroundHere } from '../hooks/useGroundHere'
import css from './GroundLine.module.css'

/** The ground height at a tapped point, and the highest terrain around it where that is clearly higher. */
export default function GroundLine({ lat, lng }: { lat: number; lng: number }) {
  const [units] = useUnits()
  const { ground, around, loading } = useGroundHere(lat, lng, units)
  return (
    <div className={css.ground}>
      <span>{ground ?? (loading ? 'Ground …' : 'Ground height not known')}</span>
      {around && <span className={css.around}>{around}</span>}
    </div>
  )
}
