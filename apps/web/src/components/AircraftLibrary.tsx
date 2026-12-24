import { parseDecimal } from '@open-vfr/shared/parseDecimal'
import { useState, useEffect, useRef } from 'react'
import { useAircraftProfiles } from '../db/useAircraftProfiles'
import type { AircraftProfileDocType, AircraftCategory } from '../db/index'
import { extractPohViaServer, RateLimitError } from '../utils/pohExtract'
import { POH_FIELDS, type PohField } from '@open-vfr/shared/pohImport'
import { FUEL_CODES, FUEL_LABELS, normalizeFuelCodes, preferenceLabel } from '@open-vfr/shared/fuelTypes'
import { assistantReviewLabel, type FuelCode, type TransponderMode, type AdsbCode, type WakeCategory } from '@open-vfr/shared/types'
import { EQUIPMENT_LETTERS, STANDARD_EQUIPMENT_NOTE, WAKE_LABELS, ADSB_LABELS, fplAircraftItems, isIcaoType, normaliseEquipment, normaliseIcaoType, vhfFromEquipment } from '@open-vfr/shared/icaoFlightPlan'
import PohImportChooser from './PohImportChooser'
import { useSyncRejected } from '../sync/cloudSync'
import SyncRefusedNote from './SyncRefusedNote'
import css from './AircraftLibrary.module.css'
import { IconCheck, IconX, IconPlane, IconPencil, IconCopy } from '@tabler/icons-react'

// ---------------------------------------------------------------------------
// Category metadata
// ---------------------------------------------------------------------------

const CATEGORIES: { value: AircraftCategory; label: string; badge: string }[] = [
  { value: 'SEP',    label: 'Single-engine piston aeroplane', badge: 'SEP'    },
  { value: 'MEP',    label: 'Multi-engine piston aeroplane',  badge: 'MEP'    },
  { value: 'MICRO',  label: 'Microlight / ULM',       badge: 'MICRO'  },
  { value: 'GYRO',   label: 'Gyroplane / Autogyro',   badge: 'GYRO'   },
  { value: 'HELI',   label: 'Helicopter',             badge: 'HELI'   },
  { value: 'TMG',    label: 'Touring Motor Glider',   badge: 'TMG'    },
  { value: 'GLIDER', label: 'Glider / Sailplane',     badge: 'GLIDER' },
]

/** Categories that carry onboard fuel. Gliders have no fuel planning. */
const HAS_FUEL = (cat: AircraftCategory) => cat !== 'GLIDER'
/** Categories with an engine — show Climb / Descent section. */
const HAS_ENGINE = (cat: AircraftCategory) => cat !== 'GLIDER'
/** Categories with meaningful glide performance — show Glide section. */
/** Typical glide when the pilot picks a category that glides well (nothing is assumed for the others: 0 = not set). */
const TYPICAL_GLIDE: Partial<Record<AircraftCategory, { bestGlideIas: string; glideRatio: string }>> = {
  GLIDER: { bestGlideIas: '65', glideRatio: '30' },
  TMG:    { bestGlideIas: '60', glideRatio: '20' },
}

// ---------------------------------------------------------------------------
// Form state — all numeric fields as strings for controlled inputs.
// ---------------------------------------------------------------------------

type FormState = {
  name:             string
  registration:     string
  icaoType:         string
  category:         AircraftCategory
  cruiseAltFt:      string
  cruiseIas:        string
  fuelBurnLhr:      string
  maxFuelL:         string
  taxiFuelL:        string
  landingFuelL:     string
  holdingMin:       string
  diversionMin:     string
  contingencyPct:   string
  // Climb / Descent
  serviceCeilingFt: string
  rocSlFpm:         string
  rocCeilingFpm:    string
  climbIas:         string
  climbFuelLhr:     string
  descentFpm:       string
  descentIas:       string
  descentFuelLhr:   string
  // Glide
  bestGlideIas:     string
  glideRatio:       string
  takeoffSpeedKts:  string
  // Fuel grades and runway limits
  fuelTypes:        FuelCode[]
  minRunwayM:       string
  hardRunwayOnly:   boolean
  maxCrosswindKts:  string
  climbFuelCeilingLhr: string
  finalReserveMin:  string
  unusableFuelL:    string
  takeoffDist50ftM: string
  landingDist50ftM: string
  vs0Kts: string
  vs1Kts: string
  vxKts: string
  vfeKts: string
  vaKts: string
  vnoKts: string
  vneKts: string
  // Equipment: '' = not set
  transponder:      '' | TransponderMode
  // ICAO flight plan items
  wakeCategory:     '' | WakeCategory
  /** Item 10a: not set, S (standard), N (none) or the chosen letters. */
  equipmentMode:    'unset' | 'S' | 'N' | 'custom'
  equipmentLetters: string[]
  adsb:             '' | AdsbCode
  colour:           string
  modeSHex:         string
}

const EMPTY_FORM: FormState = {
  name:             '',
  registration:     '',
  icaoType:         '',
  category:         'SEP',
  cruiseAltFt:      '5000',
  cruiseIas:        '100',
  fuelBurnLhr:      '25',
  maxFuelL:         '150',
  taxiFuelL:        '5',
  landingFuelL:     '20',
  holdingMin:       '30',
  diversionMin:     '30',
  contingencyPct:   '10',
  serviceCeilingFt: '14000',
  rocSlFpm:         '700',
  rocCeilingFpm:    '100',
  climbIas:         '80',
  climbFuelLhr:     '30',
  descentFpm:       '500',
  descentIas:       '100',
  descentFuelLhr:   '15',
  bestGlideIas:     '0',
  glideRatio:       '0',
  takeoffSpeedKts:  '0',
  fuelTypes:        [],
  minRunwayM:       '0',
  hardRunwayOnly:   false,
  maxCrosswindKts:  '0',
  climbFuelCeilingLhr: '0',
  finalReserveMin:  '0',
  unusableFuelL:    '0',
  takeoffDist50ftM: '0',
  landingDist50ftM: '0',
  vs0Kts: '0',
  vs1Kts: '0',
  vxKts: '0',
  vfeKts: '0',
  vaKts: '0',
  vnoKts: '0',
  vneKts: '0',
  transponder:      '',
  wakeCategory:     '',
  equipmentMode:    'unset',
  equipmentLetters: [],
  adsb:             '',
  colour:           '',
  modeSHex:         '',
}

function profileToForm(p: AircraftProfileDocType): FormState {
  return {
    name:             p.name,
    registration:     p.registration,
    icaoType:         p.icaoType,
    category:         p.category ?? 'SEP',
    cruiseAltFt:      String(p.cruiseAltFt),
    cruiseIas:        String(p.cruiseIas),
    fuelBurnLhr:      String(p.fuelBurnLhr),
    maxFuelL:         String(p.maxFuelL),
    taxiFuelL:        String(p.taxiFuelL),
    landingFuelL:     String(p.landingFuelL),
    holdingMin:       String(p.holdingMin),
    diversionMin:     String(p.diversionMin || 30),
    contingencyPct:   String(p.contingencyPct),
    serviceCeilingFt: String(p.serviceCeilingFt ?? 0),
    rocSlFpm:         String(p.rocSlFpm ?? 0),
    rocCeilingFpm:    String(p.rocCeilingFpm ?? 0),
    climbIas:         String(p.climbIas ?? 0),
    climbFuelLhr:     String(p.climbFuelLhr ?? 0),
    descentFpm:       String(p.descentFpm ?? 0),
    descentIas:       String(p.descentIas ?? 0),
    descentFuelLhr:   String(p.descentFuelLhr ?? 0),
    bestGlideIas:     String(p.bestGlideIas ?? 0),
    glideRatio:       String(p.glideRatio ?? 0),
    takeoffSpeedKts:  String(p.takeoffSpeedKts ?? 0),
    fuelTypes:        normalizeFuelCodes(p.fuelTypes),
    minRunwayM:       String(p.minRunwayM ?? 0),
    hardRunwayOnly:   p.hardRunwayOnly === true,
    maxCrosswindKts:  String(p.maxCrosswindKts ?? 0),
    climbFuelCeilingLhr: String(p.climbFuelCeilingLhr ?? 0),
    finalReserveMin:  String(p.finalReserveMin ?? 0),
    unusableFuelL:    String(p.unusableFuelL ?? 0),
    takeoffDist50ftM: String(p.takeoffDist50ftM ?? 0),
    landingDist50ftM: String(p.landingDist50ftM ?? 0),
    vs0Kts: String(p.vs0Kts ?? 0),
    vs1Kts: String(p.vs1Kts ?? 0),
    vxKts: String(p.vxKts ?? 0),
    vfeKts: String(p.vfeKts ?? 0),
    vaKts: String(p.vaKts ?? 0),
    vnoKts: String(p.vnoKts ?? 0),
    vneKts: String(p.vneKts ?? 0),
    transponder:      p.transponder ?? '',
    wakeCategory:     p.wakeCategory ?? '',
    equipmentMode:    equipmentModeOf(p),
    equipmentLetters: equipmentModeOf(p) === 'custom' ? (normaliseEquipment(p.equipment).length ? [...normaliseEquipment(p.equipment)] : ['V']) : [],
    adsb:             p.adsb ?? '',
    colour:           p.colour ?? '',
    modeSHex:         p.modeSHex ?? '',
  }
}

/** A profile that only has the older radio flag opens as VHF (V) or none (N). */
function equipmentModeOf(p: { equipment?: readonly string[]; hasRadio?: boolean }): FormState['equipmentMode'] {
  const l = normaliseEquipment(p.equipment)
  if (l.length === 0) return p.hasRadio === true ? 'custom' : p.hasRadio === false ? 'N' : 'unset'
  return l[0] === 'S' ? 'S' : l[0] === 'N' ? 'N' : 'custom'
}

/** The equipment letters the form stands for (undefined = not set). */
function equipmentOf(f: Pick<FormState, 'equipmentMode' | 'equipmentLetters'>): string[] | undefined {
  if (f.equipmentMode === 'S') return ['S']
  if (f.equipmentMode === 'N') return ['N']
  if (f.equipmentMode === 'custom') { const l = normaliseEquipment(f.equipmentLetters); return l.length ? l : undefined }
  return undefined
}

function parseNum(s: string, fallback = 0): number {
  const n = parseDecimal(s)
  return isNaN(n) ? fallback : n
}

function formErrors(f: FormState): Record<string, string> {
  const e: Record<string, string> = {}
  if (!f.name.trim())                         e.name           = 'Required'
  if (!f.registration.trim())                 e.registration   = 'Required'
  if (parseNum(f.cruiseAltFt) <= 0)           e.cruiseAltFt    = 'Must be > 0'
  if (parseNum(f.cruiseIas)   <= 0)           e.cruiseIas      = 'Must be > 0'
  if (HAS_FUEL(f.category)) {
    if (parseNum(f.fuelBurnLhr) <= 0)         e.fuelBurnLhr    = 'Must be > 0'
    if (parseNum(f.maxFuelL)    <= 0)         e.maxFuelL       = 'Must be > 0'
    if (parseNum(f.contingencyPct) < 0)       e.contingencyPct = 'Must be ≥ 0'
  }
  if (parseNum(f.minRunwayM) < 0)             e.minRunwayM     = 'Must be ≥ 0'
  return e
}

// ---------------------------------------------------------------------------
// Field row helper — label + input in a two-column layout.
// ---------------------------------------------------------------------------

interface FieldProps {
  label:    string
  unit?:    string
  value:    string
  error?:   string
  type?:    string
  placeholder?: string
  tooltip?: string
  /** Set after a POH import when this field needs checking (not found, or looks wrong). */
  pohNote?: string
  /** POH page the imported value came from. */
  pohPage?: string
  onChange: (v: string) => void
}

function Field({ label, unit, value, error, type = 'text', placeholder, tooltip, pohNote, pohPage, onChange }: FieldProps) {
  const base = tooltip ?? label
  const page = pohPage ? ` (POH page ${pohPage})` : ''
  const tip = pohNote ? `${base} — ${pohNote}${page}` : `${base}${page}`
  return (
    <div className={`${css.field}${error ? ` ${css.fieldError}` : ''}${pohNote ? ` ${css.fieldPohMissing}` : ''}`}>
      <label className={css.fieldLabel} title={tip}>
        {label}{unit && <span className={css.fieldUnit}>{unit}</span>}
        {pohNote && <span className={css.pohMissingBadge} title={`${pohNote}${page}`}>?</span>}
      </label>
      <input
        className={css.fieldInput}
        type={type}
        value={value}
        placeholder={placeholder}
        title={tip}
        onChange={e => onChange(e.target.value)}
      />
      {error && <span className={css.fieldErrorMsg}>{error}</span>}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export default function AircraftLibrary({
  selectedId,
  onSelect,
}: {
  selectedId?: string
  onSelect?: (id: string | null) => void
}) {
  const { profiles, saveProfile, deleteProfile, duplicateProfile } = useAircraftProfiles()
  const refusedAircraft = useSyncRejected('user_aircraft_profiles')

  // 'list' | 'new' | edit-id
  const [mode,      setMode]      = useState<'list' | 'new' | string>('list')
  const [form,      setForm]      = useState<FormState>(EMPTY_FORM)
  const [errors,    setErrors]    = useState<Record<string, string>>({})
  const [saving,    setSaving]    = useState(false)
  const [deleteId,  setDeleteId]  = useState<string | null>(null)

  // POH import state
  const pohInputRef       = useRef<HTMLInputElement>(null)
  const pohFileRef        = useRef<File | null>(null)
  const pohRetriesRef     = useRef(0)
  const countdownTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const [pohState,     setPohState]     = useState<'idle' | 'extracting' | 'querying' | 'done' | 'error' | 'retrying'>('idle')
  const [pohError,     setPohError]     = useState('')
  const [pohCountdown, setPohCountdown] = useState(0)
  const [pohStage,     setPohStage]     = useState('')
  const [pohElapsedSec, setPohElapsedSec] = useState(0)
  const elapsedTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  // Fields from the last POH import that need checking (not found, or a value
  // that looks wrong) — surfaced as a "?" badge next to the field so the user
  // verifies them rather than silently trusting a stale/default value.
  const [pohNotes, setPohNotes] = useState<Map<keyof FormState, string>>(new Map())
  // POH page per imported value, shown in the field's tooltip.
  const [pohPages, setPohPages] = useState<Map<keyof FormState, string>>(new Map())
  const [assistantApplied, setAssistantApplied] = useState(false)
  const poh = (key: keyof FormState) => ({ pohNote: pohNotes.get(key), pohPage: pohPages.get(key) })
  // Closing the panel mid-import stops the timers: a pending rate-limit retry would
  // otherwise upload the POH again (a paid extraction) after the pilot has left.
  useEffect(() => () => {
    if (countdownTimerRef.current) clearInterval(countdownTimerRef.current)
    if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current)
    countdownTimerRef.current = null
    elapsedTimerRef.current = null
    pohFileRef.current = null
  }, [])

  // When entering edit mode, populate form from the profile.
  // Also cancel any pending retry countdown when the user navigates away.
  useEffect(() => {
    if (mode === 'list' || mode === 'new') {
      if (countdownTimerRef.current) { clearInterval(countdownTimerRef.current); countdownTimerRef.current = null }
      if (elapsedTimerRef.current)   { clearInterval(elapsedTimerRef.current);   elapsedTimerRef.current = null }
      pohFileRef.current = null
      setPohState('idle'); setPohError(''); setPohCountdown(0); setPohStage(''); setPohElapsedSec(0)
      if (mode === 'new') setForm(EMPTY_FORM)
      setErrors({})
      setPohNotes(new Map())
      setPohPages(new Map())
      setAssistantApplied(false)
      return
    }
    const p = profiles.find(x => x.id === mode)
    if (p) { setForm(profileToForm(p)); setErrors({}) }
  }, [mode]) // eslint-disable-line react-hooks/exhaustive-deps

  /** Changing the category fills in a typical glide for gliders and motor gliders, when none is set yet. */
  function setCategory(cat: AircraftCategory) {
    setForm(f => ({ ...f, category: cat, ...((parseNum(f.glideRatio) || 0) === 0 ? TYPICAL_GLIDE[cat] ?? {} : {}) }))
  }

  function set(key: keyof FormState, val: string) {
    setForm(f => ({ ...f, [key]: val }))
    setErrors(e => { const n = { ...e }; delete n[key]; return n })
    // Manual edit — user has reviewed/overridden this field, clear the badge.
    setPohNotes(m => { if (!m.has(key)) return m; const n = new Map(m); n.delete(key); return n })
  }

  /**
   * Merge imported POH values into the form. Fields without a value keep the
   * user's entry and get a "not found" note; `warnings` mark values to check.
   */
  function applyPohValues(
    values: Partial<Record<PohField, string>>,
    warnings: Partial<Record<PohField, string>> = {},
    pages: Partial<Record<PohField, string>> = {},
    fuelTypes: FuelCode[] = [],
    category: AircraftCategory | null = null,
  ) {
    const notes = new Map<keyof FormState, string>()
    const pageMap = new Map<keyof FormState, string>()
    const patch: Partial<FormState> = {}
    for (const key of POH_FIELDS) {
      const v = values[key]
      if (v === undefined) notes.set(key, 'not found in POH, verify manually')
      else {
        patch[key] = v
        if (warnings[key]) notes.set(key, `${warnings[key]}, check against the POH`)
        if (pages[key]) pageMap.set(key, pages[key]!)
      }
    }
    setPohNotes(notes)
    setPohPages(pageMap)
    if (fuelTypes.length > 0) patch.fuelTypes = fuelTypes
    if (category) patch.category = category
    setForm(f => ({ ...f, ...patch }))
  }

  async function runExtraction(file: File) {
    setPohError('')
    setPohStage('Uploading PDF…')
    setPohState('querying')
    setPohElapsedSec(0)
    if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current)
    elapsedTimerRef.current = setInterval(() => setPohElapsedSec(s => s + 1), 1000)
    try {
      const result = await extractPohViaServer(file, (stage) => {
        if (stage === 'uploading')  setPohStage('Uploading PDF…')
        if (stage === 'processing') setPohStage('Scanning document… (may take 15–45 s)')
        if (stage === 'extracting') setPohStage('Extracting performance data…')
      })
      pohFileRef.current = null
      applyPohValues(result, {}, {}, result.fuelTypes ?? [], result.category ?? null)
      if (elapsedTimerRef.current) { clearInterval(elapsedTimerRef.current); elapsedTimerRef.current = null }
      setPohState('done')
      setTimeout(() => setPohState('idle'), 3000)
    } catch (err) {
      if (elapsedTimerRef.current) { clearInterval(elapsedTimerRef.current); elapsedTimerRef.current = null }
      const msg = err instanceof Error ? err.message : 'POH extraction failed.'
      if (err instanceof RateLimitError && pohFileRef.current && err.retryAfterSeconds <= 120 && pohRetriesRef.current < 3) {
        pohRetriesRef.current += 1
        setPohError(msg)
        // Auto-retry after the server-suggested countdown (per-minute limit only;
        // daily exhaustion does not include retryAfterSeconds and falls through
        // to the error state below).
        let secs = err.retryAfterSeconds
        setPohCountdown(secs)
        setPohState('retrying')
        countdownTimerRef.current = setInterval(() => {
          secs -= 1
          setPohCountdown(secs)
          if (secs <= 0) {
            clearInterval(countdownTimerRef.current!)
            countdownTimerRef.current = null
            setPohCountdown(0)
            if (pohFileRef.current) void runExtraction(pohFileRef.current)
          }
        }, 1000)
      } else {
        setPohError(msg)
        setPohState('error')
      }
    }
  }

  async function handlePohFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    pohFileRef.current = file
    pohRetriesRef.current = 0
    await runExtraction(file)
  }

  async function handleSave() {
    const errs = formErrors(form)
    if (Object.keys(errs).length > 0) { setErrors(errs); return }
    setSaving(true)
    try {
      // Keep fields this form does not edit (added by a newer app version) on an existing profile.
      // Saving in the app is the pilot's review: an assistant's mark goes.
      const { assistantReview: _reviewed, ...existing } = (mode === 'new' ? undefined : profiles.find(p => p.id === mode)) ?? {}
      await saveProfile({
        ...existing,
        id:               mode === 'new' ? undefined : mode,
        name:             form.name.trim(),
        registration:     form.registration.trim().toUpperCase(),
        icaoType:         normaliseIcaoType(form.icaoType),
        category:         form.category,
        cruiseAltFt:      parseNum(form.cruiseAltFt),
        cruiseIas:        parseNum(form.cruiseIas),
        fuelBurnLhr:      HAS_FUEL(form.category) ? parseNum(form.fuelBurnLhr) : 0,
        maxFuelL:         HAS_FUEL(form.category) ? parseNum(form.maxFuelL)    : 0,
        taxiFuelL:        HAS_FUEL(form.category) ? parseNum(form.taxiFuelL)   : 0,
        landingFuelL:     HAS_FUEL(form.category) ? parseNum(form.landingFuelL): 0,
        holdingMin:       HAS_FUEL(form.category) ? parseNum(form.holdingMin)  : 0,
        diversionMin:     HAS_FUEL(form.category) ? parseNum(form.diversionMin, 30) : 0,
        contingencyPct:   HAS_FUEL(form.category) ? parseNum(form.contingencyPct) : 0,
        serviceCeilingFt: HAS_ENGINE(form.category) ? parseNum(form.serviceCeilingFt) : 0,
        rocSlFpm:         HAS_ENGINE(form.category) ? parseNum(form.rocSlFpm)         : 0,
        rocCeilingFpm:    HAS_ENGINE(form.category) ? parseNum(form.rocCeilingFpm)     : 0,
        climbIas:         HAS_ENGINE(form.category) ? parseNum(form.climbIas)          : 0,
        climbFuelLhr:     HAS_ENGINE(form.category) && HAS_FUEL(form.category) ? parseNum(form.climbFuelLhr) : 0,
        descentFpm:       HAS_ENGINE(form.category) ? parseNum(form.descentFpm)        : 0,
        descentIas:       HAS_ENGINE(form.category) ? parseNum(form.descentIas)        : 0,
        descentFuelLhr:   HAS_ENGINE(form.category) && HAS_FUEL(form.category) ? parseNum(form.descentFuelLhr) : 0,
        bestGlideIas:     parseNum(form.bestGlideIas),
        glideRatio:       parseNum(form.glideRatio),
        takeoffSpeedKts:  parseNum(form.takeoffSpeedKts),
        fuelTypes:        HAS_FUEL(form.category) ? form.fuelTypes : [],
        minRunwayM:       Math.max(0, Math.round(parseNum(form.minRunwayM))),
        hardRunwayOnly:   form.hardRunwayOnly,
        maxCrosswindKts:  Math.max(0, parseNum(form.maxCrosswindKts)),
        climbFuelCeilingLhr: HAS_ENGINE(form.category) && HAS_FUEL(form.category) ? Math.max(0, parseNum(form.climbFuelCeilingLhr)) : 0,
        finalReserveMin:  HAS_FUEL(form.category) ? Math.max(0, parseNum(form.finalReserveMin)) : 0,
        unusableFuelL:    HAS_FUEL(form.category) ? Math.max(0, parseNum(form.unusableFuelL)) : 0,
        takeoffDist50ftM: Math.max(0, parseNum(form.takeoffDist50ftM)),
        landingDist50ftM: Math.max(0, parseNum(form.landingDist50ftM)),
        vs0Kts: Math.max(0, parseNum(form.vs0Kts)),
        vs1Kts: Math.max(0, parseNum(form.vs1Kts)),
        vxKts: Math.max(0, parseNum(form.vxKts)),
        vfeKts: Math.max(0, parseNum(form.vfeKts)),
        vaKts: Math.max(0, parseNum(form.vaKts)),
        vnoKts: Math.max(0, parseNum(form.vnoKts)),
        vneKts: Math.max(0, parseNum(form.vneKts)),
        transponder:      form.transponder || undefined,
        hasRadio:         vhfFromEquipment(equipmentOf(form)),
        wakeCategory:     form.wakeCategory || undefined,
        equipment:        equipmentOf(form),
        adsb:             form.adsb || undefined,
        colour:           form.colour.trim() || undefined,
        modeSHex:         /^[0-9A-Fa-f]{6}$/.test(form.modeSHex.trim()) ? form.modeSHex.trim().toUpperCase() : undefined,
      })
      setMode('list')
    } finally {
      setSaving(false)
    }
  }

  async function handleDelete(id: string) {
    await deleteProfile(id)
    setDeleteId(null)
    if (mode === id) setMode('list')
  }

  // ── List view ─────────────────────────────────────────────────────────────
  if (mode === 'list') {
    return (
      <div className={css.panel}>
        {profiles.length === 0 ? (
          <p className={css.empty}>No aircraft profiles yet</p>
        ) : (
          <div className={css.list}>
            {profiles.map(p => (
              <div key={p.id} className={css.item}>
                <div className={css.itemInfo}>
                  <span className={css.itemName}>
                    {p.name}
                    <span className={css.categoryBadge}>{p.category ?? 'SEP'}</span>
                    {p.assistantReview && (
                      <span className={css.reviewBadge} title={`${assistantReviewLabel(p.assistantReview)}. Check the values against the POH, then open and save the aircraft.`}>Check before use</span>
                    )}
                  </span>
                  <span className={css.itemMeta}>
                    {p.registration || '—'} · {p.icaoType || '—'} · {p.cruiseIas} kts
                    {HAS_FUEL(p.category ?? 'SEP') && <> · {p.fuelBurnLhr} L/h</>}
                  </span>
                  <SyncRefusedNote row={refusedAircraft.get(p.id)} />
                </div>
                <div className={css.itemActions}>
                  {deleteId === p.id ? (
                    <>
                      <button className={`${css.iconBtn} ${css.iconBtnDanger}`} onClick={() => handleDelete(p.id)} title="Confirm delete"><IconCheck size={14} aria-hidden="true" /></button>
                      <button className={css.iconBtn} onClick={() => setDeleteId(null)} title="Cancel"><IconX size={14} aria-hidden="true" /></button>
                    </>
                  ) : (
                    <>
                      <button
                        className={`${css.iconBtn} ${p.id === selectedId ? css.iconBtnActive : ''}`}
                        title={p.id === selectedId ? 'Active aircraft (click to deselect)' : 'Use this aircraft'}
                        onClick={() => onSelect?.(p.id === selectedId ? null : p.id)}
                      ><IconPlane size={14} aria-hidden="true" /></button>
                      <button className={css.iconBtn} title="Edit" aria-label="Edit aircraft" onClick={() => setMode(p.id)}><IconPencil size={14} aria-hidden="true" /></button>
                      <button className={css.iconBtn} title="Duplicate" aria-label="Duplicate aircraft" onClick={() => duplicateProfile(p.id)}><IconCopy size={14} aria-hidden="true" /></button>
                      <button className={`${css.iconBtn} ${css.iconBtnDanger}`} title="Delete" onClick={() => setDeleteId(p.id)}><IconX size={14} aria-hidden="true" /></button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
        <button className={css.newBtn} onClick={() => setMode('new')}>+ Add Aircraft</button>
      </div>
    )
  }

  // ── Add / Edit form ───────────────────────────────────────────────────────
  const isNew = mode === 'new'
  const pohBusy = pohState === 'extracting' || pohState === 'querying' || pohState === 'retrying'
  return (
    <div className={css.panel}>
      {/* Hidden PDF file input */}
      <input
        ref={pohInputRef}
        type="file"
        accept=".pdf,application/pdf"
        className={css.hiddenInput}
        aria-label="Import POH PDF"
        onChange={handlePohFile}
      />
      <div className={css.formHeader}>
        <span className={css.formTitle}>{isNew ? 'New Aircraft' : 'Edit Aircraft'}</span>
        <div className={css.formHeaderActions}>
          <button className={css.iconBtn} title="Back to list" onClick={() => setMode('list')}><IconX size={14} aria-hidden="true" /></button>
        </div>
      </div>

      <PohImportChooser
        busy={pohBusy}
        onPickPdf={() => { if (countdownTimerRef.current) { clearInterval(countdownTimerRef.current); countdownTimerRef.current = null } setPohState('idle'); setPohError(''); setPohCountdown(0); pohInputRef.current?.click() }}
        onApply={r => {
          applyPohValues(r.values, r.warnings, r.pages, r.fuelTypes, r.category)
          setPohError('')
          setPohState('idle')
          setAssistantApplied(true)
        }}
      />
      {pohState === 'error' && pohError && (
        <p className={css.pohError}>{pohError}</p>
      )}
      {pohState === 'retrying' && (
        <p className={css.pohRetrying}>{pohError || 'Rate limited.'} Retrying in {pohCountdown}s… (or click ⏱ to pick a new file)</p>
      )}
      {(pohState === 'done' || assistantApplied) && (
        <p className={css.pohSuccess}>
          Fields populated — review and save.
          {pohNotes.size > 0 && ' Fields marked “?” were not found or look wrong — check them against the POH.'}
        </p>
      )}
      {(pohState === 'extracting' || pohState === 'querying') && (
        <p className={css.pohProgress}>
          <span className={css.pohProgressSpinner} />
          {pohStage || 'Uploading PDF…'} ({pohElapsedSec}s)
        </p>
      )}

      <div className={css.form}>
        <div className={css.sectionLabel}>Identity</div>
        <Field label="Name"         value={form.name}         error={errors.name}         placeholder="e.g. My Cessna 172" tooltip="Your name for this aircraft profile" {...poh('name')} onChange={v => set('name', v)} />
        <Field label="Registration" value={form.registration} error={errors.registration} placeholder="SE-ABC"              tooltip="Aircraft registration mark (e.g. SE-ABC)" onChange={v => set('registration', v)} />
        <Field label="ICAO Type"    value={form.icaoType}     placeholder="C172"                                            tooltip="ICAO type designator from Doc 8643 (e.g. C172, PA28, GYRO): 2 to 4 characters. Used in the ICAO flight plan." {...poh('icaoType')} onChange={v => set('icaoType', v)} />
        {form.icaoType.trim() !== '' && !isIcaoType(normaliseIcaoType(form.icaoType)) && (
          <span className={css.fieldHint}>Not a valid designator (2 to 4 characters, starting with a letter). A flight plan then uses ZZZZ and your text as the type.</span>
        )}

        {/* Category selector */}
        <div className={css.field}>
          <label className={css.fieldLabel}>Category</label>
          <select
            className={css.fieldSelect}
            value={form.category}
            title="Aircraft category"
            onChange={e => setCategory(e.target.value as AircraftCategory)}
          >
            {CATEGORIES.map(c => (
              <option key={c.value} value={c.value}>{c.label}</option>
            ))}
          </select>
          <span className={css.fieldHint}>Pick the most specific type: a gyroplane is not a single-engine aeroplane.</span>
        </div>

        <div className={css.sectionLabel}>Performance</div>
        <Field label="Cruise Alt"   unit="ft"  type="number" value={form.cruiseAltFt}  error={errors.cruiseAltFt}  tooltip="Typical cruising altitude in feet MSL. Used for airspace checks and flight profile projection." {...poh('cruiseAltFt')} onChange={v => set('cruiseAltFt', v)} />
        <Field label="Cruise IAS"   unit="kts" type="number" value={form.cruiseIas}    error={errors.cruiseIas}    tooltip="Typical cruise indicated airspeed in knots. Used to calculate leg times and fuel burn." {...poh('cruiseIas')} onChange={v => set('cruiseIas', v)} />
        <Field label="Takeoff speed" unit="kts" type="number" value={form.takeoffSpeedKts} {...poh('takeoffSpeedKts')} tooltip="Ground speed at which this aircraft takes off, in knots. Used to detect takeoff and landing for auto flying mode and the flight log. 0 = default for the aircraft category." onChange={v => set('takeoffSpeedKts', v)} />

        <div className={css.sectionLabel}>Runway</div>
        <Field label="Min runway" unit="m" type="number" value={form.minRunwayM} error={errors.minRunwayM} tooltip="Shortest runway you accept for this aircraft, in metres. Used when suggesting fuel stops and destinations. 0 = no limit." onChange={v => set('minRunwayM', v)} />
        <Field label="Max crosswind" unit="kts" type="number" value={form.maxCrosswindKts} tooltip="Maximum demonstrated crosswind in knots. The pre-flight check compares it with the reported wind at departure, destination and fuel stops. 0 = not set." {...poh('maxCrosswindKts')} onChange={v => set('maxCrosswindKts', v)} />
        <div className={css.field}>
          <label className={css.fieldLabel} htmlFor="ac-hard-rwy" title="Only suggest aerodromes with an asphalt or concrete runway.">Paved only</label>
          <input
            id="ac-hard-rwy"
            type="checkbox"
            className={css.fieldCheck}
            checked={form.hardRunwayOnly}
            onChange={e => setForm(f => ({ ...f, hardRunwayOnly: e.target.checked }))}
          />
        </div>

        <Field label="T/O dist 50 ft" unit="m" type="number" value={form.takeoffDist50ftM} tooltip="Take-off distance over a 50 ft obstacle from the POH, in metres, at maximum mass, sea level, standard temperature, paved dry runway. The pre-flight check scales it for elevation, temperature, surface and a 1.33 safety factor and compares it with the runway. 0 = not set." {...poh('takeoffDist50ftM')} onChange={v => set('takeoffDist50ftM', v)} />
        <Field label="LDG dist 50 ft" unit="m" type="number" value={form.landingDist50ftM} tooltip="Landing distance from 50 ft from the POH, in metres, same conditions. Scaled like the take-off distance, with a 1.43 safety factor. 0 = not set." {...poh('landingDist50ftM')} onChange={v => set('landingDist50ftM', v)} />

        <div className={css.sectionLabel}>V-speeds (kt IAS)</div>
        <Field label="Vs0 (flaps)" unit="kts" type="number" value={form.vs0Kts} tooltip="Stall speed in landing configuration. 0 = not set." {...poh('vs0Kts')} onChange={v => set('vs0Kts', v)} />
        <Field label="Vs1 (clean)" unit="kts" type="number" value={form.vs1Kts} tooltip="Stall speed clean. 0 = not set." {...poh('vs1Kts')} onChange={v => set('vs1Kts', v)} />
        <Field label="Vx" unit="kts" type="number" value={form.vxKts} tooltip="Best angle of climb speed. Vy is the climb IAS below. 0 = not set." {...poh('vxKts')} onChange={v => set('vxKts', v)} />
        <Field label="Vfe" unit="kts" type="number" value={form.vfeKts} tooltip="Maximum flap extended speed. 0 = not set." {...poh('vfeKts')} onChange={v => set('vfeKts', v)} />
        <Field label="Va" unit="kts" type="number" value={form.vaKts} tooltip="Manoeuvring speed at maximum mass. 0 = not set." {...poh('vaKts')} onChange={v => set('vaKts', v)} />
        <Field label="Vno" unit="kts" type="number" value={form.vnoKts} tooltip="Maximum structural cruising speed. 0 = not set." {...poh('vnoKts')} onChange={v => set('vnoKts', v)} />
        <Field label="Vne" unit="kts" type="number" value={form.vneKts} tooltip="Never exceed speed. 0 = not set." {...poh('vneKts')} onChange={v => set('vneKts', v)} />

        <div className={css.sectionLabel}>Equipment</div>
        <div className={css.field}>
          <label className={css.fieldLabel} htmlFor="ac-xpdr" title="Transponder fitted. None makes the pre-flight check treat a TMZ on the route as a hard stop; Not set makes no claim (the flight plan then lists it as missing).">Transponder</label>
          <select id="ac-xpdr" className={`${css.fieldSelect}${form.transponder === '' ? ` ${css.selectUnset}` : ''}`} value={form.transponder}
            onChange={e => setForm(f => ({ ...f, transponder: e.target.value as FormState['transponder'] }))}>
            <option value="">Not set</option>
            <option value="none">None</option>
            <option value="A">Mode A</option>
            <option value="C">Mode C</option>
            <option value="S">Mode S</option>
          </select>
        </div>

        <div className={css.field}>
          <label className={css.fieldLabel} htmlFor="ac-adsb" title="ADS-B capability for item 10b, besides the transponder above. None is the default and is the same as not set: nothing is written.">ADS-B</label>
          <select id="ac-adsb" className={css.fieldSelect} value={form.adsb}
            onChange={e => setForm(f => ({ ...f, adsb: e.target.value as FormState['adsb'] }))}>
            <option value="">None</option>
            {(Object.keys(ADSB_LABELS) as AdsbCode[]).map(a => <option key={a} value={a}>{a}: {ADSB_LABELS[a]}</option>)}
          </select>
        </div>
        <div className={css.field}>
          <label className={css.fieldLabel} htmlFor="ac-equip" title="Radio, navigation and approach equipment (ICAO item 10a). A VHF radio (V, Y or standard S) is also what the pre-flight check needs for an RMZ or controlled airspace. None, or letters without V or Y, make that a hard stop; Not set makes no claim.">Radio / nav</label>
          <select id="ac-equip" className={`${css.fieldSelect}${form.equipmentMode === 'unset' ? ` ${css.selectUnset}` : ''}`} value={form.equipmentMode}
            onChange={e => setForm(f => ({ ...f, equipmentMode: e.target.value as FormState['equipmentMode'] }))}>
            <option value="unset">Not set</option>
            <option value="N">None (N)</option>
            <option value="custom">Choose the equipment…</option>
            <option value="S">Standard (S)</option>
          </select>
        </div>
        {form.equipmentMode === 'S' && <span className={css.fieldHint}>{STANDARD_EQUIPMENT_NOTE}</span>}
        {form.equipmentMode === 'custom' && (
          <div className={css.chips} role="group" aria-label="Radio and navigation equipment">
            {EQUIPMENT_LETTERS.map(e => {
              const on = form.equipmentLetters.includes(e.code)
              return (
                <button
                  key={e.code}
                  type="button"
                  className={`${css.chip}${on ? ` ${css.chipActive}` : ''}`}
                  aria-pressed={on}
                  title={e.label}
                  onClick={() => setForm(f => ({ ...f, equipmentLetters: on ? f.equipmentLetters.filter(c => c !== e.code) : [...f.equipmentLetters, e.code] }))}
                ><strong>{e.code}</strong> {e.label}</button>
              )
            })}
          </div>
        )}

        <div className={css.sectionLabel}>ICAO flight plan</div>
        <div className={css.field}>
          <label className={css.fieldLabel} htmlFor="ac-wake" title="Wake turbulence category by maximum take-off mass. Light (L, 7,000 kg or less) is the default and right for almost every aircraft in this app.">Wake category</label>
          <select id="ac-wake" className={css.fieldSelect} value={form.wakeCategory}
            onChange={e => setForm(f => ({ ...f, wakeCategory: e.target.value as FormState['wakeCategory'] }))}>
            <option value="">L: Light (default)</option>
            {(Object.keys(WAKE_LABELS) as WakeCategory[]).map(w => <option key={w} value={w}>{w}: {WAKE_LABELS[w]}</option>)}
          </select>
        </div>
        <Field label="Colour" value={form.colour} placeholder="White with blue stripes" tooltip="Aircraft colour and markings for item 19 (A/), e.g. white with blue stripes." onChange={v => set('colour', v)} />
        <Field label="Mode S address" value={form.modeSHex} placeholder="4A1B2C" tooltip="The aircraft's 24-bit Mode S address as 6 hexadecimal digits, for item 18 (CODE/). Optional." onChange={v => set('modeSHex', v)} />
        {(() => {
          const it = fplAircraftItems({ registration: form.registration, icaoType: form.icaoType, wakeCategory: form.wakeCategory || undefined, equipment: equipmentOf(form), transponder: form.transponder || undefined, adsb: form.adsb || undefined, colour: form.colour, modeSHex: form.modeSHex })
          return (
            <p className={css.fplPreview}>
              <strong>Flight plan:</strong> 7 {it.identification || '—'} · 9 {it.type}/{it.wake} · 10 {it.equipment}/{it.surveillance}{it.colour ? ` · 19 A/${it.colour}` : ''}
              {it.missing.length > 0 && <span className={css.fplMissing}> Missing: {it.missing.join('; ')}.</span>}
            </p>
          )
        })()}

        {HAS_FUEL(form.category) && (
          <>
            <div className={css.sectionLabel}>Fuel</div>
            <div className={css.field}>
              <span className={css.fieldLabel} title="Fuel grades the engine is approved for, in order of preference: the first is the one you prefer. Used to find aerodromes that sell a suitable fuel; fuel stops with your preferred fuel rank higher.">Fuel types</span>
              <div className={css.chips} role="group" aria-label="Fuel types, in order of preference">
                {form.fuelTypes.map((code, idx) => (
                  <span key={code} className={`${css.chip} ${css.chipActive} ${css.chipRanked}`}>
                    <button
                      type="button"
                      className={css.chipMain}
                      aria-pressed={true}
                      title={`${preferenceLabel(idx)} choice. Click to remove.`}
                      onClick={() => setForm(f => ({ ...f, fuelTypes: f.fuelTypes.filter(c => c !== code) }))}
                    ><span className={css.chipRank}>{idx + 1}</span>{FUEL_LABELS[code]}</button>
                    {idx > 0 && (
                      <button
                        type="button"
                        className={css.chipUp}
                        aria-label={`Prefer ${FUEL_LABELS[code]} over ${FUEL_LABELS[form.fuelTypes[idx - 1]]}`}
                        title="Move up (more preferred)"
                        onClick={() => setForm(f => {
                          const next = [...f.fuelTypes]
                          ;[next[idx - 1], next[idx]] = [next[idx], next[idx - 1]]
                          return { ...f, fuelTypes: next }
                        })}
                      >↑</button>
                    )}
                  </span>
                ))}
                {FUEL_CODES.filter(code => !form.fuelTypes.includes(code)).map(code => (
                  <button
                    key={code}
                    type="button"
                    className={css.chip}
                    aria-pressed={false}
                    title="Add as an approved fuel (after the ones already chosen)"
                    onClick={() => setForm(f => ({ ...f, fuelTypes: normalizeFuelCodes([...f.fuelTypes, code]) }))}
                  >{FUEL_LABELS[code]}</button>
                ))}
              </div>
            </div>
            <Field label="Burn"         unit="L/h" type="number" value={form.fuelBurnLhr}  error={errors.fuelBurnLhr}  tooltip="Cruise fuel consumption in litres per hour." {...poh('fuelBurnLhr')} onChange={v => set('fuelBurnLhr', v)} />
            <Field label="Max capacity" unit="L"   type="number" value={form.maxFuelL}     error={errors.maxFuelL}     tooltip="Total usable fuel capacity in litres." {...poh('maxFuelL')} onChange={v => set('maxFuelL', v)} />
            <Field label="Unusable"     unit="L"   type="number" value={form.unusableFuelL} tooltip="Unusable fuel in litres, not part of the usable capacity above. Shown in the fuel plan for reference. 0 = not set." {...poh('unusableFuelL')} onChange={v => set('unusableFuelL', v)} />
            <Field label="Taxi / T/O"   unit="L"   type="number" value={form.taxiFuelL}    tooltip="Fuel used for engine start, taxi and take-off roll. Deducted before departure fuel is calculated." {...poh('taxiFuelL')} onChange={v => set('taxiFuelL', v)} />
            <Field label="Reserve LDG"  unit="L"   type="number" value={form.landingFuelL} tooltip="Fixed landing fuel reserve in litres. Always kept in reserve and never used in fuel planning." {...poh('landingFuelL')} onChange={v => set('landingFuelL', v)} />
            <Field label="Holding"      unit="min" type="number" value={form.holdingMin}   tooltip="Extra holding allowance in minutes, burned at cruise fuel rate. Added on top of trip fuel." onChange={v => set('holdingMin', v)} />
            <Field label="Diversion"    unit="min" type="number" value={form.diversionMin} tooltip="Diversion reserve in minutes, burned at cruise fuel rate (default 30)." onChange={v => set('diversionMin', v)} />
            <Field label="Final reserve" unit="min" type="number" value={form.finalReserveMin} tooltip="Final reserve in minutes at cruise burn, added on top of the other reserves (for example 30 min day VFR). 0 = none." onChange={v => set('finalReserveMin', v)} />
            <Field label="Contingency"  unit="%"   type="number" value={form.contingencyPct} error={errors.contingencyPct} tooltip="Extra fuel as a percentage of trip fuel (e.g. 5 for 5%). EU OPS minimum is 5%." onChange={v => set('contingencyPct', v)} />
          </>
        )}

        {HAS_ENGINE(form.category) && (
          <>
            <div className={css.sectionLabel}>Climb / Descent</div>
            <Field label="Service ceiling" unit="ft"  type="number" value={form.serviceCeilingFt} tooltip="Maximum altitude where the aircraft can sustain at least 100 fpm rate of climb." {...poh('serviceCeilingFt')} onChange={v => set('serviceCeilingFt', v)} />
            <Field label="RoC at SL"       unit="fpm" type="number" value={form.rocSlFpm}         tooltip="Best rate of climb (Vy) at sea level in feet per minute. Used to project climb performance." {...poh('rocSlFpm')} onChange={v => set('rocSlFpm', v)} />
            <Field label="RoC at ceiling"  unit="fpm" type="number" value={form.rocCeilingFpm}    tooltip="Rate of climb just below the service ceiling, typically 50–100 fpm. Used to interpolate climb performance at altitude." {...poh('rocCeilingFpm')} onChange={v => set('rocCeilingFpm', v)} />
            <Field label="Climb IAS"       unit="kts" type="number" value={form.climbIas}         tooltip="Best rate of climb speed (Vy) in knots IAS." {...poh('climbIas')} onChange={v => set('climbIas', v)} />
            {HAS_FUEL(form.category) && (
              <>
                <Field label="Climb fuel burn" unit="L/h" type="number" value={form.climbFuelLhr} tooltip="Fuel consumption during climb at sea level in litres per hour." {...poh('climbFuelLhr')} onChange={v => set('climbFuelLhr', v)} />
                <Field label="Climb burn at ceiling" unit="L/h" type="number" value={form.climbFuelCeilingLhr} tooltip="Fuel consumption during climb near the service ceiling in litres per hour. Climb burn is scaled between the two with altitude. 0 = same as at sea level." {...poh('climbFuelCeilingLhr')} onChange={v => set('climbFuelCeilingLhr', v)} />
              </>
            )}
            <Field label="Descent rate" unit="fpm" type="number" value={form.descentFpm}      tooltip="Typical descent rate in feet per minute (enter as a positive number, e.g. 500)." {...poh('descentFpm')} onChange={v => set('descentFpm', v)} />
            <Field label="Descent IAS"  unit="kts" type="number" value={form.descentIas}      tooltip="Typical descent indicated airspeed in knots." {...poh('descentIas')} onChange={v => set('descentIas', v)} />
            {HAS_FUEL(form.category) && (
              <Field label="Descent fuel burn" unit="L/h" type="number" value={form.descentFuelLhr} tooltip="Fuel consumption during descent in litres per hour." {...poh('descentFuelLhr')} onChange={v => set('descentFuelLhr', v)} />
            )}
          </>
        )}

        <div className={css.sectionLabel}>Glide</div>
        <Field label="Best glide IAS" unit="kts" type="number" value={form.bestGlideIas} tooltip="Best glide speed in knots IAS: the speed that maximises glide distance. Also sets how far the wind carries a glide over water. 0 = not set." {...poh('bestGlideIas')} onChange={v => set('bestGlideIas', v)} />
        <Field label="Glide ratio"    unit=":1"  type="number" value={form.glideRatio}   tooltip="Best glide ratio, e.g. 9 for 9:1 (9 metres forward per 1 metre lost). Used for the glide-range ring and the over-water check. 0 = not set (a typical value for the category is assumed over water)." {...poh('glideRatio')} onChange={v => set('glideRatio', v)} />
      </div>

      <div className={css.formActions}>
        <button className={css.btn} onClick={() => setMode('list')} disabled={saving}>Cancel</button>
        <button className={`${css.btn} ${css.btnPrimary}`} onClick={handleSave} disabled={saving}>
          {saving ? 'Saving…' : isNew ? 'Add' : 'Save'}
        </button>
      </div>
    </div>
  )
}
